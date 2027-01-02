import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type {
  AlbumDetail,
  AlbumSummary,
  ApiSource,
  ApiTestResult,
  ArtistDetail,
  CommentItem,
  CommentsResult,
  CoverCandidate,
  DownloadQuality,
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
import { resolveFirstAvailable } from '@shared/sourceFallback'
import { sourceHealth } from '@shared/sourceHealth'
import { coverQualityScore, describeCoverResolution, isSameSongForCover, pickCoverFromCandidates, upgradeMusicSourceCover, upgradeNeteaseCover } from '@shared/cover'
import { coverMatchScore, fetchExtraCoverSources } from '@shared/coverSources'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const NETEASE_BASE = 'https://music.163.com'
const OTTER_DEFAULT = 'https://otter-music.pages.dev'
const GD_BASE = 'https://music-api.gdstudio.xyz/api.php'

export class ApiError extends Error {
  status: number
  constructor(message: string, status = 0) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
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

function base64url(input: string): string {
  return Buffer.from(input, 'utf8').toString('base64url')
}

function normalizeText(input: string): string {
  return toSimplified(input || '')
    .toLowerCase()
    .replace(/[\s\-_·.,，。!！?？'"“”‘’()（）[\]【】《》<>/\\|:：;；~～]/g, '')
}

function artistKey(artists: string[]): string {
  return (artists || []).map(normalizeText).filter(Boolean).sort().join('/')
}

function trackKey(track: Pick<Track, 'name' | 'artist'>): string {
  return `${normalizeText(track.name)}|${artistKey(track.artist || [])}`
}

function sourceName(source: MusicSource): string {
  if (source === 'netease') return '网易云'
  if (source === 'joox') return 'Joox'
  if (source === 'flac') return '无损音乐'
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
    fee: track.fee
  }
}

class ApiCache {
  private mem = new Map<string, { expiresAt: number; value: unknown }>()

  constructor(private dir: string) {
    fs.mkdirSync(dir, { recursive: true })
  }

  private file(key: string): string {
    return path.join(this.dir, `${crypto.createHash('sha1').update(key).digest('hex')}.json`)
  }

  get<T>(key: string): T | undefined {
    const now = Date.now()
    const hit = this.mem.get(key)
    if (hit) {
      if (hit.expiresAt > now) return hit.value as T
      this.mem.delete(key)
    }
    try {
      const file = this.file(key)
      if (!fs.existsSync(file)) return undefined
      const disk = JSON.parse(fs.readFileSync(file, 'utf8')) as { expiresAt: number; value: T }
      if (disk.expiresAt > now) {
        this.mem.set(key, disk)
        return disk.value
      }
      fs.rmSync(file, { force: true })
    } catch {
      // ignore corrupt cache
    }
    return undefined
  }

  /** 读取可能已过期的磁盘缓存，断网时作为兜底数据。 */
  getStale<T>(key: string): T | undefined {
    const hit = this.mem.get(key)
    if (hit) return hit.value as T
    try {
      const file = this.file(key)
      if (!fs.existsSync(file)) return undefined
      const disk = JSON.parse(fs.readFileSync(file, 'utf8')) as { expiresAt: number; value: T }
      if (disk && 'value' in disk) {
        this.mem.set(key, disk)
        return disk.value
      }
    } catch {
      // ignore corrupt cache
    }
    return undefined
  }

  set(key: string, value: unknown, ttlMs: number): void {
    const entry = { expiresAt: Date.now() + ttlMs, value }
    this.mem.set(key, entry)
    const file = this.file(key)
    fs.promises.writeFile(file, JSON.stringify(entry), 'utf8').catch(() => undefined)
  }

  delete(key: string): void {
    this.mem.delete(key)
    try {
      fs.rmSync(this.file(key), { force: true })
    } catch {
      // ignore
    }
  }

  clear(): void {
    this.mem.clear()
    try {
      fs.rmSync(this.dir, { recursive: true, force: true })
      fs.mkdirSync(this.dir, { recursive: true })
    } catch {
      // ignore
    }
  }
}

class RateLimiter {
  private stamps: number[] = []

  async acquire(): Promise<void> {
    for (;;) {
      const now = Date.now()
      this.stamps = this.stamps.filter((t) => now - t < 60_000)
      const last10 = this.stamps.filter((t) => now - t < 10_000)
      if (last10.length < 4 && this.stamps.length < 9) {
        this.stamps.push(now)
        return
      }
      const waitUntil =
        last10.length >= 4 ? Math.min(...last10) + 10_000 : Math.min(...this.stamps) + 60_000
      await sleep(Math.max(300, waitUntil - now + 150))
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
  fallbackFrom?: string
  headers?: Record<string, string>
}

export class MusicApi {
  private cache: ApiCache
  private cacheDir: string
  private limiter = new RateLimiter()
  private inflight = new Map<string, Promise<unknown>>()

  private musicFree: MusicFreeService
  private musicFreeUrl = 'https://moro.cn.mt/plugins/index.json'

  constructor(
    cacheDir: string,
    private getApiBase: () => string,
    private getSettings?: () => any
  ) {
    this.cache = new ApiCache(cacheDir)
    this.cacheDir = cacheDir
    this.musicFree = new MusicFreeService(
      {
        request: async (req) => {
          const res = await fetch(req.url, {
            method: req.method || 'GET',
            headers: req.headers,
            body: req.body,
            redirect: 'follow',
            signal: AbortSignal.timeout(req.timeout || 15000)
          })
          const text = await res.text()
          const headers: Record<string, string> = {}
          res.headers.forEach((v, k) => {
            headers[k] = v
          })
          return { status: res.status, text, headers }
        },
        probeAudio: async ({ url, headers: customHeaders }) => {
          try {
            const res = await fetch(url, {
              headers: { ...(customHeaders || {}), Range: 'bytes=0-131071', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
              redirect: 'follow',
              signal: AbortSignal.timeout(9000)
            })
            const ab = await res.arrayBuffer()
            return {
              status: res.status,
              contentType: res.headers.get('content-type') || '',
              contentLength: Number(res.headers.get('content-length') || 0) || undefined,
              contentRange: res.headers.get('content-range') || undefined,
              bytes: new Uint8Array(ab)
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
              const file = path.join(path.dirname(this.cacheDirPath()), 'musicfree-cache.json')
              const data = JSON.parse(fs.readFileSync(file, 'utf8'))
              return data[key] || null
            } catch {
              return null
            }
          },
          set: (key, value) => {
            try {
              const file = path.join(path.dirname(this.cacheDirPath()), 'musicfree-cache.json')
              let data: any = {}
              try {
                data = JSON.parse(fs.readFileSync(file, 'utf8'))
              } catch {
                data = {}
              }
              data[key] = value
              fs.mkdirSync(path.dirname(file), { recursive: true })
              fs.writeFileSync(file, JSON.stringify(data), 'utf8')
            } catch {
              // ignore cache errors
            }
          }
        }
      }
    )
  }

  private cacheDirPath(): string {
    return this.cacheDir
  }

  private syncMusicFreeConfig(): void {
    const settings = this.getSettings?.() || {}
    const nextUrl = String(settings.musicFreeUrl || 'https://moro.cn.mt/plugins/index.json').trim()
    if (nextUrl && nextUrl !== this.musicFreeUrl) {
      this.musicFreeUrl = nextUrl
      this.musicFree.setIndexUrl(nextUrl)
    }
  }

  warmupMusicFree(): void {
    if (!this.isSourceEnabled('musicfree')) return
    this.syncMusicFreeConfig()
    this.musicFree.warmup().catch(() => undefined)
  }

  private isSourceEnabled(source: string): boolean {
    const enabled = this.getSettings?.()?.enabledSources
    if (!enabled) return true
    if (source === 'netease' || source === 'joox' || source === 'flac' || source === 'musicfree') return enabled[source] !== false
    return true
  }

  private apiBase(): string {
    return (this.getApiBase() || OTTER_DEFAULT).replace(/\/+$/, '')
  }

  private streamUrl(url: string, headers?: Record<string, string>): string {
    const base = `pulque://stream/${base64url(url)}`
    if (!headers || !Object.keys(headers).length) return base
    try {
      return `${base}?h=${base64url(JSON.stringify(headers))}`
    } catch {
      return base
    }
  }

  private async cached<T>(key: string, ttlMs: number, loader: () => Promise<T>): Promise<T> {
    const hit = this.cache.get<T>(key)
    if (hit !== undefined) return hit
    const running = this.inflight.get(key) as Promise<T> | undefined
    if (running) return running
    const promise = loader()
      .then((value) => {
        const empty =
          value && typeof value === 'object' && Array.isArray((value as any).items) && (value as any).items.length === 0
        if (!empty) {
          this.cache.set(key, value, ttlMs)
          return value
        }
        const stale = this.cache.getStale<T>(key)
        return stale !== undefined ? stale : value
      })
      .catch((err) => {
        const stale = this.cache.getStale<T>(key)
        if (stale !== undefined) return stale
        throw err
      })
      .finally(() => {
        this.inflight.delete(key)
      })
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

  private async fetchJson<T = any>(
    url: string,
    init: RequestInit = {},
    timeoutMs = 15_000
  ): Promise<T> {
    let res: Response
    try {
      res = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          'User-Agent': UA,
          Accept: 'application/json, text/plain, */*',
          ...(init.headers || {})
        }
      })
    } catch (err: any) {
      throw new ApiError(err?.name === 'TimeoutError' ? '请求超时，请检查网络' : `网络请求失败：${err?.message || err}`, 0)
    }
    const text = await res.text()
    if (!res.ok) {
      throw new ApiError(text.slice(0, 200) || `HTTP ${res.status}`, res.status)
    }
    try {
      return JSON.parse(text) as T
    } catch {
      throw new ApiError('接口返回了无法解析的数据', res.status)
    }
  }

  private async fetchWithRetry<T = any>(
    url: string,
    init: RequestInit = {},
    attempts = 3,
    timeoutMs = 15_000
  ): Promise<T> {
    const delays = [900, 2200, 4200]
    let lastErr: unknown
    for (let i = 0; i < attempts; i++) {
      try {
        return await this.fetchJson<T>(url, init, timeoutMs)
      } catch (err) {
        lastErr = err
        const status = err instanceof ApiError ? err.status : 0
        const retryable = status === 0 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504 || status === 521
        if (!retryable || i === attempts - 1) break
        await sleep(delays[Math.min(i, delays.length - 1)])
      }
    }
    throw lastErr
  }

  private async otterGet(
    params: Record<string, string | number>,
    opts: { timeout?: number; attempts?: number } = {}
  ): Promise<any> {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) qs.set(k, String(v))
    const data = await this.fetchWithRetry(
      `${this.apiBase()}/music-api?${qs.toString()}`,
      {},
      opts.attempts ?? 3,
      opts.timeout ?? 15_000
    )
    if (data && typeof data === 'object' && !Array.isArray(data) && 'error' in data) {
      throw new ApiError(String(data.error || '上游接口错误'), Number(data.status) || 502)
    }
    return data
  }

  private async otterPost(pathname: string, body: Record<string, unknown>): Promise<any> {
    const data = await this.fetchWithRetry(`${this.apiBase()}/music-api${pathname}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
    if (data && typeof data === 'object' && 'error' in data) {
      throw new ApiError(String(data.error || '上游接口错误'), Number(data.status) || 502)
    }
    return data
  }

  private async gdGet(
    params: Record<string, string | number>,
    opts: { timeout?: number; attempts?: number } = {}
  ): Promise<any> {
    await this.limiter.acquire()
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) qs.set(k, String(v))
    const data = await this.fetchJson(`${GD_BASE}?${qs.toString()}`, {}, opts.timeout ?? 15_000)
    if (data && typeof data === 'object' && !Array.isArray(data) && 'error' in data) {
      throw new ApiError(String(data.error || 'GD 音乐台接口错误'), Number(data.status) || 502)
    }
    return data
  }

  private async neGet(pathname: string, opts: { timeout?: number; attempts?: number } = {}): Promise<any> {
    const init: RequestInit = {
      headers: {
        Referer: 'https://music.163.com/',
        Origin: 'https://music.163.com',
        Cookie: 'os=pc; appver=2.9.7'
      }
    }
    if (opts.attempts && opts.attempts > 1) {
      return this.fetchWithRetry(`${NETEASE_BASE}${pathname}`, init, opts.attempts, opts.timeout ?? 15_000)
    }
    return this.fetchJson(`${NETEASE_BASE}${pathname}`, init, opts.timeout ?? 15_000)
  }

  // ---------------------------------------------------------------------------
  // Mapping helpers
  // ---------------------------------------------------------------------------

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

  // ---------------------------------------------------------------------------
  // NetEase direct public API
  // ---------------------------------------------------------------------------

  private async neSearch(keyword: string, page: number, limit: number, fast = false): Promise<SearchResult> {
    const offset = (page - 1) * limit
    const data = await this.neGet(
      `/api/cloudsearch/pc?s=${encodeURIComponent(keyword)}&type=1&limit=${limit}&offset=${offset}`,
      fast ? { timeout: 4500, attempts: 1 } : {}
    )
    const songs: any[] = data?.result?.songs || []
    const total = typeof data?.result?.songCount === 'number' ? data.result.songCount : undefined
    const items = songs.map((s) => this.mapCloudSong(s))
    return {
      items,
      hasMore: total !== undefined ? offset + items.length < total : items.length >= limit,
      total,
      source: 'netease'
    }
  }

  private async flacPost(act: string, params: Record<string, string | number | undefined>, timeoutMs = 12_000): Promise<any> {
    const body = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) {
      body.append(key, value === undefined || value === null ? '' : String(value))
    }
    const data = await this.fetchJson<any>(
      `${FLAC_BASE}/ajax.php?act=${encodeURIComponent(act)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          Accept: 'application/json, text/plain, */*'
        },
        body: body.toString()
      },
      timeoutMs
    )
    if (!data || typeof data !== 'object') throw new ApiError('无损音乐接口返回异常')
    if (Number(data.code) !== 0) throw new ApiError(String(data.msg || '无损音乐接口请求失败'))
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
      const res = await fetch(url, {
        method: 'HEAD',
        headers: { 'User-Agent': UA, Accept: '*/*' },
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'follow'
      })
      const type = (res.headers.get('content-type') || '').toLowerCase()
      if (type && (type.includes('text/html') || type.includes('application/json'))) return '音频地址返回了网页或文本'
      const len = Number(res.headers.get('content-length') || 0)
      if (len > 0) return len < minBytes ? '音频文件过小，疑似试听片段或广告' : null
    } catch {
      // fall through to range probe
    }
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: { 'User-Agent': UA, Accept: '*/*', Range: 'bytes=0-1' },
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'follow'
      })
      const type = (res.headers.get('content-type') || '').toLowerCase()
      await res.body?.cancel().catch(() => undefined)
      if (type && (type.includes('text/html') || type.includes('application/json'))) return '音频地址返回了网页或文本'
      const cr = res.headers.get('content-range') || ''
      const m = /\/(\d+)$/.exec(cr)
      const total = m ? Number(m[1]) : Number(res.headers.get('content-length') || 0)
      if (total > 0 && total < minBytes) return '音频文件过小，疑似试听片段或广告'
    } catch {
      // metadata validation already passed; network probe is best-effort
    }
    return null
  }

  private async resolveFlacUrl(track: Track, br: number, forceRefresh = false): Promise<PlayUrlResult | null> {
    const id = track.url_id || track.id
    const key = `url:v1:flac:${id}:${br}`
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
          const contentErr = await this.verifyFlacAudioUrl(
            url,
            flacMinBytes(expected),
            Math.max(1200, Math.min(2800, deadline - Date.now()))
          )
          if (contentErr) continue
          const actualBr = attempt.format === 'flac' ? 740 : Number(data.bitrate || attempt.bitrate) || Number(attempt.bitrate)
          const result: PlayUrlResult = {
            url,
            streamUrl: this.streamUrl(url),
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
        const res = await withTimeout(
          this.searchFlacMyhkw(`${current.name} ${current.artist?.[0] || ''}`.trim(), 1, 8).catch(
            (): SearchResult => ({ items: [], hasMore: false, source: 'flac' })
          ),
          Math.min(3000, deadline - Date.now()),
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
                streamUrl: this.streamUrl(url),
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
    const opts = fast ? { timeout: 4500, attempts: 1 } : {}
    try {
      return await this.neSearch(keyword, page, limit, fast)
    } catch (err) {
      const data = await this.otterGet(
        {
          types: 'search',
          source: '_netease',
          name: keyword,
          count: limit,
          pages: page
        },
        opts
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
      data = await this.otterGet(
        {
          types: 'search',
          source: 'joox',
          name: keyword,
          count: limit,
          pages: page
        },
        opts
      )
    } catch {
      data = await this.gdGet(
        {
          types: 'search',
          source: 'joox',
          name: keyword,
          count: limit,
          pages: page
        },
        opts
      )
    }
    const list: any[] = Array.isArray(data) ? data : []
    const items = list.map((t) => this.mapGdTrack(t, 'joox'))
    return { items, hasMore: items.length >= limit, source: 'joox' }
  }

  async search(
    keyword: string,
    source: ApiSource = 'all',
    page = 1,
    limit = 20
  ): Promise<SearchResult> {
    const q = keyword.trim()
    if (!q) return { items: [], hasMore: false, source }
    this.syncMusicFreeConfig()
    const key = `search:v6:${source}:${normalizeText(q)}:${page}:${limit}`
    return this.cached(key, source === 'all' ? 15_000 : 3 * 60_000, async () => {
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
    })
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

  private async fillPlaylistTracks(p: any): Promise<Track[]> {
    if (Array.isArray(p.tracks) && p.tracks.length > 0) {
      return p.tracks.map((t: any) => this.mapCloudSong(t))
    }
    const ids: string[] = (p.trackIds || []).map((t: any) => String(t.id)).filter(Boolean)
    if (!ids.length) return []
    const out: Track[] = []
    for (let i = 0; i < ids.length; i += 300) {
      const batch = ids.slice(i, i + 300)
      const data = await this.neGet(`/api/song/detail/?ids=${encodeURIComponent(`[${batch.join(',')}]`)}`)
      for (const s of data?.songs || []) out.push(this.mapCloudSong(s))
    }
    return out
  }

  private async nePlaylist(id: string): Promise<OnlinePlaylist> {
    try {
      const data = await this.neGet(`/api/v6/playlist/detail?id=${encodeURIComponent(id)}&n=1000`)
      const p = data?.playlist
      if (!p) throw new ApiError('歌单不存在或已被删除', 404)
      const tracks = await this.fillPlaylistTracks(p)
      return {
        ...this.mapPlaylistSummary(p),
        tracks,
        isChart: Boolean(p.specialType)
      }
    } catch (err) {
      const data = await this.otterPost('/netease/playlist', { playlistId: id })
      if (!data?.id) throw err
      const tracks = (data.tracks || []).map((t: any) => this.mapCloudSong(t))
      return { ...this.mapPlaylistSummary(data), tracks, isChart: Boolean(data.specialType) }
    }
  }

  async getPlaylist(id: string): Promise<OnlinePlaylist> {
    return this.cached(`playlist:v2:${id}`, 30 * 60_000, () => this.nePlaylist(id))
  }

  private async neToplist(): Promise<OnlinePlaylist[]> {
    try {
      const data = await this.otterPost('/netease/toplist', {})
      const list: any[] = data?.data?.list || data?.list || []
      if (list.length) {
        return list.map((c) => ({
          ...this.mapPlaylistSummary(c),
          isChart: true,
          topTracks: (c.tracks || []).map((t: any) => ({
            name: t.first || '',
            artist: t.second || ''
          }))
        }))
      }
    } catch {
      // fall through to direct API
    }
    const data = await this.neGet('/api/toplist')
    const list: any[] = data?.list || []
    return list.map((c) => ({
      ...this.mapPlaylistSummary(c),
      isChart: true,
      topTracks: []
    }))
  }

  async getCharts(): Promise<OnlinePlaylist[]> {
    return this.cached('charts:v2', 30 * 60_000, () => this.neToplist())
  }

  private async neRecommend(): Promise<OnlinePlaylist[]> {
    try {
      const data = await this.neGet('/api/personalized/playlist?limit=12')
      const list: any[] = data?.result || []
      return list.map((p) => this.mapPlaylistSummary(p))
    } catch {
      const data = await this.otterPost('/netease/recommend', {})
      const list: any[] = data?.data?.result || data?.result || []
      return list.map((p) => this.mapPlaylistSummary(p))
    }
  }

  private async nePlaylistSquare(
    cat: string,
    order: string,
    limit: number,
    offset: number
  ): Promise<PlaylistPageResult> {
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

  async getPlaylistSquare(
    cat = '全部',
    order = 'hot',
    limit = 24,
    offset = 0
  ): Promise<PlaylistPageResult> {
    return this.cached(`square:v2:${cat}:${order}:${limit}:${offset}`, 15 * 60_000, () =>
      this.nePlaylistSquare(cat, order, limit, offset)
    )
  }

  async getHome(force = false): Promise<HomeData> {
    const key = 'home:v3'
    if (!force) {
      const hit = this.cache.get<HomeData>(key)
      if (hit) return hit
    }
    const [rec, charts, square] = await Promise.allSettled([
      this.neRecommend(),
      this.neToplist(),
      this.nePlaylistSquare('全部', 'hot', 12, 0)
    ])
    const recommended = rec.status === 'fulfilled' ? rec.value : []
    const chartList = charts.status === 'fulfilled' ? charts.value : []
    const hotPlaylists = square.status === 'fulfilled' ? square.value.playlists : []
    if (!recommended.length && !chartList.length && !hotPlaylists.length) {
      const stale = this.cache.getStale<HomeData>(key)
      if (stale) return stale
      throw new Error('首页内容加载失败，请检查网络后重试')
    }
    const data: HomeData = {
      recommended,
      hotPlaylists,
      charts: chartList.slice(0, 4),
      fetchedAt: Date.now()
    }
    this.cache.set(key, data, 10 * 60_000)
    return data
  }

  private async neArtist(id: string): Promise<ArtistDetail> {
    let artist: any = null
    let hotSongs: any[] = []
    let albums: any[] = []
    let head: any = null
    try {
      const [a, al, h] = await Promise.allSettled([
        this.neGet(`/api/artist/${encodeURIComponent(id)}`),
        this.neGet(`/api/artist/albums/${encodeURIComponent(id)}?limit=12&offset=0`),
        // head/info 提供完整简介、身份标签、擅长领域与榜单排名，旧 artist 接口 briefDesc 常为空
        this.neGet(`/api/artist/head/info/get?id=${encodeURIComponent(id)}`)
      ])
      if (a.status === 'fulfilled') {
        artist = a.value?.artist || null
        hotSongs = a.value?.hotSongs || []
      }
      if (al.status === 'fulfilled') albums = al.value?.hotAlbums || []
      if (h.status === 'fulfilled') head = h.value?.data || null
      if (!artist) throw new ApiError('歌手信息加载失败', 404)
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
  }

  async getArtist(id: string): Promise<ArtistDetail> {
    return this.cached(`artist:v3:${id}`, 30 * 60_000, () => this.neArtist(id))
  }

  private async neAlbum(id: string): Promise<AlbumDetail> {
    let album: any = null
    let songs: any[] = []
    try {
      const data = await this.neGet(`/api/album/${encodeURIComponent(id)}`)
      album = data?.album || null
      songs = data?.songs || album?.songs || []
      if (!album) throw new ApiError('专辑不存在或已被删除', 404)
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
  }

  async getAlbum(id: string): Promise<AlbumDetail> {
    return this.cached(`album:v2:${id}`, 30 * 60_000, () => this.neAlbum(id))
  }

  private async neLyric(id: string): Promise<LyricResult> {
    try {
      const data = await this.neGet(`/api/song/lyric?id=${encodeURIComponent(id)}&lv=1&kv=1&tv=-1`)
      const lyric = data?.lrc?.lyric || ''
      const tlyric = data?.tlyric?.lyric || ''
      if (lyric) return { lyric, tlyric }
    } catch {
      // fall through to otter
    }
    const data = await this.otterGet({ types: 'lyric', source: '_netease', id })
    return { lyric: data?.lyric || '', tlyric: data?.tlyric || '' }
  }

  async getLyric(track: Track, force = false): Promise<LyricResult> {
    if (track.source === 'local') return { lyric: '', tlyric: '' }
    const id = track.lyric_id || track.id
    const lyricCacheKey = `lyric:v2:${track.source}:${id}`
    if (force) this.cache.delete(lyricCacheKey)
    return this.cached(lyricCacheKey, 24 * 60 * 60_000, async () => {
      if (track.source === 'netease') {
        try {
          const res = await this.neLyric(id)
          if (res.lyric) return res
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
          const match = res.items.find((t) => normalizeText(t.name) === normalizeText(track.name))
          if (match) {
            const data = await this.neLyric(match.id)
            if (data.lyric) return data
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
          const match = res.items.find((t) => normalizeText(t.name) === normalizeText(track.name))
          if (match) {
            const data = await this.neLyric(match.id)
            if (data.lyric) return data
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

  async getPic(track: Track, size = 500): Promise<string | null> {
    if (track.pic && (track.pic.startsWith('pulque://') || track.pic.startsWith('qiyin://'))) return track.pic
    if (track.pic && track.pic.startsWith('http')) return neImage(track.pic, size) || track.pic
    if (track.source === 'local') return null
    const id = track.pic_id || track.id
    return this.cached(`pic:v2:${track.source}:${id}:${size}`, 24 * 60 * 60_000, async () => {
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
          if (url) return toHttps(url)
        } catch {
          // fall through
        }
        try {
          const data = await this.gdGet({ types: 'pic', source: 'netease', id, size })
          return toHttps(data?.url)
        } catch {
          return null
        }
      }
      if (track.source === 'flac') {
        if (track.pic) return toHttps(track.pic)
        try {
          const res = await this.searchFlac(`${track.name} ${track.artist?.[0] || ''}`.trim(), 1, 4)
          const match = res.items.find((t) => t.id === track.id) || res.items[0]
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

  /** 多源高质量封面（显示与下载共用）：自身封面 + 网易云/无损/Joox 同曲检索按画质打分取最优 */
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
    const key = `covercands:v3:${normalizeText(track.name)}:${normalizeText((track.artist || [])[0] || '')}:${normalizeText(track.album || '')}:${Math.round((track.duration || 0) / 5000)}:${size}`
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
        (url, init, timeoutMs) => this.fetchJson(url, init as RequestInit, timeoutMs),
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
    if (track.pic && (track.pic.startsWith('pulque://') || track.pic.startsWith('qiyin://'))) return track.pic
    if (track.source === 'local' && !track.name) return track.pic || null
    const key = `bestcover:v2:${normalizeText(track.name)}:${normalizeText((track.artist || [])[0] || '')}:${size}`
    return this.cached(key, 24 * 60 * 60_000, async () => {
      const candidates: { url: string; score: number }[] = []
      const push = (url: string | null | undefined, base: number) => {
        const u = toHttps(url)
        if (!u || !/^https?:\/\//i.test(u)) return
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
        const flP = withTimeout(this.searchFlac(query, 1, 6).catch(() => empty('flac')), 3600, empty('flac'))
        const jxP = withTimeout(this.searchJoox(query, 1, 6).catch(() => empty('joox')), 4200, empty('joox'))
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

  async getComments(id: string, limit = 20, offset = 0): Promise<CommentsResult> {
    return this.cached(`comments:v2:${id}:${limit}:${offset}`, 10 * 60_000, async () => {
      try {
        const data = await this.neGet(
          `/api/v1/resource/comments/R_SO_4_${encodeURIComponent(id)}?limit=${limit}&offset=${offset}`
        )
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

  // ---------------------------------------------------------------------------
  // URL resolution
  // ---------------------------------------------------------------------------

  private async neDirectUrl(id: string, brKbps: number): Promise<UrlCandidate | null> {
    const data = await this.neGet(
      `/api/song/enhance/player/url?id=${encodeURIComponent(id)}&ids=${encodeURIComponent(`[${id}]`)}&br=${brKbps * 1000}`
    )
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

  private async gdUrl(
    source: MusicSource,
    id: string,
    br: number,
    forceRefresh = false
  ): Promise<UrlCandidate | null> {
    let data: any
    const params: Record<string, string | number> = { types: 'url', source, id, br }
    if (forceRefresh) params._t = Date.now()
    const fast = { timeout: 4500, attempts: 1 }
    try {
      data = await this.otterGet(params, fast)
    } catch {
      data = await this.gdGet({ types: 'url', source, id, br }, fast)
    }
    if (!data?.url) return null
    return {
      url: toHttps(data.url) as string,
      br: Number(data.br || br),
      size: Number(data.size || 0) || undefined
    }
  }

  private toPlayUrl(
    candidate: UrlCandidate,
    requestedBr: number,
    source: MusicSource,
    fallbackFrom?: string
  ): PlayUrlResult {
    const actualBr = candidate.br || requestedBr
    const isLosslessDowngrade = requestedBr >= 740 && actualBr < 740
    const fallback =
      candidate.fallback ||
      Boolean(fallbackFrom) ||
      isLosslessDowngrade ||
      (requestedBr === 999 && actualBr < 999 && actualBr < 740)
    return {
      url: candidate.url,
      streamUrl: this.streamUrl(candidate.url, candidate.headers),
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

  private async resolveNeteaseUrl(
    track: Track,
    br: number,
    forceRefresh = false
  ): Promise<PlayUrlResult | null> {
    const id = track.url_id || track.id
    const key = `url:v3:netease:${id}:${br}`
    if (!forceRefresh) {
      const hit = this.cache.get<PlayUrlResult>(key)
      if (hit && hit.expiresAt > Date.now() + 45_000) return hit
    }
    const requested = br as DownloadQuality
    let result: PlayUrlResult | null = null

    if (br >= 740) {
      const lossless = await this.gdUrl('netease', id, br, forceRefresh).catch(() => null)
      if (lossless) {
        result = this.toPlayUrl(lossless, br, 'netease')
      } else {
        const direct = await this.neDirectUrl(id, 320).catch(() => null)
        if (direct) result = this.toPlayUrl({ ...direct, fallback: true }, br, 'netease', qualityLabel(br))
      }
    } else {
      const direct = await this.neDirectUrl(id, br).catch(() => null)
      if (direct && !direct.trial) {
        result = this.toPlayUrl(direct, br, 'netease')
      } else {
        const gd = await this.gdUrl('netease', id, br, forceRefresh).catch(() => null)
        if (gd) {
          result = this.toPlayUrl(gd, br, 'netease')
        } else if (direct?.trial) {
          result = this.toPlayUrl(direct, br, 'netease')
        } else {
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

  private async resolveJooxUrl(
    track: Track,
    br: number,
    forceRefresh = false
  ): Promise<PlayUrlResult | null> {
    const id = track.url_id || track.id
    const key = `url:v3:joox:${id}:${br}`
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
      if (data?.url) {
        candidate = {
          url: toHttps(data.url) as string,
          br: Number(data.br || reqBr),
          size: Number(data.size || 0) || undefined
        }
      }
    } catch {
      candidate = null
    }
    if (!candidate) {
      try {
        const data = await this.gdGet({ types: 'url', source: 'joox', id, br: reqBr }, fast)
        if (data?.url) {
          candidate = {
            url: toHttps(data.url) as string,
            br: Number(data.br || reqBr),
            size: Number(data.size || 0) || undefined
          }
        }
      } catch {
        candidate = null
      }
    }
    if (candidate) {
      const result = this.toPlayUrl(
        candidate,
        br,
        'joox',
        br > 320 ? qualityLabel(br) : undefined
      )
      this.cache.set(key, result, 8 * 60_000)
      return result
    }
    return null
  }

  private async fallbackSearch(
    track: Track,
    target: 'netease' | 'joox' | 'flac' | 'musicfree',
    br: number,
    forceRefresh: boolean,
    shouldAbort?: () => boolean
  ): Promise<PlayUrlResult | null> {
    if (shouldAbort?.()) return null
    const query = `${track.name} ${track.artist?.[0] || ''}`.trim()
    if (!query) return null
    try {
      const empty: SearchResult = { items: [], hasMore: false, source: target }
      const searchPromise =
        target === 'netease'
          ? this.searchNetease(query, 1, 8, true)
          : target === 'joox'
            ? this.searchJoox(query, 1, 8, true)
            : target === 'musicfree'
              ? this.musicFree
                  .search(query, 12)
                  .then((items) => ({ items, hasMore: false, source: 'musicfree' as const }))
              : this.searchFlac(query, 1, 8, true)
      const res = await withTimeout(searchPromise, target === 'musicfree' ? 5500 : 4200, empty)
      if (shouldAbort?.()) return null
      const nameKey = normalizeText(track.name)
      const artistKeys = (track.artist || []).map(normalizeText).filter(Boolean)
      const score = (c: Track) => {
        const cn = normalizeText(c.name)
        const ca = (c.artist || []).map(normalizeText)
        const nameOk = cn === nameKey || cn.includes(nameKey) || nameKey.includes(cn)
        const artistOk = !artistKeys.length || artistKeys.some((a) => ca.some((b) => b.includes(a) || a.includes(b)))
        if (!nameOk || !artistOk) return -1
        let sc = cn === nameKey ? 5 : 2
        const durDiff = track.duration && c.duration ? Math.abs(track.duration - c.duration) : 0
        if (track.duration && c.duration) {
          if (durDiff > 15000) return -1
          if (durDiff <= 1500) sc += 4
          else if (durDiff <= 5000) sc += 2
        }
        if (target === 'flac' && c.lossless) sc += 2
        return sc
      }
      const match = [...res.items].sort((a, b) => score(b) - score(a))[0]
      if (!match || score(match) < 0) return null
      if (shouldAbort?.()) return null
      const resolvePromise =
        target === 'netease'
          ? this.resolveNeteaseUrl(match, Math.min(br, 320), forceRefresh)
          : target === 'joox'
            ? this.resolveJooxUrl(match, Math.min(br, 320), forceRefresh)
            : target === 'musicfree'
              ? this.resolveMusicFreeUrl(
                  { ...match, duration: match.duration || track.duration },
                  br,
                  forceRefresh,
                  shouldAbort
                )
              : this.resolveFlacUrl(match, br, forceRefresh)
      const resolved = await withTimeout(resolvePromise, target === 'musicfree' ? 9000 : 9500, null)
      if (!resolved || shouldAbort?.()) return null
      return {
        ...resolved,
        fallback: true,
        fallbackFrom: sourceName(track.source),
        resolvedTrack: { ...match, pic: track.pic || match.pic, album: track.album || match.album }
      }
    } catch {
      return null
    }
  }

  private async resolveQqFastUrl(
    track: Track,
    br: number,
    forceRefresh: boolean,
    shouldAbort?: () => boolean
  ): Promise<PlayUrlResult | null> {
    if (!this.isSourceEnabled('musicfree') || shouldAbort?.()) return null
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
      streamUrl: this.streamUrl(media.url, media.headers),
      br: media.br,
      size: media.size,
      type: media.type,
      source: 'musicfree',
      quality: media.quality,
      headers: media.headers,
      resolvedTrack:
        media.artwork && !track.manualCoverUrl ? { ...track, pic: media.artwork, album: track.album || '' } : track,
      expiresAt: Date.now() + 5 * 60_000
    }
    this.cache.set(key, result, 5 * 60_000)
    return result
  }

  private async resolveMusicFreeUrl(
    track: Track,
    br: number,
    forceRefresh = false,
    shouldAbort?: () => boolean
  ): Promise<PlayUrlResult | null> {
    if (!this.isSourceEnabled('musicfree')) return null
    if (shouldAbort?.()) return null
    this.syncMusicFreeConfig()
    const skipDirect = isSlowMusicFreePlatform(track.mfPlatform)
    let media = skipDirect
      ? null
      : await this.musicFree.resolveMedia(track, br, forceRefresh, shouldAbort).catch(() => null)
    let resolvedTrack: Track | undefined
    if (!media && !shouldAbort?.()) {
      const query = `${track.name} ${track.artist?.[0] || ''}`.trim()
      const matches = await this.musicFree.search(query, 10).catch(() => [] as Track[])
      if (shouldAbort?.()) return null
      const nameKey = normalizeText(track.name)
      const artistKeys = (track.artist || []).map(normalizeText).filter(Boolean)
      const candidates = matches.filter((m) => {
        if (isSlowMusicFreePlatform(m.mfPlatform)) return false
        const cn = normalizeText(m.name)
        const nameOk = cn === nameKey || cn.includes(nameKey) || nameKey.includes(cn)
        if (!nameOk) return false
        const ca = (m.artist || []).map(normalizeText)
        const artistOk = !artistKeys.length || artistKeys.some((a) => ca.some((b) => b.includes(a) || a.includes(b)))
        if (!artistOk) return false
        const durDiff = track.duration && m.duration ? Math.abs(track.duration - m.duration) : 0
        return !(track.duration && m.duration && durDiff > 15000)
      })
      if (candidates.length) {
        const probesAbort = { aborted: false }
        const probeAborted = () => probesAbort.aborted || Boolean(shouldAbort?.())
        const probes = candidates.slice(0, 3).map((candidate) => {
          const probeTrack: Track = {
            ...candidate,
            duration: candidate.duration || track.duration,
            pic: track.pic || candidate.pic,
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
      streamUrl: this.streamUrl(media.url, media.headers),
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

  async getPlayUrl(
    track: Track,
    br: number = 320,
    options: { forceRefresh?: boolean } = {}
  ): Promise<PlayUrlResult> {
    if (track.source === 'local') {
      if (!track.filePath) throw new Error('本地文件路径缺失')
      const url = `pulque://media/${base64url(track.filePath)}`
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
    const force = Boolean(options.forceRefresh)
    this.syncMusicFreeConfig()
    const abort = { aborted: false }
    const shouldAbort = () => abort.aborted
    const primary = (): Promise<PlayUrlResult | null> => {
      const startedAt = Date.now()
      const run = (): Promise<PlayUrlResult | null> => {
        if (track.source === 'musicfree') {
          if (isSlowMusicFreePlatform(track.mfPlatform)) return this.resolveQqFastUrl(track, br, force, shouldAbort)
          return this.resolveMusicFreeUrl(track, br, force, shouldAbort)
        }
        if (track.source === 'netease') return this.resolveNeteaseUrl(track, br, force)
        if (track.source === 'joox') return this.resolveJooxUrl(track, br, force)
        if (track.source === 'flac') return this.resolveFlacUrl(track, br, force)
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
    const targetOrder = slowQqMusicFree
      ? (['flac', 'musicfree', 'netease', 'joox'] as Array<'netease' | 'joox' | 'flac' | 'musicfree'>)
      : orderBySource[track.source] || []
    const now = Date.now()
    const enabledTargets = targetOrder.filter(
      (target) => (target !== track.source || slowQqMusicFree) && this.isSourceEnabled(target)
    )
    // 健康源保持原优先级，熔断源移到末尾；只要还有健康备源就暂时跳过熔断源，避免每次都等 graceMs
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
        wrapAlternate('musicfree', () => this.resolveQqFastUrl(track, br, force, shouldAbort))
      )
    }
    for (const target of orderedTargets) {
      if (slowQqMusicFree && target === 'musicfree') continue
      alternates.push(
        wrapAlternate(target, () => this.fallbackSearch(track, target, br, force, shouldAbort))
      )
    }
    const primaryOpen = sourceHealth.isOpen(track.source, now)
    const baseGrace = slowQqMusicFree ? 900 : track.source === 'musicfree' ? 1800 : 2200
    const result = await resolveFirstAvailable(primary, alternates, {
      isValid: (value) => Boolean(value?.url) && !value?.trial,
      graceMs: primaryOpen ? 0 : baseGrace,
      timeoutMs: 24_000,
      signal: abort
    })
    if (!result) {
      throw new Error('暂时没有找到可用的播放地址，请稍后重试或切换音质')
    }
    return result
  }

  sourceHealthSnapshot() {
    return sourceHealth.snapshot()
  }

  async prefetchUrl(track: Track, br: number): Promise<void> {
    if (track.source === 'local') return
    try {
      await this.getPlayUrl(track, br)
    } catch {
      // prefetch is best-effort
    }
  }

  async testConnection(): Promise<ApiTestResult> {
    const started = Date.now()
    const [ne, otter] = await Promise.allSettled([
      this.neGet('/api/song/detail/?ids=%5B254037%5D'),
      this.fetchJson(`${this.apiBase()}/health`, {}, 8000)
    ])
    const neteaseOk = ne.status === 'fulfilled' && Boolean(ne.value?.songs?.length)
    const otterOk = otter.status === 'fulfilled'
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
    const latencyMs = Date.now() - started
    const ok = neteaseOk || flacOk
    return {
      ok,
      netease: neteaseOk,
      joox: jooxOk,
      flac: flacOk,
      latencyMs,
      message: ok
        ? `网易云${neteaseOk ? '可用' : '受限'}、Joox${jooxOk ? '可用' : '受限'}、无损音乐${flacOk ? '可用' : '受限'}；播放/下载遇到会员或试听限制时会自动回退到可用音源`
        : '接口连接失败，请检查网络或代理设置'
    }
  }

  clearCache(): void {
    this.cache.clear()
  }

  async fetchExternalJson(
    url: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string },
    timeoutMs = 12_000
  ): Promise<any> {
    if (!/^https?:\/\//i.test(String(url || ''))) throw new ApiError('仅支持 http/https 请求', 400)
    return this.fetchJson(url, {
      method: init?.method || 'GET',
      headers: init?.headers,
      body: init?.body
    }, Math.min(20_000, Math.max(1000, timeoutMs || 12_000)))
  }
}
