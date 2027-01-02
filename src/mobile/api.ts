import { Capacitor, CapacitorHttp } from '@capacitor/core'
import { Preferences } from '@capacitor/preferences'
import type {
  AlbumDetail,
  AlbumSummary,
  ApiSource,
  ApiTestResult,
  ArtistDetail,
  CommentItem,
  CommentsResult,
  CoverCandidate,
  HomeData,
  LyricResult,
  MusicSource,
  OnlinePlaylist,
  PlayUrlResult,
  PlaylistPageResult,
  SearchResult,
  SearchArtist,
  SearchProgram,
  SearchVideo,
  Track
} from '@shared/types'
import { qualityLabel } from '@shared/quality'
import { MusicFreeService, isSlowMusicFreePlatform } from '@shared/musicfree'
import { rankTracks } from '@shared/searchRank'
import { PulqueNative } from './native'
import {
  FLAC_BASE,
  FLAC_PLATFORM,
  flacMinBytes,
  flacQualityPlan,
  parseFlacSize,
  splitArtistString,
  validateFlacUrlData,
  type FlacUrlData
} from '@shared/flac'
import { toSimplified } from '@shared/tradSimp'
import { coverQualityScore, describeCoverResolution, isSameSongForCover, pickCoverFromCandidates, upgradeMusicSourceCover, upgradeNeteaseCover } from '@shared/cover'
import { coverMatchScore, fetchExtraCoverSources } from '@shared/coverSources'
import { parseExternalPlaylistInput, resolveExternalPlaylistFromResponse } from '@shared/externalPlaylist'
import { resolveFirstAvailable } from '@shared/sourceFallback'
import { sourceHealth } from '@shared/sourceHealth'
import { artistsCompatible, getTitleInfo, titlesCompatible, titlesFuzzyCompatible } from '@shared/localCleanup'

const UA =
  'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'

function decodeQqLyricText(input: unknown): string {
  const raw = typeof input === 'string' ? input : ''
  if (!raw) return ''
  if (raw === '此歌曲为没有填词的纯音乐，请您欣赏') return `[00:00.00]${raw}`
  return raw
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}
const NETEASE_BASE = 'https://music.163.com'
const OTTER_DEFAULT = 'https://otter-music.pages.dev'
const GD_BASE = 'https://music-api.gdstudio.xyz/api.php'

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve(fallback)
    }, ms)
    promise
      .then((value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      })
      .catch(() => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(fallback)
      })
  })
}

function decodeBase64(input?: string): Uint8Array {
  if (!input) return new Uint8Array()
  try {
    const binary = atob(input)
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
    return out
  } catch {
    return new Uint8Array()
  }
}

async function firstNonEmpty<T>(tasks: Promise<T[]>[], timeoutMs: number): Promise<T[]> {
  return new Promise((resolve) => {
    let pending = tasks.length
    let done = false
    const finish = (value: T[]) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(value)
    }
    const timer = setTimeout(() => finish([]), timeoutMs)
    for (const task of tasks) {
      task
        .then((arr) => {
          if (arr && arr.length) finish(arr)
          else if (--pending === 0) finish([])
        })
        .catch(() => {
          if (--pending === 0) finish([])
        })
    }
  })
}

function toHttps(url?: string | null): string | null {
  if (!url) return null
  if (url.startsWith('//')) return `https:${url}`
  return url.replace(/^http:\/\//i, 'https://')
}

function neImage(url?: string | null, size = 500): string | null {
  const https = toHttps(url)
  if (!https) return null
  try {
    const u = new URL(https)
    if (u.hostname.endsWith('music.126.net') && !u.searchParams.has('param')) {
      u.searchParams.set('param', `${size}y${size}`)
    }
    return u.toString()
  } catch {
    return https
  }
}

function normalizeText(input: string): string {
  return toSimplified(input || '')
    .toLowerCase()
    .replace(/[\s\-_·.,，。!！?？'"“”‘’()（）[\]【】《》<>/\\|:：;；~～]/g, '')
}

function trackKey(track: Pick<Track, 'name' | 'artist'>): string {
  const artists = (track.artist || []).map(normalizeText).filter(Boolean).sort().join('/')
  return `${normalizeText(track.name)}|${artists}`
}

/** 真正代表不同演绎版本的括号标记：搜索时保留，其它译名/别名/试听说明/歌手昵称等一律剥离 */
const EDITION_KEEP_RE =
  /(?:^|[^a-z])(?:live|remix|dj|instrumental|acoustic|cover|demo|sped\s*up|slowed|nightcore|piano|guitar)(?:$|[^a-z])|现场|演唱会|音乐节|混音|伴奏|伴唱|消音|卡拉\s*ok|纯音乐|不插电|钢琴|吉他|翻唱|小样|试唱|加速版?|变速版?|降速版?|慢速版?|慢放版?/i

/** 搜索用歌名：去掉括号里的译名/别名/试听版等噪声和尾部宣传后缀，保留自然空格便于搜索引擎命中 */
function searchableTitle(name: string): string {
  let text = String(name || '')
    .normalize('NFKC')
    .trim()
  text = text.replace(
    /[（(\[【]([^()（）[\]【】]*)[)）\]】]/g,
    (match, inner: string) => (EDITION_KEEP_RE.test(String(inner || '')) ? ` ${match} ` : ' ')
  )
  // 波浪号副标题（~Freyja Solo~）只是版本/演绎说明，不属于搜索关键词
  text = text.replace(/[~～〜][^~～〜]{1,60}[~～〜]/g, ' ')
  text = text.replace(
    /[\s\-_—–~]*(?:无损音质版?|无损版?|无损音乐|高音质版?|高品音质版?|高品质版?|完整版?|正式版?|官方版?|原唱版?|原版|纯享版?|精选版?|珍藏版?|高清版?|超清版?|歌词版?|动态歌词版?|试听版?|片段版?|预览版?|铃声版?|高潮版?)\s*$/gi,
    ''
  )
  return text.replace(/\s+/g, ' ').trim()
}

/** 搜索用歌手名：去掉括号里的别名/假名注音（如「前岛麻由 (Mayu)」），避免搜索词被噪声拖成零结果 */
function searchableArtist(artist: string): string {
  const raw = String(artist || '').normalize('NFKC').trim()
  if (!raw) return ''
  const cleaned = raw.replace(/[（(\[【][^()（）[\]【】]*[)）\]】]/g, ' ').replace(/\s+/g, ' ').trim()
  return cleaned || raw
}

/** 生成跨源搜索词：先搜清理后的「歌名 歌手」，失败再回退歌名/原始标题/别名，避免标题多几个字就搜不到 */
function buildSearchQueries(track: Pick<Track, 'name' | 'artist'>, relaxed = false): string[] {
  const raw = String(track.name || '').trim()
  if (!raw) return []
  const artist = searchableArtist(String(track.artist?.[0] || ''))
  const clean = searchableTitle(raw)
  const out: string[] = []
  const push = (value: string) => {
    const text = value.replace(/\s+/g, ' ').trim()
    if (text && !out.includes(text)) out.push(text)
  }
  push(`${clean} ${artist}`)
  push(clean)
  if (relaxed) {
    const info = getTitleInfo(raw)
    for (const alias of info.aliases || []) {
      if (!alias || alias.length < 2) continue
      push(`${alias} ${artist}`)
      push(alias)
    }
    push(`${raw} ${artist}`)
    push(raw)
  }
  return out.slice(0, relaxed ? 6 : 2)
}

function sourceName(source: MusicSource): string {
  if (source === 'netease') return '网易云'
  if (source === 'joox') return 'Joox'
  if (source === 'flac') return '无损音乐'
  if (source === 'musicfree') return 'MusicFree'
  return '本地'
}

function stripTrack(track: Track): Track {
  return {
    id: String(track.id),
    name: track.name || '未知歌曲',
    artist: Array.isArray(track.artist) ? track.artist.filter(Boolean) : [],
    album: track.album || '未知专辑',
    pic: track.pic || null,
    source: track.source,
    url_id: track.url_id ? String(track.url_id) : String(track.id),
    pic_id: track.pic_id ? String(track.pic_id) : undefined,
    lyric_id: track.lyric_id ? String(track.lyric_id) : String(track.id),
    duration: track.duration || 0,
    albumId: track.albumId ? String(track.albumId) : undefined,
    artistIds: track.artistIds,
    fee: track.fee,
    mfPlatform: track.mfPlatform,
    mfId: track.mfId,
    mfRaw: track.mfRaw
  }
}

interface HttpResult {
  status: number
  data: any
  text: string
  headers: Record<string, string>
}

async function httpRequest(
  url: string,
  options: { method?: string; headers?: Record<string, string>; data?: any; timeout?: number } = {}
): Promise<HttpResult> {
  const timeout = options.timeout || 16_000
  const res = await CapacitorHttp.request({
    url,
    method: options.method || 'GET',
    headers: {
      'User-Agent': UA,
      Accept: 'application/json, text/plain, */*',
      ...(options.headers || {})
    },
    data: options.data,
    responseType: 'text',
    connectTimeout: timeout,
    readTimeout: timeout
  })
  const text = typeof res.data === 'string' ? res.data : res.data == null ? '' : JSON.stringify(res.data)
  let data: any = res.data
  if (typeof res.data === 'string') {
    try {
      data = JSON.parse(res.data)
    } catch {
      data = res.data
    }
  }
  const headers: Record<string, string> = {}
  for (const [key, value] of Object.entries(res.headers || {})) {
    headers[String(key).toLowerCase()] = String(value)
  }
  return { status: res.status, data, text, headers }
}

interface MobileCacheEntry {
  expiresAt: number
  savedAt?: number
  value: unknown
}

const API_CACHE_PREF_KEY = 'qiyin_offline_api_cache_v2'
const LEGACY_CACHE_PREFIX = 'pulque_offline_cache_v1:'
const API_CACHE_MAX_ENTRIES = 60
const API_CACHE_MAX_ENTRY_CHARS = 180_000
const API_CACHE_MAX_TOTAL_CHARS = 1_400_000
/** 内存缓存上限：超出后按最近保存时间淘汰，避免长时间浏览把 WebView 内存撑爆 */
const API_CACHE_MEM_MAX_ENTRIES = 120
/** 过期超过 24 小时的缓存不再保留（超过 1 天的旧响应断网兜底价值也很低） */
const API_CACHE_STALE_KEEP_MS = 24 * 60 * 60 * 1000

class MobileCache {
  private mem = new Map<string, MobileCacheEntry>()
  private hydratePromise: Promise<void> | null = null
  private persistTimer: ReturnType<typeof setTimeout> | null = null
  private listenersBound = false

  /** 从原生偏好存储恢复离线缓存；必须在首屏发请求之前 await 完成。 */
  hydrate(): Promise<void> {
    if (this.hydratePromise) return this.hydratePromise
    this.hydratePromise = (async () => {
      try {
        const { value } = await Preferences.get({ key: API_CACHE_PREF_KEY })
        const parsed = value ? JSON.parse(value) : null
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const [k, entry] of Object.entries(parsed as Record<string, MobileCacheEntry>)) {
            if (!entry || typeof entry !== 'object' || !('value' in entry)) continue
            if (!this.mem.has(k)) this.mem.set(k, entry)
          }
        }
      } catch {
        // 本地缓存损坏或不存在时忽略
      }
      // 迁移旧版 localStorage 持久化条目（1.7.12 早期构建）
      try {
        const legacyKeys: string[] = []
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i)
          if (k && k.startsWith(LEGACY_CACHE_PREFIX)) legacyKeys.push(k)
        }
        let migrated = false
        for (const full of legacyKeys) {
          const short = full.slice(LEGACY_CACHE_PREFIX.length)
          if (!this.mem.has(short)) {
            const raw = localStorage.getItem(full)
            if (raw) {
              try {
                const entry = JSON.parse(raw) as MobileCacheEntry
                if (entry && typeof entry === 'object' && 'value' in entry) {
                  this.mem.set(short, entry)
                  migrated = true
                }
              } catch {
                // ignore broken legacy entry
              }
            }
          }
          localStorage.removeItem(full)
        }
        if (migrated) this.schedulePersist()
      } catch {
        // ignore
      }
      this.bindFlushListeners()
    })()
    return this.hydratePromise
  }

  private bindFlushListeners(): void {
    if (this.listenersBound || typeof document === 'undefined') return
    this.listenersBound = true
    try {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') this.flush()
      })
      window.addEventListener('pagehide', () => this.flush())
    } catch {
      // ignore
    }
  }

  get<T>(key: string): T | undefined {
    const hit = this.mem.get(key)
    if (hit && hit.expiresAt > Date.now()) return hit.value as T
    // 过期条目保留在 mem 中，供断网时通过 getStale 兜底展示
    return undefined
  }

  /** 按前缀查找仍在有效期内的缓存值（用于跨音质复用刚播放过的直链） */
  findFreshByPrefix<T>(prefix: string, minValidityMs = 30_000): T[] {
    const out: T[] = []
    const now = Date.now()
    for (const [key, entry] of this.mem) {
      if (!key.startsWith(prefix)) continue
      if (entry && entry.expiresAt > now + minValidityMs && entry.value !== undefined) out.push(entry.value as T)
    }
    return out
  }

  /** 获取过期缓存，用于断网/接口失败时兜底展示上次成功数据。 */
  getStale<T>(key: string): T | undefined {
    const hit = this.mem.get(key)
    if (hit && hit.value !== undefined) return hit.value as T
    return undefined
  }

  set(key: string, value: unknown, ttlMs: number): void {
    this.mem.set(key, { expiresAt: Date.now() + ttlMs, savedAt: Date.now(), value })
    if (this.mem.size > API_CACHE_MEM_MAX_ENTRIES) this.prune()
    this.schedulePersist()
  }

  /**
   * 清理过期过久/损坏的缓存并控制内存条目上限；返回删除的条目数与释放的大致字符数。
   * 仅清理明显无效的数据，不触碰仍在有效期或 24 小时内可用于断网兜底的缓存。
   */
  prune(now = Date.now()): { removed: number; freedChars: number } {
    let removed = 0
    let freedChars = 0
    const measure = (entry: MobileCacheEntry): number => {
      try {
        return JSON.stringify(entry).length
      } catch {
        return 0
      }
    }
    for (const [key, entry] of Array.from(this.mem.entries())) {
      const broken = !entry || typeof entry !== 'object' || entry.value === undefined
      const tooOld = Boolean(entry && Number(entry.expiresAt || 0) + API_CACHE_STALE_KEEP_MS < now)
      if (broken || tooOld) {
        freedChars += measure(entry)
        this.mem.delete(key)
        removed += 1
      }
    }
    if (this.mem.size > API_CACHE_MEM_MAX_ENTRIES) {
      const list = Array.from(this.mem.entries()).sort(
        (a, b) => (a[1]?.savedAt || 0) - (b[1]?.savedAt || 0)
      )
      const overflow = list.slice(0, this.mem.size - API_CACHE_MEM_MAX_ENTRIES)
      for (const [key, entry] of overflow) {
        freedChars += measure(entry)
        this.mem.delete(key)
        removed += 1
      }
    }
    if (removed > 0) {
      this.flush()
    }
    return { removed, freedChars }
  }

  stats(): { entries: number; expired: number } {
    let expired = 0
    const now = Date.now()
    for (const entry of this.mem.values()) {
      if (!entry || (entry.expiresAt || 0) <= now) expired += 1
    }
    return { entries: this.mem.size, expired }
  }

  private schedulePersist(): void {
    if (this.persistTimer) return
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      this.persistNow()
    }, 350)
  }

  flush(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    this.persistNow()
  }

  private persistNow(): void {
    try {
      const entries = Array.from(this.mem.entries())
        .filter(([, entry]) => entry && entry.value !== undefined)
        .sort((a, b) => (b[1].savedAt || 0) - (a[1].savedAt || 0))
      const out: Record<string, MobileCacheEntry> = {}
      let totalChars = 0
      let count = 0
      for (const [key, entry] of entries) {
        if (count >= API_CACHE_MAX_ENTRIES) break
        let len = 0
        try {
          len = JSON.stringify(entry).length
        } catch {
          continue
        }
        if (len > API_CACHE_MAX_ENTRY_CHARS) continue
        if (totalChars + len > API_CACHE_MAX_TOTAL_CHARS) break
        out[key] = entry
        totalChars += len
        count++
      }
      Preferences.set({ key: API_CACHE_PREF_KEY, value: JSON.stringify(out) }).catch(() => undefined)
    } catch {
      // ignore
    }
  }

  delete(key: string): void {
    if (this.mem.delete(key)) this.schedulePersist()
  }

  clear(): void {
    this.mem.clear()
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    Preferences.remove({ key: API_CACHE_PREF_KEY }).catch(() => undefined)
    try {
      const keys: string[] = []
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i)
        if (k && k.startsWith(LEGACY_CACHE_PREFIX)) keys.push(k)
      }
      keys.forEach((k) => localStorage.removeItem(k))
    } catch {
      // ignore
    }
  }
}

interface UrlCandidate {
  url: string
  br: number
  size?: number
  type?: string
  trial?: boolean
  fallback?: boolean
}

export class MobileMusicApi {
  private cache = new MobileCache()
  private inflight = new Map<string, Promise<unknown>>()
  private apiBase = OTTER_DEFAULT
  private enabledSources = { netease: true, joox: true, flac: true, musicfree: true }
  private musicFreeUrl = 'https://moro.cn.mt/plugins/index.json'
  private musicFree: MusicFreeService

  /** 首屏渲染前恢复离线缓存（Capacitor Preferences 原生持久化，避免 WebView localStorage 延迟落盘丢数据）。 */
  async hydrateCache(): Promise<void> {
    await this.cache.hydrate()
  }

  constructor() {
    this.musicFree = new MusicFreeService(
      {
        request: async (req) => {
          const res = await httpRequest(req.url, {
            method: req.method || 'GET',
            headers: req.headers,
            data: req.body,
            timeout: req.timeout || 15000
          })
          return { status: res.status, text: res.text, headers: res.headers }
        },
        probeAudio: async ({ url, headers }) => {
          try {
            const res = await PulqueNative.probeAudio({ url, headers })
            return {
              status: Number(res.status || 0),
              contentType: res.contentType || '',
              contentLength: Number(res.contentLength || 0) || undefined,
              contentRange: res.contentRange || undefined,
              bytes: decodeBase64(res.bytesBase64)
            }
          } catch {
            return { status: 0 }
          }
        }
      },
      {
        indexUrl: this.musicFreeUrl,
        storage: {
          get: (key) => {
            try {
              return localStorage.getItem(key)
            } catch {
              return null
            }
          },
          set: (key, value) => {
            try {
              localStorage.setItem(key, value)
            } catch {
              // ignore quota errors
            }
          }
        }
      }
    )
  }

  setApiBase(base: string): void {
    this.apiBase = (base || OTTER_DEFAULT).replace(/\/+$/, '')
  }

  setEnabledSources(sources?: { netease?: boolean; joox?: boolean; flac?: boolean; musicfree?: boolean }): void {
    this.enabledSources = {
      netease: sources?.netease !== false,
      joox: sources?.joox !== false,
      flac: sources?.flac !== false,
      musicfree: sources?.musicfree !== false
    }
  }

  setMusicFreeUrl(url?: string): void {
    const next = (url || 'https://moro.cn.mt/plugins/index.json').trim()
    this.musicFreeUrl = next
    this.musicFree.setIndexUrl(next)
  }

  musicFreeDiagnostics(): any {
    return (this.musicFree as any).getDiagnostics?.() || null
  }

  warmupMusicFree(): void {
    if (!this.enabledSources.musicfree) return
    this.musicFree.warmup().catch(() => undefined)
  }

  private isSourceEnabled(source: MusicSource | 'netease' | 'joox' | 'flac' | 'musicfree'): boolean {
    if (source === 'netease') return this.enabledSources.netease
    if (source === 'joox') return this.enabledSources.joox
    if (source === 'flac') return this.enabledSources.flac
    if (source === 'musicfree') return this.enabledSources.musicfree
    return true
  }

  /**
   * 空结果不应进入持久化缓存：歌词/封面/搜索接口遇到瞬时网络失败时往往返回 null、[] 或空歌词，
   * 若把这些“失败态”按 12～24 小时缓存，用户网络恢复后仍会长期看不到封面或歌词。
   */
  private isEmptyCacheValue(value: unknown): boolean {
    if (value === null || value === undefined) return true
    if (typeof value === 'string') return value.trim() === ''
    if (Array.isArray(value)) return value.length === 0
    if (typeof value === 'object') {
      const obj = value as Record<string, any>
      if (Array.isArray(obj.items) && obj.items.length === 0) return true
      if ('lyric' in obj && !String(obj.lyric || '').trim() && !String(obj.tlyric || '').trim()) return true
      if ('url' in obj && !String(obj.url || '').trim()) return true
    }
    return false
  }

  private async cached<T>(key: string, ttlMs: number, loader: () => Promise<T>): Promise<T> {
    // 必须等原生缓存恢复完成再判断命中，否则冷启动会误判未命中并重复联网。
    await this.cache.hydrate()
    const hit = this.cache.get<T>(key)
    if (hit !== undefined) {
      if (!this.isEmptyCacheValue(hit)) return hit
      // 兼容清理旧版本已经写入磁盘的空/失败态缓存
      try {
        this.cache.delete(key)
      } catch {
        // ignore
      }
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      const offlineStale = this.cache.getStale<T>(key)
      if (offlineStale !== undefined && !this.isEmptyCacheValue(offlineStale)) return offlineStale
    }
    const running = this.inflight.get(key) as Promise<T> | undefined
    if (running) return running
    const promise = loader()
      .then((value) => {
        if (!this.isEmptyCacheValue(value)) {
          this.cache.set(key, value, ttlMs)
          return value
        }
        // 断网或接口失败时，部分接口会返回空结果而不是抛错：回退到本地持久化的上次成功数据
        const stale = this.cache.getStale<T>(key)
        return stale !== undefined && !this.isEmptyCacheValue(stale) ? stale : value
      })
      .catch((err) => {
        const stale = this.cache.getStale<T>(key)
        if (stale !== undefined && !this.isEmptyCacheValue(stale)) return stale
        throw err
      })
      .finally(() => this.inflight.delete(key))
    this.inflight.set(key, promise)
    return promise
  }

  private rankResult(res: SearchResult, query: string): SearchResult {
    if (!res.items || res.items.length < 2) return res
    const sourceOrder = new Map<string, number>()
    res.items.forEach((track, index) => {
      const key = `${track.source}:${track.id}`
      if (!sourceOrder.has(key)) sourceOrder.set(key, index)
    })
    return { ...res, items: rankTracks(res.items, query, { sourceOrder }) }
  }

  private async fetchWithRetry(
    url: string,
    options: { method?: string; headers?: Record<string, string>; data?: any; timeout?: number } = {},
    attempts = 3
  ): Promise<HttpResult> {
    const delays = [900, 2200, 4200]
    let lastErr: unknown
    for (let i = 0; i < attempts; i++) {
      try {
        const res = await httpRequest(url, options)
        if (res.status === 429 || res.status === 500 || res.status === 502 || res.status === 503 || res.status === 504 || res.status === 521) {
          if (i < attempts - 1) {
            await sleep(delays[Math.min(i, delays.length - 1)])
            continue
          }
        }
        return res
      } catch (err) {
        lastErr = err
        if (i === attempts - 1) break
        await sleep(delays[Math.min(i, delays.length - 1)])
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('网络请求失败')
  }

  private async otterGet(
    params: Record<string, string | number>,
    opts: { timeout?: number; attempts?: number } = {}
  ): Promise<any> {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) qs.set(k, String(v))
    const res = await this.fetchWithRetry(
      `${this.apiBase}/music-api?${qs.toString()}`,
      { timeout: opts.timeout || 12_000 },
      opts.attempts ?? 3
    )
    if (res.status >= 400) throw new Error(`上游接口错误（HTTP ${res.status}）`)
    const data = res.data
    if (data && typeof data === 'object' && !Array.isArray(data) && 'error' in data) {
      throw new Error(String(data.error || '上游接口错误'))
    }
    return data
  }

  private async otterPost(pathname: string, body: Record<string, unknown>): Promise<any> {
    const res = await this.fetchWithRetry(`${this.apiBase}/music-api${pathname}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      data: JSON.stringify(body)
    })
    if (res.status >= 400) throw new Error(`上游接口错误（HTTP ${res.status}）`)
    const data = res.data
    if (data && typeof data === 'object' && 'error' in data) throw new Error(String(data.error || '上游接口错误'))
    return data
  }

  private async gdGet(
    params: Record<string, string | number>,
    opts: { timeout?: number; attempts?: number } = {}
  ): Promise<any> {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) qs.set(k, String(v))
    const res = await this.fetchWithRetry(
      `${GD_BASE}?${qs.toString()}`,
      { timeout: opts.timeout || 15_000 },
      opts.attempts ?? 2
    )
    if (res.status >= 400) throw new Error(`GD 音乐台接口错误（HTTP ${res.status}）`)
    const data = res.data
    if (data && typeof data === 'object' && !Array.isArray(data) && 'error' in data) {
      throw new Error(String(data.error || 'GD 音乐台接口错误'))
    }
    return data
  }

  private async neGet(
    pathname: string,
    opts: { timeout?: number; attempts?: number } = {}
  ): Promise<any> {
    const res = await this.fetchWithRetry(
      `${NETEASE_BASE}${pathname}`,
      {
        timeout: opts.timeout || 16_000,
        headers: {
          Referer: 'https://music.163.com/',
          Origin: 'https://music.163.com',
          Cookie: 'os=pc; appver=2.9.7'
        }
      },
      opts.attempts ?? 3
    )
    if (res.status >= 400) throw new Error(`网易云接口错误（HTTP ${res.status}）`)
    return res.data
  }

  private mapCloudSong(s: any): Track {
    const ar = s.ar || s.artists || []
    const al = s.al || s.album || {}
    return stripTrack({
      id: String(s.id),
      name: s.name || '未知歌曲',
      artist: ar.map((a: any) => a?.name).filter(Boolean),
      album: al.name || '未知专辑',
      pic: neImage(al.picUrl, 500),
      source: 'netease',
      url_id: String(s.id),
      pic_id: al.pic_str ? String(al.pic_str) : al.id ? String(al.id) : undefined,
      lyric_id: String(s.id),
      duration: s.dt ?? s.duration ?? 0,
      albumId: al.id ? String(al.id) : undefined,
      artistIds: ar.map((a: any) => (a?.id ? String(a.id) : '')).filter(Boolean),
      popularity: Number(s.pop || s.popularity || 0) || undefined,
      fee: s.fee
    })
  }

  private mapGdTrack(t: any, source: MusicSource): Track {
    const artists = Array.isArray(t.artist) ? t.artist : t.artist ? [t.artist] : []
    return stripTrack({
      id: String(t.id),
      name: t.name || '未知歌曲',
      artist: artists.filter(Boolean),
      album: t.album || '未知专辑',
      pic: toHttps(t.pic),
      source,
      url_id: String(t.url_id || t.id),
      pic_id: t.pic_id ? String(t.pic_id) : undefined,
      lyric_id: t.lyric_id ? String(t.lyric_id) : String(t.id),
      duration: t.duration || 0
    })
  }

  private mapPlaylistSummary(p: any): OnlinePlaylist {
    return {
      id: String(p.id),
      name: p.name || '未命名歌单',
      cover: neImage(p.coverImgUrl || p.picUrl || p.cover, 500),
      description: p.description || p.copywriter || '',
      creator: p.creator?.nickname || p.creator?.name || '',
      creatorAvatar: neImage(p.creator?.avatarUrl, 100),
      trackCount: Number(p.trackCount || 0),
      playCount: Number(p.playCount || p.playcount || 0),
      updateFrequency: p.updateFrequency || '',
      tags: Array.isArray(p.tags) ? p.tags : []
    }
  }

  private async flacPost(
    act: string,
    params: Record<string, string | number | undefined>,
    timeoutMs = 12_000
  ): Promise<any> {
    const body = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) {
      body.append(key, value === undefined || value === null ? '' : String(value))
    }
    const res = await httpRequest(`${FLAC_BASE}/ajax.php?act=${encodeURIComponent(act)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        Accept: 'application/json, text/plain, */*'
      },
      data: body.toString(),
      timeout: timeoutMs
    })
    if (res.status < 200 || res.status >= 300) throw new Error(`无损音乐接口请求失败（HTTP ${res.status}）`)
    const data = res.data
    if (!data || typeof data !== 'object') throw new Error('无损音乐接口返回异常')
    if (Number(data.code) !== 0) throw new Error(String(data.msg || '无损音乐接口请求失败'))
    return data.data
  }

  private mapFlacTrack(item: any, platform: 'kuwo' | 'myhkw' = 'kuwo'): Track | null {
    if (!item || item.id === undefined || item.id === null) return null
    const minfo: any[] = Array.isArray(item.minfo) ? item.minfo : []
    const best =
      minfo.find((m) => String(m.format || '').toLowerCase() === 'flac') ||
      minfo.find((m) => Number(m.bitrate) >= 320) ||
      minfo[0]
    const sizes: { flac?: number; mp3_320?: number; mp3_128?: number } = {}
    for (const m of minfo) {
      const fmt = String(m.format || '').toLowerCase()
      const br = String(m.bitrate || '')
      const bytes = parseFlacSize(m.size)
      if (!bytes) continue
      if (fmt === 'flac') sizes.flac = bytes
      else if (fmt === 'mp3' && br === '320') sizes.mp3_320 = bytes
      else if (fmt === 'mp3' && br === '128') sizes.mp3_128 = bytes
    }
    const sizeBytes = parseFlacSize(best?.size)
    const durationSec = Number(item.duration || 0)
    const artists = splitArtistString(String(item.artist || ''))
    const mediaId = String(item.media_id || item.id)
    return {
      id: String(item.id),
      name: String(item.name || '未知歌曲'),
      artist: artists.length ? artists : ['未知歌手'],
      album: String(item.album_name || item.album || ''),
      pic: toHttps(item.pic_url) || null,
      source: 'flac',
      url_id: platform === 'myhkw' ? mediaId : String(item.id),
      lyric_id: String(item.id),
      duration: durationSec > 0 ? durationSec * 1000 : 0,
      fee: 0,
      format: best?.format ? String(best.format).toLowerCase() : undefined,
      bitrate: best?.bitrate ? Number(best.bitrate) || undefined : undefined,
      lossless: String(best?.format || '').toLowerCase() === 'flac',
      flacTime: Number(item.time || 0),
      flacSign: String(item.sign || ''),
      flacPlatform: platform,
      flacSize: sizeBytes,
      flacSizes: Object.keys(sizes).length ? sizes : undefined
    }
  }

  private async searchFlacMyhkw(keyword: string, page: number, limit: number): Promise<SearchResult> {
    const data = await this.flacPost('search', { platform: 'myhkw', type: 'kw', keyword, page, size: limit })
    const list: any[] = Array.isArray(data?.list) ? data.list : []
    const items = list.map((t) => this.mapFlacTrack(t, 'myhkw')).filter(Boolean) as Track[]
    return { items, hasMore: list.length >= limit, total: Number(data?.total) || undefined, source: 'flac' }
  }

  private async searchFlacRaw(keyword: string, page: number, limit: number): Promise<SearchResult> {
    try {
      const data = await this.flacPost('search', { platform: FLAC_PLATFORM, keyword, page, size: limit })
      const list: any[] = Array.isArray(data?.list) ? data.list : []
      const items = list.map((t) => this.mapFlacTrack(t, 'kuwo')).filter(Boolean) as Track[]
      if (items.length || page > 1) {
        return { items, hasMore: list.length >= limit, total: Number(data?.total) || undefined, source: 'flac' }
      }
    } catch {
      // fall through to myhkw
    }
    return this.searchFlacMyhkw(keyword, page, limit)
  }

  private async searchFlac(keyword: string, page: number, limit: number, fast = false): Promise<SearchResult> {
    const empty: SearchResult = { items: [], hasMore: false, source: 'flac' }
    const trimmed = keyword.trim()
    if (!trimmed) return empty
    const tokens = Array.from(new Set(trimmed.split(/\s+/).filter((t) => t.length >= 2)))
    const queries = tokens.length > 1 ? tokens : [trimmed]
    const results = await Promise.all(
      queries.map((query) =>
        withTimeout(
          this.searchFlacRaw(query, page, limit).catch((): SearchResult => empty),
          fast ? 3000 : 4500,
          empty
        )
      )
    )
    if (results.length === 1) return results[0]
    const seen = new Set<string>()
    const merged: Track[] = []
    let hasMore = false
    let total: number | undefined
    for (const res of results) {
      if (res.hasMore) hasMore = true
      if (res.total) total = Math.max(total || 0, res.total)
      for (const item of res.items) {
        const key = `${item.source}:${item.id}`
        if (seen.has(key)) continue
        seen.add(key)
        merged.push(item)
        if (merged.length >= limit) break
      }
      if (merged.length >= limit) break
    }
    return { items: merged, hasMore, total, source: 'flac' }
  }

  private async verifyFlacAudioUrl(url: string, minBytes: number, timeoutMs = 3200): Promise<string | null> {
    try {
      const res = await httpRequest(url, { method: 'HEAD', headers: { Accept: '*/*' }, timeout: timeoutMs })
      const type = String(res.headers['content-type'] || '').toLowerCase()
      if (type && (type.includes('text/html') || type.includes('application/json'))) return '音频地址返回了网页或文本'
      const len = Number(res.headers['content-length'] || 0)
      if (len > 0) return len < minBytes ? '音频文件过小，疑似试听片段或广告' : null
    } catch {
      // fall through to range probe
    }
    try {
      const res = await httpRequest(url, { method: 'GET', headers: { Accept: '*/*', Range: 'bytes=0-1' }, timeout: timeoutMs })
      const type = String(res.headers['content-type'] || '').toLowerCase()
      if (type && (type.includes('text/html') || type.includes('application/json'))) return '音频地址返回了网页或文本'
      const cr = String(res.headers['content-range'] || '')
      const m = /\/(\d+)$/.exec(cr)
      const total = m ? Number(m[1]) : Number(res.headers['content-length'] || 0)
      if (total > 0 && total < minBytes) return '音频文件过小，疑似试听片段或广告'
    } catch {
      // metadata validation already passed; network probe is best-effort
    }
    return null
  }

  private async resolveFlacUrl(track: Track, br: number, forceRefresh = false): Promise<PlayUrlResult | null> {
    const id = track.url_id || track.id
    const key = `url:flac:${id}:${br}`
    if (!forceRefresh) {
      const hit = this.cache.get<PlayUrlResult>(key)
      if (hit && hit.expiresAt > Date.now() + 45_000) return hit
    }
    const deadline = Date.now() + 11_000
    let current: Track = { ...track }
    let signRefreshes = 0
    const ensureSign = async (force = false) => {
      if (!force && (current.flacTime && current.flacSign && current.flacPlatform)) return
      if (signRefreshes >= 2) return
      signRefreshes++
      try {
        const res = await this.searchFlac(`${current.name} ${current.artist?.[0] || ''}`.trim(), 1, 8, true)
        const match = res.items.find(
          (t) =>
            t.id === current.id ||
            (normalizeText(t.name) === normalizeText(current.name) &&
              (t.artist || []).some((a) => (current.artist || []).some((b) => normalizeText(a) === normalizeText(b))))
        )
        if (match?.flacTime && match.flacSign) {
          current = { ...current, ...match, id: current.id, url_id: match.url_id || current.url_id }
        }
      } catch {
        // ignore
      }
    }
    await ensureSign()
    const plan = flacQualityPlan(br)
    for (const attempt of plan) {
      if (Date.now() >= deadline - 600) break
      for (let i = 0; i < 2; i++) {
        if (Date.now() >= deadline - 600) break
        if (i > 0) await sleep(80)
        try {
          const remaining = deadline - Date.now()
          const data = (await this.flacPost('getUrl', {
            platform: current.flacPlatform || FLAC_PLATFORM,
            songid: current.url_id || current.id,
            format: attempt.format,
            bitrate: attempt.bitrate,
            time: current.flacTime || '',
            sign: current.flacSign || ''
          }, Math.min(4500, remaining))) as FlacUrlData
          const expected = {
            songid: String(current.url_id || current.id),
            durationMs: current.duration,
            format: attempt.format,
            bitrate: attempt.bitrate,
            sizeBytes:
              attempt.format === 'flac'
                ? current.flacSizes?.flac
                : attempt.bitrate === '320'
                  ? current.flacSizes?.mp3_320
                  : current.flacSizes?.mp3_128
          }
          const metaErr = validateFlacUrlData(data, expected)
          if (metaErr) {
            if (Date.now() < deadline - 2200) await ensureSign(true)
            continue
          }
          const url = String(data.url)
          const probeBudget = Math.max(1200, Math.min(2800, deadline - Date.now()))
          const contentErr = await this.verifyFlacAudioUrl(url, flacMinBytes(expected), probeBudget)
          if (contentErr) continue
          const actualBr = attempt.format === 'flac' ? 740 : Number(data.bitrate || attempt.bitrate) || Number(attempt.bitrate)
          const result: PlayUrlResult = {
            url,
            streamUrl: url,
            br: actualBr,
            size: current.flacSize,
            type: String(data.format || attempt.format),
            source: 'flac',
            quality: qualityLabel(actualBr),
            fallback: attempt.format !== 'flac' && br >= 740,
            expiresAt: Date.now() + 8 * 60_000
          }
          this.cache.set(key, result, 8 * 60_000)
          return result
        } catch {
          if (Date.now() < deadline - 2200) await ensureSign(true)
          continue
        }
      }
    }
    if (Date.now() < deadline - 1200) {
      try {
        const remaining = deadline - Date.now()
        const res = await withTimeout(
          this.searchFlacMyhkw(`${current.name} ${current.artist?.[0] || ''}`.trim(), 1, 8).catch(
            (): SearchResult => ({ items: [], hasMore: false, source: 'flac' })
          ),
          Math.min(3000, remaining),
          { items: [], hasMore: false, source: 'flac' } as SearchResult
        )
        const match = res.items.find(
          (t) =>
            normalizeText(t.name) === normalizeText(current.name) &&
            (!current.artist?.length || (t.artist || []).some((a) => current.artist.some((b) => normalizeText(a) === normalizeText(b))))
        )
        if (match && Date.now() < deadline - 700) {
          const data = (await this.flacPost('getUrl', {
            platform: 'myhkw',
            songid: match.url_id || match.id,
            format: 'mp3',
            bitrate: '',
            time: match.flacTime || '',
            sign: match.flacSign || ''
          }, Math.min(4000, deadline - Date.now()))) as FlacUrlData
          const expected = {
            songid: String(match.url_id || match.id),
            durationMs: current.duration,
            format: 'mp3' as const,
            bitrate: '320',
            sizeBytes: current.flacSizes?.mp3_320
          }
          if (!validateFlacUrlData(data, expected)) {
            const url = String(data.url)
            const contentErr = await this.verifyFlacAudioUrl(
              url,
              flacMinBytes(expected),
              Math.max(1200, Math.min(2600, deadline - Date.now()))
            )
            if (!contentErr) {
              const result: PlayUrlResult = {
                url,
                streamUrl: url,
                br: 320,
                size: current.flacSize,
                type: 'mp3',
                source: 'flac',
                quality: qualityLabel(320),
                fallback: true,
                expiresAt: Date.now() + 8 * 60_000
              }
              this.cache.set(key, result, 8 * 60_000)
              return result
            }
          }
        }
      } catch {
        // ignore
      }
    }
    return null
  }

  private async searchNetease(keyword: string, page: number, limit: number, fast = false): Promise<SearchResult> {
    const offset = (page - 1) * limit
    const opts = fast ? { timeout: 4500, attempts: 1 } : {}
    try {
      const data = await this.neGet(
        `/api/cloudsearch/pc?s=${encodeURIComponent(keyword)}&type=1&limit=${limit}&offset=${offset}`,
        opts
      )
      const songs: any[] = data?.result?.songs || []
      const total = typeof data?.result?.songCount === 'number' ? data.result.songCount : undefined
      const items = songs.map((s) => this.mapCloudSong(s))
      return { items, hasMore: total !== undefined ? offset + items.length < total : items.length >= limit, total, source: 'netease' }
    } catch {
      const data = await this.otterGet(
        { types: 'search', source: '_netease', name: keyword, count: limit, pages: page },
        fast ? { timeout: 4500, attempts: 1 } : {}
      )
      const list: any[] = Array.isArray(data) ? data : []
      const items = list.map((t) => this.mapGdTrack(t, 'netease'))
      return { items, hasMore: items.length >= limit, source: 'netease' }
    }
  }

  private async searchJoox(keyword: string, page: number, limit: number, fast = false): Promise<SearchResult> {
    const opts = fast ? { timeout: 4500, attempts: 1 } : {}
    let data: any
    try {
      data = await this.otterGet({ types: 'search', source: 'joox', name: keyword, count: limit, pages: page }, opts)
    } catch {
      data = await this.gdGet({ types: 'search', source: 'joox', name: keyword, count: limit, pages: page }, opts)
    }
    const list: any[] = Array.isArray(data) ? data : []
    const items = list.map((t) => this.mapGdTrack(t, 'joox'))
    return { items, hasMore: items.length >= limit, source: 'joox' }
  }

  async searchFast(keyword: string, limit = 8): Promise<SearchResult> {
    const q = keyword.trim()
    if (!q) return { items: [], hasMore: false, source: 'netease' }
    try {
      const res = await httpRequest(
        `${NETEASE_BASE}/api/cloudsearch/pc?s=${encodeURIComponent(q)}&type=1&limit=${limit}&offset=0`,
        {
          headers: {
            Referer: 'https://music.163.com/',
            Origin: 'https://music.163.com',
            Cookie: 'os=pc; appver=2.9.7'
          },
          timeout: 4500
        }
      )
      if (res.status >= 400) return { items: [], hasMore: false, source: 'netease' }
      const data = res.data
      const songs: any[] = data?.result?.songs || []
      return { items: songs.map((item) => this.mapCloudSong(item)), hasMore: false, source: 'netease' }
    } catch {
      return { items: [], hasMore: false, source: 'netease' }
    }
  }

  async search(keyword: string, source: ApiSource = 'all', page = 1, limit = 20): Promise<SearchResult> {
    const q = keyword.trim()
    if (!q) return { items: [], hasMore: false, source }
    const loader = async (): Promise<SearchResult> => {
      if (source === 'musicfree') {
        if (!this.isSourceEnabled('musicfree')) return { items: [], hasMore: false, source: 'musicfree' }
        if (page > 1) return { items: [], hasMore: false, source: 'musicfree' }
        const items = await withTimeout(this.musicFree.search(q, limit).catch(() => [] as Track[]), 15000, [] as Track[])
        return { items, hasMore: false, total: items.length || undefined, source: 'musicfree' }
      }
      if (source === 'netease') {
        if (!this.isSourceEnabled('netease')) return { items: [], hasMore: false, source }
        return this.rankResult(await this.searchNetease(q, page, limit), q)
      }
      if (source === 'joox') {
        if (!this.isSourceEnabled('joox')) return { items: [], hasMore: false, source }
        const jooxResult = await withTimeout(this.searchJoox(q, page, limit), 8000, { items: [], hasMore: false, source: 'joox' })
        return this.rankResult(jooxResult, q)
      }
      if (source === 'flac') {
        if (!this.isSourceEnabled('flac')) return { items: [], hasMore: false, source }
        return this.rankResult(await this.searchFlac(q, page, limit), q)
      }
      const useNe = this.isSourceEnabled('netease')
      const useJoox = this.isSourceEnabled('joox')
      const useFlac = this.isSourceEnabled('flac')
      const useMf = this.isSourceEnabled('musicfree')
      if (!useNe && !useJoox && !useFlac && !useMf) return { items: [], hasMore: false, source: 'all' }
      const emptyNe = { items: [] as Track[], hasMore: false, total: 0, source: 'netease' as const }
      const emptyFlac = { items: [] as Track[], hasMore: false, total: 0, source: 'flac' as const }
      const emptyJoox = { items: [] as Track[], hasMore: false, total: 0, source: 'joox' as const }
      const nePromise = useNe
        ? withTimeout(this.searchNetease(q, page, limit).catch(() => emptyNe), 5000, emptyNe)
        : Promise.resolve(emptyNe)
      const flacPromise = useFlac
        ? withTimeout(this.searchFlac(q, page, limit).catch(() => emptyFlac), 3200, emptyFlac)
        : Promise.resolve(emptyFlac)
      const mfPromise =
        useMf && page === 1
          ? withTimeout(this.musicFree.search(q, limit).catch(() => [] as Track[]), 14000, [] as Track[])
          : Promise.resolve([] as Track[])
      const jooxPromise = useJoox
        ? withTimeout(this.searchJoox(q, page, limit).catch(() => emptyJoox), 11000, emptyJoox)
        : Promise.resolve(emptyJoox)
      const [ne, flac] = await Promise.all([nePromise, flacPromise])
      const [mf, joox] = await new Promise<[Track[], SearchResult]>((resolve) => {
        let settled = false
        let pending = 0
        let mfSettled = !(useMf && page === 1)
        let jooxSettled = !useJoox
        let mfResult: Track[] = []
        let jooxResult: SearchResult = emptyJoox
        const finish = () => {
          if (settled) return
          settled = true
          resolve([mfResult, jooxResult])
        }
        const check = () => {
          if (settled) return
          const strongMf = mfSettled && mfResult.some((t) => (t.popularity || 1) >= 2)
          if (strongMf || (mfSettled && jooxSettled) || pending <= 0) finish()
        }
        if (useMf && page === 1) {
          pending += 1
          mfPromise.then((items) => {
            mfResult = items
            mfSettled = true
            pending -= 1
            check()
          }).catch(() => {
            mfSettled = true
            pending -= 1
            check()
          })
        }
        if (useJoox) {
          pending += 1
          jooxPromise.then((res) => {
            jooxResult = res
            jooxSettled = true
            pending -= 1
            check()
          }).catch(() => {
            jooxSettled = true
            pending -= 1
            check()
          })
        }
        if (pending === 0) {
          finish()
          return
        }
        setTimeout(finish, 12000)
      })
      const seen = new Set(ne.items.map((t) => trackKey(t)))
      const merged: Track[] = [...ne.items]
      for (const item of [...flac.items, ...mf, ...joox.items]) {
        const k = trackKey(item)
        if (!seen.has(k)) {
          seen.add(k)
          merged.push(item)
        }
      }
      const sourceOrder = new Map<string, number>()
      for (const list of [ne.items, flac.items, mf, joox.items]) {
        list.forEach((track, index) => {
          const key = `${track.source}:${track.id}`
          if (!sourceOrder.has(key)) sourceOrder.set(key, index)
        })
      }
      const total = (ne.total || 0) + flac.items.length + mf.length + joox.items.length
      return {
        items: rankTracks(merged, q, { sourceOrder, sourceBonus: { joox: 4 } }),
        hasMore: Boolean(ne.hasMore || flac.hasMore || joox.hasMore),
        total: total || undefined,
        source: 'all'
      }
    }
    const ttl = source === 'all' ? 15_000 : 3 * 60_000
    const cacheKey = `search:v6:${source}:${normalizeText(q)}:${page}:${limit}`
    let result = await this.cached(cacheKey, ttl, loader)
    const shouldRetry = (res: SearchResult): boolean => {
      const items = res.items || []
      if (source === 'musicfree') return items.length === 0
      if (source === 'all' && page === 1 && this.enabledSources.musicfree) {
        return !items.some((t) => t.source === 'musicfree')
      }
      return false
    }
    const maxRetries = source === 'musicfree' ? 2 : 1
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false
    for (let attempt = 0; attempt < maxRetries && !offline && shouldRetry(result); attempt++) {
      const stale = this.cache.getStale<SearchResult>(cacheKey)
      await new Promise((resolve) => setTimeout(resolve, 700))
      this.cache.delete(cacheKey)
      result = await this.cached(cacheKey, ttl, loader)
      if ((!result.items || result.items.length === 0) && stale?.items?.length) {
        this.cache.set(cacheKey, stale, ttl)
        result = stale
        break
      }
    }
    return result
  }

  async searchPlaylists(keyword: string, page = 1, limit = 20): Promise<{ items: OnlinePlaylist[]; hasMore: boolean; total?: number }> {
    const q = keyword.trim()
    if (!q) return { items: [], hasMore: false, total: 0 }
    return this.cached(`search:playlist:${normalizeText(q)}:${page}:${limit}`, 2 * 60_000, async () => {
      try {
        const offset = (page - 1) * limit
        const data = await this.neGet(`/api/cloudsearch/pc?s=${encodeURIComponent(q)}&type=1000&limit=${limit}&offset=${offset}`)
        const r = data?.result || {}
        const list: any[] = r.playlists || []
        const total = Number(r.playlistCount || 0)
        const items: OnlinePlaylist[] = list.map((p) => {
          const playCount = Number(p.playCount || p.playcount || 0)
          return {
            id: String(p.id),
            name: String(p.name || '未命名歌单'),
            cover: neImage(p.coverImgUrl || p.picUrl, 500),
            description: p.description ? String(p.description) : '',
            creator: p.creator?.nickname ? String(p.creator.nickname) : '',
            creatorAvatar: p.creator?.avatarUrl ? neImage(p.creator.avatarUrl, 100) : null,
            trackCount: Number(p.trackCount || 0),
            playCount,
            updateTime: Number(p.updateTime || 0) || undefined,
            createTime: Number(p.createTime || 0) || undefined,
            isQuality: playCount >= 500_000
          }
        })
        return { items, hasMore: total > offset + items.length, total: total || undefined }
      } catch {
        return { items: [], hasMore: false }
      }
    })
  }

  async searchAlbums(keyword: string, page = 1, limit = 20): Promise<{ items: AlbumSummary[]; hasMore: boolean; total?: number }> {
    const q = keyword.trim()
    if (!q) return { items: [], hasMore: false, total: 0 }
    return this.cached(`search:album:${normalizeText(q)}:${page}:${limit}`, 2 * 60_000, async () => {
      try {
        const offset = (page - 1) * limit
        const data = await this.neGet(`/api/cloudsearch/pc?s=${encodeURIComponent(q)}&type=10&limit=${limit}&offset=${offset}`)
        const r = data?.result || {}
        const list: any[] = r.albums || []
        const total = Number(r.albumCount || 0)
        const items: AlbumSummary[] = list.map((a) => ({
          id: String(a.id),
          name: String(a.name || '未命名专辑'),
          cover: neImage(a.picUrl || a.blurPicUrl, 500),
          publishTime: a.publishTime ? Number(a.publishTime) : undefined,
          trackCount: Number(a.size || a.trackCount || 0) || undefined,
          artist: a.artist?.name ? String(a.artist.name) : (a.artists || []).map((x: any) => x?.name).filter(Boolean).join(' / ')
        }))
        return { items, hasMore: total > offset + items.length, total: total || undefined }
      } catch {
        return { items: [], hasMore: false }
      }
    })
  }

  async searchArtists(keyword: string, page = 1, limit = 20): Promise<{ items: SearchArtist[]; hasMore: boolean; total?: number }> {
    const q = keyword.trim()
    if (!q) return { items: [], hasMore: false, total: 0 }
    return this.cached(`search:artist:${normalizeText(q)}:${page}:${limit}`, 2 * 60_000, async () => {
      try {
        const offset = (page - 1) * limit
        const data = await this.neGet(`/api/cloudsearch/pc?s=${encodeURIComponent(q)}&type=100&limit=${limit}&offset=${offset}`)
        const r = data?.result || {}
        const list: any[] = r.artists || []
        const total = Number(r.artistCount || 0)
        const items: SearchArtist[] = list.map((a) => ({
          id: String(a.id),
          name: String(a.name || '未知歌手'),
          pic: neImage(a.picUrl || a.img1v1Url, 300),
          alias: Array.isArray(a.alias) ? a.alias.map(String) : [],
          musicSize: Number(a.musicSize || 0) || undefined,
          albumSize: Number(a.albumSize || 0) || undefined
        }))
        return { items, hasMore: total > offset + items.length, total: total || undefined }
      } catch {
        return { items: [], hasMore: false }
      }
    })
  }

  async searchPrograms(keyword: string, page = 1, limit = 20): Promise<{ items: SearchProgram[]; hasMore: boolean; total?: number }> {
    const q = keyword.trim()
    if (!q) return { items: [], hasMore: false, total: 0 }
    return this.cached(`search:program:${normalizeText(q)}:${page}:${limit}`, 2 * 60_000, async () => {
      try {
        const offset = (page - 1) * limit
        const data = await this.neGet(`/api/cloudsearch/pc?s=${encodeURIComponent(q)}&type=1009&limit=${limit}&offset=${offset}`)
        const r = data?.result || {}
        const list: any[] = r.djRadios || []
        const total = Number(r.djRadiosCount || 0)
        const items: SearchProgram[] = list.map((p) => ({
          id: String(p.id),
          name: String(p.name || '未命名节目'),
          cover: neImage(p.picUrl || p.coverUrl, 400),
          creator: p.dj?.nickname ? String(p.dj.nickname) : (p.dj?.brand ? String(p.dj.brand) : ''),
          trackCount: Number(p.programCount || p.trackCount || 0) || undefined,
          playCount: Number(p.playCount || 0) || undefined,
          description: p.desc ? String(p.desc) : p.description ? String(p.description) : '',
          category: p.category ? String(p.category) : ''
        }))
        return { items, hasMore: total > offset + items.length, total: total || undefined }
      } catch {
        return { items: [], hasMore: false }
      }
    })
  }

  async searchVideos(keyword: string, page = 1, limit = 20): Promise<{ items: SearchVideo[]; hasMore: boolean; total?: number }> {
    const q = keyword.trim()
    if (!q) return { items: [], hasMore: false, total: 0 }
    return this.cached(`search:video:${normalizeText(q)}:${page}:${limit}`, 2 * 60_000, async () => {
      try {
        const offset = (page - 1) * limit
        const data = await this.neGet(`/api/cloudsearch/pc?s=${encodeURIComponent(q)}&type=1014&limit=${limit}&offset=${offset}`)
        const r = data?.result || {}
        const list: any[] = r.videos || []
        const total = Number(r.videoCount || 0)
        const items: SearchVideo[] = list.map((v) => ({
          id: String(v.vid || v.id || ''),
          title: String(v.title || '未命名视频'),
          cover: neImage(v.coverUrl || v.cover, 400),
          creator: Array.isArray(v.creator) && v.creator[0]?.userName ? String(v.creator[0].userName) : '',
          duration: Number(v.durationms || v.duration || 0) || undefined,
          playCount: Number(v.playTime || 0) || undefined
        }))
        return { items, hasMore: total > offset + items.length, total: total || undefined }
      } catch {
        return { items: [], hasMore: false }
      }
    })
  }

  async suggest(keyword: string): Promise<{ text: string; type: string }[]> {
    const q = keyword.trim()
    if (!q) return []
    try {
      const data = await this.neGet(`/api/search/suggest/web?csrf_token=&s=${encodeURIComponent(q)}`)
      const r = data?.result || {}
      const out: { text: string; type: string }[] = []
      const seen = new Set<string>()
      const push = (text: string, type: string) => {
        const t = (text || '').trim()
        if (!t || seen.has(`${type}:${t}`)) return
        seen.add(`${type}:${t}`)
        out.push({ text: t, type })
      }
      for (const s of (r.songs || []).slice(0, 5)) {
        const artists = (s.artists || []).map((a: any) => a.name).join(' / ')
        push(artists ? `${s.name} - ${artists}` : s.name, 'song')
      }
      for (const a of (r.artists || []).slice(0, 3)) push(a.name, 'artist')
      for (const al of (r.albums || []).slice(0, 2)) push(al.name, 'album')
      for (const p of (r.playlists || []).slice(0, 2)) push(p.name, 'playlist')
      return out.slice(0, 10)
    } catch {
      return []
    }
  }

  private async nePlaylist(id: string): Promise<OnlinePlaylist> {
    try {
      const data = await this.neGet(`/api/v6/playlist/detail?id=${encodeURIComponent(id)}&n=1000`)
      const p = data?.playlist
      if (!p) throw new Error('歌单不存在或已被删除')
      let tracks: Track[] = (p.tracks || []).map((t: any) => this.mapCloudSong(t))
      if (!tracks.length && Array.isArray(p.trackIds) && p.trackIds.length) {
        const ids = p.trackIds.map((t: any) => String(t.id)).slice(0, 300)
        const detail = await this.neGet(`/api/song/detail/?ids=${encodeURIComponent(`[${ids.join(',')}]`)}`)
        tracks = (detail?.songs || []).map((s: any) => this.mapCloudSong(s))
      }
      return { ...this.mapPlaylistSummary(p), tracks, isChart: Boolean(p.specialType) }
    } catch (err) {
      const data = await this.otterPost('/netease/playlist', { playlistId: id })
      if (!data?.id) throw err
      const tracks = (data.tracks || []).map((t: any) => this.mapCloudSong(t))
      return { ...this.mapPlaylistSummary(data), tracks, isChart: Boolean(data.specialType) }
    }
  }

  async playlist(id: string): Promise<OnlinePlaylist> {
    return this.cached(`playlist:${id}`, 30 * 60_000, () => this.nePlaylist(id))
  }

  /** 解析网易云音乐 / QQ 音乐分享歌单链接或歌单 ID */
  async externalPlaylist(input: string): Promise<OnlinePlaylist> {
    const parsed = parseExternalPlaylistInput(input)
    if (!parsed) throw new Error('无法识别歌单链接，请输入网易云音乐或 QQ 音乐的歌单分享链接')
    let platform = parsed.platform
    let id = parsed.id
    if (!id && parsed.needsResolve && parsed.url) {
      const res = await httpRequest(parsed.url, {
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
          Referer: platform === 'qq' ? 'https://y.qq.com/' : 'https://music.163.com/'
        },
        timeout: 14_000
      })
      const finalUrl =
        String(res.headers['location'] || res.headers['x-referer'] || (res as any).url || '') || parsed.url
      id = resolveExternalPlaylistFromResponse(platform, finalUrl, res.text || '')
      if (!id) throw new Error('短链接未能解析出歌单 ID，请复制完整的歌单分享链接后重试')
    }
    if (!id) throw new Error('无法识别歌单链接，请输入网易云音乐或 QQ 音乐的歌单分享链接')
    if (platform === 'qq') return this.cached(`qq-playlist:${id}`, 30 * 60_000, () => this.qqPlaylist(id))
    const netease = await this.playlist(id)
    if (!netease.description) netease.description = `导入自网易云音乐歌单 ${id}`
    return netease
  }

  private async qqPlaylist(id: string): Promise<OnlinePlaylist> {
    const url =
      `https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?disstid=${encodeURIComponent(id)}` +
      `&type=1&json=1&utf8=1&onlysong=0&format=json&g_tk=5381&tabnum=1&page=0&num=1000`
    const res = await httpRequest(url, {
      headers: {
        Referer: `https://y.qq.com/n/ryqq/playlist/${id}`,
        Origin: 'https://y.qq.com',
        Accept: 'application/json, text/plain, */*'
      },
      timeout: 16_000
    })
    if (res.status >= 400) throw new Error(`QQ 音乐歌单接口错误（HTTP ${res.status}）`)
    let data: any = res.data
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data.replace(/^callback\(|\)$/g, ''))
      } catch {
        throw new Error('QQ 音乐歌单数据解析失败')
      }
    }
    const cd = data?.cdlist?.[0]
    if (!cd || !Array.isArray(cd.songlist) || !cd.songlist.length) {
      throw new Error('QQ 音乐歌单不存在、已删除，或该歌单未公开分享')
    }
    const QQ_PLATFORM = '拾光·QQ音乐（夏·立夏）'
    const tracks: Track[] = []
    const seen = new Set<string>()
    for (const s of cd.songlist as any[]) {
      const songmid = String(s?.songmid || s?.mid || '').trim()
      const title = String(s?.songname || s?.name || '').trim()
      if (!songmid || !title || seen.has(songmid)) continue
      seen.add(songmid)
      const singers = Array.isArray(s?.singer) ? s.singer.map((x: any) => String(x?.name || '').trim()).filter(Boolean) : []
      const albumMid = String(s?.albummid || s?.albumMid || '').trim()
      const artwork = albumMid ? `https://y.gtimg.cn/music/photo_new/T002R500x500M000${albumMid}.jpg` : undefined
      const interval = Number(s?.interval || 0)
      const raw = {
        id: songmid,
        title,
        artist: singers.join(' / ') || '未知歌手',
        album: String(s?.albumname || s?.album || '').trim(),
        albumMid,
        artwork,
        duration: interval
      }
      tracks.push(
        stripTrack({
          id: `mf:${QQ_PLATFORM}:${songmid}`,
          name: title,
          artist: singers.length ? singers : ['未知歌手'],
          album: raw.album || '未知专辑',
          pic: artwork || null,
          source: 'musicfree',
          url_id: songmid,
          lyric_id: songmid,
          duration: interval > 0 ? interval * 1000 : 0,
          fee: 0,
          mfPlatform: QQ_PLATFORM,
          mfId: songmid,
          mfRaw: raw
        })
      )
    }
    if (!tracks.length) throw new Error('QQ 音乐歌单中没有可导入的歌曲')
    const coverRaw = String(cd.logo || cd.disslogo || '').trim()
    const cover = coverRaw.replace(/^http:\/\//i, 'https://') || tracks.find((t) => t.pic)?.pic || null
    return {
      id: `qq:${id}`,
      name: String(cd.dissname || 'QQ音乐歌单'),
      cover,
      description: String(cd.describe || cd.desc || '').trim() || `导入自QQ音乐歌单 ${id}`,
      creator: String(cd.nickname || cd.creator?.nick || cd.uin || '').trim() || undefined,
      trackCount: tracks.length,
      playCount: Number(cd.visitnum || cd.playnum || 0) || undefined,
      tracks,
      isChart: false
    }
  }

  private async neToplist(): Promise<OnlinePlaylist[]> {
    // 串行主备，不并发打两份接口：成功就不请求备用线路，直接减半首页/榜单流量。
    const fromNe = await this.neGet('/api/toplist')
      .then((data) => (data?.list || []).map((c: any) => ({ ...this.mapPlaylistSummary(c), isChart: true, topTracks: [] })))
      .catch(() => [] as OnlinePlaylist[])
    if (fromNe.length) return fromNe
    return await this.otterPost('/netease/toplist', {})
      .then((data) => {
        const list: any[] = data?.data?.list || data?.list || []
        return list.map((c) => ({
          ...this.mapPlaylistSummary(c),
          isChart: true,
          topTracks: (c.tracks || []).map((t: any) => ({ name: t.first || '', artist: t.second || '' }))
        }))
      })
      .catch(() => [] as OnlinePlaylist[])
  }

  async charts(): Promise<OnlinePlaylist[]> {
    return this.cached('charts', 30 * 60_000, () => this.neToplist())
  }

  private async neRecommend(): Promise<OnlinePlaylist[]> {
    const fromNe = await this.neGet('/api/personalized/playlist?limit=12')
      .then((data) => (data?.result || []).map((p: any) => this.mapPlaylistSummary(p)))
      .catch(() => [] as OnlinePlaylist[])
    if (fromNe.length) return fromNe
    return await this.otterPost('/netease/recommend', {})
      .then((data) => (data?.data?.result || data?.result || []).map((p: any) => this.mapPlaylistSummary(p)))
      .catch(() => [] as OnlinePlaylist[])
  }

  private async nePlaylistSquare(cat: string, order: string, limit: number, offset: number): Promise<PlaylistPageResult> {
    try {
      const data = await this.neGet(
        `/api/playlist/list?cat=${encodeURIComponent(cat)}&order=${encodeURIComponent(order)}&limit=${limit}&offset=${offset}`
      )
      const list: any[] = data?.playlists || []
      return { playlists: list.map((p) => this.mapPlaylistSummary(p)), hasMore: list.length >= limit }
    } catch {
      const data = await this.otterPost('/netease/playlists', { cat, order, limit, offset })
      const list: any[] = data?.data?.playlists || data?.playlists || []
      return { playlists: list.map((p) => this.mapPlaylistSummary(p)), hasMore: list.length >= limit }
    }
  }

  async playlistSquare(cat = '全部', order = 'hot', limit = 24, offset = 0): Promise<PlaylistPageResult> {
    return this.cached(`square:${cat}:${order}:${limit}:${offset}`, 15 * 60_000, () =>
      this.nePlaylistSquare(cat, order, limit, offset)
    )
  }

  async home(force = false): Promise<HomeData> {
    const key = 'home'
    await this.cache.hydrate()
    if (!force) {
      // 非用户主动刷新：本地缓存（即使已超过软 TTL）直接秒返，不因“过期”自动联网。
      const hit = this.cache.get<HomeData>(key) || this.cache.getStale<HomeData>(key)
      if (hit) return hit
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      const offlineStale = this.cache.getStale<HomeData>(key)
      if (offlineStale) return offlineStale
    }
    try {
      const [recommended, chartList] = await Promise.all([
        this.neRecommend().catch(() => [] as OnlinePlaylist[]),
        this.neToplist().catch(() => [] as OnlinePlaylist[])
      ])
      if (!recommended.length && !chartList.length) throw new Error('首页内容加载失败，请检查网络后重试')
      const data: HomeData = { recommended, hotPlaylists: [], charts: chartList.slice(0, 4), fetchedAt: Date.now() }
      this.cache.set(key, data, 30 * 24 * 60 * 60_000)
      return data
    } catch (err) {
      const stale = this.cache.getStale<HomeData>(key)
      if (stale) return stale
      throw err
    }
  }

  async artist(id: string): Promise<ArtistDetail> {
    return this.cached(`artist:v2:${id}`, 30 * 60_000, async () => {
      let artist: any = null
      let hotSongs: any[] = []
      let albums: any[] = []
      let head: any = null
      try {
        const [a, al, h] = await Promise.allSettled([
          this.neGet(`/api/artist/${encodeURIComponent(id)}`),
          this.neGet(`/api/artist/albums/${encodeURIComponent(id)}?limit=12&offset=0`),
          // 网易云 head/info 才有完整歌手简介、身份标签、擅长领域与榜单排名；旧 artist 接口的 briefDesc 常为空
          this.neGet(`/api/artist/head/info/get?id=${encodeURIComponent(id)}`)
        ])
        if (a.status === 'fulfilled') {
          artist = a.value?.artist || null
          hotSongs = a.value?.hotSongs || []
        }
        if (al.status === 'fulfilled') albums = al.value?.hotAlbums || []
        if (h.status === 'fulfilled') head = h.value?.data || null
        if (!artist) throw new Error('歌手信息加载失败')
      } catch (err) {
        const data = await this.otterPost('/netease/artist', { id })
        artist = data?.data?.artist || data?.artist
        hotSongs = data?.data?.hotSongs || data?.hotSongs || []
        if (!artist) throw err
        try {
          const al = await this.otterPost('/netease/artist/albums', { id, limit: 12, offset: 0 })
          albums = al?.data?.hotAlbums || al?.hotAlbums || []
        } catch {
          albums = []
        }
      }
      const headArtist = head?.artist || {}
      const albumList: AlbumSummary[] = albums.map((a: any) => ({
        id: String(a.id),
        name: a.name || '未命名专辑',
        cover: neImage(a.picUrl || a.blurPicUrl, 500),
        publishTime: a.publishTime,
        trackCount: a.size || a.trackCount || 0
      }))
      const descList = [artist.briefDesc, artist.description, headArtist.briefDesc, headArtist.description]
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        .map((s) => s.trim())
      const briefDesc = descList.sort((x, y) => y.length - x.length)[0] || ''
      const alias = Array.from(
        new Set(
          [...(artist.alias || artist.alia || []), ...(headArtist.alias || []), ...(headArtist.transNames || [])]
            .map((s: any) => String(s || '').trim())
            .filter(Boolean)
        )
      )
      const rankVal = headArtist.rank && typeof headArtist.rank === 'object' ? headArtist.rank.rank : headArtist.rank
      const expertRoles = Array.isArray(head?.secondaryExpertIdentiy)
        ? head.secondaryExpertIdentiy
            .map((r: any) => ({
              id: r?.expertIdentiyId != null ? Number(r.expertIdentiyId) : undefined,
              name: String(r?.expertIdentiyName || '').trim(),
              count: Number(r?.expertIdentiyCount || 0)
            }))
            .filter((r: { name: string; count: number }) => r.name && r.count > 0)
        : []
      const videoCount = Number(head?.videoCount ?? headArtist.videoCount ?? 0)
      return {
        id: String(artist.id || id),
        name: artist.name || headArtist.name || '未知歌手',
        pic: neImage(artist.picUrl || artist.img1v1Url || headArtist.avatar, 500),
        alias,
        briefDesc,
        musicSize: Number(artist.musicSize || headArtist.musicSize || 0),
        albumSize: Number(artist.albumSize || headArtist.albumSize || 0),
        transNames: Array.isArray(headArtist.transNames) ? headArtist.transNames : undefined,
        identities: Array.isArray(headArtist.identities) ? headArtist.identities : undefined,
        identifyTag: Array.isArray(headArtist.identifyTag) ? headArtist.identifyTag : undefined,
        rank: rankVal ? Number(rankVal) : undefined,
        videoCount: videoCount > 0 ? videoCount : undefined,
        expertRoles: expertRoles.length ? expertRoles : undefined,
        hotSongs: hotSongs.map((s) => this.mapCloudSong(s)),
        albums: albumList
      }
    })
  }

  async album(id: string): Promise<AlbumDetail> {
    return this.cached(`album:${id}`, 30 * 60_000, async () => {
      let album: any = null
      let songs: any[] = []
      try {
        const data = await this.neGet(`/api/album/${encodeURIComponent(id)}`)
        album = data?.album || null
        songs = data?.songs || album?.songs || []
        if (!album) throw new Error('专辑不存在或已被删除')
      } catch (err) {
        const data = await this.otterPost('/netease/album', { id })
        album = data?.data?.album || data?.album
        songs = data?.data?.songs || data?.songs || album?.songs || []
        if (!album) throw err
      }
      const artistName = album.artist?.name || album.artists?.[0]?.name || '未知歌手'
      const artistId = album.artist?.id || album.artists?.[0]?.id
      return {
        id: String(album.id || id),
        name: album.name || '未命名专辑',
        pic: neImage(album.picUrl || album.blurPicUrl, 500),
        artist: artistName,
        artistId: artistId ? String(artistId) : undefined,
        publishTime: album.publishTime,
        description: album.description || album.briefDesc || '',
        tracks: songs.map((s) => this.mapCloudSong(s))
      }
    })
  }

  async lyricFast(track: Track): Promise<LyricResult> {
    if (track.source === 'musicfree') {
      return this.musicFree.getLyric(track).catch(() => ({ lyric: '', tlyric: '' }))
    }
    if (track.source === 'netease') {
      try {
        const res = await httpRequest(
          `${NETEASE_BASE}/api/song/lyric?id=${encodeURIComponent(track.lyric_id || track.id)}&lv=1&kv=1&tv=-1`,
          {
            headers: {
              Referer: 'https://music.163.com/',
              Origin: 'https://music.163.com',
              Cookie: 'os=pc; appver=2.9.7'
            },
            timeout: 4500
          }
        )
        if (res.status < 400) {
          const data = res.data
          return { lyric: data?.lrc?.lyric || '', tlyric: data?.tlyric?.lyric || '' }
        }
      } catch {
        // fall through
      }
    }
    return { lyric: '', tlyric: '' }
  }

  async lyric(track: Track, force = false): Promise<LyricResult> {
    if (track.source === 'local') return { lyric: '', tlyric: '' }
    const id = track.lyric_id || track.id
    const lyricCacheKey = `lyric:${track.source}:${id}`
    if (force) this.cache.delete(lyricCacheKey)
    return this.cached(lyricCacheKey, 24 * 60 * 60_000, async () => {
      if (track.source === 'musicfree' && isSlowMusicFreePlatform(track.mfPlatform)) {
        // QQ 导入曲目直接走官方歌词接口，避免加载慢插件和跨源搜索，批量下载写内嵌歌词时显著提速
        const mid = String(track.mfId || track.url_id || '').trim()
        if (mid) {
          try {
            const data = await this.fetchJson(
              `https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${encodeURIComponent(mid)}&format=json&nobase64=1&g_tk=5381`,
              { headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/' } },
              6000
            )
            const lyric = decodeQqLyricText(data?.lyric)
            const tlyric = decodeQqLyricText(data?.trans)
            if (lyric) return { lyric, tlyric }
          } catch {
            // fall through to generic musicfree lyric path
          }
        }
      }
      if (track.source === 'netease') {
        try {
          const data = await this.neGet(`/api/song/lyric?id=${encodeURIComponent(id)}&lv=1&kv=1&tv=-1`)
          const lyric = data?.lrc?.lyric || ''
          const tlyric = data?.tlyric?.lyric || ''
          if (lyric) return { lyric, tlyric }
        } catch {
          // fall through
        }
        try {
          const data = await this.otterGet({ types: 'lyric', source: 'netease', id })
          return { lyric: data?.lyric || '', tlyric: data?.tlyric || '' }
        } catch {
          return { lyric: '', tlyric: '' }
        }
      }
      if (track.source === 'musicfree') {
        const mf = await this.musicFree.getLyric(track).catch(() => ({ lyric: '', tlyric: '' }))
        if (mf.lyric) return mf
        try {
          const res = await this.searchNetease(`${track.name} ${track.artist?.[0] || ''}`.trim(), 1, 4)
          // 多歌词源回退必须同时校验歌名、歌手与时长，避免同名不同歌手的歌词被错误嵌入/展示
          const match = this.pickBestCandidate(res.items, track, 'netease')
          if (match) {
            const data = await this.neGet(`/api/song/lyric?id=${encodeURIComponent(match.id)}&lv=1&kv=1&tv=-1`)
            const lyric = data?.lrc?.lyric || ''
            if (lyric) return { lyric, tlyric: data?.tlyric?.lyric || '' }
          }
        } catch {
          // ignore
        }
        return mf
      }
      if (track.source === 'flac') {
        try {
          const data = await this.flacPost('getLyric', {
            platform: track.flacPlatform || FLAC_PLATFORM,
            songid: track.url_id || track.id,
            time: track.flacTime || '',
            sign: track.flacSign || ''
          })
          const lyric = typeof data === 'string' ? data : data?.lyric || ''
          if (lyric) return { lyric, tlyric: '' }
        } catch {
          // fall through to netease search
        }
        try {
          const res = await this.searchNetease(`${track.name} ${track.artist?.[0] || ''}`.trim(), 1, 4)
          const match = this.pickBestCandidate(res.items, track, 'netease')
          if (match) {
            const data = await this.neGet(`/api/song/lyric?id=${encodeURIComponent(match.id)}&lv=1&kv=1&tv=-1`)
            const lyric = data?.lrc?.lyric || ''
            if (lyric) return { lyric, tlyric: data?.tlyric?.lyric || '' }
          }
        } catch {
          // ignore
        }
        return { lyric: '', tlyric: '' }
      }
      try {
        const data = await this.otterGet({ types: 'lyric', source: 'joox', id })
        return { lyric: data?.lyric || '', tlyric: data?.tlyric || '' }
      } catch {
        try {
          const data = await this.gdGet({ types: 'lyric', source: 'joox', id })
          return { lyric: data?.lyric || '', tlyric: data?.tlyric || '' }
        } catch {
          return { lyric: '', tlyric: '' }
        }
      }
    })
  }

  async pic(track: Track, size = 500): Promise<string | null> {
    if (track.pic && (track.pic.startsWith('http') || track.pic.startsWith('data:') || track.pic.startsWith('https://localhost'))) {
      return track.pic.startsWith('http') ? neImage(track.pic, size) || track.pic : track.pic
    }
    if (track.cloud && !track.pic) {
      try {
        const res = await window.pulque.cloudMusic.cover(track.cloud.entryId)
        if (res?.dataUrl) return res.dataUrl
      } catch {
        // fall through
      }
    }
    if (track.source === 'local') return track.pic || null
    const id = track.pic_id || track.id
    return this.cached(`pic:${track.source}:${id}:${size}`, 24 * 60 * 60_000, async () => {
      if (track.source === 'netease') {
        try {
          const data = await this.otterGet({ types: 'pic', source: 'netease', id, size })
          if (data?.url) return toHttps(data.url)
        } catch {
          // fall through
        }
        try {
          const data = await this.neGet(`/api/song/detail/?ids=${encodeURIComponent(`[${track.id}]`)}`)
          const url = data?.songs?.[0]?.album?.picUrl || data?.songs?.[0]?.al?.picUrl
          if (url) return neImage(url, size)
        } catch {
          // fall through
        }
        return null
      }
      if (track.source === 'musicfree') {
        try {
          const res = await this.searchNetease(`${track.name} ${track.artist?.[0] || ''}`.trim(), 1, 4)
          const match = this.pickBestCandidate(res.items, track, 'netease')
          if (match?.pic) return neImage(match.pic, size) || match.pic
        } catch {
          // ignore
        }
        return null
      }
      if (track.source === 'flac') {
        if (track.pic) return toHttps(track.pic)
        try {
          const res = await this.searchFlac(`${track.name} ${track.artist?.[0] || ''}`.trim(), 1, 4)
          // 先认精确 id，再按歌名/歌手/时长匹配；不能直接拿第一条结果，避免嵌入别的歌的封面
          const exact = res.items.find((t) => String(t.id) === String(track.id))
          const match = exact || this.pickBestCandidate(res.items, track, 'flac')
          return match?.pic || null
        } catch {
          return null
        }
      }
      try {
        const data = await this.otterGet({ types: 'pic', source: 'joox', id, size })
        return toHttps(data?.url)
      } catch {
        try {
          const data = await this.gdGet({ types: 'pic', source: 'joox', id, size })
          return toHttps(data?.url)
        } catch {
          return null
        }
      }
    })
  }

  /**
   * 多源高质量封面：曲目自身封面 + 网易云 / 无损 / Joox 同曲搜索结果，
   * 按画质打分选最高质量的一张（显示与下载共用）。
   */
  /**
   * 手动换封面：返回当前音源原图 + 其他音源（网易云/无损/JOOX）同曲可选封面。
   */
  async coverCandidates(track: Track, size = 1000): Promise<CoverCandidate[]> {
    const result: CoverCandidate[] = []
    const push = (
      raw: string | null | undefined,
      source: string,
      sourceLabel: string,
      base: number,
      upgrade: boolean
    ) => {
      let u = toHttps(raw)
      if (!u) return
      if (!/^https?:\/\//i.test(u) && !u.startsWith('data:')) return
      if (upgrade && u.includes('126.net')) u = upgradeNeteaseCover(u, size)
      if (result.some((c) => c.url === u)) return
      const score = coverQualityScore(u, base)
      if (score < 0) return
      const resolution = describeCoverResolution(u)
      result.push({ url: u, source, sourceLabel, score, ...(resolution ? { resolution } : {}) })
    }
    push(
      track.pic,
      'current',
      '当前音源',
      track.source === 'netease' ? 96 : track.source === 'joox' ? 66 : track.source === 'flac' ? 58 : 50,
      false
    )
    const query = `${track.name || ''} ${(track.artist || [])[0] || ''}`.trim()
    if (!query) {
      result.sort((a, b) => b.score - a.score)
      return result
    }
    const key = `covercands:v4:${normalizeText(track.name)}:${normalizeText((track.artist || [])[0] || '')}:${normalizeText(track.album || '')}:${Math.round((track.duration || 0) / 5000)}:${size}`
    const others = await this.cached(key, 12 * 60 * 60_000, async () => {
      const list: CoverCandidate[] = []
      const add = (u: string, source: string, sourceLabel: string, score: number) => {
        if (list.some((c) => c.url === u)) return
        if (list.length >= 18) return
        const resolution = describeCoverResolution(u)
        list.push({ url: u, source, sourceLabel, score, ...(resolution ? { resolution } : {}) })
      }
      const collect = (
        items: Track[],
        source: string,
        sourceLabel: string,
        base: number,
        upgrade: boolean,
        max: number
      ) => {
        const scored: { url: string; score: number }[] = []
        for (const c of items) {
          if (!c.pic) continue
          let u = toHttps(c.pic)
          if (!u || (!/^https?:\/\//i.test(u) && !u.startsWith('data:'))) continue
          if (upgrade) u = upgradeMusicSourceCover(u, size)
          // 同曲置信度 + 画质综合打分；翻唱/伴奏/合集专辑/占位图返回 -1 直接剔除
          const score = coverMatchScore(track, { name: c.name, artist: c.artist, album: c.album, duration: c.duration }, base, u)
          if (score < 0) continue
          if (!scored.some((x) => x.url === u)) scored.push({ url: u, score })
        }
        scored.sort((a, b) => b.score - a.score)
        for (const item of scored.slice(0, max)) add(item.url, source, sourceLabel, item.score)
      }
      const collectMusicFree = (items: Track[], max: number) => {
        const scored: { url: string; score: number; label: string }[] = []
        for (const c of items) {
          if (!c.pic) continue
          const u = upgradeMusicSourceCover(toHttps(c.pic), size)
          if (!u || !/^https?:\/\//i.test(u)) continue
          const score = coverMatchScore(track, { name: c.name, artist: c.artist, album: c.album, duration: c.duration }, 56, u)
          if (score < 0) continue
          if (!scored.some((x) => x.url === u)) {
            const label = String(c.mfPlatform || 'MusicFree').replace(/^拾光·/, '').replace(/（[^）]*）/g, '') || 'MusicFree'
            scored.push({ url: u, score, label })
          }
        }
        scored.sort((a, b) => b.score - a.score)
        for (const item of scored.slice(0, max)) add(item.url, 'musicfree', item.label, item.score)
      }
      const empty = (source: ApiSource): SearchResult => ({ items: [] as Track[], hasMore: false, source })
      const neP = withTimeout(this.searchNetease(query, 1, 10).catch(() => empty('netease')), 4200, empty('netease'))
      const flP = this.isSourceEnabled('flac')
        ? withTimeout(this.searchFlac(query, 1, 10).catch(() => empty('flac')), 3800, empty('flac'))
        : Promise.resolve(empty('flac'))
      const jxP = this.isSourceEnabled('joox')
        ? withTimeout(this.searchJoox(query, 1, 10).catch(() => empty('joox')), 4200, empty('joox'))
        : Promise.resolve(empty('joox'))
      const mfP = this.isSourceEnabled('musicfree')
        ? withTimeout(this.musicFree.search(query, 24).catch(() => [] as Track[]), 9000, [] as Track[])
        : Promise.resolve([] as Track[])
      const extraP = fetchExtraCoverSources(
        track,
        (url, init, timeoutMs) => this.fetchJson(url, init, timeoutMs),
        size
      ).catch(() => [] as CoverCandidate[])
      const [ne, fl, jx, mf, extra] = await Promise.all([neP, flP, jxP, mfP, extraP])
      collect(ne.items, 'netease', '网易云音乐', 100, true, 2)
      collect(fl.items, 'flac', '无损音乐', 62, true, 2)
      collect(jx.items, 'joox', 'JOOX', 74, true, 2)
      collectMusicFree(mf, 4)
      for (const c of extra) {
        if (!c?.url || list.some((x) => x.url === c.url)) continue
        add(c.url, c.source, c.sourceLabel, c.score)
      }
      list.sort((a, b) => b.score - a.score)
      return list
    })
    for (const c of Array.isArray(others) ? others : []) {
      if (!c?.url || result.some((x) => x.url === c.url)) continue
      result.push(c)
    }
    result.sort((a, b) => b.score - a.score)
    return result
  }

  async bestCover(track: Track, size = 1000): Promise<string | null> {
    if (track.pic && !track.pic.startsWith('http') && track.source === 'local') return track.pic
    if (track.source === 'local' && !track.name) return track.pic || null
    const key = `bestcover:v3:${normalizeText(track.name)}:${normalizeText((track.artist || [])[0] || '')}:${normalizeText(track.album || '')}:${Math.round((track.duration || 0) / 5000)}:${size}`
    return this.cached(key, 24 * 60 * 60_000, async () => {
      const candidates: { url: string; score: number }[] = []
      const push = (url: string | null | undefined, base: number) => {
        const u = toHttps(url)
        if (!u || (!/^https?:\/\//i.test(u) && !u.startsWith('data:'))) return
        const finalUrl = u.includes('126.net') ? upgradeNeteaseCover(u, size) : u
        const score = coverQualityScore(finalUrl, base)
        if (score < 0) return
        if (!candidates.some((c) => c.url === finalUrl)) candidates.push({ url: finalUrl, score })
      }
      push(track.pic, track.source === 'netease' ? 96 : track.source === 'joox' ? 66 : track.source === 'flac' ? 58 : 50)
      const query = `${track.name || ''} ${(track.artist || [])[0] || ''}`.trim()
      if (query) {
        const empty = (source: ApiSource): SearchResult => ({ items: [] as Track[], hasMore: false, source })
        const neP = withTimeout(this.searchNetease(query, 1, 6).catch(() => empty('netease')), 3800, empty('netease'))
        const flP = this.isSourceEnabled('flac')
          ? withTimeout(this.searchFlac(query, 1, 6).catch(() => empty('flac')), 3600, empty('flac'))
          : Promise.resolve(empty('flac'))
        const jxP = this.isSourceEnabled('joox')
          ? withTimeout(this.searchJoox(query, 1, 6).catch(() => empty('joox')), 4200, empty('joox'))
          : Promise.resolve(empty('joox'))
        const [ne, fl, jx] = await Promise.all([neP, flP, jxP])
        const addFrom = (items: Track[], base: number) => {
          const best = pickCoverFromCandidates(track, items, base)
          if (best) push(best.url, base)
        }
        addFrom(ne.items, 100)
        addFrom(fl.items, 62)
        addFrom(jx.items, 74)
      }
      if (!candidates.length) return null
      candidates.sort((a, b) => b.score - a.score)
      return candidates[0].url
    })
  }

  private mapComment(c: any): CommentItem {
    const replied = Array.isArray(c.beReplied) && c.beReplied.length ? c.beReplied[0] : null
    return {
      id: String(c.commentId || c.id || Math.random()),
      user: c.user?.nickname || '匿名用户',
      avatar: toHttps(c.user?.avatarUrl),
      content: c.content || '',
      time: Number(c.time || 0),
      timeStr: c.timeStr || '',
      likedCount: Number(c.likedCount || 0),
      location: c.ipLocation?.location || '',
      repliedUser: replied?.user?.nickname,
      repliedContent: replied?.content
    }
  }

  async comments(id: string, limit = 20, offset = 0): Promise<CommentsResult> {
    return this.cached(`comments:${id}:${limit}:${offset}`, 10 * 60_000, async () => {
      try {
        const data = await this.neGet(`/api/v1/resource/comments/R_SO_4_${encodeURIComponent(id)}?limit=${limit}&offset=${offset}`)
        return {
          hot: offset === 0 ? (data?.hotComments || []).map((c: any) => this.mapComment(c)) : [],
          comments: (data?.comments || []).map((c: any) => this.mapComment(c)),
          total: Number(data?.total || 0),
          more: Boolean(data?.more)
        }
      } catch {
        const data = await this.otterPost('/netease/comments/hot', { id, limit, offset })
        const d = data?.data || data || {}
        return {
          hot: offset === 0 ? (d.hotComments || []).map((c: any) => this.mapComment(c)) : [],
          comments: (d.comments || []).map((c: any) => this.mapComment(c)),
          total: Number(d.total || 0),
          more: Boolean(d.hasMore || d.more)
        }
      }
    })
  }

  private async neDirectUrl(id: string, brKbps: number): Promise<UrlCandidate | null> {
    const res = await this.fetchWithRetry(
      `${NETEASE_BASE}/api/song/enhance/player/url?id=${encodeURIComponent(id)}&ids=${encodeURIComponent(`[${id}]`)}&br=${brKbps * 1000}`,
      {
        headers: {
          Referer: 'https://music.163.com/',
          Origin: 'https://music.163.com',
          Cookie: 'os=pc; appver=2.9.7'
        },
        timeout: 6000
      },
      1
    )
    if (res.status >= 400) throw new Error(`网易云接口错误（HTTP ${res.status}）`)
    const data = res.data
    const item = data?.data?.[0]
    if (!item?.url) return null
    return {
      url: toHttps(item.url) as string,
      br: Math.round(Number(item.br || brKbps * 1000) / 1000),
      size: Number(item.size || 0) || undefined,
      type: item.type || item.encodeType || undefined,
      trial: Boolean(item.freeTrialInfo)
    }
  }

  private async gdUrl(source: MusicSource, id: string, br: number, forceRefresh = false): Promise<UrlCandidate | null> {
    const params: Record<string, string | number> = { types: 'url', source, id, br }
    if (forceRefresh) params._t = Date.now()
    const fast = { timeout: 4500, attempts: 1 }
    let data: any
    try {
      data = await this.otterGet(params, fast)
    } catch {
      data = await this.gdGet({ types: 'url', source, id, br }, fast)
    }
    if (!data?.url) return null
    return { url: toHttps(data.url) as string, br: Number(data.br || br), size: Number(data.size || 0) || undefined }
  }

  private toPlayUrl(candidate: UrlCandidate, requestedBr: number, source: MusicSource, fallbackFrom?: string): PlayUrlResult {
    const actualBr = candidate.br || requestedBr
    const isLosslessDowngrade = requestedBr >= 740 && actualBr < 740
    const fallback =
      candidate.fallback || Boolean(fallbackFrom) || isLosslessDowngrade || (requestedBr === 999 && actualBr < 999 && actualBr < 740)
    return {
      url: candidate.url,
      streamUrl: candidate.url,
      br: actualBr,
      size: candidate.size,
      type: candidate.type,
      source,
      quality: qualityLabel(actualBr),
      trial: candidate.trial,
      fallback,
      fallbackFrom: fallbackFrom || (isLosslessDowngrade ? qualityLabel(requestedBr) : undefined),
      expiresAt: Date.now() + 8 * 60_000
    }
  }

  private async resolveNeteaseUrl(track: Track, br: number, forceRefresh = false): Promise<PlayUrlResult | null> {
    const id = track.url_id || track.id
    const key = `url:netease:${id}:${br}`
    if (!forceRefresh) {
      const hit = this.cache.get<PlayUrlResult>(key)
      if (hit && hit.expiresAt > Date.now() + 45_000) return hit
    }
    let result: PlayUrlResult | null = null
    if (br >= 740) {
      const lossless = await this.gdUrl('netease', id, br, forceRefresh).catch(() => null)
      if (lossless) result = this.toPlayUrl(lossless, br, 'netease')
      else {
        const direct = await this.neDirectUrl(id, 320).catch(() => null)
        if (direct) result = this.toPlayUrl({ ...direct, fallback: true }, br, 'netease', qualityLabel(br))
      }
    } else {
      const direct = await this.neDirectUrl(id, br).catch(() => null)
      if (direct && !direct.trial) result = this.toPlayUrl(direct, br, 'netease')
      else {
        const gd = await this.gdUrl('netease', id, br, forceRefresh).catch(() => null)
        if (gd) result = this.toPlayUrl(gd, br, 'netease')
        else if (direct?.trial) result = this.toPlayUrl(direct, br, 'netease')
        else {
          for (const fallbackBr of [320, 192, 128].filter((b) => b < br)) {
            const lower = await this.neDirectUrl(id, fallbackBr).catch(() => null)
            if (lower && !lower.trial) {
              result = this.toPlayUrl({ ...lower, fallback: true }, br, 'netease', qualityLabel(br))
              break
            }
          }
        }
      }
    }
    if (result) this.cache.set(key, result, 8 * 60_000)
    return result
  }

  private async resolveJooxUrl(track: Track, br: number, forceRefresh = false): Promise<PlayUrlResult | null> {
    const id = track.url_id || track.id
    const key = `url:joox:${id}:${br}`
    if (!forceRefresh) {
      const hit = this.cache.get<PlayUrlResult>(key)
      if (hit && hit.expiresAt > Date.now() + 45_000) return hit
    }
    const reqBr = Math.min(br, 320)
    const fast = { timeout: 4500, attempts: 1 }
    let candidate: UrlCandidate | null = null
    try {
      const params: Record<string, string | number> = { types: 'url', source: 'joox', id, br: reqBr }
      if (forceRefresh) params._t = Date.now()
      const data = await this.otterGet(params, fast)
      if (data?.url) candidate = { url: toHttps(data.url) as string, br: Number(data.br || reqBr), size: Number(data.size || 0) || undefined }
    } catch {
      candidate = null
    }
    if (!candidate) {
      try {
        const data = await this.gdGet({ types: 'url', source: 'joox', id, br: reqBr }, fast)
        if (data?.url) candidate = { url: toHttps(data.url) as string, br: Number(data.br || reqBr), size: Number(data.size || 0) || undefined }
      } catch {
        candidate = null
      }
    }
    if (candidate) {
      const result = this.toPlayUrl(candidate, br, 'joox', br > 320 ? qualityLabel(br) : undefined)
      this.cache.set(key, result, 8 * 60_000)
      return result
    }
    return null
  }

  private scoreCandidate(candidate: Track, track: Track, target: 'netease' | 'joox' | 'flac' | 'musicfree'): number {
    if (!candidate || !candidate.name) return -1
    const exactName = titlesCompatible(track.name, candidate.name, track.artist, candidate.artist)
    const fuzzyName = exactName ? false : titlesFuzzyCompatible(track.name, candidate.name, track.artist, candidate.artist)
    if (!exactName && !fuzzyName) return -1
    const durDiff = track.duration && candidate.duration ? Math.abs(track.duration - candidate.duration) : 0
    const hasBothArtists = (track.artist || []).length > 0 && (candidate.artist || []).length > 0
    const artistMismatch = hasBothArtists && !artistsCompatible(track.artist, candidate.artist)
    if (artistMismatch) {
      // 歌名完全一致且时长几乎一模一样（≤1.5 秒）时，可能是分词/平台把作曲者填成歌手（如「娘々サービスメドレー」），
      // 允许作为低优先级候选；模糊歌名或时长有差异时仍严格拒绝，避免下错翻唱版本。
      const exactSameRecording = exactName && Boolean(track.duration && candidate.duration && durDiff <= 1500)
      if (!exactSameRecording) return -1
    }
    if (track.duration && candidate.duration) {
      if (durDiff > 15000) return -1
      if (fuzzyName && durDiff > 12000) return -1
    }
    let sc = exactName ? 6 : 3
    if (artistMismatch) sc -= 3
    if (track.duration && candidate.duration) {
      if (durDiff <= 1500) sc += 4
      else if (durDiff <= 5000) sc += 2
    }
    if (target === 'flac' && candidate.lossless) sc += 2
    return sc
  }

  /** 返回按匹配度排序的候选列表（下载/播放回退需要尝试多个候选，不能只赌第一名） */
  private rankCandidates(
    items: Track[] | undefined,
    track: Track,
    target: 'netease' | 'joox' | 'flac' | 'musicfree'
  ): Track[] {
    const seen = new Set<string>()
    const scored: Array<{ candidate: Track; score: number }> = []
    for (const candidate of items || []) {
      if (!candidate) continue
      const key = `${candidate.source || target}|${candidate.mfPlatform || ''}|${candidate.mfId || candidate.url_id || candidate.id}`
      if (seen.has(key)) continue
      seen.add(key)
      const score = this.scoreCandidate(candidate, track, target)
      if (score >= 0) scored.push({ candidate, score })
    }
    scored.sort((a, b) => b.score - a.score)
    return scored.map((x) => x.candidate)
  }

  private pickBestCandidate(
    items: Track[] | undefined,
    track: Track,
    target: 'netease' | 'joox' | 'flac' | 'musicfree'
  ): Track | null {
    return this.rankCandidates(items, track, target)[0] || null
  }

  private playCacheKey(track: Pick<Track, 'source' | 'id'>, br: number): string {
    return `play:${track.source}:${track.id}:${br}`
  }

  /** 查找该曲目最近解析过的可用直链：优先复用正在播放时拿到的地址，避免下载强制刷新再次失败 */
  private getCachedPlayUrlForTrack(track: Track, preferredBr: number, allowAnyQuality = false): PlayUrlResult | null {
    const now = Date.now()
    const valid = (hit: PlayUrlResult | undefined) => Boolean(hit?.url && hit.expiresAt > now + 45_000)
    if (preferredBr > 0) {
      const exactKey = this.cache.get<PlayUrlResult>(this.playCacheKey(track, preferredBr))
      if (valid(exactKey)) return exactKey!
    }
    const pickBest = (list: PlayUrlResult[]): PlayUrlResult | null => {
      const usable = list.filter((hit) => valid(hit))
      if (!usable.length) return null
      if (preferredBr <= 0) return usable.sort((a, b) => (b.br || 0) - (a.br || 0))[0]
      return usable.sort((a, b) => {
        const da = Math.abs((a.br || 0) - preferredBr)
        const db = Math.abs((b.br || 0) - preferredBr)
        if (da !== db) return da - db
        return (b.br || 0) - (a.br || 0)
      })[0]
    }
    if (allowAnyQuality) {
      const generic = pickBest(
        this.cache.findFreshByPrefix<PlayUrlResult>(`play:${track.source}:${track.id}:`, 45_000)
      )
      if (generic) return generic
    }
    if (track.source === 'musicfree') {
      const media = this.musicFree.peekCachedMedia(track, preferredBr)
      if (media) {
        return {
          url: media.url,
          streamUrl: media.url,
          br: media.br,
          size: media.size,
          type: media.type,
          source: 'musicfree',
          quality: media.quality,
          headers: media.headers,
          resolvedTrack: track,
          expiresAt: now + 4 * 60_000
        }
      }
    }
    if (track.source === 'netease' || track.source === 'flac' || track.source === 'joox') {
      const ids = new Set([track.url_id, track.id].map((v) => String(v || '').trim()).filter(Boolean))
      const hits: PlayUrlResult[] = []
      for (const id of ids) {
        hits.push(...this.cache.findFreshByPrefix<PlayUrlResult>(`url:${track.source}:${id}:`, 45_000))
      }
      const picked = pickBest(hits)
      if (picked) return picked
    }
    return null
  }

  private async resolveMusicFreeMatch(
    match: Track,
    original: Track,
    br: number,
    forceRefresh: boolean,
    shouldAbort?: () => boolean
  ): Promise<PlayUrlResult | null> {
    if (!this.enabledSources.musicfree || shouldAbort?.()) return null
    if (isSlowMusicFreePlatform(match.mfPlatform)) return null
    const probeTrack: Track = {
      ...match,
      duration: match.duration || original.duration,
      pic: original.manualCoverUrl || original.pic || match.pic,
      manualCoverUrl: original.manualCoverUrl,
      album: original.album || match.album
    }
    const media = await this.musicFree
      .resolveMedia(probeTrack, br, forceRefresh, shouldAbort)
      .catch(() => null)
    if (!media || shouldAbort?.()) return null
    return {
      url: media.url,
      streamUrl: media.url,
      br: media.br,
      size: media.size,
      type: media.type,
      source: 'musicfree',
      quality: media.quality,
      headers: media.headers,
      resolvedTrack: probeTrack,
      expiresAt: Date.now() + 5 * 60_000
    }
  }

  private async resolveQqFastUrl(
    track: Track,
    br: number,
    forceRefresh: boolean,
    shouldAbort?: () => boolean
  ): Promise<PlayUrlResult | null> {
    if (!this.enabledSources.musicfree || shouldAbort?.()) return null
    const mid = String(track.mfId || track.url_id || '').trim()
    if (!mid) return null
    const key = `url:qqfast:${mid}:${br}`
    if (!forceRefresh) {
      const hit = this.cache.get<PlayUrlResult>(key)
      if (hit && hit.expiresAt > Date.now() + 45_000) return hit
    }
    const media = await this.musicFree.resolveQqFast(track, br, shouldAbort).catch(() => null)
    if (!media || shouldAbort?.()) return null
    const result: PlayUrlResult = {
      url: media.url,
      streamUrl: media.url,
      br: media.br,
      size: media.size,
      type: media.type,
      source: 'musicfree',
      quality: media.quality,
      headers: media.headers,
      resolvedTrack:
        media.artwork && !track.manualCoverUrl
          ? { ...track, pic: media.artwork, album: track.album || '' }
          : track,
      expiresAt: Date.now() + 5 * 60_000
    }
    this.cache.set(key, result, 5 * 60_000)
    return result
  }

  private async fallbackSearch(
    track: Track,
    target: 'netease' | 'joox' | 'flac' | 'musicfree',
    br: number,
    forceRefresh: boolean,
    shouldAbort?: () => boolean,
    relaxed = false
  ): Promise<PlayUrlResult | null> {
    if (shouldAbort?.()) return null
    const queries = buildSearchQueries(track, relaxed)
    if (!queries.length) return null
    try {
      const empty: SearchResult = { items: [], hasMore: false, source: target }
      const maxCandidates = target === 'musicfree' ? 4 : 2
      const ranked: Track[] = []
      const seen = new Set<string>()
      const addCandidates = (items: Track[]) => {
        for (const candidate of this.rankCandidates(items, track, target)) {
          if (target === 'musicfree' && isSlowMusicFreePlatform(candidate.mfPlatform)) continue
          const key = `${candidate.source || target}|${candidate.mfPlatform || ''}|${candidate.mfId || candidate.url_id || candidate.id}`
          if (seen.has(key)) continue
          seen.add(key)
          ranked.push(candidate)
          if (ranked.length >= maxCandidates) break
        }
      }
      for (const query of queries) {
        if (shouldAbort?.() || ranked.length >= maxCandidates) break
        const searchPromise =
          target === 'netease'
            ? this.searchNetease(query, 1, 8, true)
            : target === 'joox'
              ? this.searchJoox(query, 1, 8, true)
              : target === 'musicfree'
                ? this.musicFree
                    .search(query, 16, this.musicFree.getFallbackSearchPlatforms(), true)
                    .then((items) => ({ items, hasMore: false, source: 'musicfree' as const }))
                : this.searchFlac(query, 1, 8, true)
        const res = await withTimeout(searchPromise, target === 'musicfree' ? 6500 : 4500, empty)
        if (shouldAbort?.()) return null
        addCandidates(res.items)
      }
      if (!ranked.length || shouldAbort?.()) return null

      // 关键修复：不能只取匹配度第一的候选就放弃——第一候选可能恰好是 VIP/下架/慢平台，
      // 必须尝试前 2-3 个候选（MusicFree 跨平台候选并行竞速），否则一个坏候选就会让整首歌解析失败。
      let resolved: PlayUrlResult | null = null
      let resolvedMatch: Track = ranked[0]
      if (target === 'musicfree') {
        const probesAbort = { aborted: false }
        const probeAborted = () => probesAbort.aborted || Boolean(shouldAbort?.())
        const probes = ranked.slice(0, 3).map((candidate) => () =>
          this.resolveMusicFreeMatch(candidate, track, br, true, probeAborted).then((result) =>
            result ? { result, candidate } : null
          )
        )
        const picked = await resolveFirstAvailable(probes[0], probes.slice(1), {
          graceMs: 0,
          timeoutMs: 8500,
          settleAfterAlternatesFailMs: 900,
          signal: probesAbort,
          isValid: (value) => Boolean(value?.result?.url)
        })
        if (shouldAbort?.()) return null
        if (picked) {
          resolved = picked.result
          resolvedMatch = picked.candidate
        }
      } else {
        const runFor = (candidate: Track) => () =>
          target === 'netease'
            ? this.resolveNeteaseUrl(candidate, Math.min(br, 320), forceRefresh)
            : target === 'joox'
              ? this.resolveJooxUrl(candidate, Math.min(br, 320), forceRefresh)
              : this.resolveFlacUrl(candidate, br, forceRefresh)
        resolved = await resolveFirstAvailable(runFor(ranked[0]), ranked.slice(1, 3).map(runFor), {
          graceMs: 1200,
          timeoutMs: 9000,
          settleAfterAlternatesFailMs: 600
        })
      }
      if (!resolved || shouldAbort?.()) return null
      return {
        ...resolved,
        fallback: true,
        fallbackFrom: sourceName(track.source),
        resolvedTrack: {
          ...resolvedMatch,
          pic: track.manualCoverUrl || track.pic || resolvedMatch.pic,
          manualCoverUrl: track.manualCoverUrl,
          album: track.album || resolvedMatch.album
        }
      }
    } catch {
      return null
    }
  }

  private async resolveMusicFreeUrl(
    track: Track,
    br: number,
    forceRefresh = false,
    shouldAbort?: () => boolean,
    relaxed = false
  ): Promise<PlayUrlResult | null> {
    if (!this.enabledSources.musicfree) return null
    if (shouldAbort?.()) return null
    // QQ 音乐插件取链慢且容易被外部接口拖住，直接跳过它去匹配其它 MusicFree 音源或其它源。
    const skipDirect = isSlowMusicFreePlatform(track.mfPlatform)
    let media = skipDirect
      ? null
      : await this.musicFree.resolveMedia(track, br, forceRefresh, shouldAbort).catch(() => null)
    let resolvedTrack: Track | undefined
    if (!media && !shouldAbort?.()) {
      const queries = buildSearchQueries(track, relaxed)
      const candidates: Track[] = []
      const seen = new Set<string>()
      for (const query of queries) {
        if (shouldAbort?.() || candidates.length >= 3) break
        const matches = await withTimeout(
          this.musicFree.search(query, 16, this.musicFree.getFallbackSearchPlatforms(), true).catch(() => [] as Track[]),
          6500,
          [] as Track[]
        )
        if (shouldAbort?.()) return null
        const scored = this.rankCandidates(matches, track, 'musicfree')
          .filter((m) => !isSlowMusicFreePlatform(m.mfPlatform))
          .map((m) => ({ m, score: this.scoreCandidate(m, track, 'musicfree') }))
          .filter((x) => x.score >= 0)
          .sort((a, b) => b.score - a.score)
        for (const { m } of scored) {
          const key = `${m.mfPlatform}:${m.mfId || m.id}`
          if (seen.has(key)) continue
          seen.add(key)
          candidates.push(m)
          if (candidates.length >= 3) break
        }
      }
      if (candidates.length) {
        // 只尝试前 3 个最匹配候选，并行竞速，谁先拿到有效直链就用谁，避免逐个等待慢平台。
        const probesAbort = { aborted: false }
        const probeAborted = () => probesAbort.aborted || Boolean(shouldAbort?.())
        const probes = candidates.slice(0, 3).map((candidate) => {
          const probeTrack: Track = {
            ...candidate,
            duration: candidate.duration || track.duration,
            pic: track.manualCoverUrl || track.pic || candidate.pic,
            manualCoverUrl: track.manualCoverUrl,
            album: track.album || candidate.album
          }
          return () =>
            this.musicFree
              .resolveMedia(probeTrack, br, true, probeAborted)
              .then((value) => (value ? { media: value, track: probeTrack } : null))
              .catch(() => null)
        })
        const picked = await resolveFirstAvailable(probes[0], probes.slice(1), {
          graceMs: 0,
          timeoutMs: 8000,
          settleAfterAlternatesFailMs: 900,
          signal: probesAbort,
          isValid: (value) => Boolean(value?.media?.url)
        })
        if (shouldAbort?.()) return null
        if (picked) {
          media = picked.media
          resolvedTrack = picked.track
        }
      }
    }
    if (!media || shouldAbort?.()) return null
    return {
      url: media.url,
      streamUrl: media.url,
      br: media.br,
      size: media.size,
      type: media.type,
      source: 'musicfree',
      quality: media.quality,
      headers: media.headers,
      resolvedTrack,
      expiresAt: Date.now() + 5 * 60_000
    }
  }

  async playUrl(
    track: Track,
    br = 320,
    forceRefresh = false,
    options: { timeoutMs?: number; relaxed?: boolean; allowAnyQuality?: boolean } = {}
  ): Promise<PlayUrlResult> {
    if (track.source === 'local') {
      if (!track.filePath) throw new Error('本地文件路径缺失')
      const url = Capacitor.convertFileSrc(track.filePath)
      return {
        url,
        streamUrl: url,
        br: track.bitrate ? Math.round(track.bitrate / 1000) : 0,
        size: track.size,
        type: track.format,
        source: 'local',
        quality: track.lossless ? '无损' : '本地',
        expiresAt: Date.now() + 24 * 60 * 60_000
      }
    }
    if (!forceRefresh) {
      await this.cache.hydrate()
      const cached = this.getCachedPlayUrlForTrack(track, br, Boolean(options.allowAnyQuality))
      if (cached) return cached
    }
    const relaxed = Boolean(options.relaxed)
    const abort = { aborted: false }
    const shouldAbort = () => abort.aborted
    const primary = (): Promise<PlayUrlResult | null> => {
      const startedAt = Date.now()
      const run = (): Promise<PlayUrlResult | null> => {
        if (track.source === 'musicfree') {
          // 导入自 QQ 音乐歌单/QQ 插件歌曲不再先等慢插件，立即并行匹配其它可用音源。
          if (isSlowMusicFreePlatform(track.mfPlatform)) return Promise.resolve(null)
          return this.resolveMusicFreeUrl(track, br, forceRefresh, shouldAbort, relaxed)
        }
        if (track.source === 'netease') return this.resolveNeteaseUrl(track, br, forceRefresh)
        if (track.source === 'joox') return this.resolveJooxUrl(track, br, forceRefresh)
        if (track.source === 'flac') return this.resolveFlacUrl(track, br, forceRefresh)
        return Promise.resolve(null)
      }
      return Promise.resolve()
        .then(run)
        .then((value) => {
          const latency = Date.now() - startedAt
          if (value?.url && !value.trial) sourceHealth.recordSuccess(track.source, latency)
          else sourceHealth.recordFailure(track.source, latency, 'empty')
          return value
        })
        .catch((err) => {
          sourceHealth.recordFailure(track.source, Date.now() - startedAt, String((err as any)?.message || err))
          throw err
        })
    }
    const orderBySource: Record<MusicSource, Array<'netease' | 'joox' | 'flac' | 'musicfree'>> = {
      musicfree: ['flac', 'netease', 'joox'],
      netease: ['flac', 'musicfree', 'joox'],
      joox: ['flac', 'musicfree', 'netease'],
      flac: ['netease', 'musicfree', 'joox'],
      local: []
    }
    const slowQqMusicFree = track.source === 'musicfree' && isSlowMusicFreePlatform(track.mfPlatform)
    // QQ 音乐插件本身不再尝试，但允许通过 MusicFree 其它平台（酷我/酷狗/网易/咪咕）搜索同曲并回退，
    // 同时并行直连 vkeys 的 QQ 快速取链通道（单档超时），避免原来 5 档串行 40s 拖死队列。
    const targetOrder = slowQqMusicFree
      ? (['flac', 'musicfree', 'netease', 'joox'] as Array<'netease' | 'joox' | 'flac' | 'musicfree'>)
      : orderBySource[track.source] || []
    const enabledTargets = targetOrder.filter(
      (target) => (target !== track.source || slowQqMusicFree) && this.isSourceEnabled(target)
    )
    const now = Date.now()
    const orderedTargets = sourceHealth.available(sourceHealth.planOrder(enabledTargets, now), now)
    const wrapAlternate = (
      source: 'netease' | 'joox' | 'flac' | 'musicfree',
      fn: () => Promise<PlayUrlResult | null>
    ): (() => Promise<PlayUrlResult | null>) => {
      return () => {
        const startedAt = Date.now()
        return Promise.resolve()
          .then(fn)
          .then((value) => {
            const latency = Date.now() - startedAt
            if (value?.url && !value.trial) sourceHealth.recordSuccess(source, latency)
            else sourceHealth.recordFailure(source, latency, 'empty')
            return value
          })
          .catch((err) => {
            sourceHealth.recordFailure(source, Date.now() - startedAt, String((err as any)?.message || err))
            throw err
          })
      }
    }
    const alternates: Array<() => Promise<PlayUrlResult | null>> = []
    if (slowQqMusicFree) {
      alternates.push(
        wrapAlternate('musicfree', () => this.resolveQqFastUrl(track, br, forceRefresh, shouldAbort))
      )
    }
    for (const target of orderedTargets) {
      if (slowQqMusicFree && target === 'musicfree') continue
      alternates.push(
        wrapAlternate(target, () => this.fallbackSearch(track, target, br, forceRefresh, shouldAbort, relaxed))
      )
    }
    const primaryOpen = sourceHealth.isOpen(track.source, now)
    const baseGrace = track.source === 'musicfree' ? 1800 : 2200
    const result = await resolveFirstAvailable(primary, alternates, {
      isValid: (value) => Boolean(value?.url) && !value?.trial,
      // MusicFree 插件链较慢，主源超过 1.8s 没结果就并行让其它源接手；一旦主源明确不可用则立即切换。
      graceMs: primaryOpen ? 0 : baseGrace,
      timeoutMs: options.timeoutMs ?? 24_000,
      settleAfterAlternatesFailMs: 900,
      signal: abort
    })
    if (!result) throw new Error('暂时没有找到可用的播放地址，请稍后重试或切换音质')
    this.cache.set(this.playCacheKey(track, br), result, 8 * 60_000)
    return result
  }

  sourceHealthSnapshot() {
    return sourceHealth.snapshot()
  }

  /**
   * 下载专用解析：先复用刚播放/缓存过的有效直链，不强制刷新；失败后再放宽搜索词与歌名模糊匹配重试，
   * 最后降一档音质兜底，避免「能播放却被报暂时没有找到可用的播放地址」。
   */
  async resolveDownloadUrl(
    track: Track,
    br = 320,
    forceRefresh = false,
    shouldAbort?: () => boolean
  ): Promise<PlayUrlResult> {
    if (track.source === 'local') return this.playUrl(track, br, forceRefresh, { timeoutMs: 10_000 })
    if (!forceRefresh) {
      await this.cache.hydrate()
      const cached = this.getCachedPlayUrlForTrack(track, br, true)
      if (cached) {
        return {
          ...cached,
          fallback: cached.fallback || Number(cached.br || 0) !== br,
          fallbackFrom: cached.fallbackFrom || (Number(cached.br || 0) !== br ? qualityLabel(br) : undefined)
        }
      }
    }
    let lastErr: any
    try {
      return await this.playUrl(track, br, forceRefresh, { timeoutMs: 22_000, relaxed: false })
    } catch (err) {
      lastErr = err
    }
    if (shouldAbort?.()) throw lastErr
    try {
      return await this.playUrl(track, br, true, { timeoutMs: 26_000, relaxed: true })
    } catch (err) {
      lastErr = err
    }
    if (br >= 740 && !shouldAbort?.()) {
      try {
        return await this.playUrl(track, 320, false, { timeoutMs: 20_000, relaxed: true })
      } catch (err) {
        lastErr = err
      }
    }
    throw lastErr
  }

  async prefetch(track: Track, br: number): Promise<void> {
    if (track.source === 'local') return
    try {
      await this.playUrl(track, br)
    } catch {
      // best effort
    }
  }

  async test(): Promise<ApiTestResult> {
    const started = Date.now()
    const [ne, otter] = await Promise.allSettled([
      this.neGet('/api/song/detail/?ids=%5B254037%5D'),
      httpRequest(`${this.apiBase}/health`, { timeout: 8000 })
    ])
    const neteaseOk = ne.status === 'fulfilled' && Boolean(ne.value?.songs?.length)
    const otterOk = otter.status === 'fulfilled' && otter.value.status < 400
    let jooxOk = false
    if (otterOk) {
      try {
        const data = await this.otterGet({ types: 'pic', source: 'joox', id: '97bed47888f4562e', size: 300 })
        jooxOk = Boolean(data?.url)
      } catch {
        jooxOk = false
      }
    }
    let flacOk = false
    try {
      const res = await this.searchFlac('周杰伦', 1, 1)
      flacOk = Boolean(res.items.length)
    } catch {
      flacOk = false
    }
    const ok = neteaseOk || flacOk
    return {
      ok,
      netease: neteaseOk,
      joox: jooxOk,
      flac: flacOk,
      latencyMs: Date.now() - started,
      message: ok
        ? `网易云${neteaseOk ? '可用' : '受限'}、Joox${jooxOk ? '可用' : '受限'}、无损音乐${flacOk ? '可用' : '受限'}；播放/下载遇到会员或试听限制时会自动回退到可用音源`
        : '接口连接失败，请检查网络或代理设置'
    }
  }

  clearCache(): void {
    this.cache.clear()
  }

  /** 自动清洗接口缓存：过期过久/损坏条目与超量内存条目，返回清理统计。 */
  autoCleanCache(): { removed: number; freedChars: number; entries: number } {
    const res = this.cache.prune()
    return { ...res, entries: this.cache.stats().entries }
  }

  async fetchJson(
    url: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string },
    timeoutMs = 12_000
  ): Promise<any> {
    if (!/^https?:\/\//i.test(String(url || ''))) throw new Error('仅支持 http/https 请求')
    let data: any = undefined
    if (init?.body) {
      try {
        data = JSON.parse(init.body)
      } catch {
        data = init.body
      }
    }
    const res = await httpRequest(url, {
      method: init?.method || 'GET',
      headers: init?.headers,
      data,
      timeout: Math.min(20_000, Math.max(1000, timeoutMs || 12_000))
    })
    if (res.status >= 400) throw new Error(`HTTP ${res.status}`)
    return res.data
  }
}

export const mobileApi = new MobileMusicApi()
