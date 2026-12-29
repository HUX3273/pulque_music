import { create } from 'zustand'
import type { LyricOverride, Track } from '@shared/types'
import { parseLyrics, type ParsedLyrics } from '@/lib/lrc'
import { safeError } from '@/lib/utils'
import { clearOnlineMatchCache, favoriteKey, matchOnlineTrackDetailed } from '@/lib/localSync'
import { useLibraryStore } from './library'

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

export function lyricKey(track: Pick<Track, 'source' | 'id'>): string {
  return `${track.source}:${track.id}`
}

interface LyricsState {
  cache: Record<string, ParsedLyrics>
  loading: Record<string, boolean>
  errors: Record<string, string>
  fetch: (track: Track, force?: boolean) => Promise<void>
  reload: (track: Track) => Promise<void>
  applyOverride: (track: Track, override: LyricOverride) => void
  refreshOverride: (track: Track | null | undefined) => void
  get: (track: Track | null | undefined) => ParsedLyrics | null
  isLoading: (track: Track | null | undefined) => boolean
  getError: (track: Track | null | undefined) => string
}

export const useLyricsStore = create<LyricsState>((set, get) => ({
  cache: {},
  loading: {},
  errors: {},
  fetch: async (track, force = false) => {
    const key = lyricKey(track)
    const state = get()
    const override = useLibraryStore.getState().lyricOverrides?.[favoriteKey(track)]
    if (override && override.lyric) {
      const parsedOverride = parseLyrics(override.lyric, override.tlyric || '')
      if (!state.cache[key] || force) {
        set({
          cache: { ...state.cache, [key]: parsedOverride },
          loading: { ...state.loading, [key]: false },
          errors: { ...state.errors, [key]: '' }
        })
      }
      return
    }
    if (!force && (state.cache[key] || state.loading[key])) return
    set({ loading: { ...state.loading, [key]: true }, errors: { ...state.errors, [key]: '' } })
    try {
      const api = window.pulque.api as any
      const fetchOnlineLyric = async (onlineTrack: Track) => {
        if (force && typeof api.lyricReload === 'function') {
          return await withTimeout(api.lyricReload(onlineTrack), 10000, { lyric: '', tlyric: '' })
        }
        const fastSupported = onlineTrack.source === 'netease' || onlineTrack.source === 'musicfree'
        if (fastSupported && typeof api.lyricFast === 'function') {
          const fast = await withTimeout(api.lyricFast(onlineTrack), 3500, { lyric: '', tlyric: '' })
          if (fast?.lyric) return fast
        }
        return await withTimeout(api.lyric(onlineTrack), 9000, { lyric: '', tlyric: '' })
      }
      const work = (async (): Promise<ParsedLyrics> => {
        if (track.source === 'local') {
          const raw = await window.pulque.local.getLyric(track.filePath || '')
          let parsed = parseLyrics(raw)
          if (parsed.lines.length) return parsed
          const onlineTrack = track.online
            ? { ...track, source: track.online.source, id: track.online.id, lyric_id: track.online.lyric_id, url_id: track.online.url_id, pic: track.online.pic || track.pic }
            : (await matchOnlineTrackDetailed(track))?.match || null
          if (!onlineTrack) return parsed
          const res = await fetchOnlineLyric(onlineTrack)
          return parseLyrics(res?.lyric || '', res?.tlyric || '')
        }
        const res = await fetchOnlineLyric(track)
        return parseLyrics(res?.lyric || '', res?.tlyric || '')
      })()
      const parsed = await withTimeout(work, force ? 14000 : 10000, null as ParsedLyrics | null)
      if (!parsed) {
        set((s) => ({
          cache: { ...s.cache, [key]: parseLyrics('') },
          loading: { ...s.loading, [key]: false },
          errors: { ...s.errors, [key]: '歌词加载超时，点击重新加载' }
        }))
        return
      }
      set((s) => ({
        cache: { ...s.cache, [key]: parsed },
        loading: { ...s.loading, [key]: false }
      }))
    } catch (err) {
      set((s) => ({
        cache: { ...s.cache, [key]: parseLyrics('') },
        loading: { ...s.loading, [key]: false },
        errors: { ...s.errors, [key]: safeError(err) }
      }))
    }
  },
  reload: async (track) => {
    const key = lyricKey(track)
    const override = useLibraryStore.getState().lyricOverrides?.[favoriteKey(track)]
    if (override && override.lyric) {
      get().applyOverride(track, override)
      return
    }
    if (track.source === 'local') clearOnlineMatchCache(track)
    set((s) => {
      const cache = { ...s.cache }
      delete cache[key]
      return { cache, loading: { ...s.loading, [key]: false }, errors: { ...s.errors, [key]: '' } }
    })
    await get().fetch(track, true)
  },
  applyOverride: (track, override) => {
    const key = lyricKey(track)
    const parsed = parseLyrics(override.lyric, override.tlyric || '')
    set((s) => ({
      cache: { ...s.cache, [key]: parsed },
      loading: { ...s.loading, [key]: false },
      errors: { ...s.errors, [key]: '' }
    }))
  },
  refreshOverride: (track) => {
    if (!track) return
    const override = useLibraryStore.getState().lyricOverrides?.[favoriteKey(track)]
    if (override && override.lyric) get().applyOverride(track, override)
  },
  get: (track) => {
    if (!track) return null
    return get().cache[lyricKey(track)] || null
  },
  isLoading: (track) => {
    if (!track) return false
    return Boolean(get().loading[lyricKey(track)])
  },
  getError: (track) => {
    if (!track) return ''
    return get().errors[lyricKey(track)] || ''
  }
}))
