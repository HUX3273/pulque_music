import type { Track } from './types'
import type { SearchPersonalization } from './searchRank'
import { canonicalArtistKey, canonicalTitleKey, normalizeSearchText } from './searchRank'

type PersonalizationProvider = () => SearchPersonalization | undefined

let activeProvider: PersonalizationProvider | null = null

/** 由渲染层注册本地偏好提供器（收藏 / 最近播放 / 自建歌单 / 搜索点击） */
export function registerSearchPersonalizationProvider(provider: PersonalizationProvider): void {
  activeProvider = provider
}

export function getSearchPersonalization(): SearchPersonalization | undefined {
  if (!activeProvider) return undefined
  try {
    return activeProvider()
  } catch {
    return undefined
  }
}

const CLICK_KEY = 'pulque:search-clicks:v1'
const MAX_CLICKS = 60

export interface SearchClickEntry {
  source: string
  id: string
  titleKey: string
  artistKey: string
  ts: number
  count: number
}

export function readSearchClicks(): SearchClickEntry[] {
  const storage = getLocalStorage()
  if (!storage) return []
  try {
    const raw = storage.getItem(CLICK_KEY)
    if (!raw) return []
    const data = JSON.parse(raw)
    if (!Array.isArray(data)) return []
    return data
      .filter((it): it is SearchClickEntry =>
        !!it &&
        typeof it.source === 'string' &&
        typeof it.id === 'string' &&
        typeof it.titleKey === 'string' &&
        typeof it.artistKey === 'string' &&
        typeof it.ts === 'number'
      )
      .map((it) => ({ ...it, count: Math.max(1, Number(it.count) || 1) }))
      .slice(0, MAX_CLICKS)
  } catch {
    return []
  }
}

function getLocalStorage(): any {
  try {
    const g = globalThis as any
    if (!g || typeof g.localStorage === 'undefined') return null
    return g.localStorage
  } catch {
    return null
  }
}

/** 记录一次搜索结果点击，用于下一次搜索的个性化精排 */
export function recordSearchClick(track: Track): void {
  if (!track?.id) return
  const titleKey = canonicalTitleKey(track.name)
  const artistKey = canonicalArtistKey(track.artist)
  if (!titleKey) return
  const now = Date.now()
  const list = readSearchClicks()
  const existing = list.find((it) => it.source === track.source && it.id === String(track.id))
  if (existing) {
    existing.ts = now
    existing.count = Math.min(20, existing.count + 1)
    existing.titleKey = titleKey
    existing.artistKey = artistKey
  } else {
    list.unshift({
      source: track.source,
      id: String(track.id),
      titleKey,
      artistKey,
      ts: now,
      count: 1
    })
  }
  try {
    getLocalStorage()?.setItem(CLICK_KEY, JSON.stringify(list.slice(0, MAX_CLICKS)))
  } catch {
    // 忽略存储失败
  }
}

/** 供归一化使用的稳定曲目键 */
export function trackTitleArtistKey(track: Track): string {
  return `${canonicalTitleKey(track.name)}|${canonicalArtistKey(track.artist)}`
}

export function normalizedTextKey(input: unknown): string {
  return normalizeSearchText(input)
}
