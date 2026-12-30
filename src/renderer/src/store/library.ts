import { create } from 'zustand'
import type { HistoryEntry, LibraryData, LyricOverride, OnlinePlaylist, SyncMeta, Track, UserPlaylist } from '@shared/types'
import { uid } from '@/lib/utils'
import { dedupeSameTracks, favoriteKey, favoriteTrackSnapshot, findFavoriteMatch, isSameTrack, localSyncId, normalizeLocalTrackMeta, resolveHistoryLocal, resolveLocalFavorites, resolvePlaylistsLocal } from '@/lib/localSync'

interface LibraryState extends LibraryData {
  hydrated: boolean
  hydrate: (data: Partial<LibraryData> | null) => void
  toggleFavorite: (track: Track) => boolean
  addFavorites: (tracks: Track[]) => number
  removeFavorites: (tracks: Track[]) => number
  setLyricOverride: (track: Track, override: LyricOverride | null) => void
  isFavorite: (trackId: string) => boolean
  createPlaylist: (name: string, description?: string) => UserPlaylist
  renamePlaylist: (id: string, name: string, description?: string, cover?: string | null) => void
  deletePlaylist: (id: string) => void
  reorderPlaylists: (ids: string[]) => void
  addToPlaylist: (playlistId: string, tracks: Track[]) => number
  removeFromPlaylist: (playlistId: string, trackId: string) => void
  replaceLocalTrack: (oldTrack: Track, newTrack: Track) => void
  replaceTrack: (oldTrack: Track, newTrack: Track) => boolean
  enrichLocalTrack: (oldTrack: Track, patch: Partial<Track>) => void
  importPlaylist: (online: OnlinePlaylist) => string
  addHistory: (track: Track) => void
  removeHistory: (id: string) => void
  clearHistory: () => void
  addSearchHistory: (keyword: string) => void
  removeSearchHistory: (keyword: string) => void
  clearSearchHistory: () => void
  setLocalTracks: (tracks: Track[], lastScanAt: number) => void
  addLocalFolder: (folder: string) => void
  removeLocalFolder: (folder: string) => void
  addLocalFiles: (files: string[]) => void
  removeLocalTrack: (trackId: string, removeFromCollections?: boolean) => void
  replaceAll: (data: Partial<LibraryData>) => void
  touchSettings: () => void
  applySyncData: (data: {
    favorites: Track[]
    playlists: UserPlaylist[]
    history: HistoryEntry[]
    searchHistory: string[]
    syncMeta: SyncMeta
    lyricOverrides?: Record<string, LyricOverride>
  }) => void
}

const EMPTY: LibraryData = {
  favorites: [],
  playlists: [],
  history: [],
  searchHistory: [],
  localTracks: [],
  localFolders: [],
  localFiles: [],
  syncMeta: {},
  lyricOverrides: {}
}

function snapshot(state: LibraryState): LibraryData {
  return {
    favorites: state.favorites,
    playlists: state.playlists,
    history: state.history,
    searchHistory: state.searchHistory,
    localTracks: state.localTracks,
    localFolders: state.localFolders,
    localFiles: state.localFiles,
    lastScanAt: state.lastScanAt,
    syncMeta: state.syncMeta || {},
    lyricOverrides: state.lyricOverrides || {}
  }
}

let persistTimer: ReturnType<typeof setTimeout> | null = null

function schedulePersist(): void {
  if (persistTimer) return
  persistTimer = setTimeout(() => {
    persistTimer = null
    window.pulque.store.set('library', snapshot(useLibraryStore.getState())).catch(() => undefined)
  }, 220)
}

function persistNow(): void {
  if (persistTimer) {
    clearTimeout(persistTimer)
    persistTimer = null
  }
  window.pulque.store.set('library', snapshot(useLibraryStore.getState())).catch(() => undefined)
}

export const useLibraryStore = create<LibraryState>((set, get) => ({
  ...EMPTY,
  hydrated: false,
  hydrate: (data) => {
    const d = data || {}
    const localTracks = (Array.isArray(d.localTracks) ? d.localTracks : []).map(normalizeLocalTrackMeta)
    const rawFavorites = Array.isArray(d.favorites) ? d.favorites : []
    const rawPlaylists = Array.isArray(d.playlists) ? d.playlists : []
    const rawHistory = Array.isArray(d.history) ? d.history : []
    set({
      favorites: dedupeSameTracks(resolveLocalFavorites(rawFavorites, localTracks)),
      playlists: resolvePlaylistsLocal(rawPlaylists, localTracks),
      history: resolveHistoryLocal(rawHistory, localTracks),
      searchHistory: Array.isArray(d.searchHistory) ? d.searchHistory : [],
      localTracks,
      localFolders: Array.isArray(d.localFolders) ? d.localFolders : [],
      localFiles: Array.isArray(d.localFiles) ? d.localFiles : [],
      lastScanAt: d.lastScanAt,
      syncMeta: d.syncMeta && typeof d.syncMeta === 'object' ? d.syncMeta : {},
      lyricOverrides: d.lyricOverrides && typeof d.lyricOverrides === 'object' ? d.lyricOverrides : {},
      hydrated: true
    })
  },
  toggleFavorite: (track) => {
    const current = get().favorites
    const matchedList = current.filter((t) => isSameTrack(t, track))
    const exists = matchedList.length > 0
    const favorites = exists ? current.filter((t) => !isSameTrack(t, track)) : [track, ...current]
    const now = Date.now()
    const meta = get().syncMeta || {}
    const favoriteMeta = { ...(meta.favoriteMeta || {}) }
    if (exists) {
      for (const matched of matchedList) {
        const key = favoriteKey(matched)
        favoriteMeta[key] = {
          addedAt: favoriteMeta[key]?.addedAt || 0,
          removedAt: now,
          track: favoriteTrackSnapshot(matched)
        }
      }
    } else {
      const key = favoriteKey(track)
      favoriteMeta[key] = { addedAt: now, track: favoriteTrackSnapshot(track) }
    }
    set({ favorites, syncMeta: { ...meta, favoriteMeta } })
    persistNow()
    return !exists
  },
  addFavorites: (tracks) => {
    if (!tracks.length) return 0
    const current = get().favorites
    const accepted: Track[] = []
    const checkList = [...current]
    for (const track of tracks) {
      if (checkList.some((t) => isSameTrack(t, track))) continue
      accepted.push(track)
      checkList.push(track)
    }
    if (!accepted.length) return 0
    const now = Date.now()
    const meta = get().syncMeta || {}
    const favoriteMeta = { ...(meta.favoriteMeta || {}) }
    for (const track of accepted) {
      const key = favoriteKey(track)
      favoriteMeta[key] = { addedAt: now, track: favoriteTrackSnapshot(track) }
    }
    set({ favorites: [...accepted, ...current], syncMeta: { ...meta, favoriteMeta } })
    persistNow()
    return accepted.length
  },
  removeFavorites: (tracks) => {
    if (!tracks.length) return 0
    const current = get().favorites
    const removed = current.filter((fav) => tracks.some((track) => isSameTrack(fav, track)))
    if (!removed.length) return 0
    const now = Date.now()
    const meta = get().syncMeta || {}
    const favoriteMeta = { ...(meta.favoriteMeta || {}) }
    for (const item of removed) {
      const key = favoriteKey(item)
      favoriteMeta[key] = {
        addedAt: favoriteMeta[key]?.addedAt || 0,
        removedAt: now,
        track: favoriteTrackSnapshot(item)
      }
    }
    const favorites = current.filter((fav) => !tracks.some((track) => isSameTrack(fav, track)))
    set({ favorites, syncMeta: { ...meta, favoriteMeta } })
    persistNow()
    return removed.length
  },
  setLyricOverride: (track, override) => {
    const key = favoriteKey(track)
    const current = { ...(get().lyricOverrides || {}) }
    if (override) current[key] = override
    else delete current[key]
    set({ lyricOverrides: current })
    persistNow()
  },
  isFavorite: (trackId) => get().favorites.some((t) => t.id === trackId),
  createPlaylist: (name, description = '') => {
    const now = Date.now()
    const minOrder = Math.min(0, ...get().playlists.map((p) => p.order ?? 0))
    const playlist: UserPlaylist = {
      id: uid('pl'),
      name: name.trim() || '新建歌单',
      description,
      cover: null,
      tracks: [],
      createdAt: now,
      updatedAt: now,
      order: minOrder - 1,
      orderUpdatedAt: now
    }
    set({ playlists: [playlist, ...get().playlists] })
    schedulePersist()
    return playlist
  },
  renamePlaylist: (id, name, description, cover) => {
    const meta = get().syncMeta || {}
    const deletedPlaylists = { ...(meta.deletedPlaylists || {}) }
    delete deletedPlaylists[id]
    set({
      playlists: get().playlists.map((p) =>
        p.id === id
          ? {
              ...p,
              name: name.trim() || p.name,
              description: description !== undefined ? description : p.description,
              cover: cover !== undefined ? cover : p.cover,
              updatedAt: Date.now()
            }
          : p
      ),
      syncMeta: { ...meta, deletedPlaylists }
    })
    schedulePersist()
  },
  deletePlaylist: (id) => {
    const meta = get().syncMeta || {}
    const deletedPlaylists = { ...(meta.deletedPlaylists || {}), [id]: Date.now() }
    set({
      playlists: get().playlists.filter((p) => p.id !== id),
      syncMeta: { ...meta, deletedPlaylists }
    })
    schedulePersist()
  },
  reorderPlaylists: (ids) => {
    const state = get()
    const byId = new Map(state.playlists.map((p) => [p.id, p]))
    const now = Date.now()
    const ordered: UserPlaylist[] = []
    ids.forEach((id, index) => {
      const p = byId.get(id)
      if (!p) return
      ordered.push({ ...p, order: index, orderUpdatedAt: now })
      byId.delete(id)
    })
    let next = ordered.length
    for (const p of state.playlists) {
      if (byId.has(p.id)) ordered.push({ ...p, order: next++, orderUpdatedAt: now })
    }
    set({ playlists: ordered })
    schedulePersist()
  },
  addToPlaylist: (playlistId, tracks) => {
    let added = 0
    set({
      playlists: get().playlists.map((p) => {
        if (p.id !== playlistId) return p
        const existing = [...p.tracks]
        const fresh: Track[] = []
        for (const t of tracks) {
          if (existing.some((item) => isSameTrack(item, t))) continue
          if (fresh.some((item) => isSameTrack(item, t))) continue
          fresh.push(t)
        }
        added = fresh.length
        if (!fresh.length) return p
        return {
          ...p,
          tracks: [...p.tracks, ...fresh],
          cover: p.cover || fresh.find((t) => t.pic)?.pic || null,
          updatedAt: Date.now()
        }
      })
    })
    schedulePersist()
    return added
  },
  removeFromPlaylist: (playlistId, trackId) => {
    set({
      playlists: get().playlists.map((p) =>
        p.id === playlistId
          ? { ...p, tracks: p.tracks.filter((t) => t.id !== trackId), updatedAt: Date.now() }
          : p
      )
    })
    schedulePersist()
  },
  importPlaylist: (online) => {
    const now = Date.now()
    const minOrder = Math.min(0, ...get().playlists.map((p) => p.order ?? 0))
    const playlist: UserPlaylist = {
      id: uid('pl'),
      name: online.name || '导入歌单',
      description: online.description || `导入自网易云歌单 ${online.id}`,
      cover: online.cover || online.tracks?.find((t) => t.pic)?.pic || null,
      tracks: [...(online.tracks || [])],
      createdAt: now,
      updatedAt: now,
      order: minOrder - 1,
      orderUpdatedAt: now
    }
    set({ playlists: [playlist, ...get().playlists] })
    schedulePersist()
    return playlist.id
  },
  addHistory: (track) => {
    const now = Date.now()
    const list = get().history
    const existing = list.find((h) => h.track.id === track.id && h.track.source === track.source)
    let next: HistoryEntry[]
    if (existing) {
      next = [
        { ...existing, track, playedAt: now, playCount: existing.playCount + 1 },
        ...list.filter((h) => h !== existing)
      ]
    } else {
      next = [{ id: uid('hist'), track, playedAt: now, playCount: 1 }, ...list]
    }
    set({ history: next.slice(0, 300) })
    schedulePersist()
  },
  removeHistory: (id) => {
    set({ history: get().history.filter((h) => h.id !== id) })
    schedulePersist()
  },
  clearHistory: () => {
    const meta = get().syncMeta || {}
    set({ history: [], syncMeta: { ...meta, historyClearedAt: Date.now() } })
    schedulePersist()
  },
  addSearchHistory: (keyword) => {
    const q = keyword.trim()
    if (!q) return
    const next = [q, ...get().searchHistory.filter((k) => k !== q)].slice(0, 12)
    set({ searchHistory: next })
    schedulePersist()
  },
  removeSearchHistory: (keyword) => {
    set({ searchHistory: get().searchHistory.filter((k) => k !== keyword) })
    schedulePersist()
  },
  clearSearchHistory: () => {
    set({ searchHistory: [] })
    schedulePersist()
  },
  setLocalTracks: (tracks, lastScanAt) => {
    const prev = get().localTracks
    const prevByFile = new Map<string, Track>()
    const prevByMeta = new Map<string, Track>()
    for (const t of prev) {
      if (t.source !== 'local') continue
      if (t.filePath) prevByFile.set(t.filePath, t)
      prevByMeta.set(localSyncId(t), t)
    }
    const merged = tracks.map((raw) => {
      const t = normalizeLocalTrackMeta(raw)
      const old = (t.filePath && prevByFile.get(t.filePath)) || prevByMeta.get(localSyncId(t))
      if (!old) return t
      return {
        ...t,
        pic: t.pic || old.pic || old.online?.pic || null,
        online: t.online || old.online
      }
    })
    set({
      localTracks: merged,
      favorites: dedupeSameTracks(resolveLocalFavorites(get().favorites, merged)),
      playlists: resolvePlaylistsLocal(get().playlists, merged),
      history: resolveHistoryLocal(get().history, merged),
      lastScanAt
    })
    schedulePersist()
  },
  addLocalFolder: (folder) => {
    if (!folder) return
    const folders = get().localFolders.includes(folder)
      ? get().localFolders
      : [...get().localFolders, folder]
    set({ localFolders: folders })
    schedulePersist()
  },
  removeLocalFolder: (folder) => {
    set({ localFolders: get().localFolders.filter((f) => f !== folder) })
    schedulePersist()
  },
  addLocalFiles: (files) => {
    const merged = [...new Set([...get().localFiles, ...files.filter(Boolean)])]
    set({ localFiles: merged })
    schedulePersist()
  },
  removeLocalTrack: (trackId, removeFromCollections = false) => {
    const state = get()
    const track = state.localTracks.find((t) => t.id === trackId)
    const targetSyncId = track ? localSyncId(track) : null
    const matches = (t: Track) =>
      t.id === trackId ||
      Boolean(track?.filePath && t.filePath === track.filePath) ||
      Boolean(t.source === 'local' && targetSyncId && localSyncId(t) === targetSyncId)
    if (!removeFromCollections) {
      set({
        localTracks: state.localTracks.filter((t) => t.id !== trackId),
        localFiles: track?.filePath ? state.localFiles.filter((f) => f !== track.filePath) : state.localFiles
      })
      schedulePersist()
      return
    }
    const now = Date.now()
    const removedFavorites = state.favorites.filter(matches)
    const favorites = state.favorites.filter((t) => !matches(t))
    const meta = state.syncMeta || {}
    const favoriteMeta = { ...(meta.favoriteMeta || {}) }
    for (const fav of removedFavorites) {
      const key = favoriteKey(fav)
      favoriteMeta[key] = {
        addedAt: favoriteMeta[key]?.addedAt || 0,
        removedAt: now,
        track: favoriteTrackSnapshot(fav)
      }
    }
    const playlists = state.playlists.map((p) => {
      const removed = p.tracks.filter(matches)
      if (!removed.length) return p
      const tracks = p.tracks.filter((t) => !matches(t))
      const cover =
        p.cover && removed.some((t) => t.pic === p.cover) && !tracks.some((t) => t.pic === p.cover)
          ? null
          : p.cover
      return { ...p, tracks, cover, updatedAt: now }
    })
    const history = state.history.filter((h) => !matches(h.track))
    set({
      localTracks: state.localTracks.filter((t) => t.id !== trackId),
      localFiles: track?.filePath ? state.localFiles.filter((f) => f !== track.filePath) : state.localFiles,
      favorites,
      playlists,
      history,
      syncMeta: removedFavorites.length ? { ...meta, favoriteMeta } : meta
    })
    schedulePersist()
  },
  replaceAll: (data) => {
    const localTracks = (Array.isArray(data.localTracks) ? data.localTracks : get().localTracks).map(normalizeLocalTrackMeta)
    const rawFavorites = Array.isArray(data.favorites) ? data.favorites : get().favorites
    const rawPlaylists = Array.isArray(data.playlists) ? data.playlists : get().playlists
    const rawHistory = Array.isArray(data.history) ? data.history : get().history
    set({
      favorites: dedupeSameTracks(resolveLocalFavorites(rawFavorites, localTracks)),
      playlists: resolvePlaylistsLocal(rawPlaylists, localTracks),
      history: resolveHistoryLocal(rawHistory, localTracks),
      searchHistory: Array.isArray(data.searchHistory) ? data.searchHistory : get().searchHistory,
      localTracks,
      localFolders: Array.isArray(data.localFolders) ? data.localFolders : get().localFolders,
      localFiles: Array.isArray(data.localFiles) ? data.localFiles : get().localFiles,
      lastScanAt: data.lastScanAt ?? get().lastScanAt,
      syncMeta: data.syncMeta && typeof data.syncMeta === 'object' ? data.syncMeta : get().syncMeta
    })
    persistNow()
  },
  touchSettings: () => {
    const meta = get().syncMeta || {}
    set({ syncMeta: { ...meta, settingsUpdatedAt: Date.now() } })
    schedulePersist()
  },
  enrichLocalTrack: (oldTrack, patch) => {
    if (oldTrack.source !== 'local') return
    const key = localSyncId(oldTrack)
    const same = (t: Track) => t.source === 'local' && localSyncId(t) === key
    const apply = (t: Track) => (same(t) ? { ...t, ...patch } : t)
    const state = get()
    const now = Date.now()
    const overrides = { ...(state.lyricOverrides || {}) }
    const updatedTrack = { ...oldTrack, ...patch }
    const newKey = favoriteKey(updatedTrack)
    if (overrides[key] && newKey !== key) {
      overrides[newKey] = overrides[key]
      delete overrides[key]
    }
    set({
      localTracks: state.localTracks.map(apply),
      favorites: state.favorites.map(apply),
      playlists: state.playlists.map((p) => {
        let changed = false
        const tracks = p.tracks.map((t) => {
          if (!same(t)) return t
          changed = true
          return { ...t, ...patch }
        })
        return changed ? { ...p, tracks, updatedAt: now } : p
      }),
      history: state.history.map((entry) => ({ ...entry, track: apply(entry.track) })),
      lyricOverrides: overrides
    })
    schedulePersist()
  },
  replaceLocalTrack: (oldTrack, newTrack) => {
    if (oldTrack.source !== 'local' || newTrack.source === 'local') return
    const oldKey = localSyncId(oldTrack)
    const sameLocal = (t: Track) => t.source === 'local' && localSyncId(t) === oldKey
    const state = get()
    const now = Date.now()
    const favorites = state.favorites.map((t) => (sameLocal(t) ? newTrack : t))
    const playlists = state.playlists.map((p) => {
      let changed = false
      const tracks = p.tracks.map((t) => {
        if (!sameLocal(t)) return t
        changed = true
        return newTrack
      })
      return changed ? { ...p, tracks, updatedAt: now } : p
    })
    const history = state.history.map((entry) => (sameLocal(entry.track) ? { ...entry, track: newTrack } : entry))
    const meta = state.syncMeta || {}
    const favoriteMeta = { ...(meta.favoriteMeta || {}) }
    const oldFavKey = favoriteKey(oldTrack)
    const newFavKey = favoriteKey(newTrack)
    if (favoriteMeta[oldFavKey]) {
      favoriteMeta[newFavKey] = favoriteMeta[oldFavKey]
      delete favoriteMeta[oldFavKey]
    }
    const lyricOverrides = { ...(state.lyricOverrides || {}) }
    if (lyricOverrides[oldFavKey]) {
      lyricOverrides[newFavKey] = lyricOverrides[oldFavKey]
      delete lyricOverrides[oldFavKey]
    }
    set({ favorites, playlists, history, syncMeta: { ...meta, favoriteMeta }, lyricOverrides })
    schedulePersist()
  },
  replaceTrack: (oldTrack, newTrack) => {
    if (!oldTrack || !newTrack) return false
    if (oldTrack.source === newTrack.source && oldTrack.id === newTrack.id) return false
    const same = (t: Track) =>
      t.source === oldTrack.source && (t.id === oldTrack.id || Boolean(oldTrack.url_id && t.url_id === oldTrack.url_id))
    const state = get()
    const now = Date.now()
    let changed = false
    const favorites = state.favorites.map((t) => {
      if (!same(t)) return t
      changed = true
      return newTrack
    })
    const playlists = state.playlists.map((p) => {
      let pChanged = false
      const oldPics = new Set<string>()
      const newPics = new Set<string>()
      const tracks = p.tracks.map((t) => {
        if (!same(t)) {
          if (t.pic) newPics.add(t.pic)
          return t
        }
        pChanged = true
        changed = true
        if (t.pic) oldPics.add(t.pic)
        if (newTrack.pic) newPics.add(newTrack.pic)
        return newTrack
      })
      if (!pChanged) return p
      const cover = p.cover && oldPics.has(p.cover) && !newPics.has(p.cover) ? newTrack.pic || null : p.cover
      return { ...p, tracks, cover, updatedAt: now }
    })
    const history = state.history.map((entry) => {
      if (!same(entry.track)) return entry
      changed = true
      return { ...entry, track: newTrack }
    })
    if (!changed) return false
    const meta = state.syncMeta || {}
    const favoriteMeta = { ...(meta.favoriteMeta || {}) }
    const oldFavKey = favoriteKey(oldTrack)
    const newFavKey = favoriteKey(newTrack)
    if (favoriteMeta[oldFavKey]) {
      favoriteMeta[newFavKey] = favoriteMeta[oldFavKey]
      delete favoriteMeta[oldFavKey]
    }
    const lyricOverrides = { ...(state.lyricOverrides || {}) }
    if (lyricOverrides[oldFavKey]) {
      lyricOverrides[newFavKey] = lyricOverrides[oldFavKey]
      delete lyricOverrides[oldFavKey]
    }
    set({ favorites, playlists, history, syncMeta: { ...meta, favoriteMeta }, lyricOverrides })
    schedulePersist()
    return true
  },
  applySyncData: (data) => {
    const localTracks = get().localTracks
    set({
      favorites: dedupeSameTracks(resolveLocalFavorites(data.favorites, localTracks)),
      playlists: resolvePlaylistsLocal(data.playlists, localTracks),
      history: resolveHistoryLocal(data.history, localTracks),
      searchHistory: data.searchHistory,
      syncMeta: data.syncMeta || {},
      lyricOverrides: data.lyricOverrides || get().lyricOverrides || {}
    })
    persistNow()
  }
}))

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => {
    if (useLibraryStore.getState().hydrated) persistNow()
  })
}
