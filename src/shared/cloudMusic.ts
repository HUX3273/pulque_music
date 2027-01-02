import type {
  CloudMusicEntry,
  CloudMusicManifest,
  CloudMusicRef,
  SyncCoverBlobRef,
  Track,
  TrackSourceRef
} from './types'
import { toSimplified } from './tradSimp'
import { artistsCompatible, durationWithinTolerance, titlesCompatible } from './localCleanup'
import { isLocalCoverUrl, songIdentityKey } from './cover'

/**
 * PQ音乐 2.0.0 自建云端曲库协议（纯逻辑，主进程 / 移动端 / 渲染层共用）。
 *
 * 存储布局（均位于账号独立目录 Qiyin/accounts/<accountId>/ 下）：
 * - music/manifest.json            加密清单（AES-256-GCM envelope，复用同步口令派生）
 * - music/objects/<sha256>.pqm     内容寻址的加密音频对象（AES-256-GCM，流式上传/下载）
 * - music/covers/<hash>.json       封面 blob（与同步手动封面同格式，按 dataUrl SHA-256 寻址）
 *
 * 设计要点：
 * 1. 音频本体与元数据完全分离，同步载荷只带一个轻量 cloud 引用（entryId/contentHash/syncId），
 *    不会把大体积音频塞进同步 JSON，也不影响原有云同步性能；
 * 2. 内容哈希去重 + 随机内容密钥 + WebDAV 账号主密钥包裹，服务端只存密文；
 * 3. 清单版本(ETag/revision) + 条件写入(If-Match) 防止多端并发上传互相覆盖；
 * 4. 匹配索引全部走 O(1) 哈希映射（entryId/contentHash/syncId/来源引用/歌名+歌手+时长），
 *    模糊匹配用标题 bigram 倒排表召回候选，避免曲库增长后的 O(N) 全表扫描。
 */

export const CLOUD_MUSIC_MANIFEST_VERSION = 1 as const
export const CLOUD_MUSIC_DIR = 'music'
export const CLOUD_MUSIC_MANIFEST_RELATIVE_PATH = 'music/manifest.json'
export const CLOUD_MUSIC_CONTENT_HASH_RE = /^[a-f0-9]{64}$/
export const CLOUD_MUSIC_ENTRY_ID_RE = /^cm_[a-f0-9]{24}$/
export const CLOUD_MUSIC_MAX_ENTRIES = 20_000
/** 自建 WebDAV 云端曲库配额（80GB） */
export const CLOUD_MUSIC_CAPACITY_BYTES = 80 * 1024 * 1024 * 1024

export function cloudMusicManifestRelativePath(): string {
  return CLOUD_MUSIC_MANIFEST_RELATIVE_PATH
}

/** 相对账号目录的对象路径：music/objects/<sha256>.pqm */
export function cloudMusicObjectPath(contentHash: string): string {
  const hash = String(contentHash || '').trim().toLowerCase()
  if (!CLOUD_MUSIC_CONTENT_HASH_RE.test(hash)) throw new Error('无效的云端音频内容哈希')
  return `${CLOUD_MUSIC_DIR}/objects/${hash}.pqm`
}

/** 相对账号目录的封面 blob 路径 */
export function cloudMusicCoverPath(hash: string): string {
  const clean = String(hash || '').trim().toLowerCase()
  if (!CLOUD_MUSIC_CONTENT_HASH_RE.test(clean)) throw new Error('无效的云端封面哈希')
  return `${CLOUD_MUSIC_DIR}/covers/${clean}.json`
}

export function cloudMusicEntryId(contentHash: string): string {
  const hash = String(contentHash || '').trim().toLowerCase()
  if (!CLOUD_MUSIC_CONTENT_HASH_RE.test(hash)) throw new Error('无效的云端音频内容哈希')
  return `cm_${hash.slice(0, 24)}`
}

function base64ByteLength(base64: string): number {
  const clean = String(base64 || '')
  if (!clean || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean) || clean.length % 4 !== 0) return -1
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0
  return (clean.length * 3) / 4 - padding
}

function isBase64OfBytes(value: unknown, expectedBytes: number): boolean {
  if (typeof value !== 'string') return false
  return base64ByteLength(value) === expectedBytes
}

function str(value: unknown, max = 500): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function strList(value: unknown, maxItems = 32, maxLen = 200): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    const s = str(item, maxLen)
    if (s && !out.includes(s)) out.push(s)
    if (out.length >= maxItems) break
  }
  return out
}

function nonNeg(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : 0
}

export function sanitizeCloudMusicRef(raw: unknown): CloudMusicRef | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const entryId = str(r.entryId, 80)
  const contentHash = str(r.contentHash, 80).toLowerCase()
  if (!CLOUD_MUSIC_ENTRY_ID_RE.test(entryId) || !CLOUD_MUSIC_CONTENT_HASH_RE.test(contentHash)) return null
  const syncId = str(r.syncId, 160)
  return {
    entryId,
    contentHash,
    ...(syncId ? { syncId } : {})
  }
}

function sanitizeCloudMusicRefOrThrow(raw: unknown): SyncCoverBlobRef | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const hash = str(r.hash, 80).toLowerCase()
  const mime = str(r.mime, 80).toLowerCase()
  const size = nonNeg(r.size)
  if (!CLOUD_MUSIC_CONTENT_HASH_RE.test(hash) || !/^image\/[a-z0-9.+-]+$/.test(mime) || !size) return null
  return { hash, mime, size, encoding: 'base64' }
}

export function sanitizeCloudMusicEntry(raw: unknown): CloudMusicEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const contentHash = str(r.contentHash, 80).toLowerCase()
  if (!CLOUD_MUSIC_CONTENT_HASH_RE.test(contentHash)) return null
  const id = cloudMusicEntryId(contentHash)
  const expectedObjectPath = cloudMusicObjectPath(contentHash)
  if (r.objectPath !== undefined && str(r.objectPath, 200) !== expectedObjectPath) return null
  const encRaw = r.enc && typeof r.enc === 'object' ? (r.enc as Record<string, unknown>) : null
  if (!encRaw) return null
  if (str(encRaw.alg, 40) !== 'AES-256-GCM') return null
  // AES-GCM 包裹后的 32 字节内容密钥 = 32 字节密文 + 16 字节认证标签
  if (!isBase64OfBytes(encRaw.keyWrapped, 48)) return null
  if (!isBase64OfBytes(encRaw.keyIv, 12)) return null
  if (!isBase64OfBytes(encRaw.iv, 12)) return null
  const plainSize = nonNeg(encRaw.plainSize)
  const encSize = nonNeg(encRaw.encSize)
  if (!plainSize || encSize !== plainSize + 16) return null
  const name = str(r.name, 300) || '未知歌曲'
  const artist = strList(r.artist, 12, 120)
  const album = str(r.album, 300)
  const syncId = str(r.syncId, 160)
  if (!syncId) return null
  const duration = Number.isFinite(Number(r.duration)) ? Math.max(0, Number(r.duration)) : 0
  const picRaw = typeof r.pic === 'string' ? r.pic.trim().slice(0, 4000) : ''
  const pic = picRaw && /^https?:\/\//i.test(picRaw) ? picRaw : null
  const cover = sanitizeCloudMusicRefOrThrow(r.cover)
  const format = str(r.format, 24).toLowerCase() || undefined
  const fileName = str(r.fileName, 300) || undefined
  const aliases = strList(r.aliases, 64, 320)
  const uploadedAt = nonNeg(r.uploadedAt) || Date.now()
  const updatedAt = nonNeg(r.updatedAt) || uploadedAt
  const uploadedBy = str(r.uploadedBy, 80) || undefined
  const quality = str(r.quality, 40) || undefined
  return {
    id,
    contentHash,
    objectPath: expectedObjectPath,
    enc: {
      alg: 'AES-256-GCM',
      keyWrapped: String(encRaw.keyWrapped),
      keyIv: String(encRaw.keyIv),
      iv: String(encRaw.iv),
      plainSize,
      encSize
    },
    name,
    artist: artist.length ? artist : ['未知歌手'],
    album,
    duration,
    ...(format ? { format } : {}),
    ...(nonNeg(r.bitrate) ? { bitrate: nonNeg(r.bitrate) } : {}),
    ...(nonNeg(r.sampleRate) ? { sampleRate: nonNeg(r.sampleRate) } : {}),
    ...(typeof r.lossless === 'boolean' ? { lossless: r.lossless } : {}),
    size: nonNeg(r.size) || plainSize,
    pic,
    ...(cover ? { cover } : {}),
    ...(fileName ? { fileName } : {}),
    syncId,
    ...(aliases.length ? { aliases } : {}),
    uploadedAt,
    ...(uploadedBy ? { uploadedBy } : {}),
    updatedAt,
    ...(quality ? { quality } : {})
  }
}

export interface CloudMusicManifestValidationResult {
  ok: boolean
  manifest?: CloudMusicManifest
  errors: string[]
}

export function validateCloudMusicManifest(raw: unknown, expectedAccountId?: string): CloudMusicManifestValidationResult {
  const errors: string[] = []
  if (!raw || typeof raw !== 'object') return { ok: false, errors: ['云端曲库清单不是对象'] }
  const r = raw as Record<string, unknown>
  if (Number(r.version) !== CLOUD_MUSIC_MANIFEST_VERSION) errors.push(`不支持的云端曲库清单版本：${String(r.version)}`)
  if (typeof r.accountId === 'string' && expectedAccountId && r.accountId !== expectedAccountId) {
    errors.push('云端曲库清单与当前账号不匹配，已拒绝读取')
  }
  if (!Array.isArray(r.entries)) errors.push('云端曲库清单缺少 entries')
  if (errors.length) return { ok: false, errors }
  const byHash = new Map<string, CloudMusicEntry>()
  for (const item of r.entries as unknown[]) {
    const entry = sanitizeCloudMusicEntry(item)
    if (!entry) {
      errors.push('云端曲库包含无效条目')
      continue
    }
    const prev = byHash.get(entry.contentHash)
    if (!prev || entry.updatedAt >= prev.updatedAt) byHash.set(entry.contentHash, entry)
  }
  if (byHash.size > CLOUD_MUSIC_MAX_ENTRIES) {
    return { ok: false, errors: [`云端曲库条目数超过上限（${CLOUD_MUSIC_MAX_ENTRIES}）`] }
  }
  const entries = [...byHash.values()].sort((a, b) => b.uploadedAt - a.uploadedAt)
  const manifest: CloudMusicManifest = {
    version: CLOUD_MUSIC_MANIFEST_VERSION,
    ...(expectedAccountId ? { accountId: expectedAccountId } : typeof r.accountId === 'string' ? { accountId: r.accountId } : {}),
    revision: Math.max(0, Math.floor(Number(r.revision) || 0)),
    updatedAt: nonNeg(r.updatedAt) || entries.reduce((max, e) => Math.max(max, e.updatedAt), 0) || Date.now(),
    entries
  }
  return { ok: errors.length === 0, manifest, errors }
}

export function emptyCloudMusicManifest(accountId?: string): CloudMusicManifest {
  return {
    version: CLOUD_MUSIC_MANIFEST_VERSION,
    ...(accountId ? { accountId } : {}),
    revision: 0,
    updatedAt: 0,
    entries: []
  }
}

// ---------------------------------------------------------------------------
// 索引键规范化（与 renderer normalizeText / localSyncId 的元数据键保持一致）
// ---------------------------------------------------------------------------

export function normalizeCloudText(input: unknown): string {
  return toSimplified(String(input ?? ''))
    .toLowerCase()
    .replace(/[\s\-_·.,，。!！?？'"“”‘’()（）[\]【】《》<>/\\|:：;；~～]/g, '')
}

export function cloudArtistKey(artist: unknown): string {
  const list = Array.isArray(artist) ? artist : [artist]
  return list
    .map((a) => normalizeCloudText(a))
    .filter(Boolean)
    .sort()
    .join('/')
}

function cloudDurationSec(durationMs: unknown): number {
  const n = Number(durationMs || 0)
  return n > 0 ? Math.round(n / 1000) : 0
}

export function cloudMetaKey(track: Pick<Track, 'name' | 'artist' | 'album' | 'duration'>): string {
  return [
    normalizeCloudText(track.name),
    cloudArtistKey(track.artist),
    normalizeCloudText(track.album || ''),
    String(cloudDurationSec(track.duration))
  ].join('|')
}

export function cloudNameArtistKey(track: Pick<Track, 'name' | 'artist'>): string {
  return `${normalizeCloudText(track.name)}|${cloudArtistKey(track.artist)}`
}

export function cloudSourceRefAlias(ref: TrackSourceRef | null | undefined): string {
  if (!ref || !ref.source || ref.source === 'local' || !ref.id) return ''
  const base = `src:${ref.source}:${String(ref.id)}`
  if (ref.source === 'musicfree' && ref.mfPlatform) return `${base}:${String(ref.mfPlatform)}`
  return base
}

export function cloudSourceTrackAlias(track: Track | null | undefined): string {
  if (!track || track.source === 'local' || !track.id) return ''
  const base = `src:${track.source}:${String(track.id)}`
  if (track.source === 'musicfree' && track.mfPlatform) return `${base}:${String(track.mfPlatform)}`
  return base
}

/** 上传时写入清单的匹配别名集合（只记录跨端稳定身份，不含设备路径） */
export function collectCloudAliases(track: Track, syncId: string): string[] {
  const out = new Set<string>()
  const add = (value: string | null | undefined) => {
    const v = String(value || '').trim()
    if (v && v.length <= 320) out.add(v)
  }
  add(syncId)
  add(`sync:${syncId}`)
  const sid = songIdentityKey(track)
  if (sid) add(`song:${sid}`)
  if (track.overrideKey) add(track.overrideKey)
  const srcTrack = cloudSourceTrackAlias(track)
  if (srcTrack) add(srcTrack)
  for (const ref of [track.downloadSource, track.online]) {
    const alias = cloudSourceRefAlias(ref)
    if (alias) add(alias)
  }
  if (track.fileName) add(`file:${normalizeCloudText(track.fileName)}`)
  const meta = cloudMetaKey(track)
  if (meta) add(`meta:${meta}`)
  const na = cloudNameArtistKey(track)
  if (na && na !== '|') add(`na:${na}`)
  return [...out]
}

/** 运行时从任意曲目生成匹配别名（与上传时 collectCloudAliases 的格式一致） */
export function collectCloudLookupAliases(track: Track): string[] {
  const out = new Set<string>()
  const add = (value: string | null | undefined) => {
    const v = String(value || '').trim()
    if (v) out.add(v)
  }
  if (track.cloud?.syncId) {
    add(track.cloud.syncId)
    add(`sync:${track.cloud.syncId}`)
  }
  if (track.id && (track.id.startsWith('local:sync:') || track.id.startsWith('cloud:'))) {
    add(track.id)
    add(`sync:${track.id}`)
  }
  const sid = songIdentityKey(track)
  if (sid) add(`song:${sid}`)
  if (track.overrideKey) add(track.overrideKey)
  const srcTrack = cloudSourceTrackAlias(track)
  if (srcTrack) add(srcTrack)
  for (const ref of [track.downloadSource, track.online]) {
    const alias = cloudSourceRefAlias(ref)
    if (alias) add(alias)
  }
  if (track.fileName) add(`file:${normalizeCloudText(track.fileName)}`)
  const meta = cloudMetaKey(track)
  if (meta) add(`meta:${meta}`)
  const na = cloudNameArtistKey(track)
  if (na && na !== '|') add(`na:${na}`)
  return [...out]
}

// ---------------------------------------------------------------------------
// 曲目物化：把云端清单条目变成可播放的本地/云端统一 Track（source 仍为 local）
// ---------------------------------------------------------------------------

export function materializeCloudTrack(
  entry: CloudMusicEntry,
  base: Partial<Track> | null | undefined,
  options?: { filePath?: string; pic?: string | null }
): Track {
  const b: Partial<Track> = base || {}
  const ref: CloudMusicRef = {
    entryId: entry.id,
    contentHash: entry.contentHash,
    syncId: entry.syncId
  }
  const basePic = typeof b.pic === 'string' ? b.pic.trim() : ''
  const basePicUsable = basePic && (isLocalCoverUrl(basePic) ? Boolean(options?.filePath || b.filePath) : /^https?:\/\//i.test(basePic))
  const pic = options?.pic || (entry.pic && /^https?:\/\//i.test(entry.pic) ? entry.pic : basePicUsable ? basePic : null)
  return {
    ...(b as Track),
    id: entry.syncId,
    source: 'local',
    name: entry.name,
    artist: [...entry.artist],
    album: entry.album,
    duration: entry.duration || b.duration || 0,
    pic,
    format: entry.format || b.format,
    bitrate: entry.bitrate || b.bitrate,
    sampleRate: entry.sampleRate || b.sampleRate,
    lossless: entry.lossless ?? b.lossless,
    size: entry.size,
    fileName: entry.fileName || b.fileName,
    cloud: ref,
    filePath: options?.filePath,
    // 设备私有字段不随云端曲目固化
    mtimeMs: undefined,
    metaVerified: true
  }
}

export function isCloudBoundTrack(track: Track | null | undefined): boolean {
  return Boolean(track && track.cloud && track.cloud.entryId && track.cloud.contentHash)
}

// ---------------------------------------------------------------------------
// 高性能匹配索引
// ---------------------------------------------------------------------------

function titleBigrams(normalizedTitle: string): string[] {
  const chars = Array.from(normalizedTitle)
  if (chars.length <= 1) return chars.length ? [chars[0]] : []
  const out: string[] = []
  for (let i = 0; i < chars.length - 1; i++) out.push(chars[i] + chars[i + 1])
  return out
}

function bigramDice(a: string, b: string): number {
  const ga = titleBigrams(a)
  const gb = titleBigrams(b)
  if (!ga.length || !gb.length) return 0
  const setB = new Map<string, number>()
  for (const g of gb) setB.set(g, (setB.get(g) || 0) + 1)
  let overlap = 0
  const used = new Map<string, number>()
  for (const g of ga) {
    const avail = (setB.get(g) || 0) - (used.get(g) || 0)
    if (avail > 0) {
      overlap++
      used.set(g, (used.get(g) || 0) + 1)
    }
  }
  return (2 * overlap) / (ga.length + gb.length)
}

interface IndexedEntry {
  entry: CloudMusicEntry
  titleNorm: string
  nameArtistKey: string
  metaKey: string
}

export interface CloudMusicFindOptions {
  allowFuzzy?: boolean
  minFuzzyScore?: number
}

export class CloudMusicIndex {
  private readonly entries: CloudMusicEntry[]
  private readonly indexed: IndexedEntry[]
  private readonly byId = new Map<string, CloudMusicEntry>()
  private readonly byHash = new Map<string, CloudMusicEntry>()
  private readonly bySyncId = new Map<string, CloudMusicEntry>()
  private readonly byAlias = new Map<string, CloudMusicEntry>()
  private readonly byMeta = new Map<string, CloudMusicEntry>()
  private readonly byNameArtist = new Map<string, IndexedEntry[]>()
  private readonly byTitle = new Map<string, IndexedEntry[]>()
  private readonly bySong = new Map<string, IndexedEntry[]>()
  private readonly byFile = new Map<string, IndexedEntry[]>()
  private readonly byBigram = new Map<string, number[]>()
  private readonly cache = new Map<string, CloudMusicEntry | null>()

  constructor(manifest: Pick<CloudMusicManifest, 'entries'> | null | undefined) {
    const list = Array.isArray(manifest?.entries) ? manifest!.entries : []
    // 最新上传优先，便于同一 syncId 多次重传时取最新版本
    this.entries = [...list].sort((a, b) => b.updatedAt - a.updatedAt)
    this.indexed = []
    this.entries.forEach((entry, idx) => {
      const titleNorm = normalizeCloudText(entry.name)
      const nameArtistKey = cloudNameArtistKey(entry)
      const metaKey = cloudMetaKey(entry)
      const item: IndexedEntry = { entry, titleNorm, nameArtistKey, metaKey }
      this.indexed.push(item)
      if (!this.byId.has(entry.id)) this.byId.set(entry.id, entry)
      if (!this.byHash.has(entry.contentHash)) this.byHash.set(entry.contentHash, entry)
      if (!this.bySyncId.has(entry.syncId)) this.bySyncId.set(entry.syncId, entry)
      if (!this.byMeta.has(metaKey)) this.byMeta.set(metaKey, entry)
      const naList = this.byNameArtist.get(nameArtistKey)
      if (naList) naList.push(item)
      else this.byNameArtist.set(nameArtistKey, [item])
      const titleList = this.byTitle.get(titleNorm)
      if (titleList) titleList.push(item)
      else if (titleNorm) this.byTitle.set(titleNorm, [item])
      const sidForIndex = songIdentityKey(entry)
      if (sidForIndex) {
        const sidList = this.bySong.get(sidForIndex)
        if (sidList) sidList.push(item)
        else this.bySong.set(sidForIndex, [item])
      }
      if (entry.fileName) {
        const fileKey = normalizeCloudText(entry.fileName)
        if (fileKey) {
          const fileList = this.byFile.get(fileKey)
          if (fileList) fileList.push(item)
          else this.byFile.set(fileKey, [item])
        }
      }
      for (const gram of new Set(titleBigrams(titleNorm))) {
        const posting = this.byBigram.get(gram)
        if (posting) posting.push(idx)
        else this.byBigram.set(gram, [idx])
      }
      const aliases = new Set<string>()
      aliases.add(entry.syncId)
      aliases.add(`sync:${entry.syncId}`)
      const sid = songIdentityKey(entry)
      if (sid) aliases.add(`song:${sid}`)
      aliases.add(`meta:${metaKey}`)
      if (nameArtistKey && nameArtistKey !== '|') aliases.add(`na:${nameArtistKey}`)
      if (entry.fileName) aliases.add(`file:${normalizeCloudText(entry.fileName)}`)
      for (const alias of entry.aliases || []) if (alias) aliases.add(alias)
      for (const alias of aliases) {
        if (!this.byAlias.has(alias)) this.byAlias.set(alias, entry)
      }
    })
  }

  get size(): number {
    return this.entries.length
  }

  all(): CloudMusicEntry[] {
    return this.entries
  }

  byEntryId(entryId: string): CloudMusicEntry | null {
    return this.byId.get(String(entryId || '').trim()) || null
  }

  byContentHash(hash: string): CloudMusicEntry | null {
    return this.byHash.get(String(hash || '').trim().toLowerCase()) || null
  }

  /**
   * 仅封面/展示字段变化的轻量原位替换：不重建别名表、标题/歌手索引与 bigram 倒排，
   * 避免云端曲库加载封面时反复 O(n) 重建索引拖慢主线程。
   */
  patchEntry(updated: CloudMusicEntry): boolean {
    const old = this.byId.get(updated.id)
    if (!old) return false
    this.byId.set(updated.id, updated)
    this.byHash.set(updated.contentHash, updated)
    this.bySyncId.set(updated.syncId, updated)
    for (const item of this.indexed) {
      if (item.entry === old) item.entry = updated
    }
    const listIdx = this.entries.indexOf(old)
    if (listIdx >= 0) this.entries[listIdx] = updated
    for (const [key, value] of this.byAlias) {
      if (value === old) this.byAlias.set(key, updated)
    }
    for (const [key, value] of this.byMeta) {
      if (value === old) this.byMeta.set(key, updated)
    }
    for (const [key, value] of this.byNameArtist) {
      for (const item of value) {
        if (item.entry === old) item.entry = updated
      }
      void key
    }
    for (const [key, value] of this.byTitle) {
      for (const item of value) {
        if (item.entry === old) item.entry = updated
      }
      void key
    }
    for (const list of this.bySong.values()) {
      for (const item of list) {
        if (item.entry === old) item.entry = updated
      }
    }
    for (const list of this.byFile.values()) {
      for (const item of list) {
        if (item.entry === old) item.entry = updated
      }
    }
    this.cache.clear()
    return true
  }

  find(track: Track | null | undefined, options?: CloudMusicFindOptions): CloudMusicEntry | null {
    if (!track || typeof track !== 'object') return null
    const cacheKey = `${track.cloud?.entryId || ''}|${track.cloud?.contentHash || ''}|${track.source}:${track.id}|${track.name}|${(track.artist || []).join('/')}|${track.duration || 0}|${track.album || ''}|${track.overrideKey || ''}|${cloudSourceTrackAlias(track)}|${cloudSourceRefAlias(track.downloadSource)}|${cloudSourceRefAlias(track.online)}|${track.fileName || ''}|f${options?.allowFuzzy === false ? 0 : 1}:${options?.minFuzzyScore ?? ''}`
    if (this.cache.has(cacheKey)) return this.cache.get(cacheKey) || null
    const result = this.findUncached(track, options)
    if (this.cache.size > 512) {
      const first = this.cache.keys().next().value
      if (first !== undefined) this.cache.delete(first)
    }
    this.cache.set(cacheKey, result)
    return result
  }

  private findUncached(track: Track, options?: CloudMusicFindOptions): CloudMusicEntry | null {
    if (track.cloud?.entryId) {
      const direct = this.byId.get(track.cloud.entryId) || this.byHash.get(track.cloud.contentHash)
      if (direct) return direct
      // 明确绑定了已不存在的云端条目：不再模糊匹配到另一首歌，交由旧逻辑兜底
      return null
    }
    // 强别名（syncId / 来源 ref / meta 等）直接命中；na:/song:/file: 只作为弱线索放到后面做
    // 歌手、歌名、时长联合校验，避免同名歌曲（例如多首 Superstar）仅凭文件名/弱别名误配到另一首云端音源。
    for (const alias of collectCloudLookupAliases(track)) {
      if (alias.startsWith('na:') || alias.startsWith('song:') || alias.startsWith('file:')) continue
      const hit = this.byAlias.get(alias)
      if (!hit) continue
      return hit
    }
    const metaKey = cloudMetaKey(track)
    const exactMeta = this.byMeta.get(metaKey)
    if (exactMeta && durationWithinTolerance(track.duration, exactMeta.duration)) return exactMeta
    const songId = songIdentityKey(track)
    if (songId) {
      const fromSong = this.pickCompatible(this.bySong.get(songId), track)
      if (fromSong) return fromSong
    }
    const na = cloudNameArtistKey(track)
    if (na && na !== '|') {
      const candidates = this.byNameArtist.get(na)
      const picked = this.pickByDuration(candidates, track)
      if (picked) return picked.entry
    }
    const titleNorm = normalizeCloudText(track.name)
    if (!titleNorm || options?.allowFuzzy === false) return null
    const titleCandidates = this.byTitle.get(titleNorm)
    const fromTitle = this.pickCompatible(titleCandidates, track)
    if (fromTitle) return fromTitle
    // 模糊召回：标题 bigram 倒排计数，只对共享 >=2（短标题 >=1）个 gram 的候选做精排
    const grams = [...new Set(titleBigrams(titleNorm))]
    if (!grams.length) return null
    const scores = new Map<number, number>()
    for (const gram of grams) {
      const posting = this.byBigram.get(gram)
      if (!posting) continue
      for (const idx of posting) scores.set(idx, (scores.get(idx) || 0) + 1)
    }
    if (!scores.size) return null
    const minShared = grams.length <= 2 ? 1 : 2
    const shortlist = [...scores.entries()]
      .filter(([, count]) => count >= minShared)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 32)
    const minScore = options?.minFuzzyScore ?? 0.62
    let best: { entry: CloudMusicEntry; score: number } | null = null
    for (const [idx] of shortlist) {
      const item = this.indexed[idx]
      if (!item || !durationWithinTolerance(track.duration, item.entry.duration)) continue
      if (!artistsCompatible(track.artist, item.entry.artist)) continue
      const similarity = bigramDice(titleNorm, item.titleNorm)
      if (similarity < minScore) continue
      const durationBonus = track.duration && item.entry.duration
        ? Math.max(0, 1 - Math.abs(track.duration - item.entry.duration) / Math.max(track.duration, item.entry.duration))
        : 0.5
      const artistBonus = this.artistExactScore(track, item.entry) * 0.04
      const score = similarity + durationBonus * 0.08 + artistBonus
      if (!best || score > best.score) best = { entry: item.entry, score }
    }
    if (best) return best.entry

    // 最后才尝试文件名别名：必须同时通过歌手兼容 + 歌名兼容 + 时长容差，防止同名文件误导到别首歌
    if (track.fileName) {
      const fileKey = normalizeCloudText(track.fileName)
      const fileCandidates = fileKey ? this.byFile.get(fileKey) : undefined
      if (fileCandidates?.length) {
        let fileBest: { item: IndexedEntry; artistScore: number; diff: number } | null = null
        for (const item of fileCandidates) {
          const entry = item.entry
          if (!durationWithinTolerance(track.duration, entry.duration)) continue
          if (!artistsCompatible(track.artist, entry.artist)) continue
          if (track.name && !titlesCompatible(track.name, entry.name, track.artist, entry.artist)) continue
          const artistScore = this.artistExactScore(track, entry)
          const diff =
            track.duration && entry.duration
              ? Math.abs(track.duration - entry.duration)
              : Number.MAX_SAFE_INTEGER / 2
          if (
            !fileBest ||
            artistScore > fileBest.artistScore ||
            (artistScore === fileBest.artistScore && diff < fileBest.diff)
          ) {
            fileBest = { item, artistScore, diff }
          }
        }
        if (fileBest) return fileBest.item.entry
      }
    }
    return null
  }

  private artistExactScore(track: Track, entry: CloudMusicEntry): number {
    const a = cloudArtistKey(track.artist)
    const b = cloudArtistKey(entry.artist)
    if (!a || !b || a === '未知歌手' || b === '未知歌手') return 0
    return a === b ? 2 : 1
  }

  private pickByDuration(candidates: IndexedEntry[] | undefined, track: Track): IndexedEntry | null {
    if (!candidates?.length) return null
    // 同名同歌手多版本（录音室/Live）必须时长兼容；多候选取时长最接近者
    let best: { item: IndexedEntry; diff: number } | null = null
    for (const item of candidates) {
      if (!durationWithinTolerance(track.duration, item.entry.duration)) continue
      const diff =
        track.duration && item.entry.duration
          ? Math.abs(track.duration - item.entry.duration)
          : Number.MAX_SAFE_INTEGER / 2
      if (!best || diff < best.diff) best = { item, diff }
    }
    return best ? best.item : null
  }

  private pickCompatible(candidates: IndexedEntry[] | undefined, track: Track): CloudMusicEntry | null {
    if (!candidates?.length) return null
    let best: { item: IndexedEntry; artistScore: number; diff: number } | null = null
    for (const item of candidates) {
      if (!durationWithinTolerance(track.duration, item.entry.duration)) continue
      if (!artistsCompatible(track.artist, item.entry.artist)) continue
      if (!titlesCompatible(track.name || '', item.entry.name, track.artist, item.entry.artist)) continue
      const artistScore = this.artistExactScore(track, item.entry)
      const diff =
        track.duration && item.entry.duration
          ? Math.abs(track.duration - item.entry.duration)
          : Number.MAX_SAFE_INTEGER / 2
      if (
        !best ||
        artistScore > best.artistScore ||
        (artistScore === best.artistScore && diff < best.diff)
      ) {
        best = { item, artistScore, diff }
      }
    }
    return best ? best.item.entry : null
  }
}

/** 清单合并（上传并发重试时使用）：相同内容哈希只保留一条并合并别名，取较新的元数据 */
export function mergeCloudMusicEntry(
  manifest: CloudMusicManifest,
  incoming: CloudMusicEntry,
  now = Date.now()
): CloudMusicManifest {
  const existing = manifest.entries.find((e) => e.contentHash === incoming.contentHash)
  let entries: CloudMusicEntry[]
  if (existing) {
    const aliases = [...new Set([...(existing.aliases || []), ...(incoming.aliases || [])])]
    const merged: CloudMusicEntry = {
      ...existing,
      ...incoming,
      uploadedAt: existing.uploadedAt || incoming.uploadedAt,
      aliases,
      updatedAt: Math.max(existing.updatedAt, incoming.updatedAt, now)
    }
    entries = manifest.entries.map((e) => (e.contentHash === incoming.contentHash ? merged : e))
  } else {
    entries = [incoming, ...manifest.entries]
  }
  return {
    ...manifest,
    revision: manifest.revision + 1,
    updatedAt: Math.max(now, incoming.updatedAt),
    entries
  }
}

export function totalCloudMusicBytes(entries: CloudMusicEntry[] | null | undefined): number {
  let total = 0
  for (const entry of entries || []) total += Number(entry?.size || 0) || 0
  return total
}
