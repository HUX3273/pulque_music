import { create } from 'zustand'
import type { Track } from '@shared/types'
import { parseLyrics, type ParsedLyrics } from '@/lib/lrc'
import { safeError } from '@/lib/utils'
import { matchOnlineTrack } from '@/lib/localSync'

export function lyricKey(track: Pick<Track, 'source' | 'id'>): string {
  return `${track.source}:${track.id}`
}

interface LyricsState {
  cache: Record<string, ParsedLyrics>
  loading: Record<string, boolean>
  errors: Record<string, string>
  fetch: (track: Track) => Promise<void>
  reload: (track: Track) => Promise<void>
  get: (track: Track | null | undefined) => ParsedLyrics | null
  isLoading: (track: Track | null | undefined) => boolean
  getError: (track: Track | null | undefined) => string
}

export const useLyricsStore = create<LyricsState>((set, get) => ({
  cache: {},
  loading: {},
  errors: {},
  fetch: async (track) => {
    const key = lyricKey(track)
    const state = get()
    if (state.cache[key] || state.loading[key]) return
    set({ loading: { ...state.loading, [key]: true }, errors: { ...state.errors, [key]: '' } })
    try {
      let parsed: ParsedLyrics
      if (track.source === 'local') {
        const raw = await window.pulque.local.getLyric(track.filePath || '')
        parsed = parseLyrics(raw)
        if (!parsed.lines.length) {
          const onlineTrack = track.online
            ? { ...track, source: track.online.source, id: track.online.id, lyric_id: track.online.lyric_id, url_id: track.online.url_id, pic: track.online.pic || track.pic }
            : await matchOnlineTrack(track)
          if (onlineTrack) {
            const res = await window.pulque.api.lyric(onlineTrack)
            parsed = parseLyrics(res?.lyric || '', res?.tlyric || '')
          }
        }
      } else {
        const res = await window.pulque.api.lyric(track)
        parsed = parseLyrics(res?.lyric || '', res?.tlyric || '')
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
    set((s) => {
      const cache = { ...s.cache }
      delete cache[key]
      return { cache, errors: { ...s.errors, [key]: '' } }
    })
    await get().fetch(track)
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
