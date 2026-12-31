import type { Track } from './types'
import { toSimplified } from './tradSimp'
import { getSearchPersonalization } from './searchPersonalization'

export type SearchIntent = 'song' | 'artist' | 'album' | 'mixed'

/** 个性化排序信号：由收藏、最近播放、自建歌单与搜索点击聚合得到 */
export interface SearchPersonalization {
  artistAffinity?: Record<string, number>
  titleArtistAffinity?: Record<string, number>
  trackAffinity?: Record<string, number>
}

export interface RankOptions {
  sourceOrder?: Map<string, number>
  sourceBonus?: Record<string, number>
  /** 查询词逆文档频率权重，可传入预计算结果 */
  idf?: Map<string, number>
  /** 个性化信号，默认从已注册的本地偏好提供器读取 */
  personalization?: SearchPersonalization
  /** 同歌同歌手重复版本的多样性降权，默认 4.5 */
  diversityPenalty?: number
}

const VERSION_WORDS =
  /(伴奏|纯音乐|钢琴|吉他|dj|加速|降调|片段|试听|铃声|翻唱|cover|ktv|串烧|remix|live|现场|演唱会|歌友会|连播|medley|原唱|翻自|女声版|男声版|烟嗓|完整版|无损版|高音质|3d|环绕|演奏|翻唱版|纯净版|纯享版|深情版|治愈版|摇滚版|古风版|戏腔版|童声版|英文版|中文版|粤语版|改编版|demo)/i

const VERSION_GROUPS: { key: string; re: RegExp }[] = [
  { key: 'live', re: /live|现场|演唱会|歌友会/i },
  { key: 'instrumental', re: /伴奏|纯音乐|消音|ktv/i },
  { key: 'piano', re: /钢琴/i },
  { key: 'guitar', re: /吉他/i },
  { key: 'remix', re: /dj|remix|混音|串烧|medley/i },
  { key: 'cover', re: /翻唱|cover|翻自/i },
  { key: 'speed', re: /加速|降调|升调|慢摇|8d/i },
  { key: 'demo', re: /demo|片段|试听/i },
  { key: 'acoustic', re: /acoustic|不插电/i },
  { key: 'instrument', re: /演奏|器乐|小提琴|大提琴|古筝|二胡|笛子/i }
]

const BRACKET_RE = /[\(（\[【][^\)）\]】]*[\)）\]】]/g
const PUNCT_RE = /[\s\-_·.,，。!！?？'"“”‘’()（）[\]【】《》<>/\\|:：;；~～&+]/g
const QUERY_NOISE_RE = /(歌词|歌单|专辑|歌曲|无损|高品质|高音质|mp3|flac|official|官方版?|mv)/gi
const TRAILING_VERSION_SUFFIX_RE = /(?:版|版本|ver\.?|version)\s*$/i

export function normalizeSearchText(input: unknown): string {
  return toSimplified(String(input || '').normalize('NFKC'))
    .toLowerCase()
    .replace(PUNCT_RE, '')
}

export function stripTitleVersion(input: unknown): string {
  return String(input || '')
    .replace(BRACKET_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function stripVersionWords(input: string): string {
  return input
    .replace(VERSION_WORDS, ' ')
    .replace(TRAILING_VERSION_SUFFIX_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function stripQueryForCore(query: string): string {
  return String(query || '')
    .replace(BRACKET_RE, ' ')
    .replace(QUERY_NOISE_RE, ' ')
    .replace(VERSION_WORDS, ' ')
    .replace(TRAILING_VERSION_SUFFIX_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 用于跨来源识别同一首歌的标题键：去括号版本、去版本词、繁转简、去标点 */
export function canonicalTitleKey(name: unknown): string {
  return normalizeSearchText(stripVersionWords(stripTitleVersion(name))) || normalizeSearchText(name)
}

export function canonicalArtistKey(artists: unknown): string {
  const list = Array.isArray(artists) ? artists : [artists]
  for (const a of list) {
    const norm = normalizeSearchText(a)
    if (norm) return norm
  }
  return ''
}

function versionKeys(text: string): Set<string> {
  const out = new Set<string>()
  for (const g of VERSION_GROUPS) if (g.re.test(text)) out.add(g.key)
  return out
}

function tokenize(text: string): string[] {
  return Array.from(new Set(text.split(/\s+/).map(normalizeSearchText).filter(Boolean)))
}

function queryTokens(query: string): string[] {
  const core = stripQueryForCore(query)
  const parts = tokenize(core)
  if (parts.length) return parts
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

/** 计算 Levenshtein 编辑距离，用于容忍少量错别字与英文拼写错误 */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  let prev = new Array<number>(b.length + 1)
  let cur = new Array<number>(b.length + 1)
  for (let j = 0; j <= b.length; j++) prev[j] = j
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i
    const ca = a.charCodeAt(i - 1)
    for (let j = 1; j <= b.length; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
    }
    const tmp = prev
    prev = cur
    cur = tmp
  }
  return prev[b.length]
}

function editSimilarity(a: string, b: string): number {
  if (!a || !b) return 0
  if (a === b) return 1
  const maxLen = Math.max(a.length, b.length)
  return 1 - editDistance(a, b) / maxLen
}

function isFuzzyEqual(a: string, b: string): boolean {
  if (!a || !b) return false
  if (a === b) return true
  const minLen = Math.min(a.length, b.length)
  const maxLen = Math.max(a.length, b.length)
  if (minLen < 3) return false
  const allowed = maxLen >= 6 ? 2 : 1
  if (Math.abs(a.length - b.length) > allowed) return false
  const dist = editDistance(a, b)
  return dist <= allowed && 1 - dist / maxLen >= 0.64
}

interface TrackFeatures {
  qFull: string
  qCore: string
  tokens: string[]
  titleFull: string
  titleBase: string
  titleCore: string
  artistNorms: string[]
  artistAll: string
  albumNorm: string
}

function features(track: Track, query: string): TrackFeatures {
  const qFull = normalizeSearchText(query)
  const qCore = normalizeSearchText(stripQueryForCore(query)) || qFull
  const tokens = queryTokens(query)
  const titleFull = normalizeSearchText(track.name)
  const titleBase = normalizeSearchText(stripTitleVersion(track.name)) || titleFull
  const titleCore = normalizeSearchText(stripVersionWords(stripTitleVersion(track.name))) || titleBase
  const artistNorms = (track.artist || []).map(normalizeSearchText).filter(Boolean)
  return {
    qFull,
    qCore,
    tokens,
    titleFull,
    titleBase,
    titleCore,
    artistNorms,
    artistAll: artistNorms.join(''),
    albumNorm: normalizeSearchText(track.album || '')
  }
}

function tokenMatches(t: string, f: TrackFeatures): boolean {
  if (f.titleFull.includes(t) || f.titleCore.includes(t) || f.artistAll.includes(t) || f.albumNorm.includes(t)) return true
  if (t.length < 3) return false
  if (isFuzzyEqual(t, f.titleFull) || isFuzzyEqual(t, f.titleCore) || isFuzzyEqual(t, f.albumNorm)) return true
  return f.artistNorms.some((a) => isFuzzyEqual(t, a))
}

function titleFuzzySim(f: TrackFeatures): number {
  const pairs: [string, string][] = [
    [f.qCore, f.titleCore],
    [f.qFull, f.titleFull]
  ]
  let best = 0
  for (const [a, b] of pairs) {
    if (Math.min(a.length, b.length) < 3) continue
    best = Math.max(best, editSimilarity(a, b))
  }
  return best
}

function artistFuzzySim(f: TrackFeatures): number {
  if (f.qCore.length < 3) return 0
  let best = 0
  for (const a of f.artistNorms) {
    if (Math.min(a.length, f.qCore.length) < 3) continue
    best = Math.max(best, editSimilarity(f.qCore, a), editSimilarity(f.qFull, a))
  }
  return best
}

function titleHit(f: TrackFeatures): boolean {
  if (!f.qFull) return false
  if (f.titleFull === f.qFull || f.titleFull === f.qCore) return true
  if (f.titleCore && (f.titleCore === f.qCore || f.titleCore === f.qFull || f.titleBase === f.qCore)) return true
  if (f.qCore.length >= 2 && (f.titleFull.includes(f.qCore) || f.titleCore.includes(f.qCore))) return true
  if (f.qFull.length >= 2 && f.titleFull.includes(f.qFull)) return true
  if (f.tokens.some((t) => t.length >= 2 && (f.titleFull === t || f.titleCore === t || f.titleBase === t))) return true
  return titleFuzzySim(f) >= 0.64
}

function artistHit(f: TrackFeatures): boolean {
  if (!f.qFull || !f.artistAll) return false
  if (f.artistNorms.some((a) => a === f.qFull || a === f.qCore) || f.artistAll === f.qCore) return true
  if (f.qCore.length >= 2 && f.artistNorms.some((a) => a.length >= 2 && (a.includes(f.qCore) || f.qCore.includes(a)))) return true
  if (f.tokens.some((t) => t.length >= 2 && f.artistNorms.some((a) => a === t || isFuzzyEqual(a, t)))) return true
  if (f.tokens.length > 0 && f.tokens.every((t) => f.artistNorms.some((a) => a.includes(t) || (t.length >= 2 && t.includes(a))))) return true
  return artistFuzzySim(f) >= 0.64
}

function albumHit(f: TrackFeatures): boolean {
  if (!f.qCore || !f.albumNorm) return false
  if (f.albumNorm === f.qCore || f.albumNorm === f.qFull) return true
  if (f.qCore.length >= 2 && f.albumNorm.includes(f.qCore)) return true
  if (f.tokens.some((t) => t.length >= 2 && (f.albumNorm.includes(t) || isFuzzyEqual(f.albumNorm, t)))) return true
  const sim = editSimilarity(f.qCore, f.albumNorm)
  return f.qCore.length >= 3 && f.albumNorm.length >= 3 && sim >= 0.64
}

export function detectSearchIntent(query: string, tracks: Track[]): SearchIntent {
  const qFull = normalizeSearchText(query)
  const qCore = normalizeSearchText(stripQueryForCore(query)) || qFull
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
    if (f.titleFull === qFull || f.titleFull === qCore || f.titleCore === qCore) titleExact++
    if (f.artistNorms.some((a) => a === qFull || a === qCore || isFuzzyEqual(a, qCore))) artistExact++
    if (f.albumNorm === qFull || f.albumNorm === qCore) albumExact++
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

function tokenCoverage(tokens: string[], f: TrackFeatures, idf?: Map<string, number>): number {
  if (!tokens.length) return 0
  let total = 0
  let found = 0
  for (const t of tokens) {
    const w = idf?.get(t) ?? 1
    total += w
    if (tokenMatches(t, f)) found += w
  }
  return total > 0 ? found / total : 0
}

function popularityBonus(track: Track): number {
  const pop = Number(track.popularity || 0)
  if (!pop || pop <= 1) return 0
  // 网易云返回 0-100 热度指数，MusicFree 返回 1-10 级热度，分别归一化
  if (pop > 10) return Math.min(22, (pop / 100) * 22)
  return Math.min(20, (pop - 1) * 5.5)
}

function affinityBonus(value: number | undefined, maxBonus: number): number {
  if (!value || value <= 0 || !Number.isFinite(value)) return 0
  return Math.min(maxBonus, 2.5 + Math.log(1 + value) * 2.6)
}

function personalizationBonus(track: Track, f: TrackFeatures, p: SearchPersonalization): number {
  let bonus = 0
  bonus += affinityBonus(p.trackAffinity?.[`${track.source}:${track.id}`], 14)
  const titleKey = f.titleCore || f.titleBase || f.titleFull
  if (titleKey) {
    for (const a of f.artistNorms) {
      bonus += affinityBonus(p.titleArtistAffinity?.[`${titleKey}|${a}`], 9)
    }
  }
  let artistBest = 0
  for (const a of f.artistNorms) {
    artistBest = Math.max(artistBest, affinityBonus(p.artistAffinity?.[a], 10))
  }
  bonus += artistBest
  return Math.min(18, bonus)
}

export function scoreTrack(
  track: Track,
  query: string,
  intent: SearchIntent,
  options: RankOptions = {}
): number {
  const f = features(track, query)
  const { qFull, qCore, tokens } = f
  if (!qFull) return 0
  const weights = INTENT_WEIGHTS[intent]

  let combinedMatch = 0
  const combined1 = f.artistAll + f.titleFull
  const combined2 = f.titleFull + f.artistAll
  const queryVariants = qCore !== qFull ? [qCore, qFull] : [qFull]
  if (queryVariants.some((q) => combined1 === q || combined2 === q)) combinedMatch = 125
  else {
    for (const artist of f.artistNorms) {
      if (artist.length < 2) continue
      for (const q of queryVariants) {
        if (!q.includes(artist)) continue
        const rest = q.replace(artist, '')
        if (rest.length < 2) continue
        if (f.titleFull === rest || f.titleBase === rest || f.titleCore === rest) {
          combinedMatch = 112
          break
        }
        if (f.titleFull.includes(rest) || (f.titleBase && f.titleBase.includes(rest)) || f.titleCore.includes(rest)) {
          combinedMatch = 78
          break
        }
      }
      if (combinedMatch) break
    }
  }

  let titleScore = 0
  if (f.titleFull === qFull || f.titleFull === qCore) titleScore = 100
  else if (f.titleCore && (f.titleCore === qCore || f.titleCore === qFull || f.titleBase === qCore)) titleScore = 84
  else if (tokens.length > 1 && tokens.some((t) => t.length >= 2 && (f.titleFull === t || f.titleCore === t || f.titleBase === t))) titleScore = 76
  else if (qCore.length >= 2 && f.titleCore.length >= 2 && (f.titleFull.includes(qCore) || f.titleCore.includes(qCore))) titleScore = 64
  else if (qFull.length >= 2 && (f.titleFull.includes(qFull) || qCore.includes(f.titleCore) || qCore.includes(f.titleBase))) titleScore = 56
  else {
    const covered = tokens.filter((t) => f.titleFull.includes(t) || f.titleCore.includes(t) || f.titleBase.includes(t) || isFuzzyEqual(t, f.titleCore)).length
    if (tokens.length && covered) titleScore = (covered / tokens.length) * 46
    const fuzzy = titleFuzzySim(f)
    if (fuzzy >= 0.64) titleScore = Math.max(titleScore, 46 + fuzzy * 30)
    else if (titleScore < 12) {
      const sim = Math.max(diceSimilarity(qCore, f.titleFull), diceSimilarity(qCore, f.titleCore))
      if (sim > 0.45) titleScore = sim * 40
    }
  }

  let artistScore = 0
  if (f.artistAll) {
    if (f.artistNorms.some((a) => a === qFull || a === qCore) || f.artistAll === qFull || f.artistAll === qCore) artistScore = 100
    else if (tokens.length > 1 && tokens.some((t) => t.length >= 2 && f.artistNorms.some((a) => a === t || isFuzzyEqual(a, t)))) artistScore = 82
    else if (qCore.length >= 2 && f.artistNorms.some((a) => a.length >= 2 && (a.includes(qCore) || qCore.includes(a)))) artistScore = 72
    else if (tokens.length > 1 && tokens.every((t) => f.artistNorms.some((a) => a.includes(t) || (t.length >= 2 && t.includes(a)) || isFuzzyEqual(a, t)))) artistScore = 70
    else {
      const covered = tokens.filter((t) => f.artistNorms.some((a) => a.includes(t) || (t.length >= 2 && t.includes(a)) || isFuzzyEqual(a, t))).length
      if (covered) artistScore = (covered / Math.max(1, tokens.length)) * 55
      else {
        const sim = artistFuzzySim(f)
        if (sim >= 0.64) artistScore = sim * 72
        else {
          const dice = f.artistNorms.length ? Math.max(...f.artistNorms.map((a) => diceSimilarity(qCore, a))) : 0
          if (dice > 0.5) artistScore = dice * 45
        }
      }
    }
  }

  let albumScore = 0
  if (f.albumNorm) {
    if (f.albumNorm === qFull || f.albumNorm === qCore) albumScore = 100
    else if (qCore.length >= 2 && f.albumNorm.includes(qCore)) albumScore = 64
    else {
      const covered = tokens.filter((t) => f.albumNorm.includes(t) || isFuzzyEqual(f.albumNorm, t)).length
      if (covered) albumScore = (covered / Math.max(1, tokens.length)) * 44
      else {
        const sim = editSimilarity(qCore, f.albumNorm)
        if (qCore.length >= 3 && f.albumNorm.length >= 3 && sim >= 0.64) albumScore = sim * 60
        else {
          const dice = diceSimilarity(qCore, f.albumNorm)
          if (dice > 0.55) albumScore = dice * 38
        }
      }
    }
  }

  const coverage = tokenCoverage(tokens, f, options.idf)
  let score = 0
  if (combinedMatch > 0) {
    score += combinedMatch + coverage * 8
  } else {
    const exactTitle = titleScore >= 100
    const albumPart = exactTitle && intent !== 'album' ? 0 : albumScore * weights.album
    score += titleScore * weights.title + artistScore * weights.artist + albumPart + coverage * 26
  }
  const textRelevance = combinedMatch > 0 ? combinedMatch + coverage * 8 : titleScore + artistScore + albumScore

  const titleRaw = String(track.name || '')
  const albumRaw = String(track.album || '')
  const titleVersionKeys = versionKeys(titleRaw)
  const queryVersionKeys = versionKeys(query)
  const queryHasVersion = queryVersionKeys.size > 0 || VERSION_WORDS.test(query)

  if (!queryHasVersion) {
    if (VERSION_WORDS.test(titleRaw)) score -= 30
    else if (titleVersionKeys.size) score -= 22
    if (VERSION_WORDS.test(albumRaw)) score -= 5
  } else {
    let matchedVersion = false
    for (const k of queryVersionKeys) {
      if (titleVersionKeys.has(k)) {
        score += 34
        matchedVersion = true
      }
    }
    if (!queryVersionKeys.size && VERSION_WORDS.test(titleRaw)) {
      score += 30
      matchedVersion = true
    }
    if (!matchedVersion) score -= 10
    for (const k of titleVersionKeys) {
      if (!queryVersionKeys.has(k)) score -= 14
    }
  }

  const queryHasMedley = /[+＋、,，/]/.test(query)
  if (!queryHasMedley && (/[+＋]/.test(titleRaw) || (titleRaw.match(/[、,，/]/g) || []).length >= 2)) score -= 22
  if (track.duration && track.duration < 45_000) score -= 32
  else if (track.duration && track.duration < 90_000) score -= 10
  else if (track.duration && track.duration < 150_000) score -= 6
  else if (track.duration && track.duration > 900_000) score -= 12

  // 内容质量 / 元信息完整度（专辑、封面、歌手信息）
  let quality = 0
  if (albumRaw && !/^(未知专辑|未知|单曲)$/.test(albumRaw.trim())) quality += 1.5
  if (track.pic) quality += 1
  if (f.artistNorms.length) quality += 0.8
  score += Math.min(3.5, quality)

  score += popularityBonus(track)
  const sourceRank = options.sourceOrder?.get(`${track.source}:${track.id}`)
  if (sourceRank !== undefined) score += Math.max(0, 9 - sourceRank * 0.45)
  const sourceBonus = options.sourceBonus?.[track.source]
  if (sourceBonus) score += sourceBonus

  // 个性化只对具备文本相关性的候选生效，避免把无关内容顶到前面
  if (options.personalization && textRelevance >= 24) {
    score += personalizationBonus(track, f, options.personalization)
  }

  return score
}

function computeIdf(tokens: string[], tracks: Track[]): Map<string, number> {
  const map = new Map<string, number>()
  if (!tokens.length) return map
  const total = Math.max(1, tracks.length)
  for (const token of tokens) {
    let df = 0
    for (const track of tracks) {
      const hay = `${normalizeSearchText(track.name)}|${(track.artist || []).map(normalizeSearchText).join('|')}|${normalizeSearchText(track.album || '')}`
      if (hay.includes(token)) df++
    }
    map.set(token, Math.log(1 + (total + 1) / (df + 1)) + 0.8)
  }
  return map
}

function diversityGroup(track: Track, query: string): string {
  const f = features(track, query)
  const title = f.titleCore || f.titleBase || f.titleFull
  const artist = f.artistNorms[0] || f.artistAll || ''
  // 没有歌手信息时保留原名，避免把不同未知歌手作品错误合并
  return `${title}|${artist || normalizeSearchText(track.album || '')}`
}

export function rankTracks(tracks: Track[], query: string, options: RankOptions = {}): Track[] {
  if (!query.trim() || tracks.length < 2) return tracks
  const intent = detectSearchIntent(query, tracks)
  const idf = options.idf ?? computeIdf(queryTokens(query), tracks)
  const personalization = options.personalization ?? getSearchPersonalization()
  const effectiveOptions: RankOptions = { ...options, idf, personalization }
  const scored = tracks.map((track, index) => ({
    track,
    index,
    group: diversityGroup(track, query),
    score: scoreTrack(track, query, intent, effectiveOptions)
  }))
  scored.sort((a, b) => b.score - a.score || a.index - b.index)

  // 多样性重排：同一首歌的同歌手重复版本（跨源/多个版本）逐次小幅降权，避免霸屏
  const penalty = options.diversityPenalty ?? 4.5
  if (penalty > 0) {
    const picked: Track[] = []
    const used = new Array<boolean>(scored.length).fill(false)
    const groupSeen = new Map<string, number>()
    for (let n = 0; n < scored.length; n++) {
      let best = -1
      let bestAdjusted = -Infinity
      let bestScore = -Infinity
      for (let i = 0; i < scored.length; i++) {
        if (used[i]) continue
        const seen = groupSeen.get(scored[i].group) || 0
        const adjusted = scored[i].score - penalty * seen
        if (adjusted > bestAdjusted + 1e-9 || (Math.abs(adjusted - bestAdjusted) <= 1e-9 && scored[i].score > bestScore)) {
          best = i
          bestAdjusted = adjusted
          bestScore = scored[i].score
        }
      }
      if (best < 0) break
      used[best] = true
      picked.push(scored[best].track)
      groupSeen.set(scored[best].group, (groupSeen.get(scored[best].group) || 0) + 1)
    }
    return picked
  }
  return scored.map((item) => item.track)
}
