import crypto from 'node:crypto'
import os from 'node:os'
import { safeStorage } from 'electron'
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
import type { JsonStore } from './store'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const ENVELOPE_FORMAT = 'qiyin-sync-v1'
const DUMMY_AUTH_SALT = '9a7c3f1e5b2d4860a1c3e5f708192b4d'
const LOGIN_MAX_FAILURES = 5

interface LoginGuard {
  phone: string
  failures: number
  lockedUntil: number
}

function pbkdf2Hex(password: string, saltHex: string, iterations = CLOUD_PBKDF2_ITERATIONS): string {
  return crypto.pbkdf2Sync(password, Buffer.from(saltHex, 'hex'), iterations, 32, 'sha256').toString('hex')
}

interface SecretStore {
  passwordEnc?: string
  passphraseEnc?: string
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
  return `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`
}

export function encryptSyncEnvelope(value: unknown, passphrase: string): string {
  const salt = crypto.randomBytes(16)
  const iv = crypto.randomBytes(12)
  const key = crypto.pbkdf2Sync(passphrase, salt, 210_000, 32, 'sha256')
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const plain = Buffer.from(JSON.stringify(value), 'utf8')
  const data = Buffer.concat([cipher.update(plain), cipher.final()])
  const tag = cipher.getAuthTag()
  const envelope: SyncEnvelope = {
    format: ENVELOPE_FORMAT,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: data.toString('base64')
  }
  return JSON.stringify(envelope)
}

export function decryptSyncEnvelope<T = unknown>(text: string, passphrase: string): T {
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
    const salt = Buffer.from(envelope.salt, 'base64')
    const iv = Buffer.from(envelope.iv, 'base64')
    const tag = Buffer.from(envelope.tag, 'base64')
    const data = Buffer.from(envelope.data, 'base64')
    const key = crypto.pbkdf2Sync(passphrase, salt, 210_000, 32, 'sha256')
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    const plain = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
    return JSON.parse(plain) as T
  } catch {
    throw new Error('同步密码不正确，或云端数据已损坏')
  }
}

function encryptPayload(payload: SyncPayload, passphrase: string): string {
  const salt = crypto.randomBytes(16)
  const iv = crypto.randomBytes(12)
  const key = crypto.pbkdf2Sync(passphrase, salt, 210_000, 32, 'sha256')
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const plain = Buffer.from(JSON.stringify(payload), 'utf8')
  const data = Buffer.concat([cipher.update(plain), cipher.final()])
  const tag = cipher.getAuthTag()
  const envelope: SyncEnvelope = {
    format: ENVELOPE_FORMAT,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: data.toString('base64')
  }
  return JSON.stringify(envelope)
}

function decryptPayload(text: string, passphrase: string): SyncPayload {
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
    const salt = Buffer.from(envelope.salt, 'base64')
    const iv = Buffer.from(envelope.iv, 'base64')
    const tag = Buffer.from(envelope.tag, 'base64')
    const data = Buffer.from(envelope.data, 'base64')
    const key = crypto.pbkdf2Sync(passphrase, salt, 210_000, 32, 'sha256')
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    const plain = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
    const payload = JSON.parse(plain) as SyncPayload
    if (!payload || typeof payload !== 'object' || !payload.data) {
      throw new Error('invalid payload')
    }
    return payload
  } catch {
    throw new Error('同步密码不正确，或云端数据已损坏')
  }
}

export class SyncService {
  constructor(private store: JsonStore) {}

  private getConfig(): SyncConfig {
    const saved = this.store.get<Partial<SyncConfig>>('syncConfig', {})
    const config: SyncConfig = {
      provider: saved.provider || 'qiyin',
      url: saved.url || CLOUD_SERVICE.url,
      username: saved.username || '',
      accountId: saved.accountId || undefined,
      remotePath: normalizeRemotePath(saved.remotePath || 'Qiyin/qiyin-sync.json'),
      autoSync: saved.autoSync !== false,
      lastSyncAt: saved.lastSyncAt,
      deviceId: saved.deviceId || `dev_${crypto.randomBytes(6).toString('hex')}`,
      deviceName: saved.deviceName || os.hostname()
    }
    if (!saved.deviceId) this.store.set('syncConfig', config)
    return config
  }

  private getSecrets(): { password?: string; passphrase?: string } {
    const saved = this.store.get<SecretStore>('syncSecrets', {})
    const out: { password?: string; passphrase?: string } = {}
    try {
      if (saved.passwordEnc && safeStorage.isEncryptionAvailable()) {
        out.password = safeStorage.decryptString(Buffer.from(saved.passwordEnc, 'base64'))
      }
      if (saved.passphraseEnc && safeStorage.isEncryptionAvailable()) {
        out.passphrase = safeStorage.decryptString(Buffer.from(saved.passphraseEnc, 'base64'))
      }
    } catch {
      // ignore decryption failures
    }
    return out
  }

  private saveSecrets(secrets: { password?: string; passphrase?: string }): void {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('当前系统安全存储不可用，无法安全保存 WebDAV 密码与同步密码')
    }
    const stored: SecretStore = {}
    if (secrets.password) stored.passwordEnc = safeStorage.encryptString(secrets.password).toString('base64')
    if (secrets.passphrase) stored.passphraseEnc = safeStorage.encryptString(secrets.passphrase).toString('base64')
    this.store.set('syncSecrets', stored)
  }

  getStatus(): SyncStatus {
    const config = this.getConfig()
    const secrets = this.getSecrets()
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
  }

  private getLoginGuard(): LoginGuard {
    const saved = this.store.get<Partial<LoginGuard>>('syncLoginGuard', {})
    return {
      phone: String(saved.phone || ''),
      failures: Number(saved.failures) || 0,
      lockedUntil: Number(saved.lockedUntil) || 0
    }
  }

  private recordLoginFailure(phone: string): LoginGuard {
    const current = this.getLoginGuard()
    const failures = current.phone === phone ? current.failures + 1 : 1
    let lockedUntil = 0
    if (failures >= LOGIN_MAX_FAILURES) {
      const duration = failures >= LOGIN_MAX_FAILURES + 3 ? 300_000 : 60_000
      lockedUntil = Date.now() + duration
    }
    const next: LoginGuard = { phone, failures, lockedUntil }
    this.store.set('syncLoginGuard', next)
    return next
  }

  /**
   * 傻瓜式登录：仅校验手机号 + 密码（账号由开发者手动注入，无注册入口）。
   * 校验通过后使用账号独立 encSalt 派生端到端加密口令，并绑定到该账号独立云端目录。
   */
  login(input: SyncLoginInput): SyncLoginResult {
    const phone = normalizeCloudPhone(input?.phone || '')
    const password = String(input?.password ?? '')
    if (!/^1\d{10}$/.test(phone)) throw new Error('请输入正确的账号')
    if (!password) throw new Error('请输入登录密码')

    const now = Date.now()
    const guard = this.getLoginGuard()
    if (guard.phone === phone && guard.lockedUntil > now) {
      const secs = Math.ceil((guard.lockedUntil - now) / 1000)
      throw new Error(`登录尝试过于频繁，请 ${secs} 秒后再试`)
    }

    const account = findCloudAccountByPhone(phone)
    // 无论账号是否存在都执行一次 PBKDF2，避免通过响应时间探测手机号是否已开通
    const attemptHash = pbkdf2Hex(password, account?.authSalt || DUMMY_AUTH_SALT)
    const verified = Boolean(account) && timingSafeEqualHex(attemptHash, account!.authHash)
    if (!verified || !account) {
      this.recordLoginFailure(phone)
      throw new Error('账号或密码错误；云账号需由开发者手动开通，不提供注册')
    }

    this.store.delete('syncLoginGuard')
    const passphrase = pbkdf2Hex(password, account.encSalt)
    const current = this.getConfig()
    const previousAccountId = current.accountId || ''
    const switched = Boolean(previousAccountId && previousAccountId !== account.accountId)
    const sameAccount = previousAccountId === account.accountId
    const next: SyncConfig = {
      ...current,
      provider: 'qiyin',
      url: CLOUD_SERVICE.url,
      username: account.phone,
      accountId: account.accountId,
      remotePath: cloudAccountRemotePath(account),
      autoSync: sameAccount ? current.autoSync : true,
      lastSyncAt: sameAccount ? current.lastSyncAt : undefined,
      deviceId: current.deviceId
    }
    // 先安全保存新凭据（系统安全存储不可用时会抛错，避免污染配置）
    this.saveSecrets({ password: CLOUD_SERVICE.password, passphrase })
    this.store.set('syncConfig', next)
    return { status: this.getStatus(), switched }
  }

  getUpdateAuth(): { url: string; username: string; password: string; remoteDir: string } | null {
    // 应用更新走自建 WebDAV 的公开更新目录，不依赖用户是否登录，也不暴露用户私有目录
    return {
      url: CLOUD_SERVICE.url.replace(/\/+$/, ''),
      username: CLOUD_SERVICE.username,
      password: CLOUD_SERVICE.password,
      remoteDir: CLOUD_SERVICE.rootDir
    }
  }

  saveConfig(input: SyncConfigInput): SyncStatus {
    const current = this.getConfig()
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
    this.store.set('syncConfig', next)
    const secrets = this.getSecrets()
    let changed = false
    if (input.password !== undefined && input.password !== '') {
      secrets.password = input.password
      changed = true
    }
    if (input.passphrase !== undefined && input.passphrase !== '') {
      secrets.passphrase = input.passphrase
      changed = true
    }
    if (changed) this.saveSecrets(secrets)
    return this.getStatus()
  }

  private async requestOnce(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(url, {
        ...init,
        redirect: 'follow',
        signal: AbortSignal.timeout(20_000),
        headers: {
          'User-Agent': UA,
          ...(init.headers || {})
        }
      })
    } catch (err: any) {
      throw new Error(err?.name === 'TimeoutError' ? '连接 WebDAV 超时，请检查网络或地址' : `网络请求失败：${err?.message || err}`)
    }
  }

  private async request(url: string, init: RequestInit, retries = 3): Promise<Response> {
    let attempt = 0
    let lastError: any = null
    while (attempt <= retries) {
      try {
        const res = await this.requestOnce(url, init)
        if (attempt < retries && [429, 500, 502, 503, 504].includes(res.status)) {
          const retryAfter = Number(res.headers.get('retry-after'))
          const delay =
            Number.isFinite(retryAfter) && retryAfter > 0
              ? Math.min(retryAfter * 1000, 15_000)
              : Math.min(8_000, 600 * Math.pow(2, attempt)) + Math.random() * 400
          await new Promise((resolve) => setTimeout(resolve, delay))
          attempt++
          continue
        }
        return res
      } catch (err) {
        lastError = err
        if (attempt >= retries) break
        const delay = Math.min(8_000, 600 * Math.pow(2, attempt)) + Math.random() * 400
        await new Promise((resolve) => setTimeout(resolve, delay))
        attempt++
      }
    }
    throw lastError || new Error('网络请求失败')
  }

  private async ensureParent(url: string, remotePath: string, auth: string): Promise<void> {
    const segments = remotePath.split('/').filter(Boolean)
    for (let i = 1; i < segments.length; i++) {
      const parent = joinUrl(url, `${segments.slice(0, i).join('/')}/`)
      const res = await this.request(parent, {
        method: 'MKCOL',
        headers: { Authorization: auth }
      })
      if (res.status === 401 || res.status === 403) {
        throw new Error('WebDAV 账号或应用密码错误，或没有写入权限')
      }
      // 201 created, 405 already exists, 301/302 redirect, 409 parent missing (will be created in order)
      if (![200, 201, 204, 301, 302, 405, 409].includes(res.status)) {
        throw new Error(`创建云端目录失败（HTTP ${res.status}）`)
      }
    }
  }

  async test(input?: Partial<SyncConfigInput>): Promise<SyncTestResult> {
    const started = Date.now()
    try {
      const config = this.getConfig()
      const secrets = this.getSecrets()
      const url = (input?.url || config.url || '').trim()
      const username = (input?.username || config.username || '').trim()
      const password = input?.password || secrets.password || ''
      if (!url) return { ok: false, message: '请填写 WebDAV 地址', latencyMs: Date.now() - started }
      if (!/^https?:\/\//i.test(url)) return { ok: false, message: 'WebDAV 地址需要以 http:// 或 https:// 开头', latencyMs: Date.now() - started }
      if (!username) return { ok: false, message: '请填写 WebDAV 账号', latencyMs: Date.now() - started }
      if (!password) return { ok: false, message: '请填写 WebDAV 应用密码', latencyMs: Date.now() - started }
      const res = await this.request(url, {
        method: 'PROPFIND',
        headers: {
          Authorization: authHeader(username, password),
          Depth: '0',
          'Content-Type': 'application/xml; charset=utf-8'
        },
        body: '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>'
      })
      const latencyMs = Date.now() - started
      if (res.status === 207 || res.status === 200) {
        const hasPassphrase = Boolean(secrets.passphrase)
        return {
          ok: true,
          message: hasPassphrase ? 'WebDAV 连接成功，凭据已保存' : 'WebDAV 连接成功；请设置同步密码以启用端到端加密',
          latencyMs
        }
      }
      if (res.status === 401 || res.status === 403) {
        return { ok: false, message: '账号或应用密码错误，或没有访问权限', latencyMs }
      }
      if (res.status === 404) {
        return { ok: false, message: 'WebDAV 地址不存在（HTTP 404），请检查地址', latencyMs }
      }
      return { ok: false, message: `WebDAV 返回异常状态（HTTP ${res.status}）`, latencyMs }
    } catch (err: any) {
      return { ok: false, message: String(err?.message || err), latencyMs: Date.now() - started }
    }
  }

  private requireCredentials(): { config: SyncConfig; auth: string; passphrase: string; accountId?: string } {
    const config = this.getConfig()
    const secrets = this.getSecrets()
    if (!config.url || !/^https?:\/\//i.test(config.url)) throw new Error('请先配置 WebDAV 地址')
    if (!config.username) throw new Error('请先登录云账号')
    if (!secrets.password) throw new Error('请先登录云账号')
    if (!secrets.passphrase) throw new Error('请先登录云账号')
    if (config.provider === 'qiyin' || config.accountId) {
      const account = config.accountId ? findCloudAccountById(config.accountId) : null
      if (!account || account.phone !== normalizeCloudPhone(config.username)) {
        throw new Error('云账号状态异常，请退出后重新登录')
      }
      // 固定使用账号绑定的独立目录与内置传输凭据，避免配置被篡改导致跨账号读写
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

  cloudSession(): {
    config: SyncConfig
    auth: string
    passphrase: string
    accountId: string
    account: NonNullable<ReturnType<typeof findCloudAccountById>>
    isAdmin: boolean
    deviceId: string
  } {
    const creds = this.requireCredentials()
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

  async remoteMeta(): Promise<SyncRemoteMeta> {
    const { config, auth } = this.requireCredentials()
    const fileUrl = joinUrl(config.url, config.remotePath)
    const res = await this.request(fileUrl, {
      method: 'HEAD',
      headers: { Authorization: auth, 'Cache-Control': 'no-cache' }
    })
    if (res.status === 404 || res.status === 409) return { exists: false }
    if (res.status === 401 || res.status === 403) throw new Error('云服务访问凭据失效，请重新登录')
    if (!res.ok) throw new Error(`读取云端文件信息失败（HTTP ${res.status}）`)
    const etag = res.headers.get('etag') || ''
    const lastModified = res.headers.get('last-modified') || ''
    const size = Number(res.headers.get('content-length') || 0) || undefined
    return {
      exists: true,
      etag: etag || undefined,
      lastModified: lastModified || undefined,
      size,
      version: etag ? `${etag}|${size ?? ''}` : `${lastModified}|${size ?? ''}`
    }
  }

  async pull(): Promise<SyncPullResult> {
    const { config, auth, passphrase, accountId } = this.requireCredentials()
    const fileUrl = joinUrl(config.url, config.remotePath)
    const res = await this.request(fileUrl, {
      method: 'GET',
      headers: { Authorization: auth, 'Cache-Control': 'no-cache' }
    })
    if (res.status === 404 || res.status === 409) return { exists: false }
    if (res.status === 401 || res.status === 403) throw new Error('云服务访问凭据失效，请重新登录')
    if (res.status === 429 || res.status === 503) {
      throw new Error(`云端服务暂时不可用或请求过于频繁（HTTP ${res.status}），已自动重试，请稍后再试`)
    }
    if (!res.ok) throw new Error(`读取云端数据失败（HTTP ${res.status}）`)
    const text = await res.text()
    if (!text.trim()) return { exists: false }
    const decrypted = decryptPayload(text, passphrase)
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
  }

  private async uploadCoverBlob(
    config: SyncConfig,
    auth: string,
    remotePath: string,
    content: CoverBlobFileContent,
    ref: SyncCoverBlobRef
  ): Promise<void> {
    const blobPath = coverBlobRemotePath(remotePath, ref.hash)
    const blobUrl = joinUrl(config.url, blobPath)
    const head = await this.request(blobUrl, {
      method: 'HEAD',
      headers: { Authorization: auth, 'Cache-Control': 'no-cache' }
    })
    if (head.status === 200 || head.status === 204) return
    await this.ensureParent(config.url, blobPath, auth)
    const res = await this.request(blobUrl, {
      method: 'PUT',
      headers: { Authorization: auth, 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(content)
    })
    if (![200, 201, 204].includes(res.status)) {
      throw new Error(`上传封面资源失败（HTTP ${res.status}）`)
    }
  }

  private async downloadCoverBlob(
    config: SyncConfig,
    auth: string,
    remotePath: string,
    ref: SyncCoverBlobRef
  ): Promise<CoverBlobFileContent | null> {
    try {
      const url = joinUrl(config.url, coverBlobRemotePath(remotePath, ref.hash))
      const res = await this.request(url, {
        method: 'GET',
        headers: { Authorization: auth, 'Cache-Control': 'no-cache' }
      })
      if (!res.ok) return null
      const text = await res.text()
      return parseCoverBlobFile(text, ref.hash)
    } catch {
      return null
    }
  }

  async push(payload: SyncPayload, options: SyncPushOptions = {}): Promise<SyncPushResult> {
    const { config, auth, passphrase, accountId } = this.requireCredentials()
    const ownedPayload: SyncPayload = accountId ? { ...payload, accountId } : payload
    // 1.9.0+ 将 data URL 手动封面外置为独立资源，云端主同步载荷保持紧凑
    const externalized = await externalizeCoverOverrides(ownedPayload, (content, ref) =>
      this.uploadCoverBlob(config, auth, config.remotePath, content, ref)
    )
    const body = encryptPayload(externalized.payload, passphrase)
    const fileUrl = joinUrl(config.url, config.remotePath)
    const conditionalHeaders: Record<string, string> = {}
    if (options?.ifMatch) conditionalHeaders['If-Match'] = options.ifMatch
    else if (options?.ifNoneMatch) conditionalHeaders['If-None-Match'] = '*'
    const put = () =>
      this.request(fileUrl, {
        method: 'PUT',
        headers: {
          Authorization: auth,
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': String(Buffer.byteLength(body, 'utf8')),
          ...conditionalHeaders
        },
        body
      })
    let res = await put()
    if (res.status === 409 || res.status === 404) {
      await this.ensureParent(config.url, config.remotePath, auth)
      res = await put()
    }
    if (res.status === 412) throw new Error('SYNC_CONFLICT')
    if (res.status === 428) {
      // 部分 WebDAV 服务不支持条件头时要求先刷新 ETag；明确提示调用方重试
      throw new Error('SYNC_CONFLICT')
    }
    if (res.status === 401 || res.status === 403) throw new Error('WebDAV 账号或应用密码错误，或没有写入权限')
    if (res.status === 429 || res.status === 503) {
      throw new Error(`云端服务暂时不可用或请求过于频繁（HTTP ${res.status}），已自动重试，请稍后再试`)
    }
    if (![200, 201, 204].includes(res.status)) {
      const text = await res.text().catch(() => '')
      throw new Error(`上传云端数据失败（HTTP ${res.status}）${text ? `：${text.slice(0, 120)}` : ''}`)
    }
    return { ok: true, updatedAt: payload.updatedAt, bytes: Buffer.byteLength(body, 'utf8') }
  }

  setLastSync(ts: number): void {
    const config = this.getConfig()
    config.lastSyncAt = ts
    this.store.set('syncConfig', config)
  }

  logout(): SyncStatus {
    const config = this.getConfig()
    config.username = ''
    config.lastSyncAt = undefined
    // 保留绑定的 accountId 作为切换账号标记：下次登录不同账号时启用本机数据隔离
    this.store.set('syncConfig', config)
    this.store.delete('syncSecrets')
    return this.getStatus()
  }
}
