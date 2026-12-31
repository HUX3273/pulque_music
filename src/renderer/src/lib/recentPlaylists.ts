import { useEffect, useState } from 'react'

export type RecentPlaylistKind = 'user' | 'online' | 'chart'

export interface RecentPlaylistEntry {
  kind: RecentPlaylistKind
  id: string
  title: string
  cover?: string | null
  subtitle?: string
  playedAt: number
}

const STORAGE_KEY = 'pulque:recent-playlists:v1'
const CHANGE_EVENT = 'pulque:recent-playlists-changed'
const MAX_ENTRIES = 12

function parseEntries(raw: string | null): RecentPlaylistEntry[] {
  if (!raw) return []
  try {
    const data = JSON.parse(raw)
    if (!Array.isArray(data)) return []
    return data
      .filter((it): it is RecentPlaylistEntry =>
        !!it &&
        (it.kind === 'user' || it.kind === 'online' || it.kind === 'chart') &&
        typeof it.id === 'string' &&
        typeof it.title === 'string' &&
        Number.isFinite(it.playedAt)
      )
      .slice(0, MAX_ENTRIES)
  } catch {
    return []
  }
}

export function getRecentPlaylists(): RecentPlaylistEntry[] {
  if (typeof window === 'undefined') return []
  return parseEntries(window.localStorage.getItem(STORAGE_KEY))
}

function writeEntries(entries: RecentPlaylistEntry[]) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries))
  } catch {
    // 存储空间不足或被禁用时静默失败，不影响播放
  }
  window.dispatchEvent(new Event(CHANGE_EVENT))
}

export function recordRecentPlaylist(input: Omit<RecentPlaylistEntry, 'playedAt'>): void {
  if (typeof window === 'undefined') return
  const title = (input.title || '').trim()
  if (!input.id || !title) return
  const next: RecentPlaylistEntry = {
    kind: input.kind,
    id: String(input.id),
    title,
    cover: input.cover || null,
    subtitle: input.subtitle || '',
    playedAt: Date.now()
  }
  const rest = getRecentPlaylists().filter((it) => !(it.kind === next.kind && it.id === next.id))
  writeEntries([next, ...rest].slice(0, MAX_ENTRIES))
}

export function removeRecentPlaylist(kind: RecentPlaylistKind, id: string): void {
  if (typeof window === 'undefined') return
  const next = getRecentPlaylists().filter((it) => !(it.kind === kind && it.id === id))
  writeEntries(next)
}

export function useRecentPlaylists(): RecentPlaylistEntry[] {
  const [entries, setEntries] = useState<RecentPlaylistEntry[]>(() => getRecentPlaylists())
  useEffect(() => {
    const refresh = () => setEntries(getRecentPlaylists())
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) refresh()
    }
    window.addEventListener(CHANGE_EVENT, refresh)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(CHANGE_EVENT, refresh)
      window.removeEventListener('storage', onStorage)
    }
  }, [])
  return entries
}
