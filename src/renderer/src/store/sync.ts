import { create } from 'zustand'
import type {
  CoverOverride,
  FavoriteMetaEntry,
  HistoryEntry,
  LyricOffsetOverride,
  LyricOverride,
  Settings,
  SourceOverride,
  SyncConfigInput,
  SyncPayload,
  SyncStatus,
  SyncTestResult,
  SyncTombstones,
  Track,
  UserPlaylist
} from '@shared/types'
import { useLibraryStore } from './library'
import { useSettingsStore } from './settings'
import {
  buildFavoriteMetaIndex,
  favoriteAddedTime,
  favoriteTrackSnapshot,
  isFavoriteAddActive,
  isFavoriteRemovalActive,
  isSameFavoriteLoose,
  isSameTrack,
  localSyncId,
  toSyncHistory,
  toSyncLocalTrack,
  toSyncPlaylist
} from '@/lib/localSync'
import { normalizeText } from '@/lib/utils'
import { songIdentityKey } from '@shared/cover'
import { applySourceOverride } from './library'

const SYNC_SETTING_KEYS: (keyof Settings)[] = [
  'theme',
  'accent',
  'playQuality',
  'defaultQuality',
  'downloadConcurrency',
  'embedCover',
  'embedLyrics',
  'saveLrcFile',
  'autoPlayNext',
  'preferLocal',
  'desktopLyricFontSize',
  'desktopLyricColor',
  'desktopLyricOpacity',
  'desktopLyricShowTranslation',
  'reduceMotion',
  'showRightPanel',
  'autoResumeDownloads',
  'avatar',
  'displayName',
  'lyricsFontSize',
  'lyricsAutoScroll',
  'lyricColor',
  'playerBgEffect',
  'enabledSources',
  'musicFreeUrl',
  'aiLabEnabled',
  'aiBaseUrl',
  'aiModel'
]

function pickSettings(settings: Partial<Settings> | undefined): Partial<Settings> {
  const out: Partial<Settings> = {}
  if (!settings) return out
  for (const key of SYNC_SETTING_KEYS) {
    if (settings[key] !== undefined) {
      ;(out as any)[key] = settings[key]
    }
  }
  return out
}

function trackKey(track: Pick<Track, 'source' | 'id'>): string {
  return `${track.source}:${track.id}`
}

function favoriteTrackKey(track: Track): string {
  return track.source === 'local' ? localSyncId(track) : `${track.source}:${track.id}`
}

function canonicalTombstones(t: Partial<SyncTombstones> | undefined): SyncTombstones {
  const deleted = Object.fromEntries(
    Object.entries(t?.deletedPlaylists || {}).sort(([a], [b]) => a.localeCompare(b))
  )
  const favoriteMeta = Object.fromEntries(
    Object.entries(t?.favoriteMeta || {}).sort(([a], [b]) => a.localeCompare(b))
  )
  return {
    deletedPlaylists: deleted,
    favoriteMeta,
    historyClearedAt: t?.historyClearedAt || 0
  }
}

// 53-bit 同步指纹：只需要稳定的短摘要做“本地/云端是否一致”判断，
// 绝不能把整份 1.9MB 同步正文塞进 localStorage checkpoints。
function cyrb53(input: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

function fingerprint(payload: SyncPayload): string {
  const canonical = JSON.stringify({
    settingsUpdatedAt: payload.settingsUpdatedAt,
    data: {
      favorites: payload.data.favorites,
      playlists: payload.data.playlists,
      history: payload.data.history,
      searchHistory: payload.data.searchHistory,
      settings: pickSettings(payload.data.settings),
      lyricOverrides: Object.fromEntries(
        Object.entries(payload.data.lyricOverrides || {}).sort(([a], [b]) => a.localeCompare(b))
      ),
      coverOverrides: Object.fromEntries(
        Object.entries(payload.data.coverOverrides || {}).sort(([a], [b]) => a.localeCompare(b))
      ),
      sourceOverrides: Object.fromEntries(
        Object.entries(payload.data.sourceOverrides || {}).sort(([a], [b]) => a.localeCompare(b))
      ),
      lyricOffsets: Object.fromEntries(
        Object.entries(payload.data.lyricOffsets || {}).sort(([a], [b]) => a.localeCompare(b))
      )
    },
    tombstones: canonicalTombstones(payload.tombstones)
  })
  return cyrb53(canonical)
}

function buildLocalPayload(status: SyncStatus | null): SyncPayload {
  const lib = useLibraryStore.getState()
  const settings = useSettingsStore.getState().settings
  const meta = lib.syncMeta || {}
  const favorites = lib.favorites.map(toSyncLocalTrack)
  const favoriteMeta: Record<string, FavoriteMetaEntry> = {}
  for (const [key, value] of Object.entries(meta.favoriteMeta || {})) {
    if (key.startsWith('local:') && !key.startsWith('local:sync:')) continue
    favoriteMeta[key] = value
  }
  for (const fav of lib.favorites) {
    if (fav.source === 'local') {
      const key = localSyncId(fav)
      if (!favoriteMeta[key]) favoriteMeta[key] = { addedAt: 0 }
    }
  }
  return {
    version: 1,
    updatedAt: Date.now(),
    deviceId: status?.config.deviceId || 'local',
    deviceName: status?.config.deviceName,
    settingsUpdatedAt: meta.settingsUpdatedAt || 0,
    data: {
      favorites,
      playlists: lib.playlists.map(toSyncPlaylist),
      history: toSyncHistory(lib.history),
      searchHistory: lib.searchHistory,
      settings: pickSettings(settings),
      lyricOverrides: lib.lyricOverrides || {},
      coverOverrides: lib.coverOverrides || {},
      sourceOverrides: lib.sourceOverrides || {},
      lyricOffsets: lib.lyricOffsets || {}
    },
    tombstones: {
      deletedPlaylists: meta.deletedPlaylists || {},
      favoriteMeta,
      historyClearedAt: meta.historyClearedAt
    }
  }
}

function mergeFavoriteMeta(
  local: Record<string, FavoriteMetaEntry>,
  remote: Record<string, FavoriteMetaEntry>
): Record<string, FavoriteMetaEntry> {
  const out: Record<string, FavoriteMetaEntry> = { ...local }
  for (const [key, r] of Object.entries(remote)) {
    const l = out[key]
    if (!l) {
      out[key] = r
      continue
    }
    const lt = Math.max(l.addedAt || 0, l.removedAt || 0)
    const rt = Math.max(r.addedAt || 0, r.removedAt || 0)
    if (rt > lt) out[key] = r
  }
  return out
}

export function mergePayloads(
  local: SyncPayload,
  remote: SyncPayload
): { payload: SyncPayload; settingsFromRemote: boolean } {
  const deletedPlaylists: Record<string, number> = { ...(local.tombstones.deletedPlaylists || {}) }
  for (const [id, ts] of Object.entries(remote.tombstones.deletedPlaylists || {})) {
    if (!deletedPlaylists[id] || ts > deletedPlaylists[id]) deletedPlaylists[id] = ts
  }
  const favoriteMeta = mergeFavoriteMeta(
    local.tombstones.favoriteMeta || {},
    remote.tombstones.favoriteMeta || {}
  )
  const historyClearedAt = Math.max(local.tombstones.historyClearedAt || 0, remote.tombstones.historyClearedAt || 0) || undefined

  // Playlists: union by id, newer updatedAt wins, tombstones remove older deletions
  const playlistMap = new Map<string, UserPlaylist>()
  for (const p of local.data.playlists || []) playlistMap.set(p.id, p)
  for (const p of remote.data.playlists || []) {
    const existing = playlistMap.get(p.id)
    if (!existing) {
      playlistMap.set(p.id, p)
      continue
    }
    const base = p.updatedAt > existing.updatedAt ? p : existing
    const orderSource = (p.orderUpdatedAt || 0) > (existing.orderUpdatedAt || 0) ? p : existing
    playlistMap.set(p.id, {
      ...base,
      order: orderSource.order ?? base.order,
      orderUpdatedAt: orderSource.orderUpdatedAt ?? base.orderUpdatedAt
    })
  }
  const playlists = [...playlistMap.values()]
    .filter((p) => !(deletedPlaylists[p.id] && deletedPlaylists[p.id] > p.updatedAt))
    .sort((a, b) => {
      const ao = a.order ?? Number.MAX_SAFE_INTEGER
      const bo = b.order ?? Number.MAX_SAFE_INTEGER
      if (ao !== bo) return ao - bo
      return b.updatedAt - a.updatedAt
    })
    .map(toSyncPlaylist)

  // Favorites: union by key, then apply add/remove events by time.
  // 规则（收藏一致性，修改前先看 tests/unit/sync-favorites.test.ts）：
  // 1. 同键：addedAt 与 removedAt 谁晚谁生效（mergeFavoriteMeta 已处理）。
  // 2. 跨键（同歌换了文件/音质/来源，本地歌曲元数据被补全后 localSyncId 会变）：
  //    只有“取消时间晚于这首歌最近一次收藏时间”的墓碑才能删除收藏；
  //    反之，较新的收藏会把旧墓碑标记为已覆盖，以后不再误删。
  // 3. 自愈：元数据里最后一次事件是“收藏”（带曲目快照）但收藏列表里没有这首歌
  //    （历史版本合并 bug 丢过收藏），且没有更新的取消记录时，恢复这条收藏。
  // Manual cover / source overrides: per-song cloud data, newest updatedAt wins.
  const coverOverrides: Record<string, CoverOverride> = { ...(local.data.coverOverrides || {}) }
  for (const [key, value] of Object.entries(remote.data.coverOverrides || {})) {
    if (!value || typeof value !== 'object') continue
    const existing = coverOverrides[key]
    if (!existing || (value.updatedAt || 0) > (existing.updatedAt || 0)) coverOverrides[key] = value
  }
  const sourceOverrides: Record<string, SourceOverride> = { ...(local.data.sourceOverrides || {}) }
  for (const [key, value] of Object.entries(remote.data.sourceOverrides || {})) {
    if (!value || !value.track) continue
    const existing = sourceOverrides[key]
    if (!existing || (value.updatedAt || 0) > (existing.updatedAt || 0)) sourceOverrides[key] = value
  }
  // 每首歌的歌词快慢调整：同为歌曲元信息，按 updatedAt 最新者生效（0 复位记录也参与合并）
  const lyricOffsets: Record<string, LyricOffsetOverride> = { ...(local.data.lyricOffsets || {}) }
  for (const [key, value] of Object.entries(remote.data.lyricOffsets || {})) {
    if (!value || typeof value.offsetMs !== 'number') continue
    const existing = lyricOffsets[key]
    if (!existing || (value.updatedAt || 0) > (existing.updatedAt || 0)) lyricOffsets[key] = value
  }
  const canonicalTrack = (track: Track): Track => applySourceOverride(track, sourceOverrides)

  const favMap = new Map<string, Track>()
  for (const t of local.data.favorites || []) {
    const c = canonicalTrack(t)
    favMap.set(favoriteTrackKey(c), c)
  }
  for (const t of remote.data.favorites || []) {
    const c = canonicalTrack(t)
    const key = favoriteTrackKey(c)
    if (!favMap.has(key)) favMap.set(key, c)
  }

  const mergedFavoriteMeta: Record<string, FavoriteMetaEntry> = { ...favoriteMeta }
  const metaIndex = buildFavoriteMetaIndex(mergedFavoriteMeta)

  // 同时按歌名与歌手名建索引：本地文件歌名/歌手写反时，取消墓碑仍要能找到云端旧收藏。
  const favNameIndex = new Map<string, string[]>()
  const indexFavorite = (key: string, track: Track) => {
    const tokens = new Set<string>()
    const name = normalizeText(track.name)
    if (name) tokens.add(name)
    const artistTokens = (track.artist || []).map(normalizeText).filter(Boolean)
    for (const a of artistTokens) tokens.add(a)
    if (artistTokens.length > 1) tokens.add(artistTokens.join(' '))
    for (const token of tokens) {
      const list = favNameIndex.get(token)
      if (list) list.push(key)
      else favNameIndex.set(token, [key])
    }
  }
  for (const [key, track] of favMap) indexFavorite(key, track)
  const looseFavoriteKeys = (track: Track, skipKey?: string): string[] => {
    const tokens = new Set<string>()
    const name = normalizeText(track.name)
    if (name) tokens.add(name)
    const artistTokens = (track.artist || []).map(normalizeText).filter(Boolean)
    for (const a of artistTokens) tokens.add(a)
    if (artistTokens.length > 1) tokens.add(artistTokens.join(' '))
    const out: string[] = []
    for (const token of tokens) {
      for (const key of favNameIndex.get(token) || []) {
        if (key === skipKey || out.includes(key)) continue
        const fav = favMap.get(key)
        if (fav && isSameTrack(fav, track)) out.push(key)
      }
    }
    return out
  }

  // Self-heal lost favorites from their last "add" event snapshot.
  const activeAddEvents = Object.entries(mergedFavoriteMeta)
    .filter(([, m]) => m && isFavoriteAddActive(m) && m.track)
    .sort(([, a], [, b]) => (a.addedAt || 0) - (b.addedAt || 0))
  const activeRemovals = Object.entries(mergedFavoriteMeta).filter(([, m]) => m && isFavoriteRemovalActive(m) && m.track)
  for (const [key, entry] of activeAddEvents) {
    const track = entry.track as Track
    if (looseFavoriteKeys(track, key).some((k) => favMap.has(k)) || favMap.has(key)) continue
    const addedAt = entry.addedAt || 0
    const newerRemoval = activeRemovals.some(
      ([rk, rm]) => rk !== key && (rm.removedAt || 0) > addedAt && isSameFavoriteLoose(track, rm.track)
    )
    if (newerRemoval) continue
    const healed = toSyncLocalTrack(track)
    const healedKey = favoriteTrackKey(healed)
    if (favMap.has(healedKey)) continue
    favMap.set(healedKey, healed)
    indexFavorite(healedKey, healed)
  }

  // Apply removal tombstones. A removal only wins over favorites that were added before it.
  const supersededAdds: Record<string, number> = {}
  for (const [key, meta] of Object.entries(mergedFavoriteMeta)) {
    if (!isFavoriteRemovalActive(meta)) continue
    const removedAt = meta.removedAt as number
    const mirrorKeys = meta.track
      ? [...new Set([...looseFavoriteKeys(meta.track, key), ...(favMap.has(key) ? [key] : [])])]
      : favMap.has(key)
        ? [key]
        : []
    let newerAdd = 0
    for (const fk of mirrorKeys) {
      const fav = favMap.get(fk)
      if (!fav) continue
      const addedAt = favoriteAddedTime(mergedFavoriteMeta, fav, fk, metaIndex)
      if (addedAt > removedAt) newerAdd = Math.max(newerAdd, addedAt)
    }
    if (newerAdd) {
      supersededAdds[key] = newerAdd
      continue
    }
    const removedSnapshots: Array<{ key: string; track: Track }> = []
    if (favMap.has(key)) removedSnapshots.push({ key, track: favMap.get(key) as Track })
    if (meta.track) {
      for (const fk of looseFavoriteKeys(meta.track, key)) {
        const fav = favMap.get(fk)
        if (fav) removedSnapshots.push({ key: fk, track: fav })
      }
    }
    for (const item of removedSnapshots) {
      favMap.delete(item.key)
      // 取消墓碑的键和新设备解析出的键可能因歌名/歌手写反而不同：
      // 在真正删掉收藏的那个键上也补一份同时间墓碑，避免下次合并再从旧添加事件自愈回来。
      if (item.key !== key) {
        const existing = mergedFavoriteMeta[item.key]
        mergedFavoriteMeta[item.key] = {
          addedAt: existing?.addedAt || 0,
          removedAt,
          track: favoriteTrackSnapshot(item.track)
        }
      }
    }
  }
  for (const [key, addedAt] of Object.entries(supersededAdds)) {
    const meta = mergedFavoriteMeta[key]
    if (meta) mergedFavoriteMeta[key] = { ...meta, addedAt }
  }

  // Keep every surviving favorite's own add time recorded so later merges stay stable.
  const alignedIndex = buildFavoriteMetaIndex(mergedFavoriteMeta)
  for (const [key, fav] of favMap) {
    const own = mergedFavoriteMeta[key]
    if (isFavoriteAddActive(own)) continue
    const addedAt = favoriteAddedTime(mergedFavoriteMeta, fav, key, alignedIndex)
    if (addedAt && (!own || !isFavoriteRemovalActive(own))) {
      mergedFavoriteMeta[key] = { ...(own || {}), addedAt }
    }
  }

  const favorites = [...favMap.values()].map(toSyncLocalTrack)

  // History: union by track, newest playedAt wins, playCount max, respect clear timestamp
  const histMap = new Map<string, HistoryEntry>()
  const addHistory = (entry: HistoryEntry) => {
    if (historyClearedAt && entry.playedAt <= historyClearedAt) return
    const mapped: HistoryEntry = { ...entry, track: canonicalTrack(entry.track) }
    const key = trackKey(mapped.track)
    const existing = histMap.get(key)
    if (!existing) {
      histMap.set(key, mapped)
      return
    }
    const newer = mapped.playedAt > existing.playedAt ? mapped : existing
    histMap.set(key, {
      ...newer,
      id: existing.id,
      playedAt: Math.max(existing.playedAt, mapped.playedAt),
      playCount: Math.max(existing.playCount || 1, mapped.playCount || 1)
    })
  }
  for (const e of local.data.history || []) addHistory(e)
  for (const e of remote.data.history || []) addHistory(e)
  const history = toSyncHistory([...histMap.values()].sort((a, b) => b.playedAt - a.playedAt).slice(0, 300))

  // Search history: union, local first, cap 12
  const searchHistory = [...new Set([...(local.data.searchHistory || []), ...(remote.data.searchHistory || [])])].slice(0, 12)

  // Settings: newer settingsUpdatedAt wins for syncable keys
  const localSettingsAt = local.settingsUpdatedAt || 0
  const remoteSettingsAt = remote.settingsUpdatedAt || 0
  const settingsFromRemote = remoteSettingsAt > localSettingsAt
  const localSettings = pickSettings(local.data.settings)
  const remoteSettings = pickSettings(remote.data.settings)
  const settings = settingsFromRemote
    ? { ...localSettings, ...remoteSettings }
    : { ...remoteSettings, ...localSettings }
  const settingsUpdatedAt = Math.max(localSettingsAt, remoteSettingsAt)

  const lyricOverrides: Record<string, LyricOverride> = {}
  const localOverrides = local.data.lyricOverrides || {}
  const remoteOverrides = remote.data.lyricOverrides || {}
  for (const [key, value] of Object.entries(localOverrides)) {
    if (value && value.lyric) lyricOverrides[key] = value
  }
  for (const [key, value] of Object.entries(remoteOverrides)) {
    if (!value || !value.lyric) continue
    const existing = lyricOverrides[key]
    if (!existing || (value.updatedAt || 0) > (existing.updatedAt || 0)) lyricOverrides[key] = value
  }

  const mergedPlaylists = playlists.map((p) => {
    let changed = false
    const tracks = (p.tracks || []).map((t) => {
      const c = canonicalTrack(t)
      if (c !== t) changed = true
      return c
    })
    return changed ? { ...p, tracks } : p
  })

  return {
    payload: {
      version: 1,
      updatedAt: Date.now(),
      deviceId: local.deviceId,
      deviceName: local.deviceName,
      settingsUpdatedAt,
      data: {
        favorites,
        playlists: mergedPlaylists,
        history,
        searchHistory,
        settings,
        lyricOverrides,
        coverOverrides,
        sourceOverrides,
        lyricOffsets
      },
      tombstones: { deletedPlaylists, favoriteMeta: mergedFavoriteMeta, historyClearedAt }
    },
    settingsFromRemote
  }
}

function applyPayload(payload: SyncPayload, settingsFromRemote: boolean): void {
  useLibraryStore.getState().applySyncData({
    favorites: payload.data.favorites || [],
    playlists: payload.data.playlists || [],
    history: payload.data.history || [],
    searchHistory: payload.data.searchHistory || [],
    syncMeta: {
      settingsUpdatedAt: payload.settingsUpdatedAt || 0,
      deletedPlaylists: payload.tombstones.deletedPlaylists || {},
      favoriteMeta: payload.tombstones.favoriteMeta || {},
      historyClearedAt: payload.tombstones.historyClearedAt
    },
    lyricOverrides: payload.data.lyricOverrides || {},
    coverOverrides: payload.data.coverOverrides || {},
    sourceOverrides: payload.data.sourceOverrides || {},
    lyricOffsets: payload.data.lyricOffsets || {}
  })
  if (settingsFromRemote) {
    useSettingsStore.getState().applyRemote(pickSettings(payload.data.settings))
  }
}

function clearLocalCloudData(): void {
  useLibraryStore.getState().applySyncData({
    favorites: [],
    playlists: [],
    history: [],
    searchHistory: [],
    syncMeta: {
      settingsUpdatedAt: 0,
      deletedPlaylists: {},
      favoriteMeta: {},
      historyClearedAt: 0
    },
    lyricOverrides: {},
    coverOverrides: {},
    sourceOverrides: {},
    lyricOffsets: {}
  })
  // 清理完旧账号数据后恢复默认设置，再由新账号云端数据覆盖
  useSettingsStore.getState().reset()
  // 播放队列属于旧账号的聆听上下文，切换账号时一并停止并清空，避免串号残留。
  // 动态导入避免 sync / player / library 在测试环境下加载音频引擎产生循环依赖。
  void import('./player')
    .then(({ usePlayerStore }) => usePlayerStore.getState().clearQueue())
    .catch(() => undefined)
}

let lastSyncedHash: string | null = null
let lastRemoteVersion = ''
let lastPullAt = 0
let checkpointScope = ''
let autoTimer: ReturnType<typeof setTimeout> | null = null
let pollTimer: ReturnType<typeof setTimeout> | null = null

const CHECKPOINT_KEY = 'qiyin_sync_checkpoint_v1'
// 冷启动后给本地库/设置恢复留出稳定时间：期间不排自动同步，也不做正文拉取
const AUTO_SYNC_BOOT_DELAY_MS = 45_000
const SYNC_MODULE_BOOT_AT = Date.now()
// 其他设备持续改云端时，自动同步最少间隔多久才做一次完整正文拉取
const AUTO_PULL_COOLDOWN_MS = 5 * 60_000

interface SyncCheckpoint {
  scope: string
  localHash: string
  remoteVersion: string
  lastPullAt?: number
}

function syncScopeOf(status: SyncStatus | null): string {
  const c = status?.config
  return `${c?.accountId || ''}|${c?.url || ''}|${c?.remotePath || ''}|${c?.username || ''}`
}

function hydrateCheckpoint(status: SyncStatus | null): void {
  const scope = syncScopeOf(status)
  if (checkpointScope === scope) return
  checkpointScope = scope
  lastSyncedHash = null
  lastRemoteVersion = ''
  lastPullAt = 0
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(CHECKPOINT_KEY) : null
    if (!raw) return
    const cp = JSON.parse(raw) as SyncCheckpoint
    if (cp && cp.scope === scope) {
      lastSyncedHash = cp.localHash || null
      lastRemoteVersion = cp.remoteVersion || ''
      lastPullAt = typeof cp.lastPullAt === 'number' ? cp.lastPullAt : 0
    }
  } catch {
    // ignore corrupted checkpoint
  }
}

function persistCheckpoint(): void {
  if (!checkpointScope) return
  try {
    if (typeof localStorage === 'undefined') return
    const cp: SyncCheckpoint = {
      scope: checkpointScope,
      localHash: lastSyncedHash || '',
      remoteVersion: lastRemoteVersion || '',
      lastPullAt
    }
    localStorage.setItem(CHECKPOINT_KEY, JSON.stringify(cp))
  } catch {
    // ignore storage quota errors
  }
}

function resetCheckpoint(): void {
  checkpointScope = ''
  lastSyncedHash = null
  lastRemoteVersion = ''
  lastPullAt = 0
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(CHECKPOINT_KEY)
  } catch {
    // ignore
  }
}

async function inspectRemoteMeta(): Promise<{ exists: boolean; version?: string } | null> {
  try {
    const api = window.pulque?.sync?.remoteMeta
    if (typeof api !== 'function') return null
    return await api()
  } catch {
    return null
  }
}

interface SyncState {
  status: SyncStatus | null
  syncing: boolean
  lastMessage: string
  loadStatus: () => Promise<SyncStatus>
  login: (input: { phone: string; password: string }) => Promise<{ status: SyncStatus; switched: boolean }>
  saveConfig: (input: SyncConfigInput) => Promise<SyncStatus>
  test: (input?: Partial<SyncConfigInput>) => Promise<SyncTestResult>
  syncNow: (
    mode: 'merge' | 'push' | 'pull',
    options?: { auto?: boolean; startup?: boolean }
  ) => Promise<{ ok: boolean; message: string }>
  logout: () => Promise<SyncStatus>
  scheduleAutoSync: () => void
  startAutoSync: () => () => void
}

export const useSyncStore = create<SyncState>((set, get) => ({
  status: null,
  syncing: false,
  lastMessage: '',

  loadStatus: async () => {
    const status = await window.pulque.sync.status()
    set({ status })
    return status
  },

  login: async (input) => {
    const result = await window.pulque.sync.login(input)
    if (result.switched) clearLocalCloudData()
    set({ status: result.status, lastMessage: '' })
    resetCheckpoint()
    return result
  },

  saveConfig: async (input) => {
    const status = await window.pulque.sync.saveConfig(input)
    set({ status })
    resetCheckpoint()
    return status
  },

  test: async (input) => {
    return window.pulque.sync.test(input)
  },

  syncNow: async (mode, options) => {
    if (get().syncing) return { ok: false, message: '正在同步中，请稍候' }
    // 必须在任何 await 之前占位，否则启动瞬间两个并发触发会同时通过上面的检查，
    // 各自拉取/上传完整同步文件，既费流量又会互相覆盖 checkpoint。
    set({ syncing: true, lastMessage: '' })
    try {
      let status = get().status
      if (!status) status = await get().loadStatus()
      if (!status.configured) {
        throw new Error('请先登录 PQ 云账号（账号 + 密码）')
      }
      hydrateCheckpoint(status)
      if (mode === 'push') {
        const local = buildLocalPayload(status)
        await window.pulque.sync.push(local)
        await window.pulque.sync.setLastSync(Date.now())
        const latest = await get().loadStatus()
        lastSyncedHash = fingerprint(buildLocalPayload(latest))
        const metaAfter = await inspectRemoteMeta()
        if (metaAfter?.exists && metaAfter.version) lastRemoteVersion = metaAfter.version
        persistCheckpoint()
        const message = '已上传到云端'
        set({ lastMessage: message })
        return { ok: true, message }
      }
      if (mode === 'pull') {
        const remote = await window.pulque.sync.pull()
        if (!remote.exists || !remote.payload) throw new Error('云端还没有同步数据')
        applyPayload(remote.payload, true)
        await window.pulque.sync.setLastSync(Date.now())
        const latest = await get().loadStatus()
        lastSyncedHash = fingerprint(buildLocalPayload(latest))
        const metaAfter = await inspectRemoteMeta()
        lastRemoteVersion = metaAfter?.exists && metaAfter.version ? metaAfter.version : ''
        persistCheckpoint()
        const message = '已从云端恢复数据'
        set({ lastMessage: message })
        return { ok: true, message }
      }
      // merge：先用 HEAD/PROPFIND 查云端版本，未变化时零正文下载。
      // 自动云同步仍然保留，而且每 90~150 秒轮询只消耗一个极小的元信息请求；
      // 只有云端真的被其他设备更新，或需要首次建立基线时才下载完整同步文件。
      const remoteMeta = await inspectRemoteMeta()
      const localNow = buildLocalPayload(status)
      const localFp = fingerprint(localNow)
      const localDirty = !lastSyncedHash || localFp !== lastSyncedHash
      if (remoteMeta && remoteMeta.exists && lastRemoteVersion && remoteMeta.version === lastRemoteVersion) {
        if (!localDirty) {
          await window.pulque.sync.setLastSync(Date.now())
          await get().loadStatus()
          const message = '已是最新，云端无变化'
          set({ lastMessage: message })
          return { ok: true, message }
        }
        // 云端没变、只有本地新增了改动：直接合并上传本地，无需先下载 1.9MB 再合并。
        await window.pulque.sync.push(localNow)
        await window.pulque.sync.setLastSync(Date.now())
        const latest = await get().loadStatus()
        lastSyncedHash = fingerprint(buildLocalPayload(latest))
        const metaAfter = await inspectRemoteMeta()
        if (metaAfter?.exists && metaAfter.version) lastRemoteVersion = metaAfter.version
        persistCheckpoint()
        const message = '同步完成，云端已更新'
        set({ lastMessage: message })
        return { ok: true, message }
      }
      // 其他设备在频繁改动云端但本地并无新改动时，自动同步对完整正文拉取做冷却，
      // 避免每次轮询/每次冷启动都下载整份 1~2MB 同步文件（手动同步不受限）。
      if (
        options?.auto &&
        !localDirty &&
        remoteMeta &&
        remoteMeta.exists &&
        lastPullAt &&
        Date.now() - lastPullAt < AUTO_PULL_COOLDOWN_MS
      ) {
        const message = '云端有更新，稍后自动同步'
        set({ lastMessage: message })
        return { ok: true, message }
      }
      // 冷启动后的首次自动检查只做轻量 HEAD：确认云端有更新也不在刚打开软件时拉整份正文，
      // 留给之后的常规轮询/用户操作触发，保证“打开软件”阶段几乎零流量。
      if (options?.startup && !localDirty && remoteMeta && remoteMeta.exists) {
        const message = '检测到云端更新，稍后自动同步'
        set({ lastMessage: message })
        return { ok: true, message }
      }
      const remote = await window.pulque.sync.pull()
      lastPullAt = Date.now()
      // 必须在网络请求返回之后再读取本地状态：pull() 期间用户新点的收藏、歌单改动
      // 如果用在请求前拍的旧快照去合并并 applyPayload，会被整体覆盖丢失（读-改-写竞态）。
      const local = buildLocalPayload(status)
      if (!remote.exists || !remote.payload) {
        await window.pulque.sync.push(local)
        await window.pulque.sync.setLastSync(Date.now())
        const latest = await get().loadStatus()
        lastSyncedHash = fingerprint(buildLocalPayload(latest))
        const metaAfter = await inspectRemoteMeta()
        lastRemoteVersion = metaAfter?.exists && metaAfter.version ? metaAfter.version : ''
        persistCheckpoint()
        const message = '云端暂无数据，已上传本地数据'
        set({ lastMessage: message })
        return { ok: true, message }
      }
      const localUnchanged = Boolean(lastSyncedHash && fingerprint(local) === lastSyncedHash)
      if (localUnchanged) {
        // 本地自上次同步后没有任何改动，云端变化来自其他设备：
        // 直接采用云端数据并落盘，不再把本地旧顺序/元数据差异合并后回传，
        // 否则每次启动都会重新上传一份“合并结果”，云端版本永远在变、流量永远停不下来。
        applyPayload(remote.payload, true)
        await window.pulque.sync.setLastSync(Date.now())
        const latest = await get().loadStatus()
        lastSyncedHash = fingerprint(buildLocalPayload(latest))
        lastRemoteVersion = remoteMeta?.exists && remoteMeta.version ? remoteMeta.version : ''
        if (!lastRemoteVersion) {
          const metaAfter = await inspectRemoteMeta()
          lastRemoteVersion = metaAfter?.exists && metaAfter.version ? metaAfter.version : ''
        }
        persistCheckpoint()
        const message = '已从云端更新'
        set({ lastMessage: message })
        return { ok: true, message }
      }
      // mergePayloads 与 applyPayload 在同一个同步执行片段里完成，中间没有 await，
      // 不会再有本地写入插入其间。
      const { payload, settingsFromRemote } = mergePayloads(local, remote.payload)
      const mergedFp = fingerprint(payload)
      const remoteFp = fingerprint(remote.payload)
      applyPayload(payload, settingsFromRemote)
      if (mergedFp === remoteFp) {
        await window.pulque.sync.setLastSync(Date.now())
        const latest = await get().loadStatus()
        lastSyncedHash = fingerprint(buildLocalPayload(latest))
        const metaAfter = await inspectRemoteMeta()
        lastRemoteVersion = metaAfter?.exists && metaAfter.version ? metaAfter.version : ''
        persistCheckpoint()
        const message = '已是最新，无需上传'
        set({ lastMessage: message })
        return { ok: true, message }
      }
      await window.pulque.sync.push(payload)
      await window.pulque.sync.setLastSync(Date.now())
      const latest = await get().loadStatus()
      lastSyncedHash = fingerprint(buildLocalPayload(latest))
      const metaAfter = await inspectRemoteMeta()
      lastRemoteVersion = metaAfter?.exists && metaAfter.version ? metaAfter.version : ''
      persistCheckpoint()
      const message = '同步完成，云端与本地已合并'
      set({ lastMessage: message })
      return { ok: true, message }
    } finally {
      set({ syncing: false })
    }
  },

  logout: async () => {
    const status = await window.pulque.sync.logout()
    set({ status, lastMessage: '' })
    resetCheckpoint()
    return status
  },

  scheduleAutoSync: () => {
    // 启动恢复阶段本地库/设置还会经历几次异步落稳，此时指纹变化不代表用户改动，
    // 直接跳过，交给 startAutoSync 的启动延迟检查处理。
    if (Date.now() - SYNC_MODULE_BOOT_AT < AUTO_SYNC_BOOT_DELAY_MS) return
    if (autoTimer) clearTimeout(autoTimer)
    autoTimer = setTimeout(async () => {
      autoTimer = null
      const s = get()
      if (s.syncing) {
        get().scheduleAutoSync()
        return
      }
      const status = s.status
      if (!status?.configured || !status.config.autoSync) return
      hydrateCheckpoint(status)
      const local = buildLocalPayload(status)
      if (lastSyncedHash && fingerprint(local) === lastSyncedHash) return
      try {
        await get().syncNow('merge', { auto: true })
      } catch {
        // auto sync is best-effort; manual sync shows the error
      }
    }, 8000)
  },

  startAutoSync: () => {
    let disposed = false
    let failures = 0
    const schedulePoll = (delay?: number) => {
      if (disposed) return
      if (pollTimer) clearTimeout(pollTimer)
      const wait = delay ?? 90_000 + Math.random() * 60_000
      pollTimer = setTimeout(async () => {
        pollTimer = null
        if (disposed) return
        const s = get()
        if (!s.syncing && s.status?.configured && s.status.config.autoSync) {
          try {
            const res = await s.syncNow('merge', { auto: true })
            if (res.ok) failures = 0
          } catch {
            failures++
            const retry = Math.min(300_000, 20_000 * Math.pow(2, failures - 1)) + Math.random() * 5_000
            schedulePoll(retry)
            return
          }
        }
        schedulePoll()
      }, wait)
    }
    get()
      .loadStatus()
      .then((status) => {
        if (disposed) return
        if (status.configured && status.config.autoSync) {
          setTimeout(() => {
            if (disposed) return
            const s = get()
            if (s.status?.configured && s.status.config.autoSync) {
              s.syncNow('merge', { auto: true, startup: true }).catch(() => {
                failures++
                schedulePoll(20_000)
              })
            }
            // 冷启动后延后自动同步：给首页/本地库恢复让路，也让“打开软件”阶段保持接近 0 流量。
            // 真正有云端变化时这里也只是一次极小的 HEAD/PROPFIND。
          }, AUTO_SYNC_BOOT_DELAY_MS)
        }
      })
      .catch(() => undefined)
    schedulePoll()
    return () => {
      disposed = true
      if (autoTimer) {
        clearTimeout(autoTimer)
        autoTimer = null
      }
      if (pollTimer) {
        clearTimeout(pollTimer)
        pollTimer = null
      }
    }
  }
}))
