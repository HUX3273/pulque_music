import type { Track } from './types'
import { toSimplified } from './tradSimp'

export type SearchIntent = 'song' | 'artist' | 'album' | 'mixed'

export interface RankOptions {
  sourceOrder?: Map<string, number>
  sourceBonus?: Record<string, number>
}

const VERSION_WORDS =
  /(伴奏|纯音乐|钢琴|吉他|dj|加速|降调|片段|试听|铃声|翻唱|cover|ktv|串烧|remix|live|现场|演唱会|歌友会|连播|medley|原唱|翻自|女声版|男声版|烟嗓|完整版|无损版|高音质|3d|环绕|演奏|翻唱版|纯净版|纯享版|深情版|治愈版|摇滚版|古风版|戏腔版|童声版|英文版|中文版|粤语版|改编版|demo)/i

const BRACKET_RE = /[\(（\[【][^\)）\]】]*[\)）\]】]/g

const PUNCT_RE = /[\s\-_·.,，。!！?？'"“”‘’()（）[\]【】《》<>/\\|:：;；~～&+]/g

export function normalizeSearchText(input: unknown): string {
  return toSimplified(String(input || ''))
    .toLowerCase()
    .replace(PUNCT_RE, '')
}

export function stripTitleVersion(input: unknown): string {
  return String(input || '')
    .replace(BRACKET_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function queryTokens(query: string): string[] {
  const parts = query
    .toLowerCase()
    .split(/\s+/)
    .map((x) => normalizeSearchText(x))
    .filter(Boolean)
  if (parts.length) return Array.from(new Set(parts))
  const full = normalizeSearchText(query)
  return full ? [full] : []
}

function bigrams(text: string): string[] {
  if (text.length <= 1) return text ? [text] : []
  const out: string[] = []
  for (let i = 0; i < text.length - 1; i++) out.push(text.slice(i, i + 2))
  return out
}

function diceSimilarity(a: string, b: string): number {
  if (!a || !b) return 0
  if (a === b) return 1
  const ga = bigrams(a)
  const gb = bigrams(b)
  if (!ga.length || !gb.length) return 0
  const counts = new Map<string, number>()
  for (const g of ga) counts.set(g, (counts.get(g) || 0) + 1)
  let hit = 0
  for (const g of gb) {
    const c = counts.get(g) || 0
    if (c > 0) {
      hit++
      counts.set(g, c - 1)
    }
  }
  return (2 * hit) / (ga.length + gb.length)
}

interface TrackFeatures {
  qFull: string
  tokens: string[]
  titleFull: string
  titleBase: string
  artistNorms: string[]
  artistAll: string
  albumNorm: string
}

function features(track: Track, query: string): TrackFeatures {
  const qFull = normalizeSearchText(query)
  const tokens = queryTokens(query)
  const titleFull = normalizeSearchText(track.name)
  const titleBase = normalizeSearchText(stripTitleVersion(track.name))
  const artistNorms = (track.artist || []).map(normalizeSearchText).filter(Boolean)
  return {
    qFull,
    tokens,
    titleFull,
    titleBase,
    artistNorms,
    artistAll: artistNorms.join(''),
    albumNorm: normalizeSearchText(track.album || '')
  }
}

function titleHit(f: TrackFeatures): boolean {
  if (!f.qFull) return false
  if (f.titleFull === f.qFull || (f.titleBase && f.titleBase === f.qFull)) return true
  if (f.qFull.length >= 2 && (f.titleFull.includes(f.qFull) || (f.titleBase && f.titleBase.includes(f.qFull)))) return true
  if (f.tokens.some((t) => t.length >= 2 && (f.titleFull === t || f.titleBase === t))) return true
  return false
}

function artistHit(f: TrackFeatures): boolean {
  if (!f.qFull || !f.artistAll) return false
  if (f.artistNorms.some((a) => a === f.qFull) || f.artistAll === f.qFull) return true
  if (f.qFull.length >= 2 && f.artistNorms.some((a) => a.length >= 2 && (a.includes(f.qFull) || f.qFull.includes(a)))) return true
  if (f.tokens.some((t) => t.length >= 2 && f.artistNorms.some((a) => a === t))) return true
  return f.tokens.length > 0 && f.tokens.every((t) => f.artistNorms.some((a) => a.includes(t) || (t.length >= 2 && t.includes(a))))
}

function albumHit(f: TrackFeatures): boolean {
  if (!f.qFull || !f.albumNorm) return false
  if (f.albumNorm === f.qFull) return true
  if (f.qFull.length >= 2 && f.albumNorm.includes(f.qFull)) return true
  return f.tokens.some((t) => t.length >= 2 && f.albumNorm.includes(t))
}

export function detectSearchIntent(query: string, tracks: Track[]): SearchIntent {
  const qFull = normalizeSearchText(query)
  if (!qFull) return 'mixed'
  let titles = 0
  let artists = 0
  let albums = 0
  let titleExact = 0
  let artistExact = 0
  let albumExact = 0
  for (const track of tracks) {
    const f = features(track, query)
    if (titleHit(f)) titles++
    if (artistHit(f)) artists++
    if (albumHit(f)) albums++
    if (f.titleFull === qFull || (f.titleBase && f.titleBase === qFull)) titleExact++
    if (f.artistNorms.some((a) => a === qFull)) artistExact++
    if (f.albumNorm === qFull) albumExact++
  }
  if (artistExact > titleExact && artistExact >= 1) return 'artist'
  if (albumExact >= 1 && albumExact >= titleExact && artistExact === 0) return 'album'
  if (titles >= 1) return 'song'
  if (artists > 0) return 'artist'
  return 'mixed'
}

const INTENT_WEIGHTS: Record<SearchIntent, { title: number; artist: number; album: number }> = {
  song: { title: 1.1, artist: 0.85, album: 0.15 },
  artist: { title: 0.8, artist: 1.45, album: 0.3 },
  album: { title: 0.7, artist: 0.8, album: 1.45 },
  mixed: { title: 1, artist: 1, album: 0.3 }
}

export function scoreTrack(
  track: Track,
  query: string,
  intent: SearchIntent,
  options: RankOptions = {}
): number {
  const f = features(track, query)
  const { qFull, tokens } = f
  if (!qFull) return 0
  const weights = INTENT_WEIGHTS[intent]

  let combinedMatch = 0
  const combined1 = f.artistAll + f.titleFull
  const combined2 = f.titleFull + f.artistAll
  if (combined1 === qFull || combined2 === qFull) combinedMatch = 125
  else {
    for (const artist of f.artistNorms) {
      if (artist.length < 2 || !qFull.includes(artist)) continue
      const rest = qFull.replace(artist, '')
      if (rest.length < 2) continue
      if (f.titleFull === rest || f.titleBase === rest) {
        combinedMatch = 112
        break
      }
      if (f.titleFull.includes(rest) || (f.titleBase && f.titleBase.includes(rest))) {
        combinedMatch = 78
        break
      }
    }
  }

  let titleScore = 0
  if (f.titleFull === qFull) titleScore = 100
  else if (f.titleBase && f.titleBase === qFull) titleScore = 80
  else if (tokens.length > 1 && tokens.some((t) => t.length >= 2 && (f.titleFull === t || f.titleBase === t))) titleScore = 76
  else if (qFull.length >= 2 && (f.titleFull.includes(qFull) || (f.titleBase && f.titleBase.includes(qFull)))) titleScore = 64
  else if (qFull.length >= 2 && f.titleFull.length >= 2 && qFull.includes(f.titleFull)) titleScore = 56
  else {
    const covered = tokens.filter((t) => f.titleFull.includes(t) || (f.titleBase && f.titleBase.includes(t))).length
    if (tokens.length && covered) titleScore = (covered / tokens.length) * 46
    if (titleScore < 12) {
      const sim = Math.max(diceSimilarity(qFull, f.titleFull), f.titleBase ? diceSimilarity(qFull, f.titleBase) : 0)
      if (sim > 0.45) titleScore = sim * 40
    }
  }

  let artistScore = 0
  if (f.artistAll) {
    if (f.artistNorms.some((a) => a === qFull) || f.artistAll === qFull) artistScore = 100
    else if (tokens.length > 1 && tokens.some((t) => t.length >= 2 && f.artistNorms.some((a) => a === t))) artistScore = 82
    else if (qFull.length >= 2 && f.artistNorms.some((a) => a.length >= 2 && (a.includes(qFull) || qFull.includes(a)))) artistScore = 72
    else if (tokens.length > 1 && tokens.every((t) => f.artistNorms.some((a) => a.includes(t) || (t.length >= 2 && t.includes(a))))) artistScore = 70
    else {
      const covered = tokens.filter((t) => f.artistNorms.some((a) => a.includes(t) || (t.length >= 2 && t.includes(a)))).length
      if (covered) artistScore = (covered / Math.max(1, tokens.length)) * 55
      else {
        const sim = Math.max(...f.artistNorms.map((a) => diceSimilarity(qFull, a)))
        if (sim > 0.5) artistScore = sim * 45
      }
    }
  }

  let albumScore = 0
  if (f.albumNorm) {
    if (f.albumNorm === qFull) albumScore = 100
    else if (qFull.length >= 2 && f.albumNorm.includes(qFull)) albumScore = 64
    else {
      const covered = tokens.filter((t) => f.albumNorm.includes(t)).length
      if (covered) albumScore = (covered / Math.max(1, tokens.length)) * 44
      else {
        const sim = diceSimilarity(qFull, f.albumNorm)
        if (sim > 0.55) albumScore = sim * 38
      }
    }
  }

  let coverage = 0
  if (tokens.length) {
    const found = tokens.filter(
      (t) => f.titleFull.includes(t) || (f.titleBase && f.titleBase.includes(t)) || f.artistAll.includes(t) || f.albumNorm.includes(t)
    ).length
    coverage = found / tokens.length
  }

  let score = 0
  if (combinedMatch > 0) {
    score += combinedMatch + coverage * 8
  } else {
    const exactTitle = titleScore >= 100
    const albumPart = exactTitle && intent !== 'album' ? 0 : albumScore * weights.album
    score += titleScore * weights.title + artistScore * weights.artist + albumPart + coverage * 26
  }

  const titleRaw = String(track.name || '')
  const queryHasVersion = VERSION_WORDS.test(query)
  if (!queryHasVersion && VERSION_WORDS.test(titleRaw)) score -= 30
  const queryHasMedley = /[+＋、,，/]/.test(query)
  if (!queryHasMedley && (/[+＋]/.test(titleRaw) || (titleRaw.match(/[、,，/]/g) || []).length >= 2)) score -= 22
  if (!queryHasVersion && VERSION_WORDS.test(String(track.album || ''))) score -= 5
  if (track.duration && track.duration < 45_000) score -= 32
  else if (track.duration && track.duration < 90_000) score -= 10
  else if (track.duration && track.duration < 150_000) score -= 6
  else if (track.duration && track.duration > 900_000) score -= 12

  if (track.popularity && track.popularity > 1) score += Math.min(24, (track.popularity - 1) * 10)
  const sourceRank = options.sourceOrder?.get(`${track.source}:${track.id}`)
  if (sourceRank !== undefined) score += Math.max(0, 9 - sourceRank * 0.45)
  const sourceBonus = options.sourceBonus?.[track.source]
  if (sourceBonus) score += sourceBonus

  return score
}

export function rankTracks(tracks: Track[], query: string, options: RankOptions = {}): Track[] {
  if (!query.trim() || tracks.length < 2) return tracks
  const intent = detectSearchIntent(query, tracks)
  const scored = tracks.map((track, index) => ({
    track,
    index,
    score: scoreTrack(track, query, intent, options)
  }))
  scored.sort((a, b) => b.score - a.score || a.index - b.index)
  return scored.map((item) => item.track)
}
