import type { ArtistDetail } from '@shared/types'
import { LruCache } from './lruCache'

interface ArtistCacheEntry {
  data: ArtistDetail
  at: number
}

/**
 * 歌手页内存缓存：仅保留最近访问的 12 位歌手（含完整热门歌曲 50 首 + 专辑列表），
 * 既避免每次进入/来回切换都重新联网加载，也不会像持久化全量缓存那样越积越大。
 * 超时采用 stale-while-revalidate：先立即展示缓存，再在后台静默刷新。
 */
const artistLru = new LruCache<string, ArtistCacheEntry>(12)
const inflight = new Map<string, Promise<ArtistDetail>>()

export const ARTIST_MEMORY_FRESH_MS = 5 * 60_000

export function peekArtistMemory(id: string): ArtistDetail | undefined {
  return artistLru.get(id)?.data
}

export function peekArtistMemoryAge(id: string): number {
  const entry = artistLru.peek(id)
  return entry ? Date.now() - entry.at : Number.POSITIVE_INFINITY
}

export async function fetchArtistCached(id: string, options?: { force?: boolean }): Promise<ArtistDetail> {
  const cached = artistLru.get(id)
  if (cached && !options?.force && Date.now() - cached.at < ARTIST_MEMORY_FRESH_MS) {
    return cached.data
  }
  const existing = inflight.get(id)
  if (existing) return existing
  const task = window.pulque.api
    .artist(id)
    .then((data) => {
      artistLru.set(id, { data, at: Date.now() })
      return data
    })
    .finally(() => {
      inflight.delete(id)
    })
  inflight.set(id, task)
  return task
}

export function putArtistMemory(id: string, data: ArtistDetail): void {
  artistLru.set(id, { data, at: Date.now() })
}

export function clearArtistMemory(): void {
  artistLru.clear()
  inflight.clear()
}
