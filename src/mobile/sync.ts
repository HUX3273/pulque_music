import { Preferences } from '@capacitor/preferences'
import type {
  SyncConfig,
  SyncConfigInput,
  SyncLoginInput,
  SyncLoginResult,
  SyncPayload,
  SyncPullResult,
  SyncPushOptions,
  SyncPushResult,
  SyncRemoteMeta,
  SyncStatus,
  SyncTestResult
} from '@shared/types'
import {
  coverBlobRemotePath,
  externalizeCoverOverrides,
  hydrateCoverOverrides,
  parseCoverBlobFile,
  validateAndMigrateSyncPayload,
  type CoverBlobFileContent,
  type SyncCoverBlobRef
} from '@shared/syncProtocol'
import { normalizeCloudPhone } from '@shared/cloudPhone'
import {
  CLOUD_PBKDF2_ITERATIONS,
  CLOUD_SERVICE,
  cloudAccountRemotePath,
  findCloudAccountById,
  findCloudAccountByPhone,
  isCloudAdminAccount,
  timingSafeEqualHex
} from '@shared/cloudAccounts'
import { PulqueNative } from './native'

const UA =
  'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
const ENVELOPE_FORMAT = 'qiyin-sync-v1'
const CONFIG_KEY = 'qiyin_sync_config'
const SECRETS_KEY = 'qiyin_sync_secrets'
const LOGIN_GUARD_KEY = 'qiyin_sync_login_guard'
const PBKDF2_ITERATIONS = 210_000
const DUMMY_AUTH_SALT = '9a7c3f1e5b2d4860a1c3e5f708192b4d'
const LOGIN_MAX_FAILURES = 5

// 会话内性能缓存：避免每次切页/轮询/推送都跨桥读 Preferences、重复执行 PBKDF2 210k 次迭代或重复下载+校验封面 blob
let configCache: SyncConfig | null = null
let secretsCache: Secrets | null = null
let encryptKeyCache: { passphrase: string; salt: Uint8Array; saltB64: string; key: CryptoKey } | null = null
const decryptKeyCache = new Map<string, CryptoKey>()
const coverBlobCache = new Map<string, CoverBlobFileContent>()
const uploadedCoverBlobs = new Set<string>()
const ensuredParents = new Set<string>()

interface LoginGuard {
  phone: string
  failures: number
  lockedUntil: number
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

function hexToBytes(hex: string): Uint8Array {
  const clean = String(hex || '').trim()
  const out = new Uint8Array(Math.floor(clean.length / 2))
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0
  return out
}

async function pbkdf2Hex(password: string, saltHex: string, iterations = CLOUD_PBKDF2_ITERATIONS): Promise<string> {
  const baseKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, [
    'deriveBits'
  ])
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: hexToBytes(saltHex) as unknown as BufferSource,
      iterations,
      hash: 'SHA-256'
    },
    baseKey,
    256
  )
  return bytesToHex(new Uint8Array(bits))
}

interface Secrets {
  password?: string
  passphrase?: string
}

interface SyncEnvelope {
  format: string
  salt: string
  iv: string
  tag: string
  data: string
}

function normalizeRemotePath(input: string): string {
  const cleaned = (input || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
  return cleaned || 'Qiyin/qiyin-sync.json'
}

function joinUrl(base: string, remotePath: string): string {
  const root = (base || '').trim().replace(/\/+$/, '')
  const segments = (remotePath || '')
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => encodeURIComponent(s))
  return `${root}/${segments.join('/')}`
}

export function joinCloudUrl(base: string, remotePath: string): string {
  return joinUrl(base, remotePath)
}

export function authHeader(username: string, password: string): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`)
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return `Basic ${btoa(bin)}`
}

export function bufToB64(input: ArrayBuffer | Uint8Array): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)) as unknown as number[])
  }
  return btoa(bin)
}

export function b64ToBuf(input: string): Uint8Array {
  const bin = atob(input)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

async function deriveKey(passphrase: string, salt: Uint8Array, usages: KeyUsage[]): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as unknown as BufferSource, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    usages
  )
}

export async function encryptEnvelopeJson(value: unknown, passphrase: string): Promise<string> {
  if (!encryptKeyCache || encryptKeyCache.passphrase !== passphrase) {
    const salt = crypto.getRandomValues(new Uint8Array(16))
    encryptKeyCache = {
      passphrase,
      salt,
      saltB64: bufToB64(salt),
      key: await deriveKey(passphrase, salt, ['encrypt'])
    }
  }
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const plain = new TextEncoder().encode(JSON.stringify(value))
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv as unknown as BufferSource, tagLength: 128 },
      encryptKeyCache.key,
      plain
    )
  )
  const tag = encrypted.slice(encrypted.length - 16)
  const data = encrypted.slice(0, encrypted.length - 16)
  const envelope: SyncEnvelope = {
    format: ENVELOPE_FORMAT,
    salt: encryptKeyCache.saltB64,
    iv: bufToB64(iv),
    tag: bufToB64(tag),
    data: bufToB64(data)
  }
  return JSON.stringify(envelope)
}

async function encryptPayload(payload: SyncPayload, passphrase: string): Promise<string> {
  return encryptEnvelopeJson(payload, passphrase)
}

async function getDecryptKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const id = `${passphrase.length}:${passphrase}|${bufToB64(salt)}`
  const cached = decryptKeyCache.get(id)
  if (cached) return cached
  const key = await deriveKey(passphrase, salt, ['decrypt'])
  if (decryptKeyCache.size >= 6) decryptKeyCache.clear()
  decryptKeyCache.set(id, key)
  return key
}

export async function decryptEnvelopeJson<T = unknown>(text: string, passphrase: string): Promise<T> {
  let envelope: SyncEnvelope
  try {
    envelope = JSON.parse(text) as SyncEnvelope
  } catch {
    throw new Error('云端文件格式不正确，无法解析')
  }
  if (!envelope || envelope.format !== ENVELOPE_FORMAT || !envelope.salt || !envelope.iv || !envelope.tag || !envelope.data) {
    throw new Error('云端文件不是PQ音乐同步数据，或版本不受支持')
  }
  try {
    const salt = b64ToBuf(envelope.salt)
    const iv = b64ToBuf(envelope.iv)
    const tag = b64ToBuf(envelope.tag)
    const data = b64ToBuf(envelope.data)
    const combined = new Uint8Array(data.length + tag.length)
    combined.set(data, 0)
    combined.set(tag, data.length)
    const key = await getDecryptKey(passphrase, salt)
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as unknown as BufferSource, tagLength: 128 },
      key,
      combined as unknown as BufferSource
    )
    return JSON.parse(new TextDecoder().decode(plain)) as T
  } catch {
    throw new Error('同步密码不正确，或云端数据已损坏')
  }
}

async function decryptPayload(text: string, passphrase: string): Promise<SyncPayload> {
  const payload = await decryptEnvelopeJson<SyncPayload>(text, passphrase)
  if (!payload || typeof payload !== 'object' || !payload.data) {
    throw new Error('同步密码不正确，或云端数据已损坏')
  }
  return payload
}

export async function davRequest(
  url: string,
  options: { method: string; headers?: Record<string, string>; data?: string; timeout?: number }
): Promise<{ status: number; text: string; etag?: string; lastModified?: string; contentLength?: number }> {
  try {
    const res = await PulqueNative.webdavRequest({
      url,
      method: options.method,
      headers: {
        'User-Agent': UA,
        ...(options.headers || {})
      },
      body: options.data
    })
    const len = Number(res.contentLength)
    return {
      status: res.status,
      text: res.text || '',
      etag: res.etag || undefined,
      lastModified: res.lastModified || undefined,
      contentLength: Number.isFinite(len) && len > 0 ? len : undefined
    }
  } catch (err: any) {
    throw new Error(`网络请求失败：${err?.message || err}`)
  }
}

function randomDeviceId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6))
  return `dev_${Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')}`
}

async function loadConfig(): Promise<SyncConfig> {
  if (configCache) return { ...configCache }
  let saved: Partial<SyncConfig> = {}
  try {
    const { value } = await Preferences.get({ key: CONFIG_KEY })
    if (value) saved = JSON.parse(value)
  } catch {
    saved = {}
  }
  let deviceName = saved.deviceName || ''
  if (!deviceName) {
    try {
      const res = await PulqueNative.getDeviceName()
      deviceName = res.name || 'Android 设备'
    } catch {
      deviceName = 'Android 设备'
    }
  }
  const config: SyncConfig = {
    provider: saved.provider || 'qiyin',
    url: saved.url || CLOUD_SERVICE.url,
    username: saved.username || '',
    accountId: saved.accountId || undefined,
    remotePath: normalizeRemotePath(saved.remotePath || 'Qiyin/qiyin-sync.json'),
    autoSync: saved.autoSync !== false,
    lastSyncAt: saved.lastSyncAt,
    deviceId: saved.deviceId || randomDeviceId(),
    deviceName
  }
  if (!saved.deviceId || !saved.deviceName) await saveConfigStore(config)
  else configCache = { ...config }
  return { ...config }
}

async function saveConfigStore(config: SyncConfig): Promise<void> {
  configCache = { ...config }
  await Preferences.set({ key: CONFIG_KEY, value: JSON.stringify(config) })
}

async function loadSecrets(): Promise<Secrets> {
  if (secretsCache) return { ...secretsCache }
  try {
    const { value } = await Preferences.get({ key: SECRETS_KEY })
    if (!value) return (secretsCache = {})
    const parsed = JSON.parse(value) as Secrets
    secretsCache = { password: parsed.password, passphrase: parsed.passphrase }
    return { ...secretsCache }
  } catch {
    return (secretsCache = {})
  }
}

async function saveSecrets(secrets: Secrets): Promise<void> {
  const changed = !secretsCache || secretsCache.passphrase !== secrets.passphrase
  secretsCache = { ...secrets }
  if (changed) {
    decryptKeyCache.clear()
    encryptKeyCache = null
  }
  await Preferences.set({ key: SECRETS_KEY, value: JSON.stringify(secrets) })
}

export async function ensureParent(url: string, remotePath: string, auth: string): Promise<void> {
  const segments = remotePath.split('/').filter(Boolean)
  for (let i = 1; i < segments.length; i++) {
    const parent = joinUrl(url, `${segments.slice(0, i).join('/')}/`)
    const cacheKey = `${parent}|${auth}`
    if (ensuredParents.has(cacheKey)) continue
    const res = await davRequest(parent, { method: 'MKCOL', headers: { Authorization: auth } })
    if (res.status === 401 || res.status === 403) throw new Error('WebDAV 账号或应用密码错误，或没有写入权限')
    if (![200, 201, 204, 301, 302, 405, 409].includes(res.status)) {
      throw new Error(`创建云端目录失败（HTTP ${res.status}）`)
    }
    ensuredParents.add(cacheKey)
  }
}

async function requireCredentials(): Promise<{
  config: SyncConfig
  auth: string
  passphrase: string
  accountId?: string
}> {
  const config = await loadConfig()
  const secrets = await loadSecrets()
  if (!config.url || !/^https?:\/\//i.test(config.url)) throw new Error('请先登录云账号')
  if (!config.username) throw new Error('请先登录云账号')
  if (!secrets.password) throw new Error('请先登录云账号')
  if (!secrets.passphrase) throw new Error('请先登录云账号')
  if (config.provider === 'qiyin' || config.accountId) {
    const account = config.accountId ? findCloudAccountById(config.accountId) : null
    if (!account || account.phone !== normalizeCloudPhone(config.username)) {
      throw new Error('云账号状态异常，请退出后重新登录')
    }
    config.remotePath = cloudAccountRemotePath(account)
    config.url = CLOUD_SERVICE.url
    config.username = account.phone
    return {
      config,
      auth: authHeader(CLOUD_SERVICE.username, CLOUD_SERVICE.password),
      passphrase: secrets.passphrase,
      accountId: account.accountId
    }
  }
  return { config, auth: authHeader(config.username, secrets.password), passphrase: secrets.passphrase }
}

export interface MobileCloudSession {
  config: SyncConfig
  auth: string
  passphrase: string
  accountId: string
  account: ReturnType<typeof findCloudAccountById>
  isAdmin: boolean
  deviceId: string
}

export async function mobileCloudSession(): Promise<MobileCloudSession> {
  const creds = await requireCredentials()
  const account = creds.config.accountId ? findCloudAccountById(creds.config.accountId) : null
  if (!creds.accountId || !account) throw new Error('云端曲库仅支持 PQ 云账号登录后使用')
  return {
    config: creds.config,
    auth: creds.auth,
    passphrase: creds.passphrase,
    accountId: creds.accountId,
    account,
    isAdmin: isCloudAdminAccount(account),
    deviceId: creds.config.deviceId || ''
  }
}

async function loadLoginGuard(): Promise<LoginGuard> {
  try {
    const { value } = await Preferences.get({ key: LOGIN_GUARD_KEY })
    if (!value) return { phone: '', failures: 0, lockedUntil: 0 }
    const parsed = JSON.parse(value) as Partial<LoginGuard>
    return {
      phone: String(parsed.phone || ''),
      failures: Number(parsed.failures) || 0,
      lockedUntil: Number(parsed.lockedUntil) || 0
    }
  } catch {
    return { phone: '', failures: 0, lockedUntil: 0 }
  }
}

async function recordLoginFailure(phone: string): Promise<LoginGuard> {
  const current = await loadLoginGuard()
  const failures = current.phone === phone ? current.failures + 1 : 1
  let lockedUntil = 0
  if (failures >= LOGIN_MAX_FAILURES) {
    lockedUntil = Date.now() + (failures >= LOGIN_MAX_FAILURES + 3 ? 300_000 : 60_000)
  }
  const next: LoginGuard = { phone, failures, lockedUntil }
  await Preferences.set({ key: LOGIN_GUARD_KEY, value: JSON.stringify(next) })
  return next
}

export interface MobileUpdateInfo {
  versionCode: number
  versionName: string
  size?: number
  sha256?: string
  notes?: string
  apkPath: string
}

export const mobileSync = {
  async status(): Promise<SyncStatus> {
    const config = await loadConfig()
    const secrets = await loadSecrets()
    const hasPassword = Boolean(secrets.password)
    const hasPassphrase = Boolean(secrets.passphrase)
    const account = config.accountId ? findCloudAccountById(config.accountId) : null
    const accountOk =
      config.provider === 'qiyin'
        ? Boolean(account && account.phone === normalizeCloudPhone(config.username))
        : true
    return {
      configured: Boolean(config.url && config.username && hasPassword && hasPassphrase && accountOk),
      hasPassword,
      hasPassphrase,
      config,
      isAdmin: Boolean(accountOk && account && isCloudAdminAccount(account))
    }
  },

  async login(input: SyncLoginInput): Promise<SyncLoginResult> {
    const phone = normalizeCloudPhone(input?.phone || '')
    const password = String(input?.password ?? '')
    if (!/^1\d{10}$/.test(phone)) throw new Error('请输入正确的账号')
    if (!password) throw new Error('请输入登录密码')

    const now = Date.now()
    const guard = await loadLoginGuard()
    if (guard.phone === phone && guard.lockedUntil > now) {
      const secs = Math.ceil((guard.lockedUntil - now) / 1000)
      throw new Error(`登录尝试过于频繁，请 ${secs} 秒后再试`)
    }

    const account = findCloudAccountByPhone(phone)
    const attemptHash = await pbkdf2Hex(password, account?.authSalt || DUMMY_AUTH_SALT)
    const verified = Boolean(account) && timingSafeEqualHex(attemptHash, account!.authHash)
    if (!verified || !account) {
      await recordLoginFailure(phone)
      throw new Error('账号或密码错误；云账号需由开发者手动开通，不提供注册')
    }

    await Preferences.remove({ key: LOGIN_GUARD_KEY })
    const passphrase = await pbkdf2Hex(password, account.encSalt)
    const current = await loadConfig()
    const previousAccountId = current.accountId || ''
    const switched = Boolean(previousAccountId && previousAccountId !== account.accountId)
    const sameAccount = previousAccountId === account.accountId
    await saveSecrets({ password: CLOUD_SERVICE.password, passphrase })
    const next: SyncConfig = {
      ...current,
      provider: 'qiyin',
      url: CLOUD_SERVICE.url,
      username: account.phone,
      accountId: account.accountId,
      remotePath: cloudAccountRemotePath(account),
      autoSync: sameAccount ? current.autoSync : true,
      lastSyncAt: sameAccount ? current.lastSyncAt : undefined,
      deviceId: current.deviceId,
      deviceName: current.deviceName
    }
    await saveConfigStore(next)
    ensuredParents.clear()
    if (switched || !sameAccount) coverBlobCache.clear()
    uploadedCoverBlobs.clear()
    return { status: await this.status(), switched }
  },

  async saveConfig(input: SyncConfigInput): Promise<SyncStatus> {
    const current = await loadConfig()
    const nextProvider = input.provider || current.provider
    const next: SyncConfig = {
      ...current,
      provider: nextProvider,
      url: (input.url || '').trim(),
      username: (input.username || '').trim(),
      accountId: nextProvider === 'qiyin' ? current.accountId : undefined,
      remotePath: normalizeRemotePath(input.remotePath),
      autoSync: Boolean(input.autoSync)
    }
    if (next.url !== current.url || next.username !== current.username || next.remotePath !== current.remotePath) {
      ensuredParents.clear()
      coverBlobCache.clear()
      uploadedCoverBlobs.clear()
    }
    await saveConfigStore(next)
    const secrets = await loadSecrets()
    let changed = false
    if (input.password !== undefined && input.password !== '') {
      secrets.password = input.password
      changed = true
    }
    if (input.passphrase !== undefined && input.passphrase !== '') {
      secrets.passphrase = input.passphrase
      changed = true
    }
    if (changed) await saveSecrets(secrets)
    return this.status()
  },

  async test(input?: Partial<SyncConfigInput>): Promise<SyncTestResult> {
    const started = Date.now()
    try {
      const config = await loadConfig()
      const secrets = await loadSecrets()
      const url = (input?.url || config.url || '').trim()
      const username = (input?.username || config.username || '').trim()
      const password = input?.password || secrets.password || ''
      if (!url) return { ok: false, message: '请填写 WebDAV 地址', latencyMs: Date.now() - started }
      if (!/^https?:\/\//i.test(url)) return { ok: false, message: 'WebDAV 地址需要以 http:// 或 https:// 开头', latencyMs: Date.now() - started }
      if (!username) return { ok: false, message: '请填写 WebDAV 账号', latencyMs: Date.now() - started }
      if (!password) return { ok: false, message: '请填写 WebDAV 应用密码', latencyMs: Date.now() - started }
      const res = await davRequest(url, {
        method: 'PROPFIND',
        headers: {
          Authorization: authHeader(username, password),
          Depth: '0',
          'Content-Type': 'application/xml; charset=utf-8'
        },
        data: '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>'
      })
      const latencyMs = Date.now() - started
      if (res.status === 207 || res.status === 200) {
        return {
          ok: true,
          message: secrets.passphrase ? 'WebDAV 连接成功，凭据已保存' : 'WebDAV 连接成功；请设置同步密码以启用端到端加密',
          latencyMs
        }
      }
      if (res.status === 401 || res.status === 403) return { ok: false, message: '账号或应用密码错误，或没有访问权限', latencyMs }
      if (res.status === 404) return { ok: false, message: 'WebDAV 地址不存在（HTTP 404），请检查地址', latencyMs }
      return { ok: false, message: `WebDAV 返回异常状态（HTTP ${res.status}）`, latencyMs }
    } catch (err: any) {
      return { ok: false, message: String(err?.message || err), latencyMs: Date.now() - started }
    }
  },

  async pull(): Promise<SyncPullResult> {
    const { config, auth, passphrase, accountId } = await requireCredentials()
    const fileUrl = joinUrl(config.url, config.remotePath)
    const res = await davRequest(fileUrl, {
      method: 'GET',
      headers: { Authorization: auth, 'Cache-Control': 'no-cache' }
    })
    if (res.status === 404 || res.status === 409) return { exists: false }
    if (res.status === 401 || res.status === 403) throw new Error('云服务访问凭据失效，请重新登录')
    if (res.status < 200 || res.status >= 300) throw new Error(`读取云端数据失败（HTTP ${res.status}）`)
    if (!res.text.trim()) return { exists: false }
    const decrypted = await decryptPayload(res.text, passphrase)
    if (accountId && decrypted.accountId !== accountId) {
      throw new Error('云端数据与当前账号不匹配，已拒绝读取以保护账号隐私')
    }
    const validation = validateAndMigrateSyncPayload(decrypted)
    if (!validation.ok || !validation.payload) {
      throw new Error(`云端同步数据格式异常，已拒绝覆盖本地数据（${validation.errors.join('；') || '未知错误'}）`)
    }
    const hydrated = await hydrateCoverOverrides(validation.payload, (ref) =>
      this.downloadCoverBlob(config, auth, config.remotePath, ref)
    )
    const payload = hydrated.payload
    return { exists: true, payload, updatedAt: payload.updatedAt }
  },

  async uploadCoverBlob(
    config: SyncConfig,
    auth: string,
    remotePath: string,
    content: CoverBlobFileContent,
    ref: SyncCoverBlobRef
  ): Promise<void> {
    const blobPath = coverBlobRemotePath(remotePath, ref.hash)
    const blobUrl = joinUrl(config.url, blobPath)
    const blobCacheKey = `${blobUrl}|${auth}`
    if (uploadedCoverBlobs.has(blobCacheKey)) return
    const head = await davRequest(blobUrl, {
      method: 'HEAD',
      headers: { Authorization: auth, 'Cache-Control': 'no-cache' }
    })
    if (head.status === 200 || head.status === 204) {
      uploadedCoverBlobs.add(blobCacheKey)
      return
    }
    await ensureParent(config.url, blobPath, auth)
    const res = await davRequest(blobUrl, {
      method: 'PUT',
      headers: {
        Authorization: auth,
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': String(new TextEncoder().encode(JSON.stringify(content)).length)
      },
      data: JSON.stringify(content)
    })
    if (![200, 201, 204].includes(res.status)) {
      throw new Error(`上传封面资源失败（HTTP ${res.status}）`)
    }
    uploadedCoverBlobs.add(blobCacheKey)
  },

  async downloadCoverBlob(
    config: SyncConfig,
    auth: string,
    remotePath: string,
    ref: SyncCoverBlobRef
  ): Promise<CoverBlobFileContent | null> {
    const url = joinUrl(config.url, coverBlobRemotePath(remotePath, ref.hash))
    const cacheKey = `${url}|${auth}|${ref.hash}`
    const cached = coverBlobCache.get(cacheKey)
    if (cached) return cached
    try {
      const res = await davRequest(url, {
        method: 'GET',
        headers: { Authorization: auth, 'Cache-Control': 'no-cache' }
      })
      if (res.status < 200 || res.status >= 300) return null
      const parsed = parseCoverBlobFile(res.text, ref.hash)
      if (!parsed) return null
      // parseCoverBlobFile 已校验 SHA-256，这里标记 hashVerified，hydrateCoverOverrides 可跳过二次纯 JS 哈希
      const verified = { ...parsed, hashVerified: true }
      if (coverBlobCache.size >= 48) coverBlobCache.clear()
      coverBlobCache.set(cacheKey, verified)
      return verified
    } catch {
      return null
    }
  },

  async remoteMeta(): Promise<SyncRemoteMeta> {
    const { config, auth } = await requireCredentials()
    const fileUrl = joinUrl(config.url, config.remotePath)
    // HEAD 只拿响应头，不传输 1.9MB 同步正文；只有云端文件真正变化时才触发 pull。
    const head = await davRequest(fileUrl, {
      method: 'HEAD',
      headers: { Authorization: auth, 'Cache-Control': 'no-cache' }
    })
    if (head.status === 404 || head.status === 409) return { exists: false }
    if (head.status === 401 || head.status === 403) throw new Error('云服务访问凭据失效，请重新登录')
    if (head.status === 200 || head.status === 204) {
      const etag = head.etag || ''
      const lastModified = head.lastModified || ''
      const size = head.contentLength
      if (etag || lastModified || size) {
        return {
          exists: true,
          etag: etag || undefined,
          lastModified: lastModified || undefined,
          size,
          version: etag ? `${etag}|${size ?? ''}` : `${lastModified}|${size ?? ''}`
        }
      }
    }
    // 少数 WebDAV 服务对 HEAD 不返回元信息：退回 PROPFIND(Depth:0)（响应仅约 1KB）。
    const prop = await davRequest(fileUrl, {
      method: 'PROPFIND',
      headers: {
        Authorization: auth,
        Depth: '0',
        'Content-Type': 'application/xml; charset=utf-8'
      },
      data: '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:getetag/><d:getlastmodified/><d:getcontentlength/></d:prop></d:propfind>'
    })
    if (prop.status === 404 || prop.status === 409) return { exists: false }
    if (prop.status === 401 || prop.status === 403) throw new Error('云服务访问凭据失效，请重新登录')
    if (prop.status !== 207 && prop.status !== 200) throw new Error(`读取云端文件信息失败（HTTP ${prop.status}）`)
    const etag = (prop.text.match(/<[^>]*getetag[^>]*>\s*([^<]+?)\s*</i)?.[1] || '').replace(/&quot;/g, '"').trim()
    const lastModified = (prop.text.match(/<[^>]*getlastmodified[^>]*>\s*([^<]+?)\s*</i)?.[1] || '').trim()
    const sizeRaw = prop.text.match(/<[^>]*getcontentlength[^>]*>\s*(\d+)\s*</i)?.[1]
    const size = sizeRaw ? Number(sizeRaw) : undefined
    return {
      exists: true,
      etag: etag || undefined,
      lastModified: lastModified || undefined,
      size,
      version: etag ? `${etag}|${size ?? ''}` : `${lastModified}|${size ?? ''}`
    }
  },

  async push(payload: SyncPayload, options: SyncPushOptions = {}): Promise<SyncPushResult> {
    const { config, auth, passphrase, accountId } = await requireCredentials()
    const ownedPayload: SyncPayload = accountId ? { ...payload, accountId } : payload
    const externalized = await externalizeCoverOverrides(ownedPayload, (content, ref) =>
      this.uploadCoverBlob(config, auth, config.remotePath, content, ref)
    )
    const body = await encryptPayload(externalized.payload, passphrase)
    await ensureParent(config.url, config.remotePath, auth)
    const fileUrl = joinUrl(config.url, config.remotePath)
    const headers: Record<string, string> = {
      Authorization: auth,
      'Content-Type': 'application/json; charset=utf-8'
    }
    if (options?.ifMatch) headers['If-Match'] = options.ifMatch
    else if (options?.ifNoneMatch) headers['If-None-Match'] = '*'
    const res = await davRequest(fileUrl, {
      method: 'PUT',
      headers,
      data: body
    })
    if (res.status === 412 || res.status === 428) throw new Error('SYNC_CONFLICT')
    if (res.status === 401 || res.status === 403) throw new Error('云服务访问凭据失效，请重新登录')
    if (![200, 201, 204].includes(res.status)) {
      throw new Error(`上传云端数据失败（HTTP ${res.status}）${res.text ? `：${res.text.slice(0, 120)}` : ''}`)
    }
    return { ok: true, updatedAt: payload.updatedAt, bytes: body.length }
  },

  async setLastSync(ts: number): Promise<boolean> {
    const config = await loadConfig()
    config.lastSyncAt = ts
    await saveConfigStore(config)
    return true
  },

  async logout(): Promise<SyncStatus> {
    const config = await loadConfig()
    config.username = ''
    config.lastSyncAt = undefined
    // 保留绑定的 accountId 作为切换账号标记：下次登录不同账号时启用本机数据隔离
    await saveConfigStore(config)
    await Preferences.remove({ key: SECRETS_KEY })
    secretsCache = {}
    decryptKeyCache.clear()
    encryptKeyCache = null
    ensuredParents.clear()
    uploadedCoverBlobs.clear()
    coverBlobCache.clear()
    return this.status()
  },

  async checkUpdate(currentVersionCode: number): Promise<MobileUpdateInfo | null> {
    const manifestUrl = joinUrl(CLOUD_SERVICE.url, `${CLOUD_SERVICE.rootDir}/updates/android-latest.json`)
    const res = await davRequest(manifestUrl, {
      method: 'GET',
      headers: { Authorization: authHeader(CLOUD_SERVICE.username, CLOUD_SERVICE.password) }
    })
    if (res.status === 404) return null
    if (res.status === 401 || res.status === 403) throw new Error('更新服务暂时不可用，请稍后再试')
    if (res.status !== 200) throw new Error(`检查更新失败（HTTP ${res.status}）`)
    let data: any
    try {
      data = JSON.parse(res.text)
    } catch {
      throw new Error('更新清单格式不正确')
    }
    const versionCode = Number(data?.versionCode || 0)
    if (!versionCode || versionCode <= currentVersionCode) return null
    return {
      versionCode,
      versionName: String(data?.versionName || ''),
      size: Number(data?.size || 0),
      sha256: typeof data?.sha256 === 'string' ? data.sha256.trim().toLowerCase() : undefined,
      notes: String(data?.notes || ''),
      apkPath: String(data?.apk || `${CLOUD_SERVICE.rootDir}/updates/qiyin-android-latest.apk`)
    }
  },

  async downloadUpdate(info: MobileUpdateInfo): Promise<{ path: string; size: number }> {
    const url = joinUrl(CLOUD_SERVICE.url, info.apkPath)
    return PulqueNative.downloadUpdateApk({
      url,
      headers: { Authorization: authHeader(CLOUD_SERVICE.username, CLOUD_SERVICE.password) },
      fileName: `pulque-${info.versionName || info.versionCode}.apk`,
      expectedSha256: info.sha256,
      expectedSize: info.size && info.size > 0 ? info.size : undefined
    })
  },

  async installUpdate(path: string): Promise<void> {
    await PulqueNative.installApk({ path })
  },

}
