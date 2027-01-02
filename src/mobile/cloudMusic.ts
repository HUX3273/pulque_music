import { Preferences } from '@capacitor/preferences'
import type {
  CloudMusicAudioResult,
  CloudMusicCoverResult,
  CloudMusicEntry,
  CloudMusicManifest,
  CloudMusicManifestView,
  CloudMusicUploadRequest,
  CloudMusicUploadResult,
  SyncCoverBlobRef,
  Track
} from '@shared/types'
import {
  CLOUD_MUSIC_CAPACITY_BYTES,
  CLOUD_MUSIC_DIR,
  CLOUD_MUSIC_MANIFEST_RELATIVE_PATH,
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
import {
  cloudAccountDir,
  CLOUD_SERVICE
} from '@shared/cloudAccounts'
import {
  cachedCoverDataUrlHash,
  parseCoverBlobFile,
  parseCoverDataUrl,
  type CoverBlobFileContent
} from '@shared/syncProtocol'
import { PulqueNative } from './native'
import {
  authHeader,
  b64ToBuf,
  bufToB64,
  davRequest,
  decryptEnvelopeJson,
  encryptEnvelopeJson,
  ensureParent,
  joinCloudUrl,
  mobileCloudSession,
  type MobileCloudSession
} from './sync'

const CACHE_PREFIX = 'qiyin_cloud_music_manifest_v1_'
const WEVDAV_UA = 'PQMusic-Android/2.0'

interface CachedManifest {
  accountId: string
  validator: string
  manifest: CloudMusicManifest
}

let memoryCache: CachedManifest | null = null
const coverDataCache = new Map<string, string>()
const audioInFlight = new Map<string, Promise<CloudMusicAudioResult>>()
const cancelledUploads = new Set<string>()

function cacheKey(accountId: string): string {
  return CACHE_PREFIX + accountId
}

function manifestUrl(session: MobileCloudSession): string {
  return joinCloudUrl(session.config.url, `${cloudAccountDir(session.account!)}/${cloudMusicManifestRelativePath()}`)
}

function accountUrl(session: MobileCloudSession, relativePath: string): string {
  return joinCloudUrl(session.config.url, `${cloudAccountDir(session.account!)}/${relativePath}`)
}

function rootRelative(relativePath: string): string {
  // ensureParent 需要从根目录分段创建：Qiyin/accounts/<id>/<relative>
  return relativePath.replace(/^\/+/, '')
}

function requestHeaders(session: MobileCloudSession, extra?: Record<string, string>): Record<string, string> {
  return {
    Authorization: session.auth,
    'User-Agent': WEVDAV_UA,
    ...(extra || {})
  }
}

async function persistCache(record: CachedManifest | null): Promise<void> {
  memoryCache = record
  try {
    if (!record) return
    await Preferences.set({
      key: cacheKey(record.accountId),
      value: JSON.stringify(record)
    })
  } catch {
    // 本地缓存写失败不影响主流程
  }
}

async function loadCache(accountId: string): Promise<CachedManifest | null> {
  if (memoryCache && memoryCache.accountId === accountId) return memoryCache
  try {
    const { value } = await Preferences.get({ key: cacheKey(accountId) })
    if (!value) return null
    const parsed = JSON.parse(value) as Partial<CachedManifest>
    const validation = validateCloudMusicManifest(parsed?.manifest, accountId)
    if (!validation.ok || !validation.manifest) return null
    const record: CachedManifest = {
      accountId,
      validator: String(parsed?.validator || ''),
      manifest: validation.manifest
    }
    memoryCache = record
    return record
  } catch {
    return null
  }
}

function validatorFromResponse(etag?: string, lastModified?: string, contentLength?: number): string {
  const e = String(etag || '').trim()
  if (e) return `etag:${e}`
  return `meta:${String(lastModified || '').trim()}|${Number(contentLength || 0)}`
}

async function headManifest(session: MobileCloudSession): Promise<{ status: number; validator: string }> {
  const res = await davRequest(manifestUrl(session), {
    method: 'HEAD',
    headers: requestHeaders(session),
    timeout: 15_000
  })
  return {
    status: res.status,
    validator: validatorFromResponse(res.etag, res.lastModified, res.contentLength)
  }
}

async function fetchManifestRemote(
  session: MobileCloudSession
): Promise<{ manifest: CloudMusicManifest; validator: string }> {
  const res = await davRequest(manifestUrl(session), {
    method: 'GET',
    headers: requestHeaders(session, { 'Cache-Control': 'no-cache' }),
    timeout: 25_000
  })
  if (res.status === 404) {
    return { manifest: emptyCloudMusicManifest(session.accountId), validator: '' }
  }
  if (res.status === 401 || res.status === 403) throw new Error('云端曲库读取凭据失效，请重新登录云账号')
  if (res.status !== 200) throw new Error(`读取云端曲库清单失败（HTTP ${res.status}）`)
  let raw: unknown
  try {
    raw = await decryptEnvelopeJson<unknown>(res.text, session.passphrase)
  } catch (err: any) {
    throw new Error(err?.message || '云端曲库清单解密失败')
  }
  const validation = validateCloudMusicManifest(raw, session.accountId)
  if (!validation.ok || !validation.manifest) {
    throw new Error(`云端曲库清单校验失败：${validation.errors[0] || '数据无效'}`)
  }
  const validator = validatorFromResponse(res.etag, res.lastModified, res.contentLength)
  const record: CachedManifest = { accountId: session.accountId, validator, manifest: validation.manifest }
  await persistCache(record)
  return { manifest: validation.manifest, validator }
}

async function loadManifest(
  session: MobileCloudSession,
  options: { revalidate?: boolean; force?: boolean; forceRemote?: boolean } = {}
): Promise<{ manifest: CloudMusicManifest; source: 'cache' | 'remote'; validator: string }> {
  const cached = await loadCache(session.accountId)
  if (options.forceRemote) {
    const remote = await fetchManifestRemote(session)
    return { manifest: remote.manifest, source: 'remote', validator: remote.validator }
  }
  if (!cached || options.force) {
    const remote = await fetchManifestRemote(session)
    return { manifest: remote.manifest, source: 'remote', validator: remote.validator }
  }
  if (options.revalidate) {
    try {
      const head = await headManifest(session)
      if (head.status === 404) {
        if (cached.manifest.entries.length === 0) {
          return { manifest: cached.manifest, source: 'cache', validator: cached.validator }
        }
        const empty = emptyCloudMusicManifest(session.accountId)
        await persistCache({ accountId: session.accountId, validator: '', manifest: empty })
        return { manifest: empty, source: 'remote', validator: '' }
      }
      if (head.status === 200) {
        const currentValidator = cached.validator || ''
        if (head.validator && currentValidator && head.validator === currentValidator) {
          return { manifest: cached.manifest, source: 'cache', validator: cached.validator }
        }
        const remote = await fetchManifestRemote(session)
        return { manifest: remote.manifest, source: 'remote', validator: remote.validator }
      }
    } catch {
      // 网络抖动时回退本地缓存，保证离线也能播放已缓存的云端曲目
    }
  }
  return { manifest: cached.manifest, source: 'cache', validator: cached.validator }
}

function toView(
  session: MobileCloudSession | null,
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

async function getMasterKey(passphrase: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`pq-cloud-music-master-v1:${passphrase}`))
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

async function wrapContentKey(master: CryptoKey, rawKey: Uint8Array): Promise<{ keyWrapped: string; keyIv: string }> {
  const keyIv = crypto.getRandomValues(new Uint8Array(12))
  const wrapped = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: keyIv as unknown as BufferSource, tagLength: 128 }, master, rawKey as unknown as BufferSource)
  )
  return { keyWrapped: bufToB64(wrapped), keyIv: bufToB64(keyIv) }
}

async function unwrapContentKey(master: CryptoKey, keyWrapped: string, keyIv: string): Promise<Uint8Array> {
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: b64ToBuf(keyIv) as unknown as BufferSource, tagLength: 128 },
      master,
      b64ToBuf(keyWrapped) as unknown as BufferSource
    )
    const bytes = new Uint8Array(plain)
    if (bytes.length !== 32) throw new Error('content key length')
    return bytes
  } catch {
    throw new Error('云端音频密钥校验失败（账号同步口令不匹配或清单损坏）')
  }
}

function audioExtension(track: Pick<Track, 'format' | 'fileName' | 'filePath'> | CloudMusicEntry): string {
  const raw = String((track as any).format || '').toLowerCase().replace(/^\./, '')
  const fromFile = /\.([a-z0-9]{2,5})$/i.exec(String((track as any).fileName || (track as any).filePath || ''))?.[1]?.toLowerCase() || ''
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

async function ensureCoverBlob(
  session: MobileCloudSession,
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
  const fullPath = `${cloudAccountDir(session.account!)}/${cloudMusicCoverPath(hash)}`
  const url = joinCloudUrl(session.config.url, fullPath)
  const headers = requestHeaders(session, { 'Content-Type': 'application/json; charset=utf-8' })
  try {
    const head = await davRequest(url, { method: 'HEAD', headers: requestHeaders(session), timeout: 10_000 })
    if (head.status !== 200) {
      await ensureParent(session.config.url, fullPath, session.auth)
      const put = await davRequest(url, {
        method: 'PUT',
        headers,
        data: JSON.stringify(blob),
        timeout: 20_000
      })
      if (![200, 201, 204].includes(put.status)) return null
    }
  } catch {
    return null
  }
  return { hash, mime: parsed.mime, size: parsed.size, encoding: 'base64' }
}

async function putManifestConditional(
  session: MobileCloudSession,
  manifest: CloudMusicManifest,
  validator: string
): Promise<{ manifest: CloudMusicManifest; validator: string; etag?: string }> {
  const text = await encryptEnvelopeJson(manifest, session.passphrase)
  const headers: Record<string, string> = requestHeaders(session, {
    'Content-Type': 'application/json; charset=utf-8',
    'User-Agent': WEVDAV_UA
  })
  const etag = validator.startsWith('etag:') ? validator.slice(5) : ''
  if (etag) headers['If-Match'] = etag
  else if (manifest.revision <= 1 && validator === '') headers['If-None-Match'] = '*'
  await ensureParent(session.config.url, `${cloudAccountDir(session.account!)}/${CLOUD_MUSIC_MANIFEST_RELATIVE_PATH}`, session.auth)
  const res = await davRequest(manifestUrl(session), {
    method: 'PUT',
    headers,
    data: text,
    timeout: 25_000
  })
  if (res.status === 412 || res.status === 428) throw new Error('CLOUD_MANIFEST_CONFLICT')
  if (res.status === 401 || res.status === 403) throw new Error('云端曲库写入凭据无效或无写入权限')
  if (![200, 201, 204].includes(res.status)) {
    throw new Error(`写入云端曲库清单失败（HTTP ${res.status}）`)
  }
  const nextValidator = res.etag
    ? validatorFromResponse(res.etag)
    : validatorFromResponse(undefined, res.lastModified, res.contentLength)
  const record: CachedManifest = {
    accountId: session.accountId,
    validator: nextValidator,
    manifest
  }
  await persistCache(record)
  return { manifest, validator: nextValidator, etag: res.etag }
}

async function updateManifestWithEntry(
  session: MobileCloudSession,
  initial: { manifest: CloudMusicManifest; validator: string },
  entry: CloudMusicEntry
): Promise<{ manifest: CloudMusicManifest; validator: string }> {
  let current = initial
  for (let attempt = 0; attempt < 5; attempt++) {
    const merged = mergeCloudMusicEntry(current.manifest, entry)
    try {
      const saved = await putManifestConditional(session, merged, current.validator)
      return { manifest: saved.manifest, validator: saved.validator }
    } catch (err: any) {
      if (err?.message !== 'CLOUD_MANIFEST_CONFLICT') throw err
      const remote = await fetchManifestRemote(session)
      current = { manifest: remote.manifest, validator: remote.validator }
      await new Promise((resolve) => setTimeout(resolve, 120 + attempt * 140 + Math.floor(Math.random() * 90)))
    }
  }
  throw new Error('云端曲库清单并发更新冲突，请稍后重试')
}

function clampAliases(list: string[]): string[] {
  return [...new Set(list.map((s) => String(s || '').trim()).filter((s) => s && s.length <= 320))].slice(0, 64)
}

export const mobileCloudMusic = {
  async manifest(options?: { revalidate?: boolean; force?: boolean }): Promise<CloudMusicManifestView> {
    let session: MobileCloudSession | null = null
    try {
      session = await mobileCloudSession()
    } catch {
      return toView(null, emptyCloudMusicManifest(), 'empty')
    }
    try {
      const result = await loadManifest(session, {
        revalidate: Boolean(options?.revalidate),
        force: Boolean(options?.force)
      })
      return toView(session, result.manifest, result.source)
    } catch (err: any) {
      const cached = await loadCache(session.accountId)
      if (cached) {
        return toView(session, cached.manifest, 'cache', String(err?.message || err || '云端曲库同步失败'))
      }
      return toView(session, emptyCloudMusicManifest(session.accountId), 'empty', String(err?.message || err || '云端曲库读取失败'))
    }
  },

  async uploadTrack(request: CloudMusicUploadRequest): Promise<CloudMusicUploadResult> {
    const session = await mobileCloudSession()
    if (!session.isAdmin) throw new Error('仅管理员云账号可以上传云端曲库（当前账号没有上传权限）')
    const track = request?.track
    if (!track || track.source !== 'local' || !track.filePath) {
      throw new Error('只能上传本地音乐文件到云端曲库')
    }
    const syncId = String(request.syncId || '').trim()
    if (!syncId) throw new Error('缺少曲目同步身份，无法上传')
    const requestId = String(request.requestId || '').trim()
    if (requestId && cancelledUploads.has(requestId)) {
      cancelledUploads.delete(requestId)
      throw new Error('上传已取消')
    }
    const aliases = clampAliases([...(request.aliases || []), ...collectCloudAliases(track, syncId)])

    const remote = await fetchManifestRemote(session)
    const hashRes = await PulqueNative.cloudHashAudioFile({ path: track.filePath, uri: track.filePath })
    const contentHash = String(hashRes?.sha256 || '').toLowerCase()
    const plainSize = Number(hashRes?.size || 0)
    if (!/^[a-f0-9]{64}$/.test(contentHash) || !plainSize) throw new Error('读取本地音频文件失败，无法计算内容哈希')
    if (requestId && cancelledUploads.has(requestId)) {
      cancelledUploads.delete(requestId)
      throw new Error('上传已取消')
    }

    const existing = remote.manifest.entries.find((e) => e.contentHash === contentHash)
    if (existing) {
      const cover = existing.cover || (await ensureCoverBlob(session, request.coverDataUrl))
      const mergedAliases = clampAliases([...(existing.aliases || []), ...aliases])
      const existingRemotePic =
        (typeof request.picUrl === 'string' && /^https?:\/\//i.test(request.picUrl) ? request.picUrl : null) ||
        (typeof track.pic === 'string' && /^https?:\/\//i.test(track.pic) ? track.pic : null)
      const nextEntry: CloudMusicEntry = {
        ...existing,
        ...(cover && !existing.cover ? { cover } : {}),
        ...(!existing.pic && existingRemotePic ? { pic: existingRemotePic } : {}),
        aliases: mergedAliases,
        updatedAt: Date.now()
      }
      const saved = await updateManifestWithEntry(session, remote, nextEntry)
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

    const ext = audioExtension(track)
    const mime = request.mime || mimeForExt(ext)
    const master = await getMasterKey(session.passphrase)
    const rawKey = crypto.getRandomValues(new Uint8Array(32))
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const wrapped = await wrapContentKey(master, rawKey)
    const keyB64 = bufToB64(rawKey)
    const ivB64 = bufToB64(iv)
    const objectPath = cloudMusicObjectPath(contentHash)
    const fullObjectPath = `${cloudAccountDir(session.account!)}/${objectPath}`
    await ensureParent(session.config.url, fullObjectPath, session.auth)
    const objectUrl = joinCloudUrl(session.config.url, fullObjectPath)
    let uploaded = false
    let lastError: any = null
    for (let attempt = 0; attempt < 3 && !uploaded; attempt++) {
      try {
        if (requestId && cancelledUploads.has(requestId)) {
          cancelledUploads.delete(requestId)
          throw new Error('上传已取消')
        }
        const res = await PulqueNative.cloudUploadAudioFile({
          url: objectUrl,
          headers: requestHeaders(session, { Authorization: session.auth }),
          sourcePath: track.filePath,
          sourceUri: track.filePath,
          keyB64,
          ivB64,
          expectedSize: plainSize,
          mime,
          ...(requestId ? { requestId } : {})
        })
        if (res.status >= 200 && res.status < 300) {
          // 写入清单前确认服务端对象完整落盘，避免返回 2xx 但内容被截断时向所有端传播坏条目
          const verify = await davRequest(objectUrl, {
            method: 'HEAD',
            headers: requestHeaders(session),
            timeout: 10_000
          })
          const remoteLen = Number(verify.contentLength || 0)
          if (verify.status !== 200 || (remoteLen > 0 && remoteLen !== plainSize + 16)) {
            throw new Error('云端音频完整性校验失败：服务器接收大小不一致')
          }
          uploaded = true
          break
        }
        if (res.status === 401 || res.status === 403) throw new Error('云端曲库写入凭据无效或无写入权限')
        lastError = new Error(`HTTP ${res.status}${res.errorText ? `：${res.errorText.slice(0, 100)}` : ''}`)
      } catch (err: any) {
        lastError = err
        if (String(err?.message || '').includes('凭据') || String(err?.message || '').includes('权限') || String(err?.message || '').includes('取消')) break
      }
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)))
    }
    if (!uploaded) throw new Error(`云端音频上传失败：${lastError?.message || lastError || '未知错误'}`)
    if (requestId && cancelledUploads.has(requestId)) {
      cancelledUploads.delete(requestId)
      throw new Error('上传已取消')
    }

    const cover = await ensureCoverBlob(session, request.coverDataUrl)
    const now = Date.now()
    const filename =
      String(request.fileName || track.fileName || track.filePath.split('/').pop() || '').trim() || `${track.name || 'audio'}.${ext}`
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
        iv: ivB64,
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
    const saved = await updateManifestWithEntry(session, remote, entry)
    return {
      ok: true,
      entry: saved.manifest.entries.find((e) => e.contentHash === contentHash) || entry,
      deduped: false,
      uploadedBytes: plainSize,
      manifestRevision: saved.manifest.revision,
      updatedAt: saved.manifest.updatedAt
    }
  },

  async ensureAudio(entryId: string): Promise<CloudMusicAudioResult> {
    const session = await mobileCloudSession()
    let entry: CloudMusicEntry | null = null
    const cached = await loadCache(session.accountId)
    entry = cached?.manifest.entries.find((e) => e.id === entryId) || null
    if (!entry) {
      const remote = await fetchManifestRemote(session)
      entry = remote.manifest.entries.find((e) => e.id === entryId) || null
    }
    if (!entry) throw new Error('云端曲库中已不存在该资源，可能已被管理员移除')
    const flightKey = `${session.accountId}:${entry.contentHash}`
    const existingFlight = audioInFlight.get(flightKey)
    if (existingFlight) return existingFlight
    const task = (async (): Promise<CloudMusicAudioResult> => {
      const master = await getMasterKey(session.passphrase)
      const rawKey = await unwrapContentKey(master, entry!.enc.keyWrapped, entry!.enc.keyIv)
      const url = accountUrl(session, entry!.objectPath)
      const res = await PulqueNative.cloudDownloadAudioFile({
        url,
        headers: requestHeaders(session),
        keyB64: bufToB64(rawKey),
        ivB64: entry!.enc.iv,
        contentHash: entry!.contentHash,
        encSize: entry!.enc.encSize,
        plainSize: entry!.enc.plainSize,
        ext: audioExtension(entry!)
      })
      return {
        ok: true,
        path: res.path,
        size: Number(res.size || entry!.enc.plainSize),
        cached: Boolean(res.cached)
      }
    })()
    audioInFlight.set(flightKey, task)
    try {
      return await task
    } finally {
      audioInFlight.delete(flightKey)
    }
  },

  async cover(entryId: string): Promise<CloudMusicCoverResult> {
    const session = await mobileCloudSession()
    const cachedManifest = await loadCache(session.accountId)
    let entry = cachedManifest?.manifest.entries.find((e) => e.id === entryId) || null
    if (!entry) {
      const remote = await fetchManifestRemote(session)
      entry = remote.manifest.entries.find((e) => e.id === entryId) || null
    }
    if (!entry?.cover) return { ok: true, dataUrl: null }
    const hit = coverDataCache.get(entry.cover.hash)
    if (hit) return { ok: true, dataUrl: hit }
    const res = await davRequest(accountUrl(session, cloudMusicCoverPath(entry.cover.hash)), {
      method: 'GET',
      headers: requestHeaders(session),
      timeout: 15_000
    })
    if (res.status !== 200) return { ok: true, dataUrl: null }
    const parsed = parseCoverBlobFile(res.text, entry.cover.hash)
    if (!parsed) return { ok: true, dataUrl: null }
    if (coverDataCache.size > 60) {
      const first = coverDataCache.keys().next().value
      if (first !== undefined) coverDataCache.delete(first)
    }
    coverDataCache.set(parsed.hash, parsed.dataUrl)
    return { ok: true, dataUrl: parsed.dataUrl }
  },

  async deleteEntry(entryId: string): Promise<CloudMusicManifestView> {
    const session = await mobileCloudSession()
    if (!session.isAdmin) throw new Error('仅管理员云账号可以管理云端曲库')
    let current = await fetchManifestRemote(session)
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
        const saved = await putManifestConditional(session, next, current.validator)
        try {
          await davRequest(accountUrl(session, target.objectPath), {
            method: 'DELETE',
            headers: requestHeaders(session)
          })
        } catch {
          // 对象清理失败可忽略，清单移除后不会再被匹配
        }
        return toView(session, saved.manifest, 'remote')
      } catch (err: any) {
        if (err?.message !== 'CLOUD_MANIFEST_CONFLICT') throw err
        current = await fetchManifestRemote(session)
      }
    }
    const cached = await loadCache(session.accountId)
    return toView(session, cached?.manifest || emptyCloudMusicManifest(session.accountId), 'cache')
  },

  async cacheStats(): Promise<{ count: number; bytes: number }> {
    try {
      return await PulqueNative.cloudAudioCacheStats()
    } catch {
      return { count: 0, bytes: 0 }
    }
  },

  async clearCache(): Promise<{ ok: boolean }> {
    try {
      return await PulqueNative.clearCloudAudioCache()
    } catch {
      return { ok: false }
    }
  },

  /** 取消正在进行的云端上传（字节级尽可能立即中断；哈希/等待阶段会在下一个检查点停止） */
  async cancelUpload(requestId?: string): Promise<boolean> {
    const id = String(requestId || '').trim()
    if (!id) return false
    cancelledUploads.add(id)
    try {
      const res = await (PulqueNative as any).cloudCancelUpload?.({ requestId: id })
      return Boolean(res?.cancelled)
    } catch {
      return false
    }
  },

  /** 登录/退出或切换账号时清空会话内存缓存 */
  resetMemoryCache(): void {
    memoryCache = null
    coverDataCache.clear()
    audioInFlight.clear()
  }
}
