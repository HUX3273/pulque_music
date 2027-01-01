import { create } from 'zustand'
import type { CoverOverride, HistoryEntry, LibraryData, LyricOffsetOverride, LyricOverride, OnlinePlaylist, SourceOverride, SyncMeta, Track, UserPlaylist } from '@shared/types'
import { isLocalCoverUrl, songIdentityKey } from '@shared/cover'
import { findDuplicateTrackIndices } from '@shared/localCleanup'
import { uid } from '@/lib/utils'
import { requestCloudAutoSync } from '@/lib/autoSync'
import { setManualCover } from '@/lib/coverCache'
import { markFavoriteAction } from '@/lib/favoriteGuard'
import { buildFavoriteMetaIndex, createTrackMatchIndex, dedupeSameTracksStrict, favoriteKey, favoriteTrackSnapshot, findFavoriteMatch, findLocalTrackForOnline, isSameTrack, localSyncId, normalizeLocalTrackMeta, reconcileFavoriteMeta, repairSwappedLocalTrackOrientations, resolveHistoryLocal, resolveLocalFavorites, resolvePlaylistsLocal, supersedeFavoriteTombstones } from '@/lib/localSync'

function emitFavoriteAdded(tracks: Track[]): void {
  if (!tracks.length || typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
  try {
    window.dispatchEvent(new CustomEvent('pulque:favorite-added', { detail: { tracks } }))
  } catch {
    // 忽略事件派发失败
  }
}

/** 本地日期键（避免 UTC 跨天偏移导致“今日收听”在凌晨错位） */
export function localDateKey(ts: number = Date.now()): string {
  const d = new Date(ts)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function sanitizeDailyPlays(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue
    const n = Number(value)
    if (!Number.isFinite(n) || n <= 0) continue
    out[key] = Math.min(100000, Math.floor(n))
  }
  return out
}

interface LibraryState extends LibraryData {
  hydrated: boolean
  hydrate: (data: Partial<LibraryData> | null) => void
  toggleFavorite: (track: Track) => boolean
  addFavorites: (tracks: Track[]) => number
  removeFavorites: (tracks: Track[]) => number
  dedupeFavorites: () => number
  setLyricOverride: (track: Track, override: LyricOverride | null) => void
  setCoverOverride: (track: Track, override: { url: string; sourceLabel?: string; manual?: boolean } | null) => void
  setSourceOverride: (oldTrack: Track, newTrack: Track) => void
  setLyricOffset: (track: Track, offsetMs: number) => void
  isFavorite: (trackId: string) => boolean
  createPlaylist: (name: string, description?: string) => UserPlaylist
  renamePlaylist: (id: string, name: string, description?: string, cover?: string | null) => void
  deletePlaylist: (id: string) => void
  reorderPlaylists: (ids: string[]) => void
  addToPlaylist: (playlistId: string, tracks: Track[]) => number
  removeFromPlaylist: (playlistId: string, trackId: string) => void
  removeFromPlaylistMany: (playlistId: string, trackIds: string[]) => void
  dedupePlaylist: (playlistId: string) => number
  replaceLocalTrack: (oldTrack: Track, newTrack: Track) => void
  resolveLocalPlaceholder: (oldTrack: Track, localTrack: Track) => boolean
  replaceTrack: (oldTrack: Track, newTrack: Track) => boolean
  /** 手动换源下载新资源替换旧本地文件后，把旧本地文件的曲目引用迁移到扫描入库的新本地曲目 */
  rebindLocalTrackFile: (oldPath: string, oldTrack: Track | null, newTrack: Track) => void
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
  dedupeLibraryData: () => { removedLocalTracks: number; removedFavorites: number; mergedHistory: number; removedPlaylistTracks: number; removedFolders: number }
  touchSettings: () => void
  applySyncData: (data: {
    favorites: Track[]
    playlists: UserPlaylist[]
    history: HistoryEntry[]
    searchHistory: string[]
    syncMeta: SyncMeta
    lyricOverrides?: Record<string, LyricOverride>
    coverOverrides?: Record<string, CoverOverride>
    sourceOverrides?: Record<string, SourceOverride>
    lyricOffsets?: Record<string, LyricOffsetOverride>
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
  lyricOverrides: {},
  coverOverrides: {},
  sourceOverrides: {},
  lyricOffsets: {},
  dailyPlays: {}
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
    lyricOverrides: state.lyricOverrides || {},
    coverOverrides: state.coverOverrides || {},
    sourceOverrides: state.sourceOverrides || {},
    lyricOffsets: state.lyricOffsets || {},
    dailyPlays: state.dailyPlays || {}
  }
}

/** 把跨端同步来的手动音源覆盖应用到曲目上（本地文件不覆盖） */
export function applySourceOverride(track: Track, overrides: Record<string, SourceOverride> | undefined): Track {
  if (!track || track.source === 'local' || !overrides) return track
  const ov = overrides[songIdentityKey(track)]
  if (!ov?.track) return track
  if (ov.track.source === track.source && ov.track.id === track.id) return track
  return { ...ov.track }
}

let persistTimer: ReturnType<typeof setTimeout> | null = null
let persistChain: Promise<unknown> = Promise.resolve()

// 串行化持久化写入：多次快速修改（如一键全选收藏）时，保证最后落盘的永远是最新快照，
// 不会出现早发出的慢写入覆盖晚发出的新写入。
function writeLibrary(): void {
  if (typeof window === 'undefined') return
  const snap = snapshot(useLibraryStore.getState())
  persistChain = persistChain
    .catch(() => undefined)
    .then(() => window.pulque.store.set('library', snap))
    .catch(() => undefined)
  requestCloudAutoSync()
}

function schedulePersist(): void {
  if (persistTimer) return
  persistTimer = setTimeout(() => {
    persistTimer = null
    writeLibrary()
  }, 220)
}

function persistNow(): void {
  if (persistTimer) {
    clearTimeout(persistTimer)
    persistTimer = null
  }
  writeLibrary()
}

export const useLibraryStore = create<LibraryState>((set, get) => ({
  ...EMPTY,
  hydrated: false,
  hydrate: (data) => {
    const d = data || {}
    const localTracks = repairSwappedLocalTrackOrientations(
      (Array.isArray(d.localTracks) ? d.localTracks : []).map(normalizeLocalTrackMeta)
    )
    const rawFavorites = Array.isArray(d.favorites) ? d.favorites : []
    const rawPlaylists = Array.isArray(d.playlists) ? d.playlists : []
    const rawHistory = Array.isArray(d.history) ? d.history : []
    const coverOverrides = d.coverOverrides && typeof d.coverOverrides === 'object' ? d.coverOverrides : {}
    const sourceOverrides = d.sourceOverrides && typeof d.sourceOverrides === 'object' ? d.sourceOverrides : {}
    const favorites = dedupeSameTracksStrict(
      resolveLocalFavorites(
        rawFavorites.map((t) => applySourceOverride(t, sourceOverrides)),
        localTracks
      )
    )
    const syncMeta = d.syncMeta && typeof d.syncMeta === 'object' ? d.syncMeta : {}
    set({
      favorites,
      playlists: resolvePlaylistsLocal(rawPlaylists, localTracks).map((p) => ({
        ...p,
        tracks: p.tracks.map((t) => applySourceOverride(t, sourceOverrides))
      })),
      history: resolveHistoryLocal(rawHistory, localTracks).map((e) => ({
        ...e,
        track: applySourceOverride(e.track, sourceOverrides)
      })),
      searchHistory: Array.isArray(d.searchHistory) ? d.searchHistory : [],
      localTracks,
      localFolders: Array.isArray(d.localFolders) ? d.localFolders : [],
      localFiles: Array.isArray(d.localFiles) ? d.localFiles : [],
      lastScanAt: d.lastScanAt,
      syncMeta: { ...syncMeta, favoriteMeta: reconcileFavoriteMeta(favorites, syncMeta.favoriteMeta) },
      lyricOverrides: d.lyricOverrides && typeof d.lyricOverrides === 'object' ? d.lyricOverrides : {},
      coverOverrides,
      sourceOverrides,
      lyricOffsets: d.lyricOffsets && typeof d.lyricOffsets === 'object' ? d.lyricOffsets : {},
      dailyPlays: sanitizeDailyPlays(d.dailyPlays),
      hydrated: true
    })
  },
  toggleFavorite: (track) => {
    const current = get().favorites
    const key = favoriteKey(track)
    // 收藏态仍按“同一首歌”判断（跨来源/繁简/别名也能正确识别红心），
    // 但取消喜欢只移除被点击的那一条收藏，避免同一首歌在收藏里存在多个来源条目时被连带删除。
    const fuzzyMatches = current.filter((t) => isSameTrack(t, track))
    const exists = fuzzyMatches.length > 0
    const exactMatches = current.filter((t) => favoriteKey(t) === key)
    const toRemove = exists
      ? current.includes(track)
        ? [track]
        : exactMatches.length
          ? exactMatches
          : [fuzzyMatches[0]]
      : []
    const removeRefs = new Set(toRemove)
    const favorites = exists ? current.filter((t) => !removeRefs.has(t)) : [track, ...current]
    const now = Date.now()
    const meta = get().syncMeta || {}
    const favoriteMeta = { ...(meta.favoriteMeta || {}) }
    if (exists) {
      for (const matched of toRemove) {
        const matchedKey = favoriteKey(matched)
        favoriteMeta[matchedKey] = {
          addedAt: favoriteMeta[matchedKey]?.addedAt || 0,
          removedAt: now,
          track: favoriteTrackSnapshot(matched)
        }
      }
    } else {
      favoriteMeta[key] = { addedAt: now, track: favoriteTrackSnapshot(track) }
      // 旧文件/旧来源留下的取消墓碑不能删掉这次新的收藏
      supersedeFavoriteTombstones(favoriteMeta, track, now, key)
    }
    set({ favorites, syncMeta: { ...meta, favoriteMeta } })
    persistNow()
    markFavoriteAction(now)
    if (!exists) emitFavoriteAdded([track])
    return !exists
  },
  addFavorites: (tracks) => {
    if (!tracks.length) return 0
    const current = get().favorites
    const accepted: Track[] = []
    const index = createTrackMatchIndex(current)
    for (const track of tracks) {
      if (index.has(track)) continue
      accepted.push(track)
      index.add(track)
    }
    if (!accepted.length) return 0
    const now = Date.now()
    const meta = get().syncMeta || {}
    const favoriteMeta = { ...(meta.favoriteMeta || {}) }
    const metaIndex = buildFavoriteMetaIndex(favoriteMeta)
    for (const track of accepted) {
      const key = favoriteKey(track)
      favoriteMeta[key] = { addedAt: now, track: favoriteTrackSnapshot(track) }
    }
    for (const track of accepted) {
      supersedeFavoriteTombstones(favoriteMeta, track, now, undefined, metaIndex)
    }
    set({ favorites: [...accepted, ...current], syncMeta: { ...meta, favoriteMeta } })
    persistNow()
    markFavoriteAction(now)
    emitFavoriteAdded(accepted)
    return accepted.length
  },
  removeFavorites: (tracks) => {
    if (!tracks.length) return 0
    const current = get().favorites
    // 批量取消喜欢同样只按精确的收藏条目身份移除，不能按模糊“同曲”匹配把同曲的其他条目一起删掉。
    const removeKeys = new Set(tracks.map((t) => favoriteKey(t)))
    const removeRefs = new Set(tracks)
    const removedSet = new Set<Track>()
    for (const fav of current) {
      if (removeRefs.has(fav) || removeKeys.has(favoriteKey(fav))) removedSet.add(fav)
    }
    if (!removedSet.size) return 0
    const removed = current.filter((fav) => removedSet.has(fav))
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
    const favorites = current.filter((fav) => !removedSet.has(fav))
    set({ favorites, syncMeta: { ...meta, favoriteMeta } })
    persistNow()
    markFavoriteAction(now)
    return removed.length
  },
  dedupeFavorites: () => {
    const current = get().favorites
    if (current.length < 2) return 0
    const localTracks = get().localTracks || []
    const duplicateIndices = new Set(
      findDuplicateTrackIndices(current, {
        preferKeep: (track) => {
          if (track.source === 'local' && track.filePath) return 2
          return findLocalTrackForOnline(track, localTracks) ? 1 : 0
        }
      })
    )
    if (!duplicateIndices.size) return 0
    const favorites = current.filter((_, index) => !duplicateIndices.has(index))
    const meta = get().syncMeta || {}
    set({
      favorites,
      syncMeta: { ...meta, favoriteMeta: reconcileFavoriteMeta(favorites, meta.favoriteMeta) }
    })
    persistNow()
    return duplicateIndices.size
  },
  setLyricOverride: (track, override) => {
    const key = favoriteKey(track)
    const current = { ...(get().lyricOverrides || {}) }
    if (override) current[key] = override
    else delete current[key]
    set({ lyricOverrides: current })
    persistNow()
  },
  setCoverOverride: (track, override) => {
    const key = songIdentityKey(track)
    if (!key) return
    const current = { ...(get().coverOverrides || {}) }
    // 空 url 作为删除墓碑保留，跨端合并时以 updatedAt 新者为准，避免旧设备把封面改回来
    current[key] = {
      url: override?.url || '',
      sourceLabel: override?.url ? override.sourceLabel || '' : '',
      updatedAt: Date.now(),
      manual: override?.url ? override.manual !== false : false
    }
    set({ coverOverrides: current })
    persistNow()
    // 立即删除旧的手动封面缓存并自动缓存用户选择的新封面（还原音源封面时清掉手动缓存）
    setManualCover(track, override?.url || null).catch(() => undefined)
  },
  setSourceOverride: (oldTrack, newTrack) => {
    const key = songIdentityKey(oldTrack)
    if (!key || !newTrack) return
    const current = { ...(get().sourceOverrides || {}) }
    current[key] = { track: newTrack, updatedAt: Date.now() }
    set({ sourceOverrides: current })
    persistNow()
  },
  setLyricOffset: (track, offsetMs) => {
    const key = songIdentityKey(track)
    if (!key) return
    const clamped = Math.max(-5000, Math.min(5000, Math.round(Number(offsetMs) || 0)))
    const current = { ...(get().lyricOffsets || {}) }
    // offsetMs 为 0 时同样写入记录，让“复位”也能跨端覆盖旧设备上的旧偏移
    current[key] = { offsetMs: clamped, updatedAt: Date.now() }
    set({ lyricOffsets: current })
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
  removeFromPlaylistMany: (playlistId, trackIds) => {
    if (!trackIds.length) return
    const ids = new Set(trackIds)
    set({
      playlists: get().playlists.map((p) =>
        p.id === playlistId
          ? { ...p, tracks: p.tracks.filter((t) => !ids.has(t.id)), updatedAt: Date.now() }
          : p
      )
    })
    schedulePersist()
  },
  dedupePlaylist: (playlistId) => {
    const playlists = get().playlists
    const playlist = playlists.find((p) => p.id === playlistId)
    if (!playlist || playlist.tracks.length < 2) return 0
    const localTracks = get().localTracks || []
    const duplicateIndices = new Set(
      findDuplicateTrackIndices(playlist.tracks, {
        preferKeep: (track) => {
          if (track.source === 'local' && track.filePath) return 2
          return findLocalTrackForOnline(track, localTracks) ? 1 : 0
        }
      })
    )
    if (!duplicateIndices.size) return 0
    const tracks = playlist.tracks.filter((_, index) => !duplicateIndices.has(index))
    set({
      playlists: playlists.map((p) =>
        p.id === playlistId ? { ...p, tracks, updatedAt: Date.now() } : p
      )
    })
    schedulePersist()
    return duplicateIndices.size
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
    const todayKey = localDateKey(now)
    const daily = sanitizeDailyPlays(get().dailyPlays)
    daily[todayKey] = Math.min(100000, (daily[todayKey] || 0) + 1)
    const recentKeys = Object.keys(daily).sort()
    if (recentKeys.length > 31) {
      for (const key of recentKeys.slice(0, recentKeys.length - 31)) delete daily[key]
    }
    set({ history: next.slice(0, 300), dailyPlays: daily })
    schedulePersist()
  },
  removeHistory: (id) => {
    set({ history: get().history.filter((h) => h.id !== id) })
    schedulePersist()
  },
  clearHistory: () => {
    const meta = get().syncMeta || {}
    set({ history: [], dailyPlays: {}, syncMeta: { ...meta, historyClearedAt: Date.now() } })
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
    const merged = repairSwappedLocalTrackOrientations(tracks.map(normalizeLocalTrackMeta)).map((t) => {
      const old = (t.filePath && prevByFile.get(t.filePath)) || prevByMeta.get(localSyncId(t))
      if (!old) return t
      // 重新扫描本地库时保留已验证的线上匹配身份/补全后的元数据，避免每次扫描都丢掉匹配结果再重新搜索。
      // 封面优先级：本次扫描到的本地内嵌/同目录封面 > 上次本地封面 > 历史缓存封面 > 线上封面。
      const oldLocalPic = old.pic && isLocalCoverUrl(old.pic) ? old.pic : ''
      return {
        ...t,
        ...(old.metaVerified ? { name: old.name, artist: old.artist, album: old.album } : {}),
        pic: t.pic || oldLocalPic || old.pic || old.online?.pic || null,
        online: t.online || old.online,
        metaVerified: t.metaVerified || old.metaVerified
      }
    })
    const state = get()
    const favorites = dedupeSameTracksStrict(resolveLocalFavorites(state.favorites, merged))
    const syncMeta = state.syncMeta || {}
    set({
      localTracks: merged,
      favorites,
      playlists: resolvePlaylistsLocal(state.playlists, merged),
      history: resolveHistoryLocal(state.history, merged),
      syncMeta: { ...syncMeta, favoriteMeta: reconcileFavoriteMeta(favorites, syncMeta.favoriteMeta) },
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
  dedupeLibraryData: () => {
    const s = get()
    // 1) 本地歌曲：同一文件路径 / 同一本地同步 ID 只保留一条
    const seenLocal = new Set<string>()
    const localTracks: Track[] = []
    for (const t of s.localTracks || []) {
      if (!t) continue
      const normPath = String(t.filePath || '').trim()
      const key = normPath ? `path:${normPath}` : `id:${localSyncId(t)}`
      if (seenLocal.has(key)) continue
      seenLocal.add(key)
      localTracks.push(t)
    }
    const removedLocalTracks = (s.localTracks?.length || 0) - localTracks.length

    // 2) 我喜欢：按歌曲身份去重，保留原顺序
    const seenFav = new Set<string>()
    const favorites: Track[] = []
    for (const t of s.favorites || []) {
      if (!t) continue
      const key = songIdentityKey(t)
      if (seenFav.has(key)) continue
      seenFav.add(key)
      favorites.push(t)
    }
    const removedFavorites = (s.favorites?.length || 0) - favorites.length

    // 3) 播放历史：同一首歌合并为一条，保留最新播放时间；累计次数取较大值而不是相加，
    // 避免自动清洗/云同步反复合并同一批历史时播放次数指数膨胀。
    const historyMap = new Map<string, HistoryEntry>()
    let mergedHistory = 0
    for (const entry of s.history || []) {
      if (!entry?.track) continue
      const key = songIdentityKey(entry.track)
      const prev = historyMap.get(key)
      if (!prev) {
        historyMap.set(key, { ...entry, playCount: Math.max(1, Math.min(100000, entry.playCount || 1)) })
      } else {
        mergedHistory += 1
        const newer = (entry.playedAt || 0) >= (prev.playedAt || 0) ? entry : prev
        historyMap.set(key, {
          ...newer,
          id: newer.id || prev.id,
          track: newer.track,
          playedAt: Math.max(prev.playedAt || 0, entry.playedAt || 0),
          playCount: Math.max(1, Math.min(100000, Math.max(prev.playCount || 1, entry.playCount || 1)))
        })
      }
    }
    const history = Array.from(historyMap.values()).sort((a, b) => (b.playedAt || 0) - (a.playedAt || 0))

    // 4) 歌单内完全重复曲目清理（保留首次出现顺序）
    let removedPlaylistTracks = 0
    const playlists = (s.playlists || []).map((pl) => {
      const seen = new Set<string>()
      const tracks: Track[] = []
      for (const t of pl.tracks || []) {
        if (!t) continue
        const key = songIdentityKey(t)
        if (seen.has(key)) {
          removedPlaylistTracks += 1
          continue
        }
        seen.add(key)
        tracks.push(t)
      }
      return tracks.length === (pl.tracks?.length || 0) ? pl : { ...pl, tracks }
    })

    // 5) 本地文件夹 / 已导入文件去重；搜索历史去重
    const localFolders = Array.from(new Set((s.localFolders || []).filter(Boolean)))
    const removedFolders = (s.localFolders?.length || 0) - localFolders.length
    const localFiles = Array.from(new Set((s.localFiles || []).filter(Boolean)))
    const searchHistory = Array.from(new Set((s.searchHistory || []).filter(Boolean)))

    const changed =
      removedLocalTracks + removedFavorites + mergedHistory + removedPlaylistTracks + removedFolders > 0 ||
      localFiles.length !== (s.localFiles?.length || 0) ||
      searchHistory.length !== (s.searchHistory?.length || 0) ||
      playlists.some((pl, i) => pl !== s.playlists[i])
    if (changed) {
      set({ localTracks, favorites, history, playlists, localFolders, localFiles, searchHistory })
      persistNow()
    }
    return { removedLocalTracks, removedFavorites, mergedHistory, removedPlaylistTracks, removedFolders }
  },
  replaceAll: (data) => {
    const localTracks = repairSwappedLocalTrackOrientations(
      (Array.isArray(data.localTracks) ? data.localTracks : get().localTracks).map(normalizeLocalTrackMeta)
    )
    const rawFavorites = Array.isArray(data.favorites) ? data.favorites : get().favorites
    const rawPlaylists = Array.isArray(data.playlists) ? data.playlists : get().playlists
    const rawHistory = Array.isArray(data.history) ? data.history : get().history
    const favorites = dedupeSameTracksStrict(resolveLocalFavorites(rawFavorites, localTracks))
    const syncMeta = data.syncMeta && typeof data.syncMeta === 'object' ? data.syncMeta : get().syncMeta || {}
    set({
      favorites,
      playlists: resolvePlaylistsLocal(rawPlaylists, localTracks),
      history: resolveHistoryLocal(rawHistory, localTracks),
      searchHistory: Array.isArray(data.searchHistory) ? data.searchHistory : get().searchHistory,
      localTracks,
      localFolders: Array.isArray(data.localFolders) ? data.localFolders : get().localFolders,
      localFiles: Array.isArray(data.localFiles) ? data.localFiles : get().localFiles,
      lastScanAt: data.lastScanAt ?? get().lastScanAt,
      syncMeta: { ...syncMeta, favoriteMeta: reconcileFavoriteMeta(favorites, syncMeta.favoriteMeta) },
      dailyPlays: data.dailyPlays ? sanitizeDailyPlays(data.dailyPlays) : get().dailyPlays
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
    const nextFavorites = state.favorites.map(apply)
    let syncMeta = state.syncMeta
    if (overrides[key] && newKey !== key) {
      overrides[newKey] = overrides[key]
      delete overrides[key]
    }
    if (newKey !== key) {
      // 本地歌曲元数据被补全后 localSyncId 会变：收藏时间/取消墓碑必须跟着迁移到新键，
      // 否则旧键上的记录会变成“孤儿”，新键上的收藏会被当成没有添加时间或被旧墓碑误删。
      const meta = state.syncMeta || {}
      const favoriteMeta = { ...(meta.favoriteMeta || {}) }
      const oldEntry = favoriteMeta[key]
      if (oldEntry) {
        const existing = favoriteMeta[newKey]
        const oldTime = Math.max(oldEntry.addedAt || 0, oldEntry.removedAt || 0)
        const newTime = existing ? Math.max(existing.addedAt || 0, existing.removedAt || 0) : 0
        if (!existing || oldTime >= newTime) {
          favoriteMeta[newKey] = oldEntry.track
            ? { ...oldEntry, track: favoriteTrackSnapshot(updatedTrack) }
            : { ...oldEntry }
        }
        delete favoriteMeta[key]
        syncMeta = { ...meta, favoriteMeta }
      }
      if (syncMeta) {
        syncMeta = { ...syncMeta, favoriteMeta: reconcileFavoriteMeta(nextFavorites, syncMeta.favoriteMeta) }
      }
    }
    set({
      localTracks: state.localTracks.map(apply),
      favorites: nextFavorites,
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
      lyricOverrides: overrides,
      ...(syncMeta ? { syncMeta } : {})
    })
    schedulePersist()
  },
  resolveLocalPlaceholder: (oldTrack, localTrack) => {
    if (oldTrack.source !== 'local' || localTrack.source !== 'local' || !localTrack.filePath) return false
    const oldKey = localSyncId(oldTrack)
    const same = (t: Track) =>
      t.source === 'local' && !t.filePath && localSyncId(t) === oldKey
    const state = get()
    const now = Date.now()
    let changed = false
    const favorites = state.favorites.map((t) => {
      if (!same(t)) return t
      changed = true
      return localTrack
    })
    const playlists = state.playlists.map((p) => {
      let pChanged = false
      const tracks = p.tracks.map((t) => {
        if (!same(t)) return t
        pChanged = true
        changed = true
        return localTrack
      })
      return pChanged ? { ...p, tracks, updatedAt: now } : p
    })
    const history = state.history.map((entry) => {
      if (!same(entry.track)) return entry
      changed = true
      return { ...entry, track: localTrack }
    })
    if (!changed) return false
    const meta = state.syncMeta || {}
    const favoriteMeta = { ...(meta.favoriteMeta || {}) }
    const oldFavKey = favoriteKey(oldTrack)
    const newFavKey = favoriteKey(localTrack)
    if (oldFavKey !== newFavKey && favoriteMeta[oldFavKey]) {
      favoriteMeta[newFavKey] = favoriteMeta[oldFavKey]
      delete favoriteMeta[oldFavKey]
    }
    const lyricOverrides = { ...(state.lyricOverrides || {}) }
    if (oldFavKey !== newFavKey && lyricOverrides[oldFavKey]) {
      lyricOverrides[newFavKey] = lyricOverrides[oldFavKey]
      delete lyricOverrides[oldFavKey]
    }
    set({
      favorites,
      playlists,
      history,
      syncMeta: { ...meta, favoriteMeta },
      lyricOverrides
    })
    schedulePersist()
    return true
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
  rebindLocalTrackFile: (oldPath, oldTrack, newTrack) => {
    if (!oldPath || !newTrack || newTrack.source !== 'local') return
    const state = get()
    const oldId = oldTrack?.id || ''
    let oldSync = ''
    try {
      oldSync = oldTrack ? localSyncId(oldTrack) : ''
    } catch {
      oldSync = ''
    }
    const matches = (t: Track): boolean =>
      Boolean(
        t &&
          t.source === 'local' &&
          ((t.filePath && t.filePath === oldPath) ||
            (oldId && t.id === oldId) ||
            (oldSync && localSyncId(t) === oldSync))
      )
    const merged = (t: Track): Track => ({
      ...newTrack,
      pic: newTrack.pic || t.pic || null,
      online: t.online || newTrack.online
    })
    const nextFavorites = state.favorites.map((t) => (matches(t) ? merged(t) : t))
    const favorites = dedupeSameTracksStrict(nextFavorites)
    const now = Date.now()
    const playlists = state.playlists.map((p) => {
      let changed = false
      const tracks = p.tracks.map((t) => {
        if (!matches(t)) return t
        changed = true
        return merged(t)
      })
      return changed ? { ...p, tracks, updatedAt: now } : p
    })
    const history = state.history.map((entry) => {
      if (!matches(entry.track)) return entry
      return { ...entry, track: merged(entry.track) }
    })
    const localTracks = state.localTracks.filter(
      (t) => !(t.source === 'local' && t.filePath && t.filePath === oldPath)
    )
    if (newTrack.filePath && !localTracks.some((t) => t.filePath === newTrack.filePath)) {
      localTracks.push(newTrack)
    }
    const syncMeta = state.syncMeta || {}
    set({
      localTracks,
      favorites,
      playlists,
      history,
      syncMeta: { ...syncMeta, favoriteMeta: reconcileFavoriteMeta(favorites, syncMeta.favoriteMeta) }
    })
    schedulePersist()
  },
  applySyncData: (data) => {
    const localTracks = get().localTracks
    const sourceOverrides = data.sourceOverrides || get().sourceOverrides || {}
    const mapTrack = (t: Track) => applySourceOverride(t, sourceOverrides)
    const favorites = dedupeSameTracksStrict(
      resolveLocalFavorites(
        data.favorites.map(mapTrack),
        localTracks
      )
    )
    const syncMeta = data.syncMeta || {}
    set({
      favorites,
      playlists: resolvePlaylistsLocal(data.playlists, localTracks).map((p) => ({
        ...p,
        tracks: p.tracks.map(mapTrack)
      })),
      history: resolveHistoryLocal(data.history, localTracks).map((e) => ({ ...e, track: mapTrack(e.track) })),
      searchHistory: data.searchHistory,
      // resolveLocalFavorites 会把本机歌曲解析成真实本地曲目（id/元数据变化会换同步键），
      // 这里把 favoriteMeta 对齐到解析后的收藏键，保证添加时间与墓碑判定始终一致。
      syncMeta: { ...syncMeta, favoriteMeta: reconcileFavoriteMeta(favorites, syncMeta.favoriteMeta) },
      lyricOverrides: data.lyricOverrides || get().lyricOverrides || {},
      coverOverrides: data.coverOverrides || get().coverOverrides || {},
      sourceOverrides,
      lyricOffsets: data.lyricOffsets || get().lyricOffsets || {},
      // 今日收听是设备本地计数，云同步历史时绝不能用远端记录覆盖
      dailyPlays: get().dailyPlays || {}
    })
    persistNow()
  }
}))

/** 立即落盘曲库（切后台/退出前调用，避免本地歌曲匹配的封面/线上身份在进程回收前丢失）。 */
export function flushLibraryPersistence(): void {
  if (typeof window !== 'undefined' && useLibraryStore.getState().hydrated) persistNow()
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => {
    flushLibraryPersistence()
  })
  // 安卓 WebView 切后台/被回收前不一定触发 beforeunload，页面隐藏时主动落盘一次。
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushLibraryPersistence()
    })
  }
}
