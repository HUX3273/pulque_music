import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import https from 'node:https'
import { once } from 'node:events'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { app } from 'electron'
import type {
  CloudMusicAudioResult,
  CloudMusicCoverResult,
  CloudMusicEntry,
  CloudMusicManifest,
  CloudMusicManifestView,
  CloudMusicUploadRequest,
  CloudMusicUploadResult,
  SyncCoverBlobRef
} from '@shared/types'
import {
  CLOUD_MUSIC_CAPACITY_BYTES,
  CLOUD_MUSIC_MAX_ENTRIES,
  cloudMusicCoverPath,
  cloudMusicEntryId,
  cloudMusicManifestRelativePath,
  cloudMusicObjectPath,
  collectCloudAliases,
  emptyCloudMusicManifest,
  mergeCloudMusicEntry,
  totalCloudMusicBytes,
  validateCloudMusicManifest
} from '@shared/cloudMusic'
import { cloudAccountDir } from '@shared/cloudAccounts'
import {
  cachedCoverDataUrlHash,
  parseCoverBlobFile,
  parseCoverDataUrl,
  type CoverBlobFileContent
} from '@shared/syncProtocol'
import type { JsonStore } from './store'
import {
  authHeader,
  decryptSyncEnvelope,
  encryptSyncEnvelope,
  joinCloudUrl,
  type SyncService
} from './sync'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const CACHE_MAX_BYTES = 1536 * 1024 * 1024

interface DesktopCloudSession {
  baseUrl: string
  auth: string
  passphrase: string
  accountId: string
  accountDir: string
  isAdmin: boolean
  deviceId: string
}

interface CachedManifest {
  accountId: string
  validator: string
  manifest: CloudMusicManifest
}

function sanitizeCacheKey(accountId: string): string {
  return `cloudMusicCache_${accountId.replace(/[^a-zA-Z0-9_]/g, '_')}`
}

function validatorFrom(res: Response): string {
  const etag = (res.headers.get('etag') || '').trim()
  if (etag) return `etag:${etag}`
  return `meta:${(res.headers.get('last-modified') || '').trim()}|${Number(res.headers.get('content-length') || 0)}`
}

function extOfAudio(item: Pick<CloudMusicEntry, 'format' | 'fileName'> | { format?: string; fileName?: string; filePath?: string }): string {
  const raw = String((item as any).format || '').toLowerCase().replace(/^\./, '')
  const fromFile = /\.([a-z0-9]{2,5})$/i.exec(String((item as any).fileName || (item as any).filePath || ''))?.[1]?.toLowerCase() || ''
  const ext = raw || fromFile || 'mp3'
  return /^(mp3|flac|m4a|aac|ogg|opus|wav|ape|aiff|wma)$/.test(ext) ? ext : 'mp3'
}

function mimeForExt(ext: string): string {
  switch (ext) {
    case 'mp3':
      return 'audio/mpeg'
    case 'flac':
      return 'audio/flac'
    case 'm4a':
      return 'audio/mp4'
    case 'aac':
      return 'audio/aac'
    case 'ogg':
    case 'opus':
      return 'audio/ogg'
    case 'wav':
      return 'audio/wav'
    default:
      return 'application/octet-stream'
  }
}

async function hashFileStreaming(filePath: string): Promise<{ sha256: string; size: number }> {
  const hash = crypto.createHash('sha256')
  let size = 0
  const stream = fs.createReadStream(filePath)
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    hash.update(buf)
    size += buf.length
  }
  return { sha256: hash.digest('hex'), size }
}

async function streamPutEncrypted(
  urlStr: string,
  headers: Record<string, string>,
  sourcePath: string,
  cipher: crypto.CipherGCM,
  contentLength: number,
  options?: { signal?: AbortSignal; onProgress?: (uploadedBytes: number, totalBytes: number) => void }
): Promise<{ status: number; etag: string; body: string }> {
  const target = new URL(urlStr)
  const mod = target.protocol === 'https:' ? https : http
  const plainTotal = Math.max(0, contentLength - 16)
  return await new Promise((resolve, reject) => {
    const req = mod.request(
      target,
      {
        method: 'PUT',
        headers: {
          ...headers,
          'Content-Length': String(contentLength)
        },
        ...(options?.signal ? { signal: options.signal } : {})
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            etag: String(res.headers.etag || ''),
            body: Buffer.concat(chunks).toString('utf8').slice(0, 200)
          })
        })
      }
    )
    req.on('error', reject)
    req.setTimeout(300_000, () => {
      req.destroy(new Error('云端音频上传超时'))
    })
    ;(async () => {
      try {
        const stream = fs.createReadStream(sourcePath, { highWaterMark: 64 * 1024 })
        let total = 0
        for await (const chunk of stream) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
          total += buf.length
          const out = cipher.update(buf)
          if (out && out.length) {
            if (!req.write(out)) await once(req, 'drain')
          }
          options?.onProgress?.(total, plainTotal)
        }
        const tail = cipher.final()
        if (tail && tail.length) req.write(tail)
        if (total + 16 !== contentLength) {
          req.destroy(new Error('本地音频在上传过程中发生变化'))
          return
        }
        req.end()
      } catch (err) {
        req.destroy(err as Error)
      }
    })()
  })
}

function wrapKey(master: Buffer, rawKey: Buffer): { keyWrapped: string; keyIv: string } {
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', master, iv)
  const enc = Buffer.concat([cipher.update(rawKey), cipher.final()])
  const tag = cipher.getAuthTag()
  return {
    keyWrapped: Buffer.concat([enc, tag]).toString('base64'),
    keyIv: iv.toString('base64')
  }
}

function unwrapKey(master: Buffer, keyWrappedB64: string, keyIvB64: string): Buffer {
  try {
    const combined = Buffer.from(keyWrappedB64, 'base64')
    const iv = Buffer.from(keyIvB64, 'base64')
    const data = combined.subarray(0, combined.length - 16)
    const tag = combined.subarray(combined.length - 16)
    const decipher = crypto.createDecipheriv('aes-256-gcm', master, iv)
    decipher.setAuthTag(tag)
    const raw = Buffer.concat([decipher.update(data), decipher.final()])
    if (raw.length !== 32) throw new Error('key length')
    return raw
  } catch {
    throw new Error('云端音频密钥校验失败（账号同步口令不匹配或清单损坏）')
  }
}

function safeUnlink(file: string): void {
  try {
    if (fs.existsSync(file)) fs.unlinkSync(file)
  } catch {
    // ignore
  }
}

export class CloudMusicService {
  private memoryCache: CachedManifest | null = null
  private coverCache = new Map<string, string>()
  private audioInFlight = new Map<string, Promise<CloudMusicAudioResult>>()
  private activeUploads = new Map<string, { controller: AbortController; cancelled: boolean }>()

  constructor(private store: JsonStore, private sync: SyncService) {}

  private session(): DesktopCloudSession {
    const s = this.sync.cloudSession()
    return {
      baseUrl: s.config.url,
      auth: s.auth,
      passphrase: s.passphrase,
      accountId: s.accountId,
      accountDir: cloudAccountDir(s.account),
      isAdmin: s.isAdmin,
      deviceId: s.deviceId
    }
  }

  private accountUrl(session: DesktopCloudSession, relativePath: string): string {
    return joinCloudUrl(session.baseUrl, `${session.accountDir}/${relativePath}`)
  }

  private manifestUrl(session: DesktopCloudSession): string {
    return this.accountUrl(session, cloudMusicManifestRelativePath())
  }

  private loadCache(accountId: string): CachedManifest | null {
    if (this.memoryCache && this.memoryCache.accountId === accountId) return this.memoryCache
    const raw = this.store.get<CachedManifest | null>(sanitizeCacheKey(accountId), null)
    if (!raw) return null
    const validation = validateCloudMusicManifest(raw.manifest, accountId)
    if (!validation.ok || !validation.manifest) return null
    const record: CachedManifest = {
      accountId,
      validator: String(raw.validator || ''),
      manifest: validation.manifest
    }
    this.memoryCache = record
    return record
  }

  private persistCache(record: CachedManifest | null): void {
    this.memoryCache = record
    if (!record) return
    try {
      this.store.set(sanitizeCacheKey(record.accountId), record)
    } catch {
      // 缓存写失败不影响主流程
    }
  }

  resetMemoryCache(): void {
    this.memoryCache = null
    this.coverCache.clear()
    this.audioInFlight.clear()
  }

  private async cloudFetch(url: string, init: RequestInit, timeoutMs = 25_000): Promise<Response> {
    let lastErr: any = null
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(url, {
          ...init,
          redirect: 'follow',
          signal: AbortSignal.timeout(timeoutMs),
          headers: {
            'User-Agent': UA,
            ...(init.headers || {})
          }
        })
        if (attempt < 2 && [429, 500, 502, 503, 504].includes(res.status)) {
          await new Promise((r) => setTimeout(r, 500 * Math.pow(2, attempt) + Math.random() * 200))
          continue
        }
        return res
      } catch (err: any) {
        lastErr = err
        if (attempt < 2) await new Promise((r) => setTimeout(r, 500 * Math.pow(2, attempt) + Math.random() * 200))
      }
    }
    throw new Error(`网络请求失败：${lastErr?.message || lastErr}`)
  }

  private async ensureParent(session: DesktopCloudSession, relativeRootPath: string): Promise<void> {
    const segments = relativeRootPath.split('/').filter(Boolean)
    for (let i = 1; i < segments.length; i++) {
      const parent = joinCloudUrl(session.baseUrl, `${segments.slice(0, i).join('/')}/`)
      const res = await this.cloudFetch(parent, {
        method: 'MKCOL',
        headers: { Authorization: session.auth }
      }).catch(() => null)
      if (!res) continue
      if (res.status === 401 || res.status === 403) throw new Error('云端曲库写入凭据无效或无写入权限')
    }
  }

  private async fetchManifestRemote(session: DesktopCloudSession): Promise<{ manifest: CloudMusicManifest; validator: string }> {
    const res = await this.cloudFetch(this.manifestUrl(session), {
      method: 'GET',
      headers: { Authorization: session.auth, 'Cache-Control': 'no-cache' }
    })
    if (res.status === 404) {
      return { manifest: emptyCloudMusicManifest(session.accountId), validator: '' }
    }
    if (res.status === 401 || res.status === 403) throw new Error('云端曲库读取凭据失效，请重新登录云账号')
    if (res.status !== 200) throw new Error(`读取云端曲库清单失败（HTTP ${res.status}）`)
    const text = await res.text()
    let raw: unknown
    try {
      raw = decryptSyncEnvelope<unknown>(text, session.passphrase)
    } catch (err: any) {
      throw new Error(err?.message || '云端曲库清单解密失败')
    }
    const validation = validateCloudMusicManifest(raw, session.accountId)
    if (!validation.ok || !validation.manifest) {
      throw new Error(`云端曲库清单校验失败：${validation.errors[0] || '数据无效'}`)
    }
    const validator = validatorFrom(res)
    this.persistCache({ accountId: session.accountId, validator, manifest: validation.manifest })
    return { manifest: validation.manifest, validator }
  }

  private async loadManifest(
    session: DesktopCloudSession,
    options: { revalidate?: boolean; force?: boolean } = {}
  ): Promise<{ manifest: CloudMusicManifest; validator: string; source: 'cache' | 'remote' }> {
    const cached = this.loadCache(session.accountId)
    if (!cached || options.force) {
      const remote = await this.fetchManifestRemote(session)
      return { manifest: remote.manifest, validator: remote.validator, source: 'remote' }
    }
    if (options.revalidate) {
      try {
        const head = await this.cloudFetch(this.manifestUrl(session), {
          method: 'HEAD',
          headers: { Authorization: session.auth, 'Cache-Control': 'no-cache' }
        }, 15_000)
        if (head.status === 404) {
          if (cached.manifest.entries.length === 0) {
            return { manifest: cached.manifest, validator: cached.validator, source: 'cache' }
          }
          const empty = emptyCloudMusicManifest(session.accountId)
          this.persistCache({ accountId: session.accountId, validator: '', manifest: empty })
          return { manifest: empty, validator: '', source: 'remote' }
        }
        if (head.status === 200) {
          const headValidator = validatorFrom(head)
          if (cached.validator && headValidator === cached.validator) {
            return { manifest: cached.manifest, validator: cached.validator, source: 'cache' }
          }
          const remote = await this.fetchManifestRemote(session)
          return { manifest: remote.manifest, validator: remote.validator, source: 'remote' }
        }
      } catch {
        // 离线回退缓存
      }
    }
    return { manifest: cached.manifest, validator: cached.validator, source: 'cache' }
  }

  private view(
    session: DesktopCloudSession | null,
    manifest: CloudMusicManifest,
    source: CloudMusicManifestView['source'],
    error?: string
  ): CloudMusicManifestView {
    return {
      available: Boolean(session),
      revision: manifest.revision,
      updatedAt: manifest.updatedAt,
      entries: manifest.entries,
      isAdmin: Boolean(session?.isAdmin),
      source,
      ...(error ? { error } : {})
    }
  }

  async manifest(options?: { revalidate?: boolean; force?: boolean }): Promise<CloudMusicManifestView> {
    let session: DesktopCloudSession
    try {
      session = this.session()
    } catch {
      return this.view(null, emptyCloudMusicManifest(), 'empty')
    }
    try {
      const result = await this.loadManifest(session, options)
      return this.view(session, result.manifest, result.source)
    } catch (err: any) {
      const cached = this.loadCache(session.accountId)
      if (cached) return this.view(session, cached.manifest, 'cache', String(err?.message || err))
      return this.view(session, emptyCloudMusicManifest(session.accountId), 'empty', String(err?.message || err))
    }
  }

  private async ensureCoverBlob(
    session: DesktopCloudSession,
    coverDataUrl: string | null | undefined
  ): Promise<SyncCoverBlobRef | null> {
    if (!coverDataUrl) return null
    const parsed = parseCoverDataUrl(coverDataUrl)
    if (!parsed) return null
    const dataUrl = `data:${parsed.mime};base64,${parsed.base64}`
    const hash = cachedCoverDataUrlHash(dataUrl)
    const blob: CoverBlobFileContent = {
      version: 1,
      hash,
      mime: parsed.mime,
      size: parsed.size,
      dataUrl
    }
    const relativeRoot = `${session.accountDir}/${cloudMusicCoverPath(hash)}`
    const url = joinCloudUrl(session.baseUrl, relativeRoot)
    try {
      const head = await this.cloudFetch(url, { method: 'HEAD', headers: { Authorization: session.auth } }, 10_000)
      if (head.status !== 200) {
        await this.ensureParent(session, relativeRoot)
        const put = await this.cloudFetch(url, {
          method: 'PUT',
          headers: { Authorization: session.auth, 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify(blob)
        }, 20_000)
        if (![200, 201, 204].includes(put.status)) return null
      }
    } catch {
      return null
    }
    return { hash, mime: parsed.mime, size: parsed.size, encoding: 'base64' }
  }

  private async putManifestConditional(
    session: DesktopCloudSession,
    manifest: CloudMusicManifest,
    validator: string
  ): Promise<{ manifest: CloudMusicManifest; validator: string }> {
    const text = encryptSyncEnvelope(manifest, session.passphrase)
    const headers: Record<string, string> = {
      Authorization: session.auth,
      'Content-Type': 'application/json; charset=utf-8'
    }
    const etag = validator.startsWith('etag:') ? validator.slice(5) : ''
    if (etag) headers['If-Match'] = etag
    else if (manifest.revision <= 1 && validator === '') headers['If-None-Match'] = '*'
    await this.ensureParent(session, `${session.accountDir}/${cloudMusicManifestRelativePath()}`)
    const res = await this.cloudFetch(
      this.manifestUrl(session),
      {
        method: 'PUT',
        headers,
        body: text
      },
      25_000
    )
    if (res.status === 412 || res.status === 428) throw new Error('CLOUD_MANIFEST_CONFLICT')
    if (res.status === 401 || res.status === 403) throw new Error('云端曲库写入凭据无效或无写入权限')
    if (![200, 201, 204].includes(res.status)) {
      throw new Error(`写入云端曲库清单失败（HTTP ${res.status}）`)
    }
    const nextValidator = validatorFrom(res)
    this.persistCache({ accountId: session.accountId, validator: nextValidator, manifest })
    return { manifest, validator: nextValidator }
  }

  private async updateManifestWithEntry(
    session: DesktopCloudSession,
    initial: { manifest: CloudMusicManifest; validator: string },
    entry: CloudMusicEntry
  ): Promise<{ manifest: CloudMusicManifest; validator: string }> {
    let current = initial
    for (let attempt = 0; attempt < 5; attempt++) {
      const merged = mergeCloudMusicEntry(current.manifest, entry)
      try {
        return await this.putManifestConditional(session, merged, current.validator)
      } catch (err: any) {
        if (err?.message !== 'CLOUD_MANIFEST_CONFLICT') throw err
        const remote = await this.fetchManifestRemote(session)
        current = { manifest: remote.manifest, validator: remote.validator }
        await new Promise((r) => setTimeout(r, 120 + attempt * 140 + Math.random() * 90))
      }
    }
    throw new Error('云端曲库清单并发更新冲突，请稍后重试')
  }

  async uploadTrack(
    request: CloudMusicUploadRequest,
    onProgress?: (evt: { requestId: string; uploadedBytes: number; totalBytes: number }) => void
  ): Promise<CloudMusicUploadResult> {
    const session = this.session()
    if (!session.isAdmin) throw new Error('仅管理员云账号可以上传云端曲库（当前账号没有上传权限）')
    const track = request?.track
    if (!track || track.source !== 'local' || !track.filePath || !fs.existsSync(track.filePath)) {
      throw new Error('只能上传本地音乐文件到云端曲库')
    }
    const syncId = String(request.syncId || '').trim()
    if (!syncId) throw new Error('缺少曲目同步身份，无法上传')
    const aliases = [...new Set([...(request.aliases || []), ...collectCloudAliases(track, syncId)].map((s) => String(s || '').trim()).filter((s) => s && s.length <= 320))].slice(0, 64)
    const requestId = String(request.requestId || '').trim()
    const uploadState = requestId ? { controller: new AbortController(), cancelled: false } : null
    if (requestId && uploadState) this.activeUploads.set(requestId, uploadState)
    const isCancelled = () => Boolean(uploadState && (uploadState.cancelled || uploadState.controller.signal.aborted))
    try {
      if (isCancelled()) throw new Error('上传已取消')
      const remote = await this.fetchManifestRemote(session)
      const { sha256: contentHash, size: plainSize } = await hashFileStreaming(track.filePath)
      if (!/^[a-f0-9]{64}$/.test(contentHash) || !plainSize) throw new Error('读取本地音频文件失败，无法计算内容哈希')
      if (isCancelled()) throw new Error('上传已取消')

      const existing = remote.manifest.entries.find((e) => e.contentHash === contentHash)
      if (existing) {
        const cover = existing.cover || (await this.ensureCoverBlob(session, request.coverDataUrl))
        const existingRemotePic =
          (typeof request.picUrl === 'string' && /^https?:\/\//i.test(request.picUrl) ? request.picUrl : null) ||
          (typeof track.pic === 'string' && /^https?:\/\//i.test(track.pic) ? track.pic : null)
        const nextEntry: CloudMusicEntry = {
          ...existing,
          ...(cover && !existing.cover ? { cover } : {}),
          ...(!existing.pic && existingRemotePic ? { pic: existingRemotePic } : {}),
          aliases: [...new Set([...(existing.aliases || []), ...aliases])].slice(0, 64),
          updatedAt: Date.now()
        }
        const saved = await this.updateManifestWithEntry(session, remote, nextEntry)
        const finalEntry = saved.manifest.entries.find((e) => e.contentHash === contentHash) || nextEntry
        return {
          ok: true,
          entry: finalEntry,
          deduped: true,
          uploadedBytes: 0,
          manifestRevision: saved.manifest.revision,
          updatedAt: saved.manifest.updatedAt
        }
      }

      if (remote.manifest.entries.length >= CLOUD_MUSIC_MAX_ENTRIES) {
        throw new Error(`云端曲库条目已达上限（${CLOUD_MUSIC_MAX_ENTRIES} 首），请先清理不用的云端曲目`)
      }
      if (totalCloudMusicBytes(remote.manifest.entries) + plainSize > CLOUD_MUSIC_CAPACITY_BYTES) {
        throw new Error('云端曲库空间不足（80GB 配额已用尽），请先删除部分云端曲目')
      }

      const ext = extOfAudio(track)
      const mime = request.mime || mimeForExt(ext)
      const master = crypto.createHash('sha256').update(`pq-cloud-music-master-v1:${session.passphrase}`, 'utf8').digest()
      const rawKey = crypto.randomBytes(32)
      const iv = crypto.randomBytes(12)
      const wrapped = wrapKey(master, rawKey)
      const objectPath = cloudMusicObjectPath(contentHash)
      const relativeRoot = `${session.accountDir}/${objectPath}`
      await this.ensureParent(session, relativeRoot)
      const objectUrl = joinCloudUrl(session.baseUrl, relativeRoot)
      let uploaded = false
      let lastError: any = null
      let lastProgressAt = 0
      for (let attempt = 0; attempt < 3 && !uploaded; attempt++) {
        try {
          if (isCancelled()) throw new Error('上传已取消')
          const cipher = crypto.createCipheriv('aes-256-gcm', rawKey, iv)
          const res = await streamPutEncrypted(
            objectUrl,
            { Authorization: session.auth, 'Content-Type': mime },
            track.filePath,
            cipher,
            plainSize + 16,
            {
              signal: uploadState?.controller.signal,
              onProgress: (uploadedBytes, totalBytes) => {
                if (!requestId || !onProgress) return
                const now = Date.now()
                if (uploadedBytes >= totalBytes || now - lastProgressAt >= 120) {
                  lastProgressAt = now
                  onProgress({ requestId, uploadedBytes, totalBytes })
                }
              }
            }
          )
          if (res.status >= 200 && res.status < 300) {
            const verify = await this.cloudFetch(objectUrl, { method: 'HEAD', headers: { Authorization: session.auth } }, 10_000)
            const remoteLen = Number(verify.headers.get('content-length') || 0)
            if (verify.status !== 200 || (remoteLen > 0 && remoteLen !== plainSize + 16)) {
              throw new Error('云端音频完整性校验失败：服务器接收大小不一致')
            }
            uploaded = true
            break
          }
          if (res.status === 401 || res.status === 403) throw new Error('云端曲库写入凭据无效或无写入权限')
          lastError = new Error(`HTTP ${res.status}${res.body ? `：${res.body.slice(0, 100)}` : ''}`)
        } catch (err: any) {
          lastError = err
          if (isCancelled()) throw new Error('上传已取消')
          if (String(err?.message || '').includes('凭据') || String(err?.message || '').includes('权限') || String(err?.message || '').includes('取消')) break
        }
        if (attempt < 2) await new Promise((r) => setTimeout(r, 500 * (attempt + 1)))
      }
      if (!uploaded) throw new Error(`云端音频上传失败：${lastError?.message || lastError || '未知错误'}`)
      if (isCancelled()) throw new Error('上传已取消')

      const cover = await this.ensureCoverBlob(session, request.coverDataUrl)
      const now = Date.now()
      const filename =
        String(request.fileName || track.fileName || path.basename(track.filePath || '') || '').trim() || `${track.name || 'audio'}.${ext}`
      const remotePic =
        (typeof request.picUrl === 'string' && /^https?:\/\//i.test(request.picUrl) ? request.picUrl : null) ||
        (typeof track.pic === 'string' && /^https?:\/\//i.test(track.pic) ? track.pic : null)
      const entry: CloudMusicEntry = {
        id: cloudMusicEntryId(contentHash),
        contentHash,
        objectPath,
        enc: {
          alg: 'AES-256-GCM',
          keyWrapped: wrapped.keyWrapped,
          keyIv: wrapped.keyIv,
          iv: iv.toString('base64'),
          plainSize,
          encSize: plainSize + 16
        },
        name: String(track.name || filename).trim().slice(0, 300) || '未知歌曲',
        artist: (track.artist || []).map((a) => String(a || '').trim()).filter(Boolean).slice(0, 12),
        album: String(track.album || '').trim().slice(0, 300),
        duration: Number(track.duration || 0) || 0,
        format: ext,
        ...(Number(track.bitrate || 0) > 0 ? { bitrate: Number(track.bitrate) } : {}),
        ...(Number(track.sampleRate || 0) > 0 ? { sampleRate: Number(track.sampleRate) } : {}),
        ...(typeof track.lossless === 'boolean' ? { lossless: track.lossless } : {}),
        size: plainSize,
        ...(remotePic ? { pic: remotePic } : { pic: null }),
        ...(cover ? { cover } : {}),
        fileName: filename,
        syncId,
        aliases,
        uploadedAt: now,
        ...(session.deviceId ? { uploadedBy: session.deviceId } : {}),
        updatedAt: now
      }
      const saved = await this.updateManifestWithEntry(session, remote, entry)
      return {
        ok: true,
        entry: saved.manifest.entries.find((e) => e.contentHash === contentHash) || entry,
        deduped: false,
        uploadedBytes: plainSize,
        manifestRevision: saved.manifest.revision,
        updatedAt: saved.manifest.updatedAt
      }
    } finally {
      if (requestId) this.activeUploads.delete(requestId)
    }
  }

  cancelUpload(requestId?: string): boolean {
    const id = String(requestId || '').trim()
    if (!id) {
      for (const state of this.activeUploads.values()) {
        state.cancelled = true
        try {
          state.controller.abort()
        } catch {
          // ignore
        }
      }
      return this.activeUploads.size > 0
    }
    const state = this.activeUploads.get(id)
    if (!state) return false
    state.cancelled = true
    try {
      state.controller.abort()
    } catch {
      // ignore
    }
    return true
  }

  private cacheDir(): string {
    const dir = path.join(app.getPath('userData'), 'cloud-music-cache')
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }

  private pruneCache(dir: string, keepHash: string): void {
    try {
      const files = fs.readdirSync(dir)
      let total = 0
      const audios: { name: string; size: number; mtime: number }[] = []
      for (const name of files) {
        if (name.endsWith('.part') || name.endsWith('.tmp') || name.endsWith('.ok')) continue
        const full = path.join(dir, name)
        const st = fs.statSync(full)
        if (!st.isFile()) continue
        total += st.size
        if (name.startsWith(`${keepHash}.`)) continue
        audios.push({ name, size: st.size, mtime: st.mtimeMs })
      }
      if (total <= CACHE_MAX_BYTES) return
      audios.sort((a, b) => a.mtime - b.mtime)
      for (const item of audios) {
        if (total <= CACHE_MAX_BYTES) break
        safeUnlink(path.join(dir, item.name))
        const base = item.name.replace(/\.[^.]+$/, '')
        safeUnlink(path.join(dir, `${base}.ok`))
        total -= item.size
      }
    } catch {
      // ignore
    }
  }

  async ensureAudio(entryId: string): Promise<CloudMusicAudioResult> {
    const session = this.session()
    let entry: CloudMusicEntry | null = null
    const cached = this.loadCache(session.accountId)
    entry = cached?.manifest.entries.find((e) => e.id === entryId) || null
    if (!entry) {
      const remote = await this.fetchManifestRemote(session)
      entry = remote.manifest.entries.find((e) => e.id === entryId) || null
    }
    if (!entry) throw new Error('云端曲库中已不存在该资源，可能已被管理员移除')
    const flightKey = `${session.accountId}:${entry.contentHash}`
    const existingFlight = this.audioInFlight.get(flightKey)
    if (existingFlight) return existingFlight
    const targetEntry = entry
    const task = (async (): Promise<CloudMusicAudioResult> => {
      const dir = this.cacheDir()
      const ext = extOfAudio(targetEntry)
      const finalFile = path.join(dir, `${targetEntry.contentHash}.${ext}`)
      const marker = path.join(dir, `${targetEntry.contentHash}.ok`)
      const partFile = `${finalFile}.part`
      const tmpFile = `${finalFile}.tmp`
      if (fs.existsSync(finalFile) && fs.existsSync(marker) && fs.statSync(finalFile).size === targetEntry.enc.plainSize) {
        try {
          const now = new Date()
          fs.utimesSync(finalFile, now, now)
        } catch {
          // ignore
        }
        return { ok: true, path: finalFile, size: targetEntry.enc.plainSize, cached: true }
      }
      const url = this.accountUrl(session, targetEntry.objectPath)
      let downloaded = false
      let lastError: any = null
      for (let attempt = 0; attempt < 3 && !downloaded; attempt++) {
        try {
          const existing = fs.existsSync(partFile) ? fs.statSync(partFile).size : 0
          if (existing > targetEntry.enc.encSize) safeUnlink(partFile)
          const offset = fs.existsSync(partFile) ? fs.statSync(partFile).size : 0
          if (offset === targetEntry.enc.encSize) {
            downloaded = true
            break
          }
          const headers: Record<string, string> = { Authorization: session.auth, 'User-Agent': UA }
          if (offset > 0) headers.Range = `bytes=${offset}-`
          const res = await fetch(url, {
            method: 'GET',
            headers,
            redirect: 'follow',
            signal: AbortSignal.timeout(600_000)
          })
          if (res.status === 404 || res.status === 401 || res.status === 403) {
            await res.body?.cancel().catch(() => undefined)
            throw new Error(res.status === 404 ? '云端音频对象不存在（可能已被管理员删除）' : '云端曲库读取凭据失效，请重新登录')
          }
          if (res.status === 416) {
            await res.body?.cancel().catch(() => undefined)
            if (fs.existsSync(partFile) && fs.statSync(partFile).size === targetEntry.enc.encSize) {
              downloaded = true
              break
            }
            safeUnlink(partFile)
            throw new Error('断点续传范围无效，正在重试')
          }
          if (res.status !== 200 && res.status !== 206) {
            await res.body?.cancel().catch(() => undefined)
            throw new Error(`HTTP ${res.status}`)
          }
          const append = res.status === 206 && offset > 0
          if (!append) safeUnlink(partFile)
          if (res.body) {
            await pipeline(Readable.fromWeb(res.body as any), fs.createWriteStream(partFile, { flags: append ? 'a' : 'w' }))
          }
          const got = fs.existsSync(partFile) ? fs.statSync(partFile).size : 0
          if (got === targetEntry.enc.encSize) downloaded = true
          else throw new Error(`云端音频下载未完整（${got}/${targetEntry.enc.encSize}）`)
        } catch (err: any) {
          lastError = err
          if (String(err?.message || '').includes('凭据') || String(err?.message || '').includes('不存在')) break
          if (attempt < 2) await new Promise((r) => setTimeout(r, 500 * (attempt + 1)))
        }
      }
      if (!downloaded) {
        throw new Error(`云端音频下载失败：${lastError?.message || lastError || '未知错误'}`)
      }
      const master = crypto.createHash('sha256').update(`pq-cloud-music-master-v1:${session.passphrase}`, 'utf8').digest()
      const rawKey = unwrapKey(master, targetEntry.enc.keyWrapped, targetEntry.enc.keyIv)
      const encBuf = fs.readFileSync(partFile)
      if (encBuf.length !== targetEntry.enc.encSize) {
        safeUnlink(partFile)
        throw new Error('云端音频完整性校验失败，请重试')
      }
      let plain: Buffer
      try {
        const tag = encBuf.subarray(encBuf.length - 16)
        const data = encBuf.subarray(0, encBuf.length - 16)
        const decipher = crypto.createDecipheriv('aes-256-gcm', rawKey, Buffer.from(targetEntry.enc.iv, 'base64'))
        decipher.setAuthTag(tag)
        plain = Buffer.concat([decipher.update(data), decipher.final()])
      } catch {
        safeUnlink(partFile)
        throw new Error('云端音频解密失败（数据已损坏）')
      }
      const actualHash = crypto.createHash('sha256').update(plain).digest('hex')
      if (plain.length !== targetEntry.enc.plainSize || actualHash !== targetEntry.contentHash) {
        safeUnlink(partFile)
        safeUnlink(tmpFile)
        throw new Error('云端音频完整性校验失败，请重试')
      }
      fs.writeFileSync(tmpFile, plain)
      safeUnlink(finalFile)
      fs.renameSync(tmpFile, finalFile)
      fs.writeFileSync(marker, targetEntry.contentHash, 'utf8')
      safeUnlink(partFile)
      this.pruneCache(dir, targetEntry.contentHash)
      return { ok: true, path: finalFile, size: targetEntry.enc.plainSize, cached: false }
    })()
    this.audioInFlight.set(flightKey, task)
    try {
      return await task
    } finally {
      this.audioInFlight.delete(flightKey)
    }
  }

  async cover(entryId: string): Promise<CloudMusicCoverResult> {
    const session = this.session()
    const cached = this.loadCache(session.accountId)
    let entry = cached?.manifest.entries.find((e) => e.id === entryId) || null
    if (!entry) {
      const remote = await this.fetchManifestRemote(session)
      entry = remote.manifest.entries.find((e) => e.id === entryId) || null
    }
    if (!entry?.cover) return { ok: true, dataUrl: null }
    const hit = this.coverCache.get(entry.cover.hash)
    if (hit) return { ok: true, dataUrl: hit }
    const res = await this.cloudFetch(this.accountUrl(session, cloudMusicCoverPath(entry.cover.hash)), {
      method: 'GET',
      headers: { Authorization: session.auth }
    }, 15_000)
    if (res.status !== 200) return { ok: true, dataUrl: null }
    const parsed = parseCoverBlobFile(await res.text(), entry.cover.hash)
    if (!parsed) return { ok: true, dataUrl: null }
    if (this.coverCache.size > 60) {
      const first = this.coverCache.keys().next().value
      if (first !== undefined) this.coverCache.delete(first)
    }
    this.coverCache.set(parsed.hash, parsed.dataUrl)
    return { ok: true, dataUrl: parsed.dataUrl }
  }

  async deleteEntry(entryId: string): Promise<CloudMusicManifestView> {
    const session = this.session()
    if (!session.isAdmin) throw new Error('仅管理员云账号可以管理云端曲库')
    let current = await this.fetchManifestRemote(session)
    for (let attempt = 0; attempt < 5; attempt++) {
      const target = current.manifest.entries.find((e) => e.id === entryId)
      if (!target) break
      const next: CloudMusicManifest = {
        ...current.manifest,
        revision: current.manifest.revision + 1,
        updatedAt: Date.now(),
        entries: current.manifest.entries.filter((e) => e.id !== entryId)
      }
      try {
        const saved = await this.putManifestConditional(session, next, current.validator)
        await this.cloudFetch(this.accountUrl(session, target.objectPath), {
          method: 'DELETE',
          headers: { Authorization: session.auth }
        }).catch(() => undefined)
        return this.view(session, saved.manifest, 'remote')
      } catch (err: any) {
        if (err?.message !== 'CLOUD_MANIFEST_CONFLICT') throw err
        current = await this.fetchManifestRemote(session)
      }
    }
    const cached = this.loadCache(session.accountId)
    return this.view(session, cached?.manifest || emptyCloudMusicManifest(session.accountId), 'cache')
  }

  async cacheStats(): Promise<{ count: number; bytes: number }> {
    try {
      const dir = this.cacheDir()
      let count = 0
      let bytes = 0
      for (const name of fs.readdirSync(dir)) {
        if (name.endsWith('.part') || name.endsWith('.tmp') || name.endsWith('.ok')) continue
        const full = path.join(dir, name)
        const st = fs.statSync(full)
        if (st.isFile()) {
          count++
          bytes += st.size
        }
      }
      return { count, bytes }
    } catch {
      return { count: 0, bytes: 0 }
    }
  }

  async clearCache(): Promise<{ ok: boolean }> {
    try {
      const dir = this.cacheDir()
      for (const name of fs.readdirSync(dir)) safeUnlink(path.join(dir, name))
      return { ok: true }
    } catch {
      return { ok: false }
    }
  }
}
