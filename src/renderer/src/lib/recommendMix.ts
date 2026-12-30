import type { Track } from '@shared/types'

const MIX_BAD_TITLE = /试听|片段|铃声|伴奏|纯音乐|dj版|加速版|降调版|cover|翻唱/i

export function seededShuffle<T>(input: T[], seed: string): T[] {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  const rand = () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507)
    h = Math.imul(h ^ (h >>> 13), 3266489909)
    return ((h >>> 0) % 100000) / 100000
  }
  const arr = [...input]
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr
}

export function trackIdentity(t: Track): string {
  return `${t.source}:${t.id}`
}

export function isMixableTrack(t: Track | null | undefined): t is Track {
  if (!t || !t.name) return false
  if (t.duration && t.duration > 0 && t.duration < 45_000) return false
  return !MIX_BAD_TITLE.test(t.name)
}

export function dedupeTrackLists(lists: Array<Track[] | undefined | null>): Track[] {
  const seen = new Set<string>()
  const out: Track[] = []
  for (const list of lists) {
    if (!list) continue
    for (const t of list) {
      if (!t) continue
      const key = trackIdentity(t)
      if (seen.has(key)) continue
      seen.add(key)
      out.push(t)
    }
  }
  return out
}

export function normalizedArtistKey(name: string): string {
  return (name || '').toLowerCase().replace(/[\s\-_·.,，。!！?？'"“”‘’()（）[\]【】《》<>/\\|:：;；~～]/g, '')
}

/**
 * 构建「发现型」混合队列：优先未收藏/未播放过的新歌，收藏与最近播放只占固定小比例，
 * 避免用户收藏很多时首页推荐和电台几乎全是已收藏歌曲。
 */
export function buildDiscoveryMix(
  discovery: Track[],
  favorites: Track[],
  history: Track[],
  limit: number,
  seed: string
): Track[] {
  const favKeys = new Set(favorites.map(trackIdentity))
  const histKeys = new Set(history.map(trackIdentity))
  const fresh = dedupeTrackLists([discovery]).filter(
    (t) => isMixableTrack(t) && !favKeys.has(trackIdentity(t)) && !histKeys.has(trackIdentity(t))
  )
  const favs = dedupeTrackLists([favorites]).filter(isMixableTrack)
  const hist = dedupeTrackLists([history]).filter((t) => isMixableTrack(t) && !favKeys.has(trackIdentity(t)))
  const maxFav = Math.max(2, Math.round(limit * 0.24))
  const maxHist = Math.max(1, Math.round(limit * 0.16))
  const freshQuota = Math.max(0, limit - maxFav - maxHist)
  const picked = dedupeTrackLists([
    seededShuffle(fresh, `${seed}:fresh`).slice(0, freshQuota),
    seededShuffle(favs, `${seed}:fav`).slice(0, maxFav),
    seededShuffle(hist, `${seed}:hist`).slice(0, maxHist)
  ])
  if (picked.length < limit) {
    const has = new Set(picked.map(trackIdentity))
    const fill = seededShuffle(dedupeTrackLists([fresh, favs, hist]), `${seed}:fill`).filter(
      (t) => !has.has(trackIdentity(t))
    )
    picked.push(...fill.slice(0, limit - picked.length))
  }
  return seededShuffle(picked, `${seed}:order`).slice(0, limit)
}

/**
 * 首页「你的红心歌曲与同频好歌」9 宫格：按 2:1 混排新歌与收藏，最多保留 3 首已收藏歌曲，
 * 优先选择与用户收藏/历史歌手相近的未收藏歌曲。
 */
export function buildRedTracks(
  favorites: Track[],
  history: Track[],
  discovery: Track[],
  seed: string,
  limit = 9
): Track[] {
  const favs = dedupeTrackLists([favorites]).filter(isMixableTrack)
  const favKeys = new Set(favs.map(trackIdentity))
  const histKeys = new Set(history.map(trackIdentity))
  const fresh = dedupeTrackLists([discovery]).filter(
    (t) => isMixableTrack(t) && !favKeys.has(trackIdentity(t)) && !histKeys.has(trackIdentity(t))
  )
  const affinity = new Set<string>()
  for (const t of [...favs.slice(0, 80), ...history.slice(0, 40)]) {
    for (const a of t.artist || []) {
      const key = normalizedArtistKey(a)
      if (key) affinity.add(key)
    }
  }
  const shuffledNew = seededShuffle(fresh, `${seed}:new`)
  const withAffinity = shuffledNew
    .map((t, idx) => {
      const overlap = (t.artist || []).reduce((n, a) => n + (affinity.has(normalizedArtistKey(a)) ? 1 : 0), 0)
      return { t, overlap, idx }
    })
    .sort((a, b) => b.overlap - a.overlap || a.idx - b.idx)
    .map((x) => x.t)
  const historyNonFav = dedupeTrackLists([history]).filter(
    (t) => isMixableTrack(t) && !favKeys.has(trackIdentity(t))
  )
  const newQueue = dedupeTrackLists([withAffinity, historyNonFav])
  const favQueue = seededShuffle(favs, `${seed}:fav`).slice(0, 3)
  const extraFavQueue = seededShuffle(favs, `${seed}:fav-extra`)
  const result: Track[] = []
  const used = new Set<string>()
  const take = (arr: Track[], cursor: { i: number }) => {
    while (cursor.i < arr.length) {
      const t = arr[cursor.i++]
      const key = trackIdentity(t)
      if (used.has(key)) continue
      used.add(key)
      return t
    }
    return null
  }
  const newCur = { i: 0 }
  const favCur = { i: 0 }
  const extraFavCur = { i: 0 }
  for (let slot = 0; slot < limit; slot++) {
    const wantFav = slot % 3 === 1
    let picked: Track | null = null
    if (wantFav) picked = take(favQueue, favCur) || take(newQueue, newCur)
    else picked = take(newQueue, newCur) || take(favQueue, favCur)
    if (!picked) picked = take(extraFavQueue, extraFavCur)
    if (!picked) break
    result.push(picked)
  }
  return result
}

/**
 * 每日 30 首：优先全部使用未收藏新歌，新歌不足 30 首时才用其他候选补足。
 */
export function buildDailyMix(favorites: Track[], all: Track[], seed: string, limit = 30): Track[] {
  const favKeys = new Set(favorites.map(trackIdentity))
  const valid = dedupeTrackLists([all]).filter(isMixableTrack)
  const fresh = valid.filter((t) => !favKeys.has(trackIdentity(t)))
  const freshShuffled = seededShuffle(fresh, `${seed}:fresh`)
  if (freshShuffled.length >= limit) {
    return seededShuffle(freshShuffled.slice(0, limit), `${seed}:order`)
  }
  const freshKeys = new Set(freshShuffled.map(trackIdentity))
  const rest = seededShuffle(
    valid.filter((t) => !freshKeys.has(trackIdentity(t))),
    `${seed}:rest`
  ).slice(0, limit - freshShuffled.length)
  return seededShuffle(dedupeTrackLists([freshShuffled, rest]), `${seed}:order`).slice(0, limit)
}