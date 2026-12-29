import { Capacitor, CapacitorHttp } from '@capacitor/core'
import type {
  AlbumDetail,
  AlbumSummary,
  ApiSource,
  ApiTestResult,
  ArtistDetail,
  CommentItem,
  CommentsResult,
  HomeData,
  LyricResult,
  MusicSource,
  OnlinePlaylist,
  PlayUrlResult,
  PlaylistPageResult,
  SearchResult,
  Track
} from '@shared/types'
import { qualityLabel } from '@shared/quality'

const UA =
  'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
const NETEASE_BASE = 'https://music.163.com'
const OTTER_DEFAULT = 'https://otter-music.pages.dev'
const GD_BASE = 'https://music-api.gdstudio.xyz/api.php'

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

function normalizeText(input: string): string {
  return (input || '')
    .toLowerCase()
    .replace(/[\s\-_·.,，。!！?？'"“”‘’()（）[\]【】《》<>/\\|:：;；~～]/g, '')
}

function trackKey(track: Pick<Track, 'name' | 'artist'>): string {
  const artists = (track.artist || []).map(normalizeText).filter(Boolean).sort().join('/')
  return `${normalizeText(track.name)}|${artists}`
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

interface HttpResult {
  status: number
  data: any
  text: string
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
  return { status: res.status, data, text }
}

class MobileCache {
  private mem = new Map<string, { expiresAt: number; value: unknown }>()
  get<T>(key: string): T | undefined {
    const hit = this.mem.get(key)
    if (!hit) return undefined
    if (hit.expiresAt > Date.now()) return hit.value as T
    this.mem.delete(key)
    return undefined
  }
  set(key: string, value: unknown, ttlMs: number): void {
    this.mem.set(key, { expiresAt: Date.now() + ttlMs, value })
  }
  clear(): void {
    this.mem.clear()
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

  setApiBase(base: string): void {
    this.apiBase = (base || OTTER_DEFAULT).replace(/\/+$/, '')
  }

  private async cached<T>(key: string, ttlMs: number, loader: () => Promise<T>): Promise<T> {
    const hit = this.cache.get<T>(key)
    if (hit !== undefined) return hit
    const running = this.inflight.get(key) as Promise<T> | undefined
    if (running) return running
    const promise = loader()
      .then((value) => {
        this.cache.set(key, value, ttlMs)
        return value
      })
      .finally(() => this.inflight.delete(key))
    this.inflight.set(key, promise)
    return promise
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

  private async otterGet(params: Record<string, string | number>): Promise<any> {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) qs.set(k, String(v))
    const res = await this.fetchWithRetry(`${this.apiBase}/music-api?${qs.toString()}`)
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

  private async gdGet(params: Record<string, string | number>): Promise<any> {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) qs.set(k, String(v))
    const res = await this.fetchWithRetry(`${GD_BASE}?${qs.toString()}`, {}, 2)
    if (res.status >= 400) throw new Error(`GD 音乐台接口错误（HTTP ${res.status}）`)
    const data = res.data
    if (data && typeof data === 'object' && !Array.isArray(data) && 'error' in data) {
      throw new Error(String(data.error || 'GD 音乐台接口错误'))
    }
    return data
  }

  private async neGet(pathname: string): Promise<any> {
    const res = await this.fetchWithRetry(`${NETEASE_BASE}${pathname}`, {
      headers: {
        Referer: 'https://music.163.com/',
        Origin: 'https://music.163.com',
        Cookie: 'os=pc; appver=2.9.7'
      }
    })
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

  private async searchNetease(keyword: string, page: number, limit: number): Promise<SearchResult> {
    const offset = (page - 1) * limit
    try {
      const data = await this.neGet(
        `/api/cloudsearch/pc?s=${encodeURIComponent(keyword)}&type=1&limit=${limit}&offset=${offset}`
      )
      const songs: any[] = data?.result?.songs || []
      const total = typeof data?.result?.songCount === 'number' ? data.result.songCount : undefined
      const items = songs.map((s) => this.mapCloudSong(s))
      return { items, hasMore: total !== undefined ? offset + items.length < total : items.length >= limit, total, source: 'netease' }
    } catch {
      const data = await this.otterGet({ types: 'search', source: '_netease', name: keyword, count: limit, pages: page })
      const list: any[] = Array.isArray(data) ? data : []
      const items = list.map((t) => this.mapGdTrack(t, 'netease'))
      return { items, hasMore: items.length >= limit, source: 'netease' }
    }
  }

  private async searchJoox(keyword: string, page: number, limit: number): Promise<SearchResult> {
    let data: any
    try {
      data = await this.otterGet({ types: 'search', source: 'joox', name: keyword, count: limit, pages: page })
    } catch {
      data = await this.gdGet({ types: 'search', source: 'joox', name: keyword, count: limit, pages: page })
    }
    const list: any[] = Array.isArray(data) ? data : []
    const items = list.map((t) => this.mapGdTrack(t, 'joox'))
    return { items, hasMore: items.length >= limit, source: 'joox' }
  }

  async search(keyword: string, source: ApiSource = 'all', page = 1, limit = 20): Promise<SearchResult> {
    const q = keyword.trim()
    if (!q) return { items: [], hasMore: false, source }
    return this.cached(`search:${source}:${normalizeText(q)}:${page}:${limit}`, 5 * 60_000, async () => {
      if (source === 'netease') return this.searchNetease(q, page, limit)
      if (source === 'joox') return this.searchJoox(q, page, limit)
      const [ne, joox] = await Promise.allSettled([this.searchNetease(q, page, limit), this.searchJoox(q, page, limit)])
      if (ne.status === 'rejected' && joox.status === 'rejected') throw new Error('搜索失败，请检查网络后重试')
      const neItems = ne.status === 'fulfilled' ? ne.value.items : []
      const jooxItems = joox.status === 'fulfilled' ? joox.value.items : []
      const seen = new Set(neItems.map((t) => trackKey(t)))
      const merged = [...neItems]
      for (const item of jooxItems) {
        const k = trackKey(item)
        if (!seen.has(k)) {
          seen.add(k)
          merged.push(item)
        }
      }
      const total = (ne.status === 'fulfilled' ? ne.value.total || 0 : 0) + (joox.status === 'fulfilled' ? joox.value.items.length : 0)
      return {
        items: merged,
        hasMore: (ne.status === 'fulfilled' && ne.value.hasMore) || (joox.status === 'fulfilled' && joox.value.hasMore),
        total: total || undefined,
        source: 'all'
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

  private async neToplist(): Promise<OnlinePlaylist[]> {
    try {
      const data = await this.otterPost('/netease/toplist', {})
      const list: any[] = data?.data?.list || data?.list || []
      if (list.length) {
        return list.map((c) => ({
          ...this.mapPlaylistSummary(c),
          isChart: true,
          topTracks: (c.tracks || []).map((t: any) => ({ name: t.first || '', artist: t.second || '' }))
        }))
      }
    } catch {
      // fall through
    }
    const data = await this.neGet('/api/toplist')
    return (data?.list || []).map((c: any) => ({ ...this.mapPlaylistSummary(c), isChart: true, topTracks: [] }))
  }

  async charts(): Promise<OnlinePlaylist[]> {
    return this.cached('charts', 30 * 60_000, () => this.neToplist())
  }

  private async neRecommend(): Promise<OnlinePlaylist[]> {
    try {
      const data = await this.neGet('/api/personalized/playlist?limit=12')
      return (data?.result || []).map((p: any) => this.mapPlaylistSummary(p))
    } catch {
      const data = await this.otterPost('/netease/recommend', {})
      return (data?.data?.result || data?.result || []).map((p: any) => this.mapPlaylistSummary(p))
    }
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
    if (!recommended.length && !chartList.length && !hotPlaylists.length) throw new Error('首页内容加载失败，请检查网络后重试')
    const data: HomeData = { recommended, hotPlaylists, charts: chartList.slice(0, 4), fetchedAt: Date.now() }
    this.cache.set(key, data, 10 * 60_000)
    return data
  }

  async artist(id: string): Promise<ArtistDetail> {
    return this.cached(`artist:${id}`, 30 * 60_000, async () => {
      let artist: any = null
      let hotSongs: any[] = []
      let albums: any[] = []
      try {
        const [a, al] = await Promise.allSettled([
          this.neGet(`/api/artist/${encodeURIComponent(id)}`),
          this.neGet(`/api/artist/albums/${encodeURIComponent(id)}?limit=12&offset=0`)
        ])
        if (a.status === 'fulfilled') {
          artist = a.value?.artist || null
          hotSongs = a.value?.hotSongs || []
        }
        if (al.status === 'fulfilled') albums = al.value?.hotAlbums || []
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
      const albumList: AlbumSummary[] = albums.map((a: any) => ({
        id: String(a.id),
        name: a.name || '未命名专辑',
        cover: neImage(a.picUrl || a.blurPicUrl, 500),
        publishTime: a.publishTime,
        trackCount: a.size || a.trackCount || 0
      }))
      return {
        id: String(artist.id || id),
        name: artist.name || '未知歌手',
        pic: neImage(artist.picUrl || artist.img1v1Url, 500),
        alias: artist.alias || artist.alia || [],
        briefDesc: artist.briefDesc || artist.description || '',
        musicSize: Number(artist.musicSize || 0),
        albumSize: Number(artist.albumSize || 0),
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

  async lyric(track: Track): Promise<LyricResult> {
    if (track.source === 'local') return { lyric: '', tlyric: '' }
    const id = track.lyric_id || track.id
    return this.cached(`lyric:${track.source}:${id}`, 24 * 60 * 60_000, async () => {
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

  private async gdUrl(source: MusicSource, id: string, br: number, forceRefresh = false): Promise<UrlCandidate | null> {
    const params: Record<string, string | number> = { types: 'url', source, id, br }
    if (forceRefresh) params._t = Date.now()
    let data: any
    try {
      data = await this.otterGet(params)
    } catch {
      data = await this.gdGet({ types: 'url', source, id, br })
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
    let candidate: UrlCandidate | null = null
    try {
      const params: Record<string, string | number> = { types: 'url', source: 'joox', id, br: reqBr }
      if (forceRefresh) params._t = Date.now()
      const data = await this.otterGet(params)
      if (data?.url) candidate = { url: toHttps(data.url) as string, br: Number(data.br || reqBr), size: Number(data.size || 0) || undefined }
    } catch {
      candidate = null
    }
    if (!candidate) {
      try {
        const data = await this.gdGet({ types: 'url', source: 'joox', id, br: reqBr })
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

  private async fallbackSearch(track: Track, target: 'netease' | 'joox', br: number, forceRefresh: boolean): Promise<PlayUrlResult | null> {
    const query = `${track.name} ${track.artist?.[0] || ''}`.trim()
    if (!query) return null
    try {
      const res = target === 'netease' ? await this.searchNetease(query, 1, 8) : await this.searchJoox(query, 1, 8)
      const nameKey = normalizeText(track.name)
      const artistKeys = (track.artist || []).map(normalizeText).filter(Boolean)
      const match =
        res.items.find((c) => {
          const cn = normalizeText(c.name)
          const ca = (c.artist || []).map(normalizeText)
          const nameOk = cn === nameKey || cn.includes(nameKey) || nameKey.includes(cn)
          const artistOk = !artistKeys.length || artistKeys.some((a) => ca.some((b) => b.includes(a) || a.includes(b)))
          return nameOk && artistOk
        }) || res.items.find((c) => normalizeText(c.name) === nameKey)
      if (!match) return null
      const resolved =
        target === 'netease'
          ? await this.resolveNeteaseUrl(match, Math.min(br, 320), forceRefresh)
          : await this.resolveJooxUrl(match, Math.min(br, 320), forceRefresh)
      if (!resolved) return null
      return { ...resolved, fallback: true, fallbackFrom: track.source === 'netease' ? '网易云' : 'Joox' }
    } catch {
      return null
    }
  }

  async playUrl(track: Track, br = 320, forceRefresh = false): Promise<PlayUrlResult> {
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
    let result: PlayUrlResult | null = null
    if (track.source === 'netease') {
      result = await this.resolveNeteaseUrl(track, br, forceRefresh)
      if (!result) result = await this.fallbackSearch(track, 'joox', br, forceRefresh)
    } else {
      result = await this.resolveJooxUrl(track, br, forceRefresh)
      if (!result) result = await this.fallbackSearch(track, 'netease', br, forceRefresh)
    }
    if (!result) throw new Error('暂时没有找到可用的播放地址，请稍后重试或切换音质')
    return result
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
    return {
      ok: neteaseOk,
      netease: neteaseOk,
      joox: jooxOk,
      latencyMs: Date.now() - started,
      message: neteaseOk
        ? jooxOk
          ? '网易云与 Joox 音源均可用'
          : '网易云音源可用；Joox 音源当前可能受限，播放时会自动回退'
        : '网易云接口连接失败，请检查网络或代理设置'
    }
  }

  clearCache(): void {
    this.cache.clear()
  }
}

export const mobileApi = new MobileMusicApi()
