import { create } from 'zustand'
import type { CloudMusicEntry, CoverOverride, HistoryEntry, LibraryData, LocalCleanupWhitelistEntry, LyricOffsetOverride, LyricOverride, OnlinePlaylist, SourceOverride, SyncMeta, Track, UserPlaylist } from '@shared/types'
import { materializeCloudTrack } from '@shared/cloudMusic'
import { isLocalCoverUrl, songIdentityKey } from '@shared/cover'
import { applyLibrarySourceOverride, applySourceOverride, effectiveCoverOverrideForTrack, isSameLogicalSong, logicalSongKey, sameSourceTrackRef, trackFromSourceRef } from '@shared/songOverrides'
import { buildRemovedLyricOverride, canonicalizeLyricOverrides, findLyricOverride, withoutLyricOverrideAliases } from '@/lib/lyricOverrides'
import { buildDuplicateCleanupPlan, localCleanupTrackKey } from '@shared/localCleanup'
import { uid } from '@/lib/utils'
import { requestCloudAutoSync } from '@/lib/autoSync'
import { notifyTracksRemoved } from '@/lib/trackRemoval'
import { setManualCover } from '@/lib/coverCache'
import { markFavoriteAction } from '@/lib/favoriteGuard'
import { buildFavoriteMetaIndex, createTrackMatchIndex, dedupeSameTracksStrict, duplicateKeepPriority, favoriteKey, favoriteTrackSnapshot, findFavoriteMatch, inheritMissingSourceMeta, isSameTrack, localSyncId, normalizeLocalTrackMeta, onlineRefFromTrack, reconcileFavoriteMeta, repairSwappedLocalTrackOrientations, resolveHistoryLocal, resolveLocalFavorites, resolvePlaylistsLocal, supersedeFavoriteTombstones } from '@/lib/localSync'
import { SYNC_SETTING_KEYS } from '@shared/syncProtocol'
const SYNC_SETTING_KEY_SET = new Set<string>(SYNC_SETTING_KEYS as string[])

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
  /** 清除重复歌曲；传入 indices 时只移除确认弹层中用户勾选的重复项下标 */
  dedupeFavorites: (indices?: number[]) => number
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
  /** 清除歌单重复歌曲；传入 indices 时只移除确认弹层中用户勾选的重复项下标 */
  dedupePlaylist: (playlistId: string, indices?: number[]) => number
  replaceLocalTrack: (oldTrack: Track, newTrack: Track) => void
  /** 绑定/更新云端曲库资源：把本地曲目、收藏、歌单、历史全部切到稳定的 cloud 引用 */
  bindCloudTrack: (oldTrack: Track, entry: CloudMusicEntry, options?: { deferPersist?: boolean }) => void
  bindCloudTracks: (pairs: Array<{ track: Track; entry: CloudMusicEntry }>, options?: { deferPersist?: boolean }) => void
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
  upsertLocalTrack: (track: Track) => void
  /** 监听/增量事件：只合并变更的本地文件，不重算全库查重，做到低开销近即时刷新 */
  applyLocalFileChanges: (upserted: Track[], removedPaths: string[]) => { added: number; updated: number; removed: number }
  setLocalCleanupWhitelisted: (track: Track, whitelisted: boolean) => void
  addLocalFolder: (folder: string) => void
  removeLocalFolder: (folder: string) => void
  addLocalFiles: (files: string[]) => void
  removeLocalTrack: (trackId: string, removeFromCollections?: boolean) => void
  replaceAll: (data: Partial<LibraryData>) => void
  touchSettings: (keys?: string[]) => void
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
  dailyPlays: {},
  localCleanupWhitelist: {}
}

function sanitizeLocalCleanupWhitelist(raw: unknown): Record<string, LocalCleanupWhitelistEntry> {
  const out: Record<string, LocalCleanupWhitelistEntry> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const id = String(key || '').trim()
    if (!id) continue
    const entry = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
    out[id] = {
      ...(typeof entry.filePath === 'string' && entry.filePath ? { filePath: entry.filePath } : {}),
      ...(typeof entry.name === 'string' && entry.name ? { name: entry.name } : {}),
      addedAt: Number.isFinite(Number(entry.addedAt)) && Number(entry.addedAt) > 0 ? Number(entry.addedAt) : Date.now()
    }
  }
  return out
}

function localChangePathKey(filePath: string | undefined | null): string {
  return String(filePath || '').trim().replace(/\\/g, '/').toLowerCase()
}

function pruneLocalCleanupWhitelist(
  whitelist: Record<string, LocalCleanupWhitelistEntry> | undefined,
  tracks: Track[]
): Record<string, LocalCleanupWhitelistEntry> {
  const source = whitelist || {}
  if (!Object.keys(source).length) return source
  const ids = new Set<string>()
  const paths = new Set<string>()
  for (const track of tracks) {
    if (track?.source !== 'local') continue
    const key = localCleanupTrackKey(track)
    if (key) ids.add(key)
    if (track.id) ids.add(String(track.id))
    if (track.filePath) paths.add(localChangePathKey(track.filePath))
  }
  let changed = false
  const out: Record<string, LocalCleanupWhitelistEntry> = {}
  for (const [key, entry] of Object.entries(source)) {
    const keep = ids.has(key) || (entry?.filePath ? paths.has(localChangePathKey(entry.filePath)) : false)
    if (keep) out[key] = entry
    else changed = true
  }
  return changed ? out : source
}

function mergeIncrementalLocalTrack(old: Track, incoming: Track): Track {
  const oldLocalPic = old.pic && isLocalCoverUrl(old.pic) ? old.pic : ''
  return {
    ...incoming,
    ...(old.metaVerified ? { name: old.name, artist: old.artist, album: old.album } : {}),
    pic: incoming.pic || oldLocalPic || old.pic || incoming.online?.pic || null,
    online: old.online || incoming.online,
    downloadSource: old.downloadSource || incoming.downloadSource,
    overrideKey: old.overrideKey || incoming.overrideKey,
    metaVerified: incoming.metaVerified || old.metaVerified
  }
}

function playlistTrackEventKey(track: Track, sourceOverrides?: Record<string, SourceOverride>): string {
  try {
    return logicalSongKey(track, sourceOverrides) || songIdentityKey(track) || favoriteKey(track)
  } catch {
    return track?.id || ''
  }
}

function pickNewerOverrideEntry<T extends { updatedAt?: number }>(a: T | undefined, b: T | undefined): T | undefined {
  if (!a) return b
  if (!b) return a
  return (b.updatedAt || 0) > (a.updatedAt || 0) ? b : a
}

function moveKeyInOverrideMap<T extends { updatedAt?: number }>(
  map: Record<string, T> | undefined,
  oldKey: string,
  newKey: string
): Record<string, T> | undefined {
  if (!map || !oldKey || !newKey || oldKey === newKey || !map[oldKey]) return undefined
  const out = { ...map }
  out[newKey] = pickNewerOverrideEntry(out[newKey], out[oldKey]) as T
  delete out[oldKey]
  return out
}

/**
 * 本地歌曲元数据被补全/纠正（歌名、歌手、专辑变化）时，songIdentityKey 可能随之改变。
 * 把以旧身份保存的封面/歌词/歌词偏移/音源覆盖迁移到新身份，避免修好标签后云数据反而“失踪”。
 */
function moveIdentityKeyedOverrides(
  state: Pick<LibraryState, 'coverOverrides' | 'lyricOverrides' | 'sourceOverrides' | 'lyricOffsets'>,
  oldTrack: Track,
  newTrack: Track
): Partial<Pick<LibraryState, 'coverOverrides' | 'lyricOverrides' | 'sourceOverrides' | 'lyricOffsets'>> {
  const oldKey = songIdentityKey(oldTrack)
  const newKey = songIdentityKey(newTrack)
  if (!oldKey || !newKey || oldKey === newKey) return {}
  const out: Partial<Pick<LibraryState, 'coverOverrides' | 'lyricOverrides' | 'sourceOverrides' | 'lyricOffsets'>> = {}
  const cover = moveKeyInOverrideMap(state.coverOverrides, oldKey, newKey)
  if (cover) out.coverOverrides = cover
  const lyric = moveKeyInOverrideMap(state.lyricOverrides, oldKey, newKey)
  if (lyric) out.lyricOverrides = lyric
  const offsets = moveKeyInOverrideMap(state.lyricOffsets, oldKey, newKey)
  if (offsets) out.lyricOffsets = offsets
  if (state.sourceOverrides?.[oldKey]) {
    const moved = moveKeyInOverrideMap(state.sourceOverrides, oldKey, newKey)
    if (moved) {
      const entry = moved[newKey]
      if (entry?.track && (entry.track.overrideKey === oldKey || entry.track.overrideKey === undefined)) {
        moved[newKey] = { ...entry, track: { ...entry.track, overrideKey: newKey } }
      }
      out.sourceOverrides = moved
    }
  }
  return out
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
    localCleanupWhitelist: state.localCleanupWhitelist || {},
    lastScanAt: state.lastScanAt,
    syncMeta: state.syncMeta || {},
    lyricOverrides: state.lyricOverrides || {},
    coverOverrides: state.coverOverrides || {},
    sourceOverrides: state.sourceOverrides || {},
    lyricOffsets: state.lyricOffsets || {},
    dailyPlays: state.dailyPlays || {}
  }
}

export { applySourceOverride }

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
        rawFavorites.map((t) => applyLibrarySourceOverride(t, sourceOverrides)),
        localTracks
      )
    )
    const playlists = resolvePlaylistsLocal(rawPlaylists, localTracks).map((p) => ({
      ...p,
      tracks: p.tracks.map((t) => applyLibrarySourceOverride(t, sourceOverrides))
    }))
    const history = resolveHistoryLocal(rawHistory, localTracks).map((e) => ({
      ...e,
      track: applyLibrarySourceOverride(e.track, sourceOverrides)
    }))
    const allTracks = [...favorites, ...playlists.flatMap((p) => p.tracks), ...history.map((e) => e.track), ...localTracks]
    const syncMeta = d.syncMeta && typeof d.syncMeta === 'object' ? d.syncMeta : {}
    set({
      favorites,
      playlists,
      history,
      searchHistory: Array.isArray(d.searchHistory) ? d.searchHistory : [],
      localTracks,
      localFolders: Array.isArray(d.localFolders) ? d.localFolders : [],
      localFiles: Array.isArray(d.localFiles) ? d.localFiles : [],
      localCleanupWhitelist: pruneLocalCleanupWhitelist(sanitizeLocalCleanupWhitelist(d.localCleanupWhitelist), localTracks),
      lastScanAt: d.lastScanAt,
      syncMeta: { ...syncMeta, favoriteMeta: reconcileFavoriteMeta(favorites, syncMeta.favoriteMeta) },
      lyricOverrides: canonicalizeLyricOverrides(d.lyricOverrides, allTracks, sourceOverrides),
      coverOverrides,
      sourceOverrides,
      lyricOffsets: d.lyricOffsets && typeof d.lyricOffsets === 'object' ? d.lyricOffsets : {},
      dailyPlays: sanitizeDailyPlays(d.dailyPlays),
      hydrated: true
    })
  },
  toggleFavorite: (track) => {
    // 本地文件收藏时固化逻辑 overrideKey 与下载来源 online 引用：
    // 换源后下载的音频，收藏/云端同步必须绑定这次下载的来源，而不是换源前或其它自动匹配来源。
    const savedTrack = track.source === 'local' ? applyLibrarySourceOverride(track, get().sourceOverrides) : track
    const current = get().favorites
    const key = favoriteKey(savedTrack)
    // 收藏态仍按“同一首歌”判断（跨来源/繁简/别名也能正确识别红心），
    // 但取消喜欢只移除被点击的那一条收藏，避免同一首歌在收藏里存在多个来源条目时被连带删除。
    const fuzzyMatches = current.filter((t) => isSameTrack(t, savedTrack))
    const exists = fuzzyMatches.length > 0
    const exactMatches = current.filter((t) => favoriteKey(t) === key)
    const toRemove = exists
      ? current.includes(track) || current.includes(savedTrack)
        ? [track]
        : exactMatches.length
          ? exactMatches
          : [fuzzyMatches[0]]
      : []
    const removeRefs = new Set(toRemove)
    const favorites = exists ? current.filter((t) => !removeRefs.has(t)) : [savedTrack, ...current]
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
      favoriteMeta[key] = { addedAt: now, track: favoriteTrackSnapshot(savedTrack) }
      // 旧文件/旧来源留下的取消墓碑不能删掉这次新的收藏
      supersedeFavoriteTombstones(favoriteMeta, savedTrack, now, key)
    }
    set({ favorites, syncMeta: { ...meta, favoriteMeta } })
    persistNow()
    markFavoriteAction(now)
    if (!exists) emitFavoriteAdded([savedTrack])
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
  dedupeFavorites: (indices) => {
    const current = get().favorites
    if (current.length < 2) return 0
    const localTracks = get().localTracks || []
    const plan = buildDuplicateCleanupPlan(current, {
      preferKeep: (track) => duplicateKeepPriority(track, localTracks)
    })
    const allowed = new Set(plan.duplicateIndices)
    const targets = new Set(
      (Array.isArray(indices) ? indices : plan.duplicateIndices).filter((index) => allowed.has(index))
    )
    if (!targets.size) return 0
    const favorites = current.filter((_, index) => !targets.has(index))
    const meta = get().syncMeta || {}
    set({
      favorites,
      syncMeta: { ...meta, favoriteMeta: reconcileFavoriteMeta(favorites, meta.favoriteMeta) }
    })
    persistNow()
    return targets.size
  },
  setLyricOverride: (track, override) => {
    const state = get()
    const key = logicalSongKey(track, state.sourceOverrides) || songIdentityKey(track) || favoriteKey(track)
    if (!key) return
    const current = withoutLyricOverrideAliases(state.lyricOverrides, track, key, state.sourceOverrides)
    if (override) {
      current[key] = {
        ...override,
        updatedAt: Date.now(),
        removed: false
      }
    } else {
      // 清空/恢复默认歌词同样写入删除墓碑，跨端合并时旧设备上的旧歌词不会复活
      current[key] = buildRemovedLyricOverride(track)
    }
    set({ lyricOverrides: current })
    persistNow()
  },
  setCoverOverride: (track, override) => {
    const key = logicalSongKey(track, get().sourceOverrides) || songIdentityKey(track)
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
    const state = get()
    if (!oldTrack || !newTrack) return
    const baseOverrides = state.sourceOverrides || {}
    const key = logicalSongKey(oldTrack, baseOverrides) || songIdentityKey(oldTrack) || favoriteKey(oldTrack)
    if (!key) return
    const { downloadSource: _ignoredNewDownloadSource, ...onlineNewTrack } = newTrack
    const canonicalTarget: Track = { ...onlineNewTrack, overrideKey: key }
    const now = Date.now()
    const nextOverrides: Record<string, SourceOverride> = {
      ...baseOverrides,
      [key]: { track: canonicalTarget, updatedAt: now }
    }
    const sameSong = (t: Track | null | undefined): boolean => {
      if (!t) return false
      if (t.overrideKey && t.overrideKey === key) return true
      if (sameSourceTrackRef(t, oldTrack) || sameSourceTrackRef(t, newTrack)) return true
      return isSameLogicalSong(t, oldTrack) || isSameLogicalSong(t, newTrack)
    }
    const aliasKeys = new Set<string>()
    const addAlias = (value: string | null | undefined) => {
      const v = String(value || '').trim()
      if (v && v !== key) aliasKeys.add(v)
    }
    addAlias((oldTrack as Track & { overrideKey?: string }).overrideKey)
    addAlias((newTrack as Track & { overrideKey?: string }).overrideKey)
    addAlias(songIdentityKey(oldTrack))
    addAlias(songIdentityKey(newTrack))
    addAlias(favoriteKey(oldTrack))
    addAlias(favoriteKey(newTrack))

    // 收藏：在线条目统一切到用户选定的音源；本地文件收藏保留本机文件绑定，只更新逻辑 overrideKey。
    // 若同一首歌同时存在本地收藏和旧的在线重复条目，以本地文件为准并把在线重复条目标记为移除，避免其它端重复/覆盖本地绑定。
    const favMeta = { ...((state.syncMeta || {}).favoriteMeta || {}) }
    const newFavKey = favoriteKey(canonicalTarget)
    const targetSnapshot = favoriteTrackSnapshot(canonicalTarget)
    const existingNewMeta = favMeta[newFavKey]
    let matchedFavorite = false
    let targetAddedAt = existingNewMeta?.addedAt || 0
    const alignedFavorites: Track[] = []
    const seenFavKeys = new Set<string>()
    const onlineMatchedFavorites: Array<{ fav: Track; oldFavKey: string }> = []
    let firstOnlinePos = -1
    let localFavoriteCount = 0
    for (const fav of state.favorites) {
      if (!sameSong(fav)) {
        alignedFavorites.push(fav)
        continue
      }
      matchedFavorite = true
      const oldFavKey = favoriteKey(fav)
      addAlias(oldFavKey)
      addAlias(songIdentityKey(fav))
      if (fav.source === 'local') {
        localFavoriteCount++
        if (!seenFavKeys.has(oldFavKey)) {
          seenFavKeys.add(oldFavKey)
          alignedFavorites.push(fav.overrideKey === key ? fav : { ...fav, overrideKey: key })
        }
        // 保留本地收藏的 favoriteMeta，不删除其收藏时间
        continue
      }
      if (firstOnlinePos < 0) firstOnlinePos = alignedFavorites.length
      onlineMatchedFavorites.push({ fav, oldFavKey })
      const entry = favMeta[oldFavKey]
      if (entry) targetAddedAt = Math.max(targetAddedAt, entry.addedAt || 0)
    }
    if (onlineMatchedFavorites.length && localFavoriteCount === 0) {
      for (const { oldFavKey } of onlineMatchedFavorites) {
        if (oldFavKey !== newFavKey) delete favMeta[oldFavKey]
      }
      if (!seenFavKeys.has(newFavKey)) {
        seenFavKeys.add(newFavKey)
        if (firstOnlinePos >= 0 && firstOnlinePos <= alignedFavorites.length) {
          alignedFavorites.splice(firstOnlinePos, 0, canonicalTarget)
        } else {
          alignedFavorites.push(canonicalTarget)
        }
      }
      if (targetAddedAt > 0) favMeta[newFavKey] = { addedAt: targetAddedAt, track: targetSnapshot }
      else if (existingNewMeta) favMeta[newFavKey] = { ...existingNewMeta, track: targetSnapshot }
    } else if (onlineMatchedFavorites.length && localFavoriteCount > 0) {
      // 本地条目已存在：旧在线条目折叠进本地收藏。这里只写“精确键删除”而不带 track 快照，
      // 否则同步合并时该墓碑会按同曲镜像匹配到保留下来的本地收藏并把本地收藏一并删掉。
      for (const { fav, oldFavKey } of onlineMatchedFavorites) {
        const entry = favMeta[oldFavKey]
        favMeta[oldFavKey] = {
          addedAt: entry?.addedAt || targetAddedAt || 0,
          removedAt: now
        }
        void fav
      }
      if (favMeta[newFavKey] && newFavKey !== favoriteKey(alignedFavorites.find((f) => f.source === 'local') || canonicalTarget)) {
        const entry = favMeta[newFavKey]
        if (!entry.removedAt || entry.removedAt < now) {
          favMeta[newFavKey] = {
            addedAt: entry.addedAt || targetAddedAt || 0,
            removedAt: now
          }
        }
      }
    }

    // 歌单：同一首歌的条目也统一切到选定音源并去重，播放队列/歌单跨端始终一致
    let playlistsChanged = false
    const alignedPlaylists = state.playlists.map((p) => {
      let changed = false
      const oldPics = new Set<string>()
      const newPics = new Set<string>()
      const mapped = (p.tracks || []).map((t) => {
        if (!sameSong(t)) return t
        addAlias(favoriteKey(t))
        addAlias(songIdentityKey(t))
        if (t.source === 'local') {
          const updated = t.overrideKey === key ? t : { ...t, overrideKey: key }
          if (updated !== t) changed = true
          return updated
        }
        changed = true
        if (t.pic) oldPics.add(t.pic)
        if (canonicalTarget.pic) newPics.add(canonicalTarget.pic)
        return canonicalTarget
      })
      if (!changed) return p
      playlistsChanged = true
      const seen = new Set<string>()
      const tracks = mapped.filter((t) => {
        const k = `${t.source}:${t.id}:${t.mfPlatform || ''}`
        if (seen.has(k)) return false
        seen.add(k)
        return true
      })
      const cover = p.cover && oldPics.has(p.cover) && !newPics.has(p.cover) ? canonicalTarget.pic || null : p.cover
      return { ...p, tracks, cover, updatedAt: now }
    })

    // 最近播放：同一首歌替换成统一音源，按逻辑歌曲去重保留最新一条
    let historyChanged = false
    const historyByKey = new Map<string, HistoryEntry>()
    const historyOrder: string[] = []
    for (const entry of state.history) {
      let nextEntry = entry
      if (sameSong(entry.track)) {
        historyChanged = true
        addAlias(favoriteKey(entry.track))
        addAlias(songIdentityKey(entry.track))
        nextEntry = {
          ...entry,
          track:
            entry.track.source === 'local'
              ? entry.track.overrideKey === key
                ? entry.track
                : { ...entry.track, overrideKey: key }
              : canonicalTarget
        }
      }
      const logical = logicalSongKey(nextEntry.track, nextOverrides) || songIdentityKey(nextEntry.track) || nextEntry.id
      const existing = historyByKey.get(logical)
      if (!existing) {
        historyByKey.set(logical, nextEntry)
        historyOrder.push(logical)
      } else {
        // 本地文件播放记录优先保留本地文件曲目；时间/次数取较新记录
        const newer = nextEntry.playedAt > existing.playedAt ? nextEntry : existing
        const older = newer === nextEntry ? existing : nextEntry
        const track =
          newer.track.source === 'local'
            ? newer.track
            : older.track.source === 'local'
              ? older.track
              : newer.track
        historyByKey.set(logical, {
          ...newer,
          track,
          playCount: Math.max(existing.playCount || 1, nextEntry.playCount || 1)
        })
      }
    }
    const alignedHistory = historyChanged ? historyOrder.map((k) => historyByKey.get(k)!).filter(Boolean) : state.history

    // 封面/歌词/歌词偏移：把旧来源旧键上的手动元信息迁到当前逻辑键，换端后仍能命中
    const migrateMap = <T extends { updatedAt?: number }>(map: Record<string, T> | undefined): Record<string, T> | undefined => {
      if (!map) return map
      let changed = false
      const out: Record<string, T> = { ...map }
      for (const alias of aliasKeys) {
        const entry = out[alias]
        if (!entry) continue
        const existing = out[key]
        if (!existing || (entry.updatedAt || 0) > (existing.updatedAt || 0)) out[key] = entry
        delete out[alias]
        changed = true
      }
      return changed ? out : map
    }
    const coverOverrides = migrateMap(state.coverOverrides)
    const lyricOverrides = migrateMap(state.lyricOverrides)
    const lyricOffsets = migrateMap(state.lyricOffsets)

    set({
      sourceOverrides: nextOverrides,
      ...(matchedFavorite ? { favorites: alignedFavorites } : {}),
      ...(playlistsChanged ? { playlists: alignedPlaylists } : {}),
      ...(historyChanged ? { history: alignedHistory } : {}),
      ...(matchedFavorite ? { syncMeta: { ...(state.syncMeta || {}), favoriteMeta: favMeta } } : {}),
      ...(coverOverrides !== state.coverOverrides ? { coverOverrides } : {}),
      ...(lyricOverrides !== state.lyricOverrides ? { lyricOverrides } : {}),
      ...(lyricOffsets !== state.lyricOffsets ? { lyricOffsets } : {})
    })
    persistNow()
  },
  setLyricOffset: (track, offsetMs) => {
    const key = logicalSongKey(track, get().sourceOverrides) || songIdentityKey(track)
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
      metaUpdatedAt: now,
      trackMeta: {},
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
    const now = Date.now()
    set({
      playlists: get().playlists.map((p) =>
        p.id === id
          ? {
              ...p,
              name: name.trim() || p.name,
              description: description !== undefined ? description : p.description,
              cover: cover !== undefined ? cover : p.cover,
              updatedAt: now,
              metaUpdatedAt: now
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
    const now = Date.now()
    const sourceOverrides = get().sourceOverrides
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
        const trackMeta = { ...(p.trackMeta || {}) }
        for (const t of fresh) {
          const key = playlistTrackEventKey(t, sourceOverrides)
          if (key) trackMeta[key] = { addedAt: now }
        }
        return {
          ...p,
          tracks: [...p.tracks, ...fresh],
          cover: p.cover || fresh.find((t) => t.pic)?.pic || null,
          updatedAt: now,
          trackMeta
        }
      })
    })
    schedulePersist()
    return added
  },
  removeFromPlaylist: (playlistId, trackId) => {
    const now = Date.now()
    const sourceOverrides = get().sourceOverrides
    set({
      playlists: get().playlists.map((p) => {
        if (p.id !== playlistId) return p
        const removed = p.tracks.filter((t) => t.id === trackId)
        const trackMeta = { ...(p.trackMeta || {}) }
        for (const t of removed) {
          const key = playlistTrackEventKey(t, sourceOverrides)
          if (key) trackMeta[key] = { ...(trackMeta[key] || {}), removedAt: now }
        }
        return { ...p, tracks: p.tracks.filter((t) => t.id !== trackId), updatedAt: now, trackMeta }
      })
    })
    schedulePersist()
  },
  removeFromPlaylistMany: (playlistId, trackIds) => {
    if (!trackIds.length) return
    const ids = new Set(trackIds)
    const now = Date.now()
    const sourceOverrides = get().sourceOverrides
    set({
      playlists: get().playlists.map((p) => {
        if (p.id !== playlistId) return p
        const removed = p.tracks.filter((t) => ids.has(t.id))
        const trackMeta = { ...(p.trackMeta || {}) }
        for (const t of removed) {
          const key = playlistTrackEventKey(t, sourceOverrides)
          if (key) trackMeta[key] = { ...(trackMeta[key] || {}), removedAt: now }
        }
        return { ...p, tracks: p.tracks.filter((t) => !ids.has(t.id)), updatedAt: now, trackMeta }
      })
    })
    schedulePersist()
  },
  dedupePlaylist: (playlistId, indices) => {
    const playlists = get().playlists
    const playlist = playlists.find((p) => p.id === playlistId)
    if (!playlist || playlist.tracks.length < 2) return 0
    const localTracks = get().localTracks || []
    const plan = buildDuplicateCleanupPlan(playlist.tracks, {
      preferKeep: (track) => duplicateKeepPriority(track, localTracks)
    })
    const allowed = new Set(plan.duplicateIndices)
    const targets = new Set(
      (Array.isArray(indices) ? indices : plan.duplicateIndices).filter((index) => allowed.has(index))
    )
    if (!targets.size) return 0
    const removed = playlist.tracks.filter((_, index) => targets.has(index))
    const tracks = playlist.tracks.filter((_, index) => !targets.has(index))
    const now = Date.now()
    const sourceOverrides = get().sourceOverrides
    const trackMeta = { ...(playlist.trackMeta || {}) }
    for (const t of removed) {
      const key = playlistTrackEventKey(t, sourceOverrides)
      if (key) trackMeta[key] = { ...(trackMeta[key] || {}), removedAt: now }
    }
    set({
      playlists: playlists.map((p) =>
        p.id === playlistId ? { ...p, tracks, updatedAt: now, trackMeta } : p
      )
    })
    schedulePersist()
    return targets.size
  },
  importPlaylist: (online) => {
    const now = Date.now()
    const minOrder = Math.min(0, ...get().playlists.map((p) => p.order ?? 0))
    const sourceOverrides = get().sourceOverrides
    const importedTracks = [...(online.tracks || [])]
    const trackMeta = {}
    for (const t of importedTracks) {
      const key = playlistTrackEventKey(t, sourceOverrides)
      if (key) (trackMeta as Record<string, { addedAt: number }>)[key] = { addedAt: now }
    }
    const playlist: UserPlaylist = {
      id: uid('pl'),
      name: online.name || '导入歌单',
      description: online.description || `导入自网易云歌单 ${online.id}`,
      cover: online.cover || online.tracks?.find((t) => t.pic)?.pic || null,
      tracks: importedTracks,
      createdAt: now,
      updatedAt: now,
      metaUpdatedAt: now,
      trackMeta,
      order: minOrder - 1,
      orderUpdatedAt: now
    }
    set({ playlists: [playlist, ...get().playlists] })
    schedulePersist()
    return playlist.id
  },
  addHistory: (track) => {
    const now = Date.now()
    const state = get()
    const list = state.history
    const sourceOverrides = state.sourceOverrides
    const canonical = applySourceOverride(track, sourceOverrides)
    const logical = logicalSongKey(canonical, sourceOverrides) || songIdentityKey(canonical)
    // 同一首歌换音源后逻辑身份不变：更新原历史条目而不是另起一条，避免跨端合并出现重复历史
    const existing = list.find(
      (h) =>
        (h.track.id === canonical.id && h.track.source === canonical.source) ||
        Boolean(logical && (logicalSongKey(h.track, sourceOverrides) || songIdentityKey(h.track)) === logical)
    )
    let next: HistoryEntry[]
    if (existing) {
      const updated: HistoryEntry = {
        ...existing,
        track: canonical,
        playedAt: now,
        playCount: Math.max(1, existing.playCount || 1) + 1
      }
      next = [updated, ...list.filter((h) => h !== existing)]
    } else {
      next = [{ id: uid('hist'), track: canonical, playedAt: now, playCount: 1 }, ...list]
    }
    const todayKey = localDateKey(now)
    const daily = sanitizeDailyPlays(state.dailyPlays)
    daily[todayKey] = Math.min(100000, (daily[todayKey] || 0) + 1)
    const recentKeys = Object.keys(daily).sort()
    if (recentKeys.length > 31) {
      for (const key of recentKeys.slice(0, recentKeys.length - 31)) delete daily[key]
    }
    set({ history: next.slice(0, 300), dailyPlays: daily })
    schedulePersist()
  },
  removeHistory: (id) => {
    const state = get()
    const entry = state.history.find((h) => h.id === id)
    const meta = state.syncMeta || {}
    const historyRemoved = { ...(meta.historyRemoved || {}) }
    if (entry) {
      const key = logicalSongKey(entry.track, state.sourceOverrides) || songIdentityKey(entry.track)
      if (key) historyRemoved[key] = Math.max(historyRemoved[key] || 0, Date.now())
    }
    set({
      history: state.history.filter((h) => h.id !== id),
      syncMeta: { ...meta, historyRemoved }
    })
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
    const state = get()
    const meta = state.syncMeta || {}
    const next = [q, ...state.searchHistory.filter((k) => k !== q)].slice(0, 12)
    const searchHistoryMeta = { ...(meta.searchHistoryMeta || {}) }
    searchHistoryMeta[q] = { addedAt: Date.now(), removedAt: 0 }
    const trimmedMeta = Object.fromEntries(
      Object.entries(searchHistoryMeta)
        .sort(([, a], [, b]) => Math.max(b.addedAt || 0, b.removedAt || 0) - Math.max(a.addedAt || 0, a.removedAt || 0))
        .slice(0, 200)
    )
    set({ searchHistory: next, syncMeta: { ...meta, searchHistoryMeta: trimmedMeta } })
    schedulePersist()
  },
  removeSearchHistory: (keyword) => {
    const state = get()
    const meta = state.syncMeta || {}
    const searchHistoryMeta = { ...(meta.searchHistoryMeta || {}) }
    searchHistoryMeta[keyword] = { ...(searchHistoryMeta[keyword] || {}), removedAt: Date.now() }
    set({
      searchHistory: state.searchHistory.filter((k) => k !== keyword),
      syncMeta: { ...meta, searchHistoryMeta }
    })
    schedulePersist()
  },
  clearSearchHistory: () => {
    const meta = get().syncMeta || {}
    set({
      searchHistory: [],
      syncMeta: { ...meta, searchHistoryClearedAt: Date.now(), searchHistoryMeta: {} }
    })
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
        online: old.online || t.online,
        downloadSource: old.downloadSource || t.downloadSource,
        overrideKey: old.overrideKey || t.overrideKey,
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
      localCleanupWhitelist: pruneLocalCleanupWhitelist(state.localCleanupWhitelist, merged),
      lastScanAt
    })
    schedulePersist()
  },
  applyLocalFileChanges: (upserted, removedPaths) => {
    const state = get()
    const removedKeys = new Set((removedPaths || []).map(localChangePathKey).filter(Boolean))
    const incoming = (Array.isArray(upserted) ? upserted : [])
      .filter((t) => t && t.source === 'local' && t.filePath)
      .map((t) => normalizeLocalTrackMeta(t))
    if (!removedKeys.size && !incoming.length) return { added: 0, updated: 0, removed: 0 }
    const incomingById = new Map<string, Track>()
    const incomingByPath = new Map<string, Track>()
    for (const t of incoming) {
      if (t.id) incomingById.set(t.id, t)
      const pk = localChangePathKey(t.filePath)
      if (pk) incomingByPath.set(pk, t)
    }
    const consumed = new Set<Track>()
    const nextTracks: Track[] = []
    let added = 0
    let updated = 0
    let removed = 0
    for (const old of state.localTracks) {
      if (old.source !== 'local') {
        nextTracks.push(old)
        continue
      }
      const pk = localChangePathKey(old.filePath)
      if (pk && removedKeys.has(pk)) {
        removed++
        continue
      }
      const match = (pk && incomingByPath.get(pk)) || incomingById.get(old.id)
      if (match) {
        consumed.add(match)
        nextTracks.push(mergeIncrementalLocalTrack(old, match))
        updated++
      } else {
        nextTracks.push(old)
      }
    }
    const fresh = incoming.filter((t) => !consumed.has(t))
    fresh.sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0))
    added = fresh.length
    const localTracks = [...fresh, ...nextTracks]
    const localFiles = removedKeys.size
      ? state.localFiles.filter((f) => !removedKeys.has(localChangePathKey(f)))
      : state.localFiles
    let localCleanupWhitelist = state.localCleanupWhitelist || {}
    if (removedKeys.size && Object.keys(localCleanupWhitelist).length) {
      const filteredWhitelist: Record<string, LocalCleanupWhitelistEntry> = {}
      for (const [key, entry] of Object.entries(localCleanupWhitelist)) {
        if (entry?.filePath && removedKeys.has(localChangePathKey(entry.filePath))) continue
        filteredWhitelist[key] = entry
      }
      localCleanupWhitelist = pruneLocalCleanupWhitelist(filteredWhitelist, localTracks)
    }
    // 只有修改/删除已有曲目时才重算收藏/歌单引用；纯新增（如新下载完成）不会产生任何旧引用，O(1) 完成。
    const changedExisting = updated > 0 || removed > 0
    if (!changedExisting && added === 0) return { added: 0, updated: 0, removed: 0 }
    const patch: Partial<LibraryState> = { localTracks, localFiles, localCleanupWhitelist }
    if (changedExisting) {
      patch.favorites = resolveLocalFavorites(state.favorites, localTracks)
      patch.playlists = resolvePlaylistsLocal(state.playlists, localTracks)
      patch.history = resolveHistoryLocal(state.history, localTracks)
    }
    set(patch)
    schedulePersist()
    return { added, updated, removed }
  },
  setLocalCleanupWhitelisted: (track, whitelisted) => {
    if (!track || track.source !== 'local') return
    const key = localCleanupTrackKey(track)
    if (!key) return
    const current = { ...(get().localCleanupWhitelist || {}) }
    if (whitelisted) {
      current[key] = {
        ...(track.filePath ? { filePath: track.filePath } : {}),
        ...(track.name ? { name: track.name } : {}),
        addedAt: current[key]?.addedAt || Date.now()
      }
    } else {
      delete current[key]
      if (track.id && track.id !== key) delete current[track.id]
      if (track.filePath) {
        const normalizedPath = localChangePathKey(track.filePath)
        for (const [k, entry] of Object.entries(current)) {
          if (entry?.filePath && localChangePathKey(entry.filePath) === normalizedPath) delete current[k]
        }
      }
    }
    set({ localCleanupWhitelist: current })
    schedulePersist()
  },
  upsertLocalTrack: (track) => {
    if (!track || track.source !== 'local' || !track.filePath) return
    const normalized = normalizeLocalTrackMeta(track)
    const state = get()
    const idx = state.localTracks.findIndex(
      (t) => t.source === 'local' && (t.filePath === normalized.filePath || t.id === normalized.id)
    )
    if (idx >= 0) {
      const old = state.localTracks[idx]
      const merged: Track = {
        ...normalized,
        pic: normalized.pic || old.pic || null,
        online: old.online || normalized.online,
        downloadSource: old.downloadSource || normalized.downloadSource,
        overrideKey: old.overrideKey || normalized.overrideKey,
        metaVerified: old.metaVerified || normalized.metaVerified
      }
      const localTracks = state.localTracks.map((t, i) => (i === idx ? merged : t))
      set({ localTracks })
    } else {
      // 新下载完成的曲目立即置顶显示，无需等待全量 MediaStore 扫描
      set({ localTracks: [normalized, ...state.localTracks] })
    }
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
    const localTracksAfterRemove = state.localTracks.filter((t) => t.id !== trackId)
    const localCleanupWhitelistAfterRemove = pruneLocalCleanupWhitelist(state.localCleanupWhitelist, localTracksAfterRemove)
    const removedForPlayback: Track = track || {
      id: trackId,
      name: '',
      artist: [],
      album: '',
      source: 'local'
    }
    if (!removeFromCollections) {
      set({
        localTracks: localTracksAfterRemove,
        localFiles: track?.filePath ? state.localFiles.filter((f) => f !== track.filePath) : state.localFiles,
        localCleanupWhitelist: localCleanupWhitelistAfterRemove
      })
      schedulePersist()
      notifyTracksRemoved([removedForPlayback])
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
      localTracks: localTracksAfterRemove,
      localFiles: track?.filePath ? state.localFiles.filter((f) => f !== track.filePath) : state.localFiles,
      localCleanupWhitelist: localCleanupWhitelistAfterRemove,
      favorites,
      playlists,
      history,
      syncMeta: removedFavorites.length ? { ...meta, favoriteMeta } : meta
    })
    schedulePersist()
    notifyTracksRemoved([removedForPlayback])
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
      localCleanupWhitelist:
        data.localCleanupWhitelist !== undefined
          ? pruneLocalCleanupWhitelist(sanitizeLocalCleanupWhitelist(data.localCleanupWhitelist), localTracks)
          : pruneLocalCleanupWhitelist(get().localCleanupWhitelist, localTracks),
      lastScanAt: data.lastScanAt ?? get().lastScanAt,
      syncMeta: { ...syncMeta, favoriteMeta: reconcileFavoriteMeta(favorites, syncMeta.favoriteMeta) },
      dailyPlays: data.dailyPlays ? sanitizeDailyPlays(data.dailyPlays) : get().dailyPlays
    })
    persistNow()
  },
  touchSettings: (keys) => {
    const meta = get().syncMeta || {}
    const now = Date.now()
    const nextSettingsMeta = { ...(meta.settingsMeta || {}) }
    if (Array.isArray(keys) && keys.length) {
      let changed = false
      for (const key of keys) {
        if (!SYNC_SETTING_KEY_SET.has(key)) continue
        nextSettingsMeta[key] = now
        changed = true
      }
      if (!changed) return
    } else {
      for (const key of SYNC_SETTING_KEYS) nextSettingsMeta[key] = now
    }
    set({ syncMeta: { ...meta, settingsUpdatedAt: now, settingsMeta: nextSettingsMeta } })
    schedulePersist()
  },
  enrichLocalTrack: (oldTrack, patch) => {
    if (oldTrack.source !== 'local') return
    const key = localSyncId(oldTrack)
    const same = (t: Track) => t.source === 'local' && localSyncId(t) === key
    const apply = (t: Track) => (same(t) ? { ...t, ...patch, overrideKey: t.overrideKey || patch.overrideKey, downloadSource: t.downloadSource || patch.downloadSource } : t)
    const state = get()
    const now = Date.now()
    const updatedTrack = { ...oldTrack, ...patch }
    const identityMoved = moveIdentityKeyedOverrides(state, oldTrack, updatedTrack)
    const overrides = { ...(identityMoved.lyricOverrides || state.lyricOverrides || {}) }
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
      ...(identityMoved.coverOverrides ? { coverOverrides: identityMoved.coverOverrides } : {}),
      ...(identityMoved.sourceOverrides ? { sourceOverrides: identityMoved.sourceOverrides } : {}),
      ...(identityMoved.lyricOffsets ? { lyricOffsets: identityMoved.lyricOffsets } : {}),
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
    // 云端占位曲目可能带逻辑身份 overrideKey、实际下载来源 downloadSource、online 关联或手动封面；
    // 替换成本地文件后必须继承这些缺失字段，不能因为本机扫描文件没有来源信息而丢失下载来源。
    const replacement: Track = inheritMissingSourceMeta(localTrack, oldTrack)
    let changed = false
    const favorites = state.favorites.map((t) => {
      if (!same(t)) return t
      changed = true
      return replacement
    })
    const playlists = state.playlists.map((p) => {
      let pChanged = false
      const tracks = p.tracks.map((t) => {
        if (!same(t)) return t
        pChanged = true
        changed = true
        return replacement
      })
      return pChanged ? { ...p, tracks, updatedAt: now } : p
    })
    const history = state.history.map((entry) => {
      if (!same(entry.track)) return entry
      changed = true
      return { ...entry, track: replacement }
    })
    if (!changed) return false
    const meta = state.syncMeta || {}
    const favoriteMeta = { ...(meta.favoriteMeta || {}) }
    const oldFavKey = favoriteKey(oldTrack)
    const newFavKey = favoriteKey(replacement)
    if (oldFavKey !== newFavKey && favoriteMeta[oldFavKey]) {
      favoriteMeta[newFavKey] = { ...favoriteMeta[oldFavKey], track: favoriteTrackSnapshot(replacement) }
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
  bindCloudTrack: (oldTrack, entry, options) => {
    if (!oldTrack || !entry) return
    const state = get()
    const oldSyncId = localSyncId(oldTrack)
    const cloudRef = { entryId: entry.id, contentHash: entry.contentHash, syncId: entry.syncId }
    const sameLocalIdentity = (t: Track): boolean => {
      if (!t || t.source !== 'local') return false
      if (t.cloud?.entryId === entry.id) return true
      if (t.cloud?.syncId && t.cloud.syncId === entry.syncId) return true
      if (localSyncId(t) === entry.syncId || localSyncId(t) === oldSyncId) return true
      if (oldTrack.source === 'local') {
        if (oldTrack.filePath && t.filePath && t.filePath === oldTrack.filePath) return true
        if (oldTrack.id && t.id === oldTrack.id && t.cloud?.entryId !== entry.id && !t.cloud?.syncId) return true
      }
      return false
    }
    const buildBound = (t: Track): Track => {
      const filePath =
        t.filePath || (oldTrack.source === 'local' && oldTrack.filePath ? oldTrack.filePath : undefined)
      const baseForMaterialize: Track = {
        ...t,
        cloud: cloudRef,
        ...(t.overrideKey || oldTrack.overrideKey ? { overrideKey: t.overrideKey || oldTrack.overrideKey } : {}),
        ...(t.manualCoverUrl || oldTrack.manualCoverUrl
          ? { manualCoverUrl: t.manualCoverUrl || oldTrack.manualCoverUrl }
          : {}),
        ...(t.online || oldTrack.online ? { online: t.online || oldTrack.online } : {}),
        ...(t.downloadSource || oldTrack.downloadSource
          ? { downloadSource: t.downloadSource || oldTrack.downloadSource }
          : {})
      }
      const materialized = materializeCloudTrack(entry, baseForMaterialize, {
        filePath,
        ...(t.pic && isLocalCoverUrl(t.pic) ? { pic: t.pic } : {})
      })
      return {
        ...materialized,
        // 本机仍保留真实本地文件/缓存路径；跨端同步时 toSyncLocalTrack 会剥离
        filePath,
        ...(t.overrideKey || oldTrack.overrideKey ? { overrideKey: t.overrideKey || oldTrack.overrideKey } : {}),
        ...(t.manualCoverUrl || oldTrack.manualCoverUrl
          ? { manualCoverUrl: t.manualCoverUrl || oldTrack.manualCoverUrl }
          : {}),
        ...(t.pic && isLocalCoverUrl(t.pic) && filePath ? { pic: t.pic } : {})
      }
    }
    const nextLocalTracks = state.localTracks.map((t) => {
      if (!sameLocalIdentity(t)) return t
      return {
        ...t,
        cloud: { ...(t.cloud || {}), ...cloudRef },
        ...(t.fileName ? {} : { fileName: entry.fileName || t.fileName })
      }
    })
    const favorites = state.favorites.map((t) => (sameLocalIdentity(t) ? buildBound(t) : t))
    const playlists = state.playlists.map((p) => {
      let changed = false
      const tracks = p.tracks.map((t) => {
        if (!sameLocalIdentity(t)) return t
        changed = true
        return buildBound(t)
      })
      return changed ? { ...p, updatedAt: Date.now(), tracks } : p
    })
    const history = state.history.map((h) =>
      sameLocalIdentity(h.track) ? { ...h, track: buildBound(h.track) } : h
    )
    const meta = state.syncMeta || {}
    const favoriteMeta = { ...(meta.favoriteMeta || {}) }
    const oldFavKey = favoriteKey(oldTrack)
    const newFavKey = favoriteKey(buildBound(oldTrack.source === 'local' ? oldTrack : { ...oldTrack, source: 'local' }))
    if (oldFavKey !== newFavKey) {
      if (favoriteMeta[oldFavKey]) {
        favoriteMeta[newFavKey] = favoriteMeta[oldFavKey]
        delete favoriteMeta[oldFavKey]
      }
    }
    const lyricOverrides = { ...(state.lyricOverrides || {}) }
    if (oldFavKey !== newFavKey && lyricOverrides[oldFavKey]) {
      lyricOverrides[newFavKey] = lyricOverrides[oldFavKey]
      delete lyricOverrides[oldFavKey]
    }
    set({
      localTracks: nextLocalTracks,
      favorites,
      playlists,
      history,
      syncMeta: { ...meta, favoriteMeta },
      lyricOverrides
    })
    if (!options?.deferPersist) {
      schedulePersist()
      requestCloudAutoSync?.()
    }
  },
  bindCloudTracks: (pairs, options) => {
    if (!pairs?.length) return
    type Binding = {
      oldTrack: Track
      entry: CloudMusicEntry
      cloudRef: NonNullable<Track['cloud']>
      oldSyncId: string
    }
    const bindings: Binding[] = pairs.map(({ track, entry }) => ({
      oldTrack: track,
      entry,
      cloudRef: { entryId: entry.id, contentHash: entry.contentHash, syncId: entry.syncId },
      oldSyncId: localSyncId(track)
    }))
    const byEntryId = new Map<string, Binding>()
    const bySyncId = new Map<string, Binding>()
    const byFilePath = new Map<string, Binding>()
    const byTrackId = new Map<string, Binding>()
    for (const b of bindings) {
      byEntryId.set(b.entry.id, b)
      bySyncId.set(b.entry.syncId, b)
      if (b.oldSyncId) bySyncId.set(b.oldSyncId, b)
      const oldPath = b.oldTrack.source === 'local' ? b.oldTrack.filePath : ''
      if (oldPath) byFilePath.set(oldPath, b)
      if (b.oldTrack.source === 'local' && b.oldTrack.id) byTrackId.set(b.oldTrack.id, b)
    }
    const findBinding = (t: Track): Binding | null => {
      if (!t || t.source !== 'local') return null
      if (t.cloud?.entryId) {
        const hit = byEntryId.get(t.cloud.entryId)
        if (hit) return hit
      }
      if (t.cloud?.syncId) {
        const hit = bySyncId.get(t.cloud.syncId)
        if (hit) return hit
      }
      const sid = localSyncId(t)
      if (sid) {
        const hit = bySyncId.get(sid)
        if (hit) return hit
      }
      if (t.filePath) {
        const hit = byFilePath.get(t.filePath)
        if (hit) return hit
      }
      if (t.id && !t.cloud?.entryId && !t.cloud?.syncId) {
        const hit = byTrackId.get(t.id)
        if (hit) return hit
      }
      return null
    }
    const state = get()
    const buildBound = (t: Track, b: Binding): Track => {
      const { oldTrack, entry, cloudRef } = b
      const filePath =
        t.filePath || (oldTrack.source === 'local' && oldTrack.filePath ? oldTrack.filePath : undefined)
      const baseForMaterialize: Track = {
        ...t,
        cloud: cloudRef,
        ...(t.overrideKey || oldTrack.overrideKey ? { overrideKey: t.overrideKey || oldTrack.overrideKey } : {}),
        ...(t.manualCoverUrl || oldTrack.manualCoverUrl
          ? { manualCoverUrl: t.manualCoverUrl || oldTrack.manualCoverUrl }
          : {}),
        ...(t.online || oldTrack.online ? { online: t.online || oldTrack.online } : {}),
        ...(t.downloadSource || oldTrack.downloadSource
          ? { downloadSource: t.downloadSource || oldTrack.downloadSource }
          : {})
      }
      const materialized = materializeCloudTrack(entry, baseForMaterialize, {
        filePath,
        ...(t.pic && isLocalCoverUrl(t.pic) ? { pic: t.pic } : {})
      })
      return {
        ...materialized,
        filePath,
        ...(t.overrideKey || oldTrack.overrideKey ? { overrideKey: t.overrideKey || oldTrack.overrideKey } : {}),
        ...(t.manualCoverUrl || oldTrack.manualCoverUrl
          ? { manualCoverUrl: t.manualCoverUrl || oldTrack.manualCoverUrl }
          : {}),
        ...(t.pic && isLocalCoverUrl(t.pic) && filePath ? { pic: t.pic } : {})
      }
    }
    const nextLocalTracks = state.localTracks.map((t) => {
      const b = findBinding(t)
      if (!b) return t
      return {
        ...t,
        cloud: { ...(t.cloud || {}), ...b.cloudRef },
        ...(t.fileName ? {} : { fileName: b.entry.fileName || t.fileName })
      }
    })
    const boundFavCache = new Map<Track, Track>()
    const boundFav = (t: Track): Track => {
      const b = findBinding(t)
      if (!b) return t
      const old = boundFavCache.get(t)
      if (old) return old
      const next = buildBound(t, b)
      boundFavCache.set(t, next)
      return next
    }
    const favorites = state.favorites.map(boundFav)
    const playlists = state.playlists.map((p) => {
      let changed = false
      const tracks = p.tracks.map((t) => {
        const b = findBinding(t)
        if (!b) return t
        changed = true
        return buildBound(t, b)
      })
      return changed ? { ...p, updatedAt: Date.now(), tracks } : p
    })
    const history = state.history.map((h) => {
      const b = findBinding(h.track)
      return b ? { ...h, track: buildBound(h.track, b) } : h
    })
    const meta = state.syncMeta || {}
    const favoriteMeta = { ...(meta.favoriteMeta || {}) }
    const lyricOverrides = { ...(state.lyricOverrides || {}) }
    for (const b of bindings) {
      const oldFavKey = favoriteKey(b.oldTrack)
      const fromTrack = b.oldTrack.source === 'local' ? b.oldTrack : { ...b.oldTrack, source: 'local' as const }
      const newFavKey = favoriteKey(buildBound(fromTrack, b))
      if (oldFavKey === newFavKey) continue
      if (favoriteMeta[oldFavKey]) {
        favoriteMeta[newFavKey] = favoriteMeta[oldFavKey]
        delete favoriteMeta[oldFavKey]
      }
      if (lyricOverrides[oldFavKey]) {
        lyricOverrides[newFavKey] = lyricOverrides[oldFavKey]
        delete lyricOverrides[oldFavKey]
      }
    }
    set({
      localTracks: nextLocalTracks,
      favorites,
      playlists,
      history,
      syncMeta: { ...meta, favoriteMeta },
      lyricOverrides
    })
    if (!options?.deferPersist) {
      schedulePersist()
      requestCloudAutoSync?.()
    }
  },
  replaceLocalTrack: (oldTrack, newTrack) => {
    if (oldTrack.source !== 'local' || newTrack.source === 'local') return
    const oldKey = localSyncId(oldTrack)
    const sameLocal = (t: Track) => t.source === 'local' && localSyncId(t) === oldKey
    const state = get()
    const now = Date.now()
    const logicalKey = logicalSongKey(oldTrack, state.sourceOverrides) || songIdentityKey(oldTrack)
    const legacyOnlineRef =
      !newTrack.downloadSource && !oldTrack.downloadSource && oldTrack.online && sameSourceTrackRef(oldTrack.online as any, newTrack)
        ? oldTrack.online
        : undefined
    const replacement: Track = {
      ...newTrack,
      ...(logicalKey ? { overrideKey: logicalKey } : {}),
      ...(newTrack.downloadSource
        ? { downloadSource: { ...newTrack.downloadSource } }
        : oldTrack.downloadSource
          ? { downloadSource: { ...oldTrack.downloadSource } }
          : legacyOnlineRef
            ? { downloadSource: { ...legacyOnlineRef } }
            : // 无来源记录的云端本地占位被自动在线匹配后，把解析结果固定成来源绑定并随云同步，
              // 其它端直接按 downloadSource 播放，不再重复搜索或退化为“仅原设备可用”
              { downloadSource: onlineRefFromTrack(newTrack) })
    }
    const favorites = state.favorites.map((t) => (sameLocal(t) ? replacement : t))
    const playlists = state.playlists.map((p) => {
      let changed = false
      const tracks = p.tracks.map((t) => {
        if (!sameLocal(t)) return t
        changed = true
        return replacement
      })
      return changed ? { ...p, tracks, updatedAt: now } : p
    })
    const history = state.history.map((entry) => (sameLocal(entry.track) ? { ...entry, track: replacement } : entry))
    const meta = state.syncMeta || {}
    const favoriteMeta = { ...(meta.favoriteMeta || {}) }
    const oldFavKey = favoriteKey(oldTrack)
    const newFavKey = favoriteKey(replacement)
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
    // 本地文件/本地收藏绑定的是本机实际音频，不能因为一次在线播放回退或临时换源被批量替换成在线条目
    if (oldTrack.source === 'local' && newTrack.source !== 'local') return false
    if (oldTrack.source === newTrack.source && oldTrack.id === newTrack.id) return false
    const same = (t: Track) =>
      t.source === oldTrack.source && (t.id === oldTrack.id || Boolean(oldTrack.url_id && t.url_id === oldTrack.url_id))
    const state = get()
    const now = Date.now()
    // 保留原曲逻辑身份：换源后标题/首位歌手写法可能略有变化，但封面、歌词、歌词偏移仍按原歌查找
    const logicalKey = logicalSongKey(oldTrack, state.sourceOverrides) || songIdentityKey(oldTrack)
    const replacement: Track = logicalKey ? { ...newTrack, overrideKey: logicalKey } : newTrack
    let changed = false
    const favorites = state.favorites.map((t) => {
      if (!same(t)) return t
      changed = true
      return replacement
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
        if (replacement.pic) newPics.add(replacement.pic)
        return replacement
      })
      if (!pChanged) return p
      const cover = p.cover && oldPics.has(p.cover) && !newPics.has(p.cover) ? replacement.pic || null : p.cover
      return { ...p, tracks, cover, updatedAt: now }
    })
    const history = state.history.map((entry) => {
      if (!same(entry.track)) return entry
      changed = true
      return { ...entry, track: replacement }
    })
    if (!changed) return false
    const meta = state.syncMeta || {}
    const favoriteMeta = { ...(meta.favoriteMeta || {}) }
    const oldFavKey = favoriteKey(oldTrack)
    const newFavKey = favoriteKey(replacement)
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
    const merged = (t: Track): Track => {
      const newSourceRef =
        newTrack.downloadSource ||
        (newTrack.online && newTrack.online.source !== 'local' ? newTrack.online : undefined)
      return {
        ...newTrack,
        overrideKey: newTrack.overrideKey || t.overrideKey,
        pic: newTrack.pic || t.pic || null,
        // 新下载文件的实际来源优先；旧值只在新任务没有来源信息时兜底
        online: newSourceRef || newTrack.online || t.online,
        ...(newSourceRef
          ? { downloadSource: { ...newSourceRef } }
          : t.downloadSource
            ? { downloadSource: t.downloadSource }
            : {})
      }
    }
    const nextFavorites = state.favorites.map((t) => (matches(t) ? merged(t) : t))
    const favorites = dedupeSameTracksStrict(nextFavorites)
    const now = Date.now()
    const newSourceRef =
      newTrack.downloadSource ||
      (newTrack.online && newTrack.online.source !== 'local' ? newTrack.online : undefined)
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
    const reboundLocal: Track =
      newSourceRef && !newTrack.downloadSource ? { ...newTrack, downloadSource: { ...newSourceRef } } : newTrack
    if (reboundLocal.filePath && !localTracks.some((t) => t.filePath === reboundLocal.filePath)) {
      localTracks.push(reboundLocal)
    }
    const syncMeta = state.syncMeta || {}
    const oldLogical =
      newTrack.overrideKey ||
      (oldTrack ? logicalSongKey(oldTrack, state.sourceOverrides) || songIdentityKey(oldTrack) : '') ||
      songIdentityKey(newTrack)
    const onlineTarget = oldLogical ? trackFromSourceRef(newTrack, newSourceRef, oldLogical) : null
    set({
      localTracks,
      favorites,
      playlists,
      history,
      ...(onlineTarget
        ? {
            sourceOverrides: {
              ...(state.sourceOverrides || {}),
              [oldLogical]: { track: onlineTarget, updatedAt: now }
            }
          }
        : {}),
      syncMeta: { ...syncMeta, favoriteMeta: reconcileFavoriteMeta(favorites, syncMeta.favoriteMeta) }
    })
    schedulePersist()
  },
  applySyncData: (data) => {
    const localTracks = get().localTracks
    const sourceOverrides = data.sourceOverrides || get().sourceOverrides || {}
    const mapTrack = (t: Track) => applyLibrarySourceOverride(t, sourceOverrides)
    const favorites = dedupeSameTracksStrict(
      resolveLocalFavorites(
        data.favorites.map(mapTrack),
        localTracks
      )
    )
    const playlists = resolvePlaylistsLocal(data.playlists, localTracks).map((p) => ({
      ...p,
      tracks: p.tracks.map(mapTrack)
    }))
    const history = resolveHistoryLocal(data.history, localTracks).map((e) => ({ ...e, track: mapTrack(e.track) }))
    const allTracks = [...favorites, ...playlists.flatMap((p) => p.tracks), ...history.map((e) => e.track), ...localTracks]
    const syncMeta = data.syncMeta || {}
    set({
      favorites,
      playlists,
      history,
      searchHistory: data.searchHistory,
      // resolveLocalFavorites 会把本机歌曲解析成真实本地曲目（id/元数据变化会换同步键），
      // 这里把 favoriteMeta 对齐到解析后的收藏键，保证添加时间与墓碑判定始终一致。
      syncMeta: { ...syncMeta, favoriteMeta: reconcileFavoriteMeta(favorites, syncMeta.favoriteMeta) },
      lyricOverrides: canonicalizeLyricOverrides(data.lyricOverrides, allTracks, sourceOverrides),
      coverOverrides: data.coverOverrides || get().coverOverrides || {},
      sourceOverrides,
      lyricOffsets: data.lyricOffsets || get().lyricOffsets || {},
      // 今日收听是设备本地计数，云同步历史时绝不能用远端记录覆盖
      dailyPlays: get().dailyPlays || {}
    })
    persistNow()
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      try {
        window.dispatchEvent(new CustomEvent('pulque:sync-data-applied'))
      } catch {
        // ignore event dispatch errors
      }
    }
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
