import { create } from 'zustand'
import type {
  FavoriteMetaEntry,
  HistoryEntry,
  LyricOverride,
  Settings,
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
import { isSameFavoriteLoose, localSyncId, toSyncHistory, toSyncLocalTrack, toSyncPlaylist } from '@/lib/localSync'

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

function fingerprint(payload: SyncPayload): string {
  return JSON.stringify({
    settingsUpdatedAt: payload.settingsUpdatedAt,
    data: {
      favorites: payload.data.favorites,
      playlists: payload.data.playlists,
      history: payload.data.history,
      searchHistory: payload.data.searchHistory,
      settings: pickSettings(payload.data.settings),
      lyricOverrides: Object.fromEntries(
        Object.entries(payload.data.lyricOverrides || {}).sort(([a], [b]) => a.localeCompare(b))
      )
    },
    tombstones: canonicalTombstones(payload.tombstones)
  })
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
      lyricOverrides: lib.lyricOverrides || {}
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

  // Favorites: union, then apply add/remove timestamps
  const favMap = new Map<string, Track>()
  for (const t of local.data.favorites || []) favMap.set(favoriteTrackKey(t), t)
  for (const t of remote.data.favorites || []) {
    const key = favoriteTrackKey(t)
    if (!favMap.has(key)) favMap.set(key, t)
  }
  for (const [key, meta] of Object.entries(favoriteMeta)) {
    if (!meta.removedAt || meta.removedAt <= meta.addedAt) continue
    favMap.delete(key)
    if (meta.track) {
      for (const [favKey, fav] of [...favMap.entries()]) {
        if (isSameFavoriteLoose(fav, meta.track)) favMap.delete(favKey)
      }
    }
  }
  const favorites = [...favMap.values()].map(toSyncLocalTrack)

  // History: union by track, newest playedAt wins, playCount max, respect clear timestamp
  const histMap = new Map<string, HistoryEntry>()
  const addHistory = (entry: HistoryEntry) => {
    if (historyClearedAt && entry.playedAt <= historyClearedAt) return
    const key = trackKey(entry.track)
    const existing = histMap.get(key)
    if (!existing) {
      histMap.set(key, entry)
      return
    }
    const newer = entry.playedAt > existing.playedAt ? entry : existing
    histMap.set(key, {
      ...newer,
      id: existing.id,
      playedAt: Math.max(existing.playedAt, entry.playedAt),
      playCount: Math.max(existing.playCount || 1, entry.playCount || 1)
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

  return {
    payload: {
      version: 1,
      updatedAt: Date.now(),
      deviceId: local.deviceId,
      deviceName: local.deviceName,
      settingsUpdatedAt,
      data: { favorites, playlists, history, searchHistory, settings, lyricOverrides },
      tombstones: { deletedPlaylists, favoriteMeta, historyClearedAt }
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
    lyricOverrides: payload.data.lyricOverrides || {}
  })
  if (settingsFromRemote) {
    useSettingsStore.getState().applyRemote(pickSettings(payload.data.settings))
  }
}

let lastSyncedHash: string | null = null
let autoTimer: ReturnType<typeof setTimeout> | null = null
let pollTimer: ReturnType<typeof setTimeout> | null = null

interface SyncState {
  status: SyncStatus | null
  syncing: boolean
  lastMessage: string
  loadStatus: () => Promise<SyncStatus>
  saveConfig: (input: SyncConfigInput) => Promise<SyncStatus>
  test: (input?: Partial<SyncConfigInput>) => Promise<SyncTestResult>
  syncNow: (mode: 'merge' | 'push' | 'pull') => Promise<{ ok: boolean; message: string }>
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

  saveConfig: async (input) => {
    const status = await window.pulque.sync.saveConfig(input)
    set({ status })
    lastSyncedHash = null
    return status
  },

  test: async (input) => {
    return window.pulque.sync.test(input)
  },

  syncNow: async (mode) => {
    if (get().syncing) return { ok: false, message: '正在同步中，请稍候' }
    let status = get().status
    if (!status) status = await get().loadStatus()
    if (!status.configured) {
      throw new Error('请先完成云同步配置：WebDAV 地址、账号、应用密码与同步密码')
    }
    set({ syncing: true, lastMessage: '' })
    try {
      const local = buildLocalPayload(status)
      if (mode === 'push') {
        await window.pulque.sync.push(local)
        await window.pulque.sync.setLastSync(Date.now())
        await get().loadStatus()
        lastSyncedHash = fingerprint(local)
        const message = '已上传到云端'
        set({ lastMessage: message })
        return { ok: true, message }
      }
      const remote = await window.pulque.sync.pull()
      if (mode === 'pull') {
        if (!remote.exists || !remote.payload) throw new Error('云端还没有同步数据')
        applyPayload(remote.payload, true)
        await window.pulque.sync.setLastSync(Date.now())
        await get().loadStatus()
        lastSyncedHash = fingerprint(remote.payload)
        const message = '已从云端恢复数据'
        set({ lastMessage: message })
        return { ok: true, message }
      }
      if (!remote.exists || !remote.payload) {
        await window.pulque.sync.push(local)
        await window.pulque.sync.setLastSync(Date.now())
        await get().loadStatus()
        lastSyncedHash = fingerprint(local)
        const message = '云端暂无数据，已上传本地数据'
        set({ lastMessage: message })
        return { ok: true, message }
      }
      const { payload, settingsFromRemote } = mergePayloads(local, remote.payload)
      const mergedFp = fingerprint(payload)
      const remoteFp = fingerprint(remote.payload)
      applyPayload(payload, settingsFromRemote)
      if (mergedFp === remoteFp) {
        await window.pulque.sync.setLastSync(Date.now())
        await get().loadStatus()
        lastSyncedHash = mergedFp
        const message = '已是最新，无需上传'
        set({ lastMessage: message })
        return { ok: true, message }
      }
      await window.pulque.sync.push(payload)
      await window.pulque.sync.setLastSync(Date.now())
      await get().loadStatus()
      lastSyncedHash = mergedFp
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
    lastSyncedHash = null
    return status
  },

  scheduleAutoSync: () => {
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
      const local = buildLocalPayload(status)
      if (lastSyncedHash && fingerprint(local) === lastSyncedHash) return
      try {
        await get().syncNow('merge')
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
            const res = await s.syncNow('merge')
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
              s.syncNow('merge').catch(() => {
                failures++
                schedulePoll(20_000)
              })
            }
          }, 2600)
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
