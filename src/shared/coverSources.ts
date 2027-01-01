import type { CoverCandidate } from './types'
import { coverQualityScore, describeCoverResolution, isSameSongForCover, upgradeMusicSourceCover } from './cover'

/**
 * 多源封面候选：严格同曲匹配 + 占位图/翻唱/伴奏/合集专辑过滤 + 新增 QQ/酷狗/咪咕/iTunes/Deezer 来源。
 * 主进程与移动端共用，保证桌面端与安卓端候选治理规则一致。
 */

export interface CoverMatchTrack {
  name?: string
  artist?: string[]
  album?: string
  duration?: number
}

export interface CoverSourceItem extends CoverMatchTrack {
  url: string
}

export type CoverJsonFetcher = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
  timeoutMs?: number
) => Promise<any>

const EDITION_RE =
  /(?:\b(?:live|remix|remixes|dj|karaoke|instrumental|acoustic|cover|demo|sped\s*up|slowed|nightcore|piano|guitar|a\s*capella|acapella|explicit)\b|现场|演唱会|音乐节|混音|伴奏|伴唱|消音|卡拉\s*ok|纯音乐|不插电|钢琴|吉他|翻唱|小样|试唱|加速版?|变速版?|降速版?|慢速版?|慢放版?|网友改编)/i

const COMPILATION_ALBUM_RE =
  /(?:\b(?:karaoke|remix|remixes|live|concert|playlist|compilation|collection|greatest\s+hits|best\s+.*\bsongs?\b|road\s*trip|roadtrip|top\s*\d+|hits)\b|慢摇|热歌|合集|精选|串烧|歌单|大全|金曲|舞曲|排行榜|抖音|网络歌曲|车载|合辑)/i

const PLACEHOLDER_URL_RE =
  /(?:default[_-]?(?:cover|album|pic|img|image)?|placeholder|no[_-]?cover|no[_-]?pic|no[_-]?album|nopic|noalbum|blank\.(?:jpe?g|png|webp)|empty\.(?:jpe?g|png|webp)|music[_-]?album|album[_-]?default|\/singerimg\/|softhead|\/avatar\/|\/headimg\/|\/user\/)/i

function norm(input: unknown): string {
  return String(input || '')
    .toLowerCase()
    .replace(/[\s\-_·.,，。!！?？'"“”‘’()（）\[\]【】《》<>/\\|:：;；~～&+]/g, '')
    .trim()
}

function hasEditionTag(text: unknown): boolean {
  return EDITION_RE.test(String(text || ''))
}

export function isPlaceholderCoverUrl(url: string | null | undefined): boolean {
  const value = String(url || '').trim()
  if (!value) return true
  // /cover/ 这种正常相册路径不能误伤，占位规则只匹配明确的默认图/歌手头像特征
  if (/\/singerimg\/|softhead|\/avatar\/|\/headimg\/|\/user\//i.test(value)) return true
  return PLACEHOLDER_URL_RE.test(value) && !/\/(?:albumcover|photo_new|images\/cover)\//i.test(value)
}

/** 候选专辑明显是热歌合集/伴奏/慢摇拼盘时，对原曲封面来说是噪声 */
export function isCompilationAlbum(album: string | null | undefined): boolean {
  return COMPILATION_ALBUM_RE.test(String(album || ''))
}

function normalizeDuration(value: unknown, reference: number): number {
  const n = Number(value || 0)
  if (!n || n <= 0) return 0
  // 部分接口返回秒，部分返回毫秒；以目标曲目时长量级为准统一成毫秒
  if (reference > 10_000 && n < 2000) return n * 1000
  return n
}

/**
 * 候选封面的综合得分：-1 表示明显不是同一首歌/占位图/翻唱伴奏合集，应直接剔除。
 * 同曲置信度（歌名精确、歌手吻合、专辑一致、时长一致）会叠加到画质分上，用于候选排序。
 */
export function coverMatchScore(
  track: CoverMatchTrack,
  item: CoverMatchTrack,
  base: number,
  rawUrl: string
): number {
  const url = String(rawUrl || '').trim()
  if (!url || isPlaceholderCoverUrl(url)) return -1
  if (!norm(track.name) || !norm(item.name)) return -1
  if (!isSameSongForCover(track, item)) return -1
  const candTitle = String(item.name || '')
  const candAlbum = String(item.album || '')
  const trackText = `${track.name || ''} ${track.album || ''}`
  // 候选是 Live/伴奏/Remix/Karaoke，而目标曲不是对应版本：不要污染手动换封面候选
  if (hasEditionTag(candTitle) && !hasEditionTag(trackText)) return -1
  if (hasEditionTag(candAlbum) && !hasEditionTag(trackText)) return -1
  if (isCompilationAlbum(candAlbum) && norm(candAlbum) !== norm(track.album)) return -1
  // 候选没有歌手信息时只接受精确同名，避免短歌名误配到翻唱/同名异曲
  const ta = (track.artist || []).map(norm).filter(Boolean)
  const ca = (item.artist || []).map(norm).filter(Boolean)
  const titleExact = norm(candTitle) === norm(track.name)
  if (ta.length && !ca.length && !titleExact) return -1

  const quality = coverQualityScore(url, base)
  if (quality < 0) return -1

  let bonus = titleExact ? 24 : 8
  if (ta.length && ca.length) {
    const exact = ta.some((x) => ca.includes(x))
    const partial = ta.some((x) => ca.some((y) => x.length >= 2 && y.length >= 2 && (x.includes(y) || y.includes(x))))
    if (!exact && !partial) return -1
    bonus += exact ? 16 : 8
  }
  if (track.album && candAlbum && norm(track.album) === norm(candAlbum)) bonus += 14
  const reference = Number(track.duration || 0)
  const td = normalizeDuration(track.duration, reference || 1)
  const cd = normalizeDuration(item.duration, td || reference || 1)
  if (td > 0 && cd > 0) {
    const diff = Math.abs(td - cd)
    if (diff <= 2000) bonus += 6
    else if (diff > 15_000) bonus -= 12
    else if (diff > 8000) bonus -= 4
  }
  return quality + bonus
}

export function coverSearchQuery(track: CoverMatchTrack): string {
  const artist = String((track.artist || [])[0] || '').trim()
  let title = String(track.name || '').normalize('NFKC').trim()
  title = title.replace(/[（(\[【]([^()（）[\]【】]*)[)）\]】]/g, (match, inner: string) => (EDITION_RE.test(String(inner || '')) ? ` ${match} ` : ' '))
  title = title.replace(/\s+/g, ' ').trim() || String(track.name || '').trim()
  return `${title} ${artist}`.trim()
}

function toHttpsUrl(raw: unknown): string {
  const value = String(raw || '').trim()
  if (!value) return ''
  if (value.startsWith('//')) return `https:${value}`
  return value.replace(/^http:\/\//i, 'https://')
}

function splitArtists(input: unknown): string[] {
  return String(input || '')
    .split(/\s*(?:\/|、|,|&|;|feat\.?|ft\.?|\band\b)\s*/i)
    .map((s) => s.trim())
    .filter(Boolean)
}

/** QQ 音乐搜索接口返回字段（client_search_cp） */
export function parseQqCoverItems(data: any): CoverSourceItem[] {
  const rows = data?.data?.song?.list || data?.song?.list || []
  if (!Array.isArray(rows)) return []
  const out: CoverSourceItem[] = []
  for (const row of rows) {
    const albumMid = String(row?.albummid || row?.album?.mid || '').trim()
    if (!albumMid || !/^[A-Za-z0-9]{8,24}$/.test(albumMid)) continue
    const url = `https://y.gtimg.cn/music/photo_new/T002R800x800M000${albumMid}.jpg`
    out.push({
      name: String(row?.songname || row?.name || '').trim(),
      artist: Array.isArray(row?.singer) ? row.singer.map((s: any) => String(s?.name || '').trim()).filter(Boolean) : splitArtists(row?.singer),
      album: String(row?.albumname || row?.album?.name || '').trim(),
      duration: (Number(row?.interval || row?.duration || 0) || 0) * 1000,
      url
    })
  }
  return out
}

/** 酷狗音乐搜索接口返回字段（song_search_v2） */
export function parseKugouCoverItems(data: any): CoverSourceItem[] {
  const rows = data?.data?.lists || data?.data?.info || []
  if (!Array.isArray(rows)) return []
  const out: CoverSourceItem[] = []
  for (const row of rows) {
    const rawImage = String(row?.Image || row?.TransparentImage || '').trim()
    if (!rawImage) continue
    const url = toHttpsUrl(rawImage.replace('{size}', '480'))
    out.push({
      name: String(row?.SongName || row?.FileName || '').replace(/\.(mp3|flac|m4a|ape|wav)$/i, '').trim(),
      artist: splitArtists(row?.SingerName),
      album: String(row?.AlbumName || '').trim(),
      duration: (Number(row?.Duration || 0) || 0) * 1000,
      url
    })
  }
  return out
}

/** 咪咕音乐搜索接口返回字段（search_all.do） */
export function parseMiguCoverItems(data: any): CoverSourceItem[] {
  const rows = data?.songResultData?.result || []
  if (!Array.isArray(rows)) return []
  const out: CoverSourceItem[] = []
  for (const row of rows) {
    const imgItems: any[] = Array.isArray(row?.imgItems) ? row.imgItems : []
    const pick =
      imgItems.find((it) => it?.imgSizeType === '03') ||
      imgItems.find((it) => it?.imgSizeType === '02') ||
      imgItems[0]
    const url = toHttpsUrl(pick?.img || row?.album?.img || '')
    if (!url) continue
    out.push({
      name: String(row?.name || row?.songName || '').trim(),
      artist: Array.isArray(row?.singers) ? row.singers.map((s: any) => String(s?.name || '').trim()).filter(Boolean) : [],
      album: String(row?.albums?.[0]?.name || '').trim(),
      duration: Number(row?.duration || 0) || 0,
      url
    })
  }
  return out
}

/** Apple iTunes Search API 返回字段 */
export function parseItunesCoverItems(data: any): CoverSourceItem[] {
  const rows = data?.results || []
  if (!Array.isArray(rows)) return []
  const out: CoverSourceItem[] = []
  for (const row of rows) {
    const raw = String(row?.artworkUrl100 || row?.artworkUrl60 || row?.artworkUrl30 || '').trim()
    if (!raw) continue
    const upscaled = raw.replace(/\/\d+x\d+bb\.(jpg|jpeg|png|webp)/i, '/1000x1000bb.$1')
    out.push({
      name: String(row?.trackName || '').trim(),
      artist: splitArtists(row?.artistName),
      album: String(row?.collectionName || '').trim(),
      duration: Number(row?.trackTimeMillis || 0) || 0,
      url: toHttpsUrl(upscaled)
    })
  }
  return out
}

/** Deezer Search API 返回字段 */
export function parseDeezerCoverItems(data: any): CoverSourceItem[] {
  const rows = data?.data || []
  if (!Array.isArray(rows)) return []
  const out: CoverSourceItem[] = []
  for (const row of rows) {
    const url = toHttpsUrl(row?.album?.cover_xl || row?.album?.cover_big || '')
    if (!url) continue
    out.push({
      name: String(row?.title || '').trim(),
      artist: row?.artist?.name ? [String(row.artist.name)] : [],
      album: String(row?.album?.title || '').trim(),
      duration: (Number(row?.duration || 0) || 0) * 1000,
      url
    })
  }
  return out
}

function raceTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    let done = false
    const timer = setTimeout(() => {
      if (done) return
      done = true
      resolve(fallback)
    }, ms)
    promise
      .then((value) => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve(value)
      })
      .catch(() => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve(fallback)
      })
  })
}

/**
 * 并行检索 QQ / 酷狗 / 咪咕 / iTunes / Deezer 的封面候选，返回已按综合得分排序并去重的候选。
 * 任一来源失败或超时都会被静默跳过，不影响其他来源。
 */
export async function fetchExtraCoverSources(
  track: CoverMatchTrack,
  fetcher: CoverJsonFetcher,
  size = 1000
): Promise<CoverCandidate[]> {
  const query = coverSearchQuery(track)
  if (!query) return []
  const encoded = encodeURIComponent(query)
  const UA = 'Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
  const sources: Array<{
    source: string
    sourceLabel: string
    base: number
    url: string
    headers?: Record<string, string>
    timeout: number
    parse: (data: any) => CoverSourceItem[]
  }> = [
    {
      source: 'qq',
      sourceLabel: 'QQ音乐',
      base: 90,
      url: `https://c.y.qq.com/soso/fcgi-bin/client_search_cp?p=1&n=8&w=${encoded}&format=json`,
      headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/' },
      timeout: 4200,
      parse: parseQqCoverItems
    },
    {
      source: 'kugou',
      sourceLabel: '酷狗音乐',
      base: 86,
      url: `https://songsearch.kugou.com/song_search_v2?keyword=${encoded}&page=1&pagesize=8&platform=WebFilter&userid=-1&clientver=2000&iscorrection=1&privilege_filter=0&filter=10`,
      headers: { 'User-Agent': UA },
      timeout: 4200,
      parse: parseKugouCoverItems
    },
    {
      source: 'migu',
      sourceLabel: '咪咕音乐',
      base: 84,
      url: `https://app.c.nf.migu.cn/MIGUM2.0/v1.0/content/search_all.do?text=${encoded}&pageNo=1&pageSize=8&searchSwitch=${encodeURIComponent(JSON.stringify({ song: 1 }))}`,
      headers: { 'User-Agent': UA, Referer: 'https://m.music.migu.cn/' },
      timeout: 4200,
      parse: parseMiguCoverItems
    },
    {
      source: 'itunes',
      sourceLabel: 'Apple Music',
      base: 82,
      url: `https://itunes.apple.com/search?term=${encoded}&entity=song&limit=8`,
      headers: { 'User-Agent': UA },
      timeout: 4200,
      parse: parseItunesCoverItems
    },
    {
      source: 'deezer',
      sourceLabel: 'Deezer',
      base: 78,
      url: `https://api.deezer.com/search?q=${encoded}&limit=8`,
      headers: { 'User-Agent': UA },
      timeout: 3000,
      parse: parseDeezerCoverItems
    }
  ]

  const results = await Promise.all(
    sources.map(async (src) => {
      try {
        const data = await raceTimeout(fetcher(src.url, { headers: src.headers }, src.timeout), src.timeout + 400, null)
        if (!data) return [] as CoverCandidate[]
        const items = src.parse(data)
        const best: CoverCandidate[] = []
        for (const item of items) {
          const url = upgradeMusicSourceCover(item.url, size)
          if (!url || (!/^https?:\/\//i.test(url) && !url.startsWith('data:'))) continue
          const score = coverMatchScore(track, item, src.base, url)
          if (score < 0) continue
          if (best.some((c) => c.url === url)) continue
          const resolution = describeCoverResolution(url)
          best.push({ url, source: src.source, sourceLabel: src.sourceLabel, score, ...(resolution ? { resolution } : {}) })
        }
        best.sort((a, b) => b.score - a.score)
        return best.slice(0, 2)
      } catch {
        return [] as CoverCandidate[]
      }
    })
  )
  const merged: CoverCandidate[] = []
  for (const group of results) {
    for (const c of group) {
      if (!merged.some((x) => x.url === c.url)) merged.push(c)
    }
  }
  merged.sort((a, b) => b.score - a.score)
  return merged
}
