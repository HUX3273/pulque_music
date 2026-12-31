import { useSyncExternalStore } from 'react'
import { songIdentityKey } from '@shared/cover'
import type { Track } from '@shared/types'
import { clearBestCoverCacheMemory } from './coverResolver'

/**
 * 封面离线缓存（1.7.19）
 *
 * 存储分层：
 * - 文件本体：Android 写入应用私有 filesDir/cover-cache（原生 OkHttp 下载 + 文件锁/原子写），
 *   桌面端写入 userData/cover-cache（主进程下载），WebView 统一用本地 URL 展示；
 * - 元数据索引：localStorage 持久化（记录 sourceUrl / 本地地址 / 字节数 / 来源 / 访问时间），
 *   冷启动即可同步命中本地文件，不依赖网络；
 * - 缓存键：按歌曲身份 key 区分 base（音源封面）与 manual（用户手动封面）两个版本。
 *
 * 冲突优先级（业界成熟方案：显式来源分层 + stale-while-revalidate）：
 *   1. 用户手动封面（manual，最高优先级，云端同步 coverOverrides）
 *   2. 本地歌曲内嵌/同目录封面（embedded，本地资源自带的真实封面，不被线上缓存覆盖）
 *   3. 已落盘的 base 封面缓存（离线优先，源地址变化时先展示旧缓存再后台刷新）
 *   4. 在线音源封面 URL（track.pic / src）
 *   5. 失败后的兜底：旧 manual 缓存、旧 base 缓存（均标注来源，避免错用）
 *
 * 淘汰：base 缓存按 LRU 控制条数/总大小，manual 缓存不自动淘汰；
 * 用户更换手动封面时立即删除旧 manual 文件并缓存新封面；清除「封面缓存」不删除手动封面设置。
 */

const INDEX_KEY = 'qiyin.cover_cache_index_v2'
const MAX_TOTAL_BYTES = 180 * 1024 * 1024
const MAX_BASE_ENTRIES = 400

export interface CoverCacheAsset {
  sourceUrl: string
  localUrl: string
  filePath: string
  bytes: number
  mime: string
  updatedAt: number
  lastAccessAt: number
}

export interface CoverTrackCacheEntry {
  base?: CoverCacheAsset
  manual?: CoverCacheAsset
}

type CoverIndex = Record<string, CoverTrackCacheEntry>

export interface CoverCacheStats {
  tracks: number
  files: number
  bytes: number
  manual: number
}

export type CoverOrigin = 'manual' | 'embedded' | 'base' | 'fallback'

export interface CoverPlanItem {
  url: string
  origin: CoverOrigin
  cached: boolean
}

export interface CoverCacheTask {
  variant: 'base' | 'manual'
  key: string
  url: string
}

export interface CoverPlan {
  items: CoverPlanItem[]
  tasks: CoverCacheTask[]
}

interface CoverCacheBridge {
  cache: (options: { key: string; url?: string; dataBase64?: string; mime?: string }) => Promise<any>
  delete: (options: { key?: string; filePath?: string }) => Promise<any>
  stats?: () => Promise<{ count?: number; bytes?: number }>
  clear: () => Promise<any>
}

const EMPTY_INDEX: CoverIndex = {}
let index: CoverIndex = EMPTY_INDEX
let indexLoaded = false
let version = 0
let pendingCount = 0
let generation = 0
let saveTimer = 0
const keyVersions = new Map<string, number>()
const keyListeners = new Map<string, Set<() => void>>()
const listeners = new Set<() => void>()
const inflight = new Map<string, Promise<string>>()

// 封面下载并发上限：列表快速滚动时只保留少量活跃请求，其余排队并让出主线程
const MAX_CACHE_CONCURRENCY = 3
let activeCacheJobs = 0
const cacheWaiters: Array<() => void> = []

function acquireCacheSlot(highPriority = false): Promise<void> {
  if (activeCacheJobs < MAX_CACHE_CONCURRENCY) {
    activeCacheJobs += 1
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    const grant = () => {
      activeCacheJobs += 1
      resolve()
    }
    if (highPriority) cacheWaiters.unshift(grant)
    else cacheWaiters.push(grant)
  })
}

function releaseCacheSlot(): void {
  activeCacheJobs = Math.max(0, activeCacheJobs - 1)
  const next = cacheWaiters.shift()
  if (next) next()
}

function bridge(): CoverCacheBridge | null {
  if (typeof window === 'undefined') return null
  const api = (window as any).pulque?.coverCache
  if (api && typeof api.cache === 'function' && typeof api.delete === 'function' && typeof api.clear === 'function') {
    return api as CoverCacheBridge
  }
  return null
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

function loadIndex(): void {
  if (indexLoaded) return
  indexLoaded = true
  const storage = safeStorage()
  if (!storage) return
  try {
    const raw = storage.getItem(INDEX_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object') index = parsed as CoverIndex
  } catch {
    index = {}
  }
}

function saveIndex(): void {
  const storage = safeStorage()
  if (!storage) return
  try {
    const keys = Object.keys(index)
    if (!keys.length) storage.removeItem(INDEX_KEY)
    else storage.setItem(INDEX_KEY, JSON.stringify(index))
  } catch {
    // 隐私模式/存储满时保持内存索引可用
  }
}

function safeCall(fn: () => void): void {
  try {
    fn()
  } catch {
    // 忽略单个订阅者异常
  }
}

function scheduleSave(): void {
  if (saveTimer || typeof window === 'undefined') return
  saveTimer = window.setTimeout(() => {
    saveTimer = 0
    saveIndex()
  }, 260)
}

function notifyKey(key: string): void {
  if (!key) return
  keyVersions.set(key, (keyVersions.get(key) || 0) + 1)
  const set = keyListeners.get(key)
  if (!set) return
  set.forEach(safeCall)
}

/**
 * 通知缓存变化。
 * - keys 为具体 key 列表：只让对应歌曲的 Cover 重新解析（避免列表所有封面一起重渲染）
 * - keys 省略：广播全部已订阅歌曲（清除全部缓存、索引重置等）
 */
function emit(keys?: string[] | null): void {
  version += 1
  if (keys == null) {
    for (const key of keyListeners.keys()) notifyKey(key)
  } else {
    for (const key of keys) notifyKey(key)
  }
  listeners.forEach(safeCall)
  scheduleSave()
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** 供 React 订阅缓存索引版本；索引变化时触发重新解析（设置页占用统计、清除按钮等）。 */
export function useCoverCacheVersion(): number {
  return useSyncExternalStore(subscribe, () => version, () => version)
}

/** 单曲级订阅：只有该歌曲的封面缓存变化时才触发对应 Cover 重渲染。 */
export function subscribeCoverKey(key: string, fn: () => void): () => void {
  if (!key) return () => undefined
  let set = keyListeners.get(key)
  if (!set) {
    set = new Set()
    keyListeners.set(key, set)
  }
  set.add(fn)
  return () => {
    const current = keyListeners.get(key)
    if (!current) return
    current.delete(fn)
    if (!current.size) keyListeners.delete(key)
  }
}

export function getCoverKeyVersion(key: string): number {
  return key ? keyVersions.get(key) || 0 : 0
}

export function coverCacheKey(track: Pick<Track, 'source' | 'id' | 'name' | 'artist'> | null | undefined): string {
  if (!track) return ''
  const identity = songIdentityKey(track as any)
  if (identity) return `song:${identity}`
  if (track.id) return `${track.source}:${track.id}`
  return ''
}

/** 判断是否为本地资源封面（本地内嵌/同目录/已转换的 Capacitor 本地文件等）。 */
export function isLocalCoverUrl(url: string | null | undefined): boolean {
  const value = String(url || '').trim()
  if (!value) return false
  if (/^(data:image\/|blob:|file:|content:)/i.test(value)) return true
  if (/^(pulque|qiyin):\/\/cover\//i.test(value)) return true
  if (/_capacitor_(?:file|content)_\//i.test(value)) return true
  return false
}

export function isRemoteCoverUrl(url: string | null | undefined): boolean {
  const value = String(url || '').trim()
  return /^https?:\/\//i.test(value) && !isLocalCoverUrl(value)
}

function hashString(input: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}

function withVersion(url: string, stamp: number): string {
  if (!url || !stamp) return url
  if (/^data:/i.test(url)) return url
  return `${url}${url.includes('?') ? '&' : '?'}v=${stamp}`
}

function normalizeUrl(url: string | null | undefined): string {
  return String(url || '').trim()
}

function ensureEntry(key: string): CoverTrackCacheEntry {
  loadIndex()
  if (!index[key]) index[key] = {}
  return index[key]
}

function deleteAssetFile(asset: CoverCacheAsset | undefined | null): void {
  if (!asset) return
  const api = bridge()
  if (!api) return
  if (asset.filePath) {
    try {
      Promise.resolve(api.delete({ filePath: asset.filePath })).catch(() => undefined)
    } catch {
      // ignore
    }
  }
}

function computeStats(): CoverCacheStats {
  loadIndex()
  let tracks = 0
  let files = 0
  let bytes = 0
  let manual = 0
  for (const entry of Object.values(index)) {
    let hasFile = false
    if (entry.base?.localUrl && entry.base.bytes > 0) {
      files += 1
      bytes += entry.base.bytes
      hasFile = true
    }
    if (entry.manual?.localUrl && entry.manual.bytes > 0) {
      files += 1
      bytes += entry.manual.bytes
      manual += 1
      hasFile = true
    }
    if (hasFile) tracks += 1
  }
  return { tracks, files, bytes, manual }
}

export function getCoverCacheStats(): CoverCacheStats {
  return computeStats()
}

/**
 * 以磁盘真实文件为准的封面缓存统计（优先读取原生 coverCacheStats）。
 * JS 索引可能因历史版本、写入中断或外部清理与磁盘不一致，设置页展示与清理提示统一使用本函数。
 */
export async function getCoverCacheStatsAsync(): Promise<CoverCacheStats> {
  const local = computeStats()
  const api = bridge()
  if (api && typeof api.stats === 'function') {
    try {
      const real = await api.stats()
      if (
        real &&
        typeof real.count === 'number' &&
        typeof real.bytes === 'number' &&
        Number.isFinite(real.count) &&
        Number.isFinite(real.bytes)
      ) {
        const files = Math.max(0, Math.round(real.count))
        return {
          ...local,
          tracks: files > 0 ? local.tracks : 0,
          files,
          bytes: Math.max(0, Math.round(real.bytes))
        }
      }
    } catch {
      // 原生统计不可用时回退索引统计
    }
  }
  return local
}

/** 立即按 LRU 上限清理封面缓存并移除失效索引，返回释放的文件数与字节数（手动封面保留）。 */
export function pruneCoverCacheNow(): { removedFiles: number; freedBytes: number } {
  loadIndex()
  const before = computeStats()
  // 清理没有本地文件/来源地址的失效索引项
  for (const [key, entry] of Object.entries(index)) {
    if (!entry) {
      delete index[key]
      continue
    }
    if (entry.base && (!entry.base.localUrl || !entry.base.bytes)) {
      if (entry.base.filePath) {
        const api = bridge()
        if (api) Promise.resolve(api.delete({ filePath: entry.base.filePath })).catch(() => undefined)
      }
      delete entry.base
    }
    if (entry.manual && (!entry.manual.localUrl || !entry.manual.bytes)) {
      if (entry.manual.filePath) {
        const api = bridge()
        if (api) Promise.resolve(api.delete({ filePath: entry.manual.filePath })).catch(() => undefined)
      }
      delete entry.manual
    }
    if (!entry.base && !entry.manual) delete index[key]
  }
  pruneIndex()
  saveIndex()
  const after = computeStats()
  if (before.files !== after.files || before.bytes !== after.bytes) emit(null)
  return {
    removedFiles: Math.max(0, before.files - after.files),
    freedBytes: Math.max(0, before.bytes - after.bytes)
  }
}

function pruneIndex(): string[] {
  loadIndex()
  const removedPaths: string[] = []
  const baseEntries: { key: string; asset: CoverCacheAsset }[] = []
  let totalBytes = 0
  for (const [key, entry] of Object.entries(index)) {
    if (entry.base?.localUrl) {
      totalBytes += entry.base.bytes || 0
      baseEntries.push({ key, asset: entry.base })
    }
    if (entry.manual?.localUrl) totalBytes += entry.manual.bytes || 0
  }
  baseEntries.sort((a, b) => (a.asset.lastAccessAt || 0) - (b.asset.lastAccessAt || 0))
  let baseCount = baseEntries.length
  for (const item of baseEntries) {
    if (totalBytes <= MAX_TOTAL_BYTES && baseCount <= MAX_BASE_ENTRIES) break
    const entry = index[item.key]
    if (!entry?.base) continue
    if (entry.base.filePath) removedPaths.push(entry.base.filePath)
    totalBytes -= entry.base.bytes || 0
    baseCount -= 1
    delete entry.base
    if (!entry.manual) delete index[item.key]
  }
  for (const removed of removedPaths) {
    const api = bridge()
    if (api) Promise.resolve(api.delete({ filePath: removed })).catch(() => undefined)
  }
  return removedPaths
}

function persist(shouldPrune = true, keys?: string[] | null): void {
  if (shouldPrune) pruneIndex()
  emit(keys)
}

function decodeDataUrl(url: string): { dataBase64: string; mime: string } | null {
  const match = /^data:([^;,]*)?(;base64)?,([\s\S]*)$/i.exec(url)
  if (!match) return null
  const mime = match[1] || 'image/jpeg'
  if (!match[2]) return null
  return { dataBase64: match[3].replace(/\s+/g, ''), mime }
}

async function cacheIntoStore(fileKey: string, url: string): Promise<CoverCacheAsset | null> {
  const api = bridge()
  if (!api) return null
  const options: { key: string; url?: string; dataBase64?: string; mime?: string } = { key: fileKey }
  if (url.startsWith('data:')) {
    const decoded = decodeDataUrl(url)
    if (!decoded) return null
    options.dataBase64 = decoded.dataBase64
    options.mime = decoded.mime
  } else if (isRemoteCoverUrl(url)) {
    options.url = url
  } else {
    return null
  }
  try {
    const res = await api.cache(options)
    if (!res || !res.localUrl) return null
    const now = Date.now()
    return {
      sourceUrl: url,
      localUrl: withVersion(String(res.localUrl), now),
      filePath: String(res.filePath || ''),
      bytes: Math.max(0, Number(res.bytes) || 0),
      mime: String(res.mime || options.mime || 'image/jpeg'),
      updatedAt: now,
      lastAccessAt: now
    }
  } catch {
    return null
  }
}

async function cacheLimited(
  fileKey: string,
  url: string,
  highPriority: boolean
): Promise<CoverCacheAsset | null> {
  await acquireCacheSlot(highPriority)
  try {
    return await cacheIntoStore(fileKey, url)
  } finally {
    releaseCacheSlot()
  }
}

/** 缓存 base（音源封面）。 */
export function ensureBaseCoverCached(key: string, url: string): Promise<string> {
  const normalized = normalizeUrl(url)
  if (!key || !isRemoteCoverUrl(normalized)) return Promise.resolve('')
  loadIndex()
  const existing = index[key]?.base
  if (existing?.localUrl && existing.sourceUrl === normalized) return Promise.resolve(existing.localUrl)
  const dedupeKey = `base|${key}|${hashString(normalized)}`
  const hit = inflight.get(dedupeKey)
  if (hit) return hit
  const gen = generation
  const task = (async () => {
    try {
      const asset = await cacheLimited(`base:${key}:${hashString(normalized)}`, normalized, false)
      if (!asset) return ''
      if (gen !== generation) {
        deleteAssetFile(asset)
        return ''
      }
      const entry = ensureEntry(key)
      const prev = entry.base
      if (prev && prev.filePath && prev.filePath !== asset.filePath) deleteAssetFile(prev)
      if (prev && prev.filePath === asset.filePath) {
        // 同一文件被覆盖：保留新的时间戳/URL 版本
      }
      entry.base = asset
      persist(true, [key])
      return asset.localUrl
    } finally {
      inflight.delete(dedupeKey)
    }
  })()
  inflight.set(dedupeKey, task)
  return task
}

/** 缓存 manual（用户手动选择的封面）。更换 URL 时会先删除旧文件；请求返回时若发现已被改选则丢弃结果。 */
export function ensureManualCoverCached(key: string, url: string): Promise<string> {
  const normalized = normalizeUrl(url)
  if (!key || !normalized) return Promise.resolve('')
  if (isLocalCoverUrl(normalized) && !normalized.startsWith('data:image/')) return Promise.resolve(normalized)
  if (!normalized.startsWith('data:image/') && !isRemoteCoverUrl(normalized)) return Promise.resolve('')
  loadIndex()
  const entry = ensureEntry(key)
  if (!entry.manual || entry.manual.sourceUrl !== normalized) {
    const prev = entry.manual
    if (prev && prev.sourceUrl !== normalized) {
      deleteAssetFile(prev)
      delete entry.manual
      persist(false, [key])
    }
    // 先登记期望的 manual 地址，便于并发旧请求返回时识别自己已过期；本地文件就绪后再写入 localUrl。
    entry.manual = {
      sourceUrl: normalized,
      localUrl: '',
      filePath: '',
      bytes: 0,
      mime: '',
      updatedAt: Date.now(),
      lastAccessAt: Date.now()
    }
  } else if (entry.manual.localUrl) {
    return Promise.resolve(entry.manual.localUrl)
  }
  const dedupeKey = `manual|${key}|${hashString(normalized)}`
  const hit = inflight.get(dedupeKey)
  if (hit) return hit
  const gen = generation
  const task = (async () => {
    try {
      const asset = await cacheLimited(`manual:${key}:${hashString(normalized)}`, normalized, true)
      if (!asset) {
        // 失败时保留 sourceUrl（解析器仍可直接展示在线地址并稍后重试），不留下空本地地址
        const cur = index[key]
        if (cur?.manual && cur.manual.sourceUrl === normalized && !cur.manual.localUrl) {
          cur.manual.bytes = 0
        }
        return ''
      }
      if (gen !== generation) {
        deleteAssetFile(asset)
        return ''
      }
      const cur = index[key]
      if (!cur?.manual || cur.manual.sourceUrl !== normalized) {
        // 下载期间用户已改选其他封面：删除这次过期的缓存文件，不覆盖新设置
        deleteAssetFile(asset)
        return ''
      }
      cur.manual = asset
      persist(true, [key])
      return asset.localUrl
    } finally {
      inflight.delete(dedupeKey)
    }
  })()
  inflight.set(dedupeKey, task)
  return task
}

export function runCoverCacheTask(task: CoverCacheTask): Promise<string> {
  if (task.variant === 'manual') return ensureManualCoverCached(task.key, task.url)
  return ensureBaseCoverCached(task.key, task.url)
}

/**
 * 生成当前歌曲封面的候选加载顺序（纯函数）。
 * 同一时刻既有本地/缓存可用时优先返回本地地址；所有远程地址都附带后台缓存任务。
 */
export function resolveCoverPlan(
  track: Pick<Track, 'source' | 'id' | 'name' | 'artist' | 'pic'> | null | undefined,
  src?: string | null,
  manualUrl?: string | null
): CoverPlan {
  loadIndex()
  const items: CoverPlanItem[] = []
  const tasks: CoverCacheTask[] = []
  const seen = new Set<string>()
  const taskSeen = new Set<string>()
  const push = (url: string, origin: CoverOrigin, cached: boolean): void => {
    const value = normalizeUrl(url)
    if (!value || seen.has(value)) return
    seen.add(value)
    items.push({ url: value, origin, cached })
  }
  const addTask = (variant: 'base' | 'manual', key: string, url: string): void => {
    if (!key) return
    const id = `${variant}|${key}|${url}`
    if (taskSeen.has(id)) return
    taskSeen.add(id)
    tasks.push({ variant, key, url })
  }

  const key = coverCacheKey(track)
  const entry = key ? index[key] : undefined
  const manual = normalizeUrl(manualUrl)
  const trackPic = normalizeUrl(track?.pic)
  const srcUrl = normalizeUrl(src)

  // 1) 用户手动封面
  let staleManual = ''
  if (manual) {
    const cachedManual = entry?.manual
    if (cachedManual?.localUrl && cachedManual.sourceUrl === manual) {
      push(cachedManual.localUrl, 'manual', true)
    } else if (cachedManual?.localUrl) {
      staleManual = cachedManual.localUrl
    }
    if (!isLocalCoverUrl(manual) || manual.startsWith('data:image/')) {
      push(manual, 'manual', isLocalCoverUrl(manual))
      if (key) addTask('manual', key, manual)
    } else {
      push(manual, 'manual', true)
    }
  }

  // 2) 本地歌曲内嵌/同目录封面（本地资源自带的封面优先于线上缓存）
  let embedded = ''
  if (track?.source === 'local' && trackPic && isLocalCoverUrl(trackPic)) embedded = trackPic
  if (!embedded && track?.source === 'local' && srcUrl && isLocalCoverUrl(srcUrl)) embedded = srcUrl
  if (embedded) push(embedded, 'embedded', true)

  // 3) 音源封面（先缓存，后在线；本地内嵌存在时只作为兜底，不主动缓存线上封面）
  const baseUrl = trackPic || srcUrl
  if (baseUrl && baseUrl !== embedded) {
    if (isLocalCoverUrl(baseUrl)) {
      push(baseUrl, 'base', true)
    } else if (isRemoteCoverUrl(baseUrl)) {
      const cachedBase = entry?.base
      if (cachedBase?.localUrl) push(cachedBase.localUrl, 'base', true)
      push(baseUrl, 'base', false)
      if (key && !embedded) {
        const cacheFresh = Boolean(cachedBase?.localUrl && cachedBase.sourceUrl === baseUrl)
        if (!cacheFresh) addTask('base', key, baseUrl)
      }
    }
  }

  // 4) src 备用地址（与 track.pic 不同时追加）
  if (srcUrl && srcUrl !== baseUrl && srcUrl !== embedded) {
    if (isLocalCoverUrl(srcUrl)) push(srcUrl, 'fallback', true)
    else if (isRemoteCoverUrl(srcUrl)) push(srcUrl, 'fallback', false)
  }

  // 5) 旧手动封面缓存兜底（源地址已变化/离线时比破图更可靠，排在正常候选之后）
  if (staleManual) push(staleManual, 'manual', true)

  return { items, tasks }
}

/** 本地缓存文件损坏/丢失时清理该条索引，触发重新解析并用在线地址回填。 */
export function reportBrokenCoverUrl(track: Pick<Track, 'source' | 'id' | 'name' | 'artist'> | null | undefined, url: string): void {
  const key = coverCacheKey(track)
  if (!key) return
  loadIndex()
  const entry = index[key]
  if (!entry) return
  const normalized = normalizeUrl(url)
  let changed = false
  if (entry.base?.localUrl === normalized) {
    deleteAssetFile(entry.base)
    entry.base = undefined
    changed = true
  }
  if (entry.manual?.localUrl === normalized) {
    deleteAssetFile(entry.manual)
    // 保留 sourceUrl，让用户手动封面能够重新下载，而不是回退到音源封面
    entry.manual = {
      sourceUrl: entry.manual.sourceUrl,
      localUrl: '',
      filePath: '',
      bytes: 0,
      mime: '',
      updatedAt: Date.now(),
      lastAccessAt: Date.now()
    }
    changed = true
  }
  if (!entry.base && !entry.manual) delete index[key]
  if (changed) persist(false, [key])
}

/**
 * 设置/更换/还原手动封面：
 * - 更换为新的 URL：立即删除旧 manual 缓存文件并自动下载缓存新封面；
 * - 还原为音源封面（url = null/''）：删除 manual 缓存，恢复本地内嵌/音源缓存优先级。
 */
export async function setManualCover(
  track: Pick<Track, 'source' | 'id' | 'name' | 'artist'> | null | undefined,
  url: string | null | undefined
): Promise<void> {
  const key = coverCacheKey(track)
  if (!key) return
  loadIndex()
  const entry = ensureEntry(key)
  const nextUrl = normalizeUrl(url)
  const prev = entry.manual
  if (prev && (!nextUrl || prev.sourceUrl !== nextUrl)) {
    deleteAssetFile(prev)
    delete entry.manual
    if (!entry.base) delete index[key]
    persist(false, [key])
  }
  if (!nextUrl) return
  await ensureManualCoverCached(key, nextUrl)
}

/** 云端覆盖同步后对齐本地封面缓存：删除被替换/取消的旧手动缓存，补缓存新的手动封面。 */
export function reconcileCoverOverrides(overrides: Record<string, { url?: string } | undefined> | null | undefined): void {
  loadIndex()
  const map = overrides || {}
  let changed = false
  const changedKeys: string[] = []
  const ensureQueue: { key: string; url: string }[] = []
  for (const key of Object.keys(index)) {
    const entry = index[key]
    const wanted = normalizeUrl(map[key]?.url)
    const prev = entry?.manual
    if (prev && prev.sourceUrl !== wanted) {
      deleteAssetFile(prev)
      delete entry.manual
      if (!entry.base) delete index[key]
      changed = true
      changedKeys.push(key)
    }
    if (wanted) ensureQueue.push({ key, url: wanted })
  }
  for (const [key, override] of Object.entries(map)) {
    const wanted = normalizeUrl(override?.url)
    if (!wanted) continue
    if (!index[key]) {
      // 远端新增的 coverOverride：延迟到 resolve/ensure 时缓存，避免启动时集中下载过多
      continue
    }
    ensureQueue.push({ key, url: wanted })
  }
  if (changed) persist(false, changedKeys)
  const seen = new Set<string>()
  for (const item of ensureQueue) {
    const id = `${item.key}|${item.url}`
    if (seen.has(id)) continue
    seen.add(id)
    // 只补缓存已有 manual 索引但缺本地文件的情况；真正新增封面由 Cover 展示时触发
    const entry = index[item.key]
    if (entry?.manual && entry.manual.sourceUrl === item.url && !entry.manual.localUrl) {
      ensureManualCoverCached(item.key, item.url).catch(() => undefined)
    }
  }
}

/** 清除全部封面缓存文件并重置索引；手动封面 URL 设置保留，后续展示时按需重新缓存。 */
export async function clearAllCoverCache(): Promise<CoverCacheStats> {
  generation += 1
  inflight.clear()
  if (saveTimer && typeof window !== 'undefined') {
    window.clearTimeout(saveTimer)
    saveTimer = 0
  }
  const api = bridge()
  if (api) {
    try {
      await api.clear()
    } catch {
      // 即使原生清理失败也重置 JS 索引并尝试逐条删除
      for (const entry of Object.values(index)) {
        if (entry.base) deleteAssetFile(entry.base)
        if (entry.manual) deleteAssetFile(entry.manual)
      }
    }
  }
  index = {}
  indexLoaded = true
  const storage = safeStorage()
  if (storage) {
    try {
      storage.removeItem(INDEX_KEY)
      storage.removeItem('qiyin.bestCovers.v1')
    } catch {
      // ignore
    }
  }
  clearBestCoverCacheMemory()
  emit()
  saveIndex()
  return computeStats()
}

/** 给调试/测试用：重置内存索引（不删除磁盘文件）。 */
export function __resetCoverCacheMemoryForTests(): void {
  index = {}
  indexLoaded = false
  inflight.clear()
  version = 0
  keyVersions.clear()
  if (saveTimer && typeof window !== 'undefined') {
    window.clearTimeout(saveTimer)
    saveTimer = 0
  }
}
