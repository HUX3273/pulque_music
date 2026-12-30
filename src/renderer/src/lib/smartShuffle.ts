import type { Track } from '@shared/types'

/**
 * 智能随机播放（参考 Spotify Shuffle 公开算法复刻）
 *
 * 组合了 Spotify 两代公开做法：
 * 1. Balanced Shuffle（2014）：像图像抖动一样，把同一歌手的歌曲均匀铺在队列各处，
 *    避免“随机”时同一歌手扎堆出现；
 * 2. Fewer Repeats（2025 默认）：生成多条随机序列，按“最近听过的歌越早出现扣分越多”
 *    计算新鲜度，选取最新鲜的一条，让刚听过的歌自动后移；
 * 3. 队列内每首歌在一轮内只出现一次，整轮播完才重新洗牌，不会提前重复。
 */

export type ShuffleTrack = Pick<Track, 'id' | 'name' | 'artist' | 'source' | 'mfPlatform' | 'album'>

export interface SmartShuffleOptions {
  /** 最近播放记录，按“最近在前”排序；用于 Fewer Repeats 新鲜度评分 */
  recent?: ShuffleTrack[]
  /** 可选的固定种子（测试/可复现用）；不传则使用加密随机种 */
  seed?: number
  /** 候选随机序列数量；默认 16（大列表自动降到 10） */
  candidates?: number
}

/** 与播放/收藏一致的曲目标识 */
export function shuffleTrackKey(track: ShuffleTrack): string {
  return `${track.source}:${track.mfPlatform || ''}:${track.id}`
}

function normalizeText(value: string): string {
  return String(value || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[（(].*?[)）]/g, '')
    .replace(/[\s\-_·.'",，。！!？?]/g, '')
    .trim()
}

/** 用于跨音源识别同一首歌（同名同歌手） */
function songSignature(track: ShuffleTrack): string {
  const title = normalizeText(track.name || '')
  const artist = normalizeText((track.artist || [])[0] || '')
  return title || artist ? `${title}|${artist}` : ''
}

function primaryArtist(track: ShuffleTrack): string {
  const artist = String((track.artist || [])[0] || '').trim().toLowerCase()
  return artist || `__unknown_${shuffleTrackKey(track)}`
}

function randomSeed(): number {
  try {
    const cryptoObj = globalThis.crypto
    if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
      const buf = new Uint32Array(1)
      cryptoObj.getRandomValues(buf)
      return buf[0] >>> 0
    }
  } catch {
    // fall through
  }
  return (Math.random() * 0x100000000) >>> 0
}

/** Mulberry32：轻量可复现 PRNG，替代 Spotify 公开使用的 Mersenne Twister 随机数源 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function fisherYates<T>(items: T[], rng: () => number): T[] {
  const arr = items.slice()
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    const tmp = arr[i]
    arr[i] = arr[j]
    arr[j] = tmp
  }
  return arr
}

/**
 * Spotify Balanced Shuffle：按歌手分组，把每个歌手的歌均匀撒在 [0,1) 的线段上
 * （每首歌落在自己的分段内并加入随机抖动），再按位置合并。
 * 只有一首歌的歌手使用完全随机的位置，所以全是不同歌手时等价于纯随机排列。
 */
function balancedArtistSequence<T extends ShuffleTrack>(items: T[], rng: () => number): T[] {
  const groups = new Map<string, T[]>()
  items.forEach((item) => {
    const key = primaryArtist(item)
    const list = groups.get(key)
    if (list) list.push(item)
    else groups.set(key, [item])
  })

  const placed: Array<{ item: T; pos: number; tie: number }> = []
  groups.forEach((rawGroup) => {
    const group = fisherYates(rawGroup, rng)
    const m = group.length
    for (let j = 0; j < m; j++) {
      // m === 1 时在整个区间随机落点；m > 1 时均分 M 段，段内中心 ±30% 抖动
      const pos = m === 1 ? rng() : (j + 0.5 + (rng() - 0.5) * 0.6) / m
      placed.push({ item: group[j], pos, tie: rng() })
    }
  })

  placed.sort((a, b) => a.pos - b.pos || a.tie - b.tie)
  return placed.map((entry) => entry.item)
}

/** 尽量修复相邻同歌手（扫描后续少量位置做安全交换，无法修复时保留） */
function repairAdjacentArtists<T extends ShuffleTrack>(seq: T[]): T[] {
  const arr = seq.slice()
  const n = arr.length
  const artistAt = (i: number) => primaryArtist(arr[i])
  for (let i = 1; i < n; i++) {
    if (artistAt(i) !== artistAt(i - 1)) continue
    const prevArtist = artistAt(i - 1)
    const limit = Math.min(n - 1, i + 24)
    for (let j = i + 1; j <= limit; j++) {
      if (artistAt(j) === prevArtist) continue
      const candArtist = artistAt(j)
      const leftOk = j - 1 === i || artistAt(j - 1) !== candArtist
      const rightOk = j + 1 >= n || artistAt(j + 1) !== candArtist
      const movedArtistOk = j + 1 >= n || artistAt(j + 1) !== prevArtist || prevArtist === candArtist
      if (leftOk && rightOk && movedArtistOk) {
        const tmp = arr[i]
        arr[i] = arr[j]
        arr[j] = tmp
        break
      }
    }
  }
  return arr
}

interface RecentProfile {
  recentByKey: Map<string, number>
  recentBySignature: Map<string, number>
  size: number
}

function buildRecentProfile(recent: ShuffleTrack[]): RecentProfile {
  const recentByKey = new Map<string, number>()
  const recentBySignature = new Map<string, number>()
  const list = recent || []
  list.forEach((track, index) => {
    const rank = index // 0 = 刚听过
    const key = shuffleTrackKey(track)
    if (!recentByKey.has(key)) recentByKey.set(key, rank)
    const sig = songSignature(track)
    if (sig && !recentBySignature.has(sig)) recentBySignature.set(sig, rank)
  })
  return { recentByKey, recentBySignature, size: Math.max(1, list.length) }
}

function recencyWeight(profile: RecentProfile, track: ShuffleTrack): number {
  const key = shuffleTrackKey(track)
  let rank = profile.recentByKey.get(key)
  if (rank === undefined) {
    const sig = songSignature(track)
    if (sig) rank = profile.recentBySignature.get(sig)
  }
  if (rank === undefined) return 0
  // 越近听的权重越高：rank 0 -> 1，越旧衰减越快
  const normalized = 1 - rank / profile.size
  return Math.max(0, normalized) ** 1.5
}

/**
 * Fewer Repeats 新鲜度评分（返回扣分，越低越新鲜）：
 * 最近听过的歌出现在越靠前的位置扣分越多；
 * 同一歌手连续且距离很近时额外扣分，进一步降低扎堆感。
 */
export function scoreShuffleSequence<T extends ShuffleTrack>(
  seq: T[],
  recent: ShuffleTrack[]
): number {
  const profile = buildRecentProfile(recent)
  const n = seq.length
  if (n <= 1) return 0
  let penalty = 0
  const earlyWindow = Math.max(5, Math.min(20, Math.ceil(n * 0.35)))
  for (let pos = 0; pos < n; pos++) {
    const weight = recencyWeight(profile, seq[pos])
    if (weight <= 0) continue
    if (pos < earlyWindow) {
      const positionWeight = (1 - pos / earlyWindow) ** 1.15
      penalty += 1000 * weight * positionWeight
    } else {
      // 队列后段也保留很轻的新鲜度权重，避免刚听过的歌全部挤在尾部同一区域
      penalty += 12 * weight
    }
  }
  // 同歌手/同专辑在短距离内重复出现时扣分
  const recentArtists: string[] = []
  const recentAlbums: string[] = []
  for (let i = 0; i < n; i++) {
    const artist = primaryArtist(seq[i])
    const album = normalizeText(seq[i].album || '')
    if (recentArtists[recentArtists.length - 1] === artist) {
      penalty += 45
    } else if (recentArtists[recentArtists.length - 2] === artist) {
      penalty += 14
    }
    if (album && recentAlbums[recentAlbums.length - 1] === album) {
      penalty += 6
    }
    recentArtists.push(artist)
    if (recentArtists.length > 2) recentArtists.shift()
    recentAlbums.push(album)
    if (recentAlbums.length > 1) recentAlbums.shift()
  }
  return penalty
}

/**
 * 生成一条智能随机播放队列（不修改入参）。
 * - 一轮内每首歌恰好出现一次（完整排列，无重复、无遗漏）；
 * - 多歌手时均匀分散同歌手歌曲；
 * - 结合最近播放记录挑选“最新鲜”的候选排列（Fewer Repeats）。
 */
export function smartShuffle<T extends ShuffleTrack>(
  items: T[],
  options: SmartShuffleOptions = {}
): T[] {
  const n = items.length
  if (n <= 1) return items.slice()
  const recent = options.recent || []
  const seed = options.seed !== undefined ? options.seed >>> 0 : randomSeed()
  const candidateCount = Math.max(
    1,
    options.candidates !== undefined ? Math.floor(options.candidates) : n > 250 ? 10 : 16
  )

  let best: T[] | null = null
  let bestPenalty = Infinity
  for (let c = 0; c < candidateCount; c++) {
    const rng = mulberry32((seed + Math.imul(c + 1, 0x9e3779b1)) >>> 0)
    const candidate = repairAdjacentArtists(balancedArtistSequence(items, rng))
    const penalty = scoreShuffleSequence(candidate, recent)
    if (!best || penalty < bestPenalty) {
      best = candidate
      bestPenalty = penalty
    }
  }
  return best || fisherYates(items, mulberry32(seed))
}

/**
 * 把当前正在播放的歌曲固定在首位、其余歌曲智能随机排列。
 * 用于播放中途开启随机播放，避免打断当前歌曲。
 */
export function smartShuffleRemaining<T extends ShuffleTrack>(
  current: T | null | undefined,
  items: T[],
  options: SmartShuffleOptions = {}
): T[] {
  if (!current || !items.length) return smartShuffle(items, options)
  const currentKey = shuffleTrackKey(current)
  const rest = items.filter((item) => shuffleTrackKey(item) !== currentKey)
  if (!rest.length) return [current]
  const shuffled = smartShuffle(rest, options)
  const firstSame = shuffled.length > 1 && songSignature(shuffled[0]) === songSignature(current)
  if (firstSame) {
    // 当前歌曲刚听完，避免紧接着又放同名歌曲（例如跨音源重复条目）
    const swapAt = shuffled.findIndex((t) => songSignature(t) !== songSignature(current))
    if (swapAt > 0) {
      const tmp = shuffled[0]
      shuffled[0] = shuffled[swapAt]
      shuffled[swapAt] = tmp
    }
  }
  return [current, ...shuffled]
}
