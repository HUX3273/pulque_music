import crypto from 'node:crypto'
import os from 'node:os'
import { safeStorage } from 'electron'
import type {
  SyncConfig,
  SyncConfigInput,
  SyncPayload,
  SyncPullResult,
  SyncPushResult,
  SyncStatus,
  SyncTestResult
} from '@shared/types'
import type { JsonStore } from './store'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const ENVELOPE_FORMAT = 'qiyin-sync-v1'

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

function authHeader(username: string, password: string): string {
  return `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`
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
      provider: saved.provider || 'jianguoyun',
      url: saved.url || 'https://dav.jianguoyun.com/dav/',
      username: saved.username || '',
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
    return {
      configured: Boolean(config.url && config.username && hasPassword && hasPassphrase),
      hasPassword,
      hasPassphrase,
      config
    }
  }

  getUpdateAuth(): { url: string; username: string; password: string; remoteDir: string } | null {
    const config = this.getConfig()
    const secrets = this.getSecrets()
    if (!config.url || !config.username || !secrets.password) return null
    const remoteDir = config.remotePath.replace(/^\/+|\/+$/g, '').split('/').slice(0, -1).join('/') || 'Qiyin'
    return {
      url: config.url.replace(/\/+$/, ''),
      username: config.username,
      password: secrets.password,
      remoteDir
    }
  }

  saveConfig(input: SyncConfigInput): SyncStatus {
    const current = this.getConfig()
    const next: SyncConfig = {
      ...current,
      provider: input.provider || current.provider,
      url: (input.url || '').trim(),
      username: (input.username || '').trim(),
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

  private requireCredentials(): { config: SyncConfig; auth: string; passphrase: string } {
    const config = this.getConfig()
    const secrets = this.getSecrets()
    if (!config.url || !/^https?:\/\//i.test(config.url)) throw new Error('请先配置 WebDAV 地址')
    if (!config.username) throw new Error('请先配置 WebDAV 账号')
    if (!secrets.password) throw new Error('请先配置 WebDAV 应用密码')
    if (!secrets.passphrase) throw new Error('请先设置同步密码（用于端到端加密）')
    return { config, auth: authHeader(config.username, secrets.password), passphrase: secrets.passphrase }
  }

  async pull(): Promise<SyncPullResult> {
    const { config, auth, passphrase } = this.requireCredentials()
    const fileUrl = joinUrl(config.url, config.remotePath)
    const res = await this.request(fileUrl, {
      method: 'GET',
      headers: { Authorization: auth, 'Cache-Control': 'no-cache' }
    })
    if (res.status === 404 || res.status === 409) return { exists: false }
    if (res.status === 401 || res.status === 403) throw new Error('WebDAV 账号或应用密码错误，或没有读取权限')
    if (res.status === 429 || res.status === 503) {
      throw new Error(`云端服务暂时不可用或请求过于频繁（HTTP ${res.status}），已自动重试，请稍后再试`)
    }
    if (!res.ok) throw new Error(`读取云端数据失败（HTTP ${res.status}）`)
    const text = await res.text()
    if (!text.trim()) return { exists: false }
    const payload = decryptPayload(text, passphrase)
    return { exists: true, payload, updatedAt: payload.updatedAt }
  }

  async push(payload: SyncPayload): Promise<SyncPushResult> {
    const { config, auth, passphrase } = this.requireCredentials()
    const body = encryptPayload(payload, passphrase)
    const fileUrl = joinUrl(config.url, config.remotePath)
    const put = () =>
      this.request(fileUrl, {
        method: 'PUT',
        headers: {
          Authorization: auth,
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': String(Buffer.byteLength(body, 'utf8'))
        },
        body
      })
    let res = await put()
    if (res.status === 409 || res.status === 404) {
      await this.ensureParent(config.url, config.remotePath, auth)
      res = await put()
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
    this.store.set('syncConfig', config)
    this.store.delete('syncSecrets')
    return this.getStatus()
  }
}
