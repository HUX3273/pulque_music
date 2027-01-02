import { create } from 'zustand'
import type {
  CoverOverride,
  FavoriteMetaEntry,
  HistoryEntry,
  LyricOffsetOverride,
  LyricOverride,
  SearchHistoryMetaEntry,
  Settings,
  SourceOverride,
  SyncConfigInput,
  SyncDiagnosticEntry,
  SyncPayload,
  SyncPullResult,
  SyncStatus,
  SyncTestResult,
  SyncTombstones,
  Track,
  UserPlaylist
} from '@shared/types'
import {
  SYNC_SCHEMA_VERSION,
  cachedCoverDataUrlHash,
  mergeSettingsByField,
  pickSyncSettings,
  pruneSyncTombstones,
  summarizeSyncPayload,
  validateAndMigrateSyncPayload
} from '@shared/syncProtocol'
import { useLibraryStore } from './library'
import { useCloudMusicStore } from './cloudMusic'
import { useSettingsStore } from './settings'
import {
  buildFavoriteMetaIndex,
  favoriteAddedTime,
  favoriteKey,
  favoriteTrackSnapshot,
  isFavoriteAddActive,
  isFavoriteRemovalActive,
  isSameTrack,
  localBindingPriority,
  localSyncId,
  preferLocalBindingTrack,
  toSyncHistory,
  toSyncLocalTrack,
  toSyncPlaylist
} from '@/lib/localSync'
import { normalizeText } from '@/lib/utils'
import { artistsCompatible, titlesCompatible } from '@shared/localCleanup'
import { songIdentityKey } from '@shared/cover'
import { applyLibrarySourceOverride, collectTracksFromSyncData, isSameLogicalSong, logicalSongKey, sourceRefMatchesTrack, trackMatchesSourceTarget } from '@shared/songOverrides'
import { canonicalizeLyricOverrides, isUsableLyricOverrideRecord } from '@/lib/lyricOverrides'

const pickSettings = pickSyncSettings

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
  const historyRemoved = Object.fromEntries(
    Object.entries(t?.historyRemoved || {})
      .filter(([, ts]) => Number(ts) > 0)
      .sort(([a], [b]) => a.localeCompare(b))
  )
  const searchHistoryMeta: Record<string, SearchHistoryMetaEntry> = Object.fromEntries(
    Object.entries(t?.searchHistoryMeta || {})
      .filter(([, meta]) => Boolean(meta && ((meta.addedAt || 0) > 0 || (meta.removedAt || 0) > 0)))
      .map(([key, meta]): [string, SearchHistoryMetaEntry] => [
        key,
        {
          ...(meta.addedAt ? { addedAt: Number(meta.addedAt) } : {}),
          ...(meta.removedAt ? { removedAt: Number(meta.removedAt) } : {})
        }
      ])
      .sort((a, b) => a[0].localeCompare(b[0]))
  )
  return {
    deletedPlaylists: deleted,
    favoriteMeta,
    historyClearedAt: t?.historyClearedAt || 0,
    historyRemoved,
    searchHistoryClearedAt: t?.searchHistoryClearedAt || 0,
    searchHistoryMeta
  }
}

function mergeTimestampMaps(
  local: Record<string, number> | undefined,
  remote: Record<string, number> | undefined
): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [key, ts] of Object.entries(local || {})) {
    const value = Number(ts) || 0
    if (key && value > 0) out[key] = value
  }
  for (const [key, ts] of Object.entries(remote || {})) {
    const value = Number(ts) || 0
    if (key && value > 0 && value > (out[key] || 0)) out[key] = value
  }
  return out
}

function mergeSearchHistoryMeta(
  local: Record<string, SearchHistoryMetaEntry> | undefined,
  remote: Record<string, SearchHistoryMetaEntry> | undefined
): Record<string, SearchHistoryMetaEntry> {
  const out: Record<string, SearchHistoryMetaEntry> = {}
  const keys = new Set([...Object.keys(local || {}), ...Object.keys(remote || {})])
  for (const key of [...keys].sort()) {
    if (!key) continue
    const l = (local || {})[key]
    const r = (remote || {})[key]
    const addedAt = Math.max(Number(l?.addedAt) || 0, Number(r?.addedAt) || 0)
    const removedAt = Math.max(Number(l?.removedAt) || 0, Number(r?.removedAt) || 0)
    if (!addedAt && !removedAt) continue
    out[key] = {
      ...(addedAt ? { addedAt } : {}),
      ...(removedAt ? { removedAt } : {})
    }
  }
  return out
}

/** 稳定序列化（对象键排序），用于时间戳相同的冲突兜底决胜，保证合并交换律/幂等性 */
function stableSerialized(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableSerialized).join(',')}]`
  const obj = value as Record<string, unknown>
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableSerialized(obj[k])}`)
    .join(',')}}`
}

function pickNewerByUpdatedAt<T extends { updatedAt?: number }>(a: T, b: T): T {
  return pickDeterministicByTime(a, b, Number(a?.updatedAt) || 0, Number(b?.updatedAt) || 0)
}

function pickDeterministicByTime<T>(a: T, b: T, at: number, bt: number): T {
  if (bt !== at) return bt > at ? b : a
  const as = stableSerialized(a)
  const bs = stableSerialized(b)
  return bs > as ? b : a
}

function mergeNewestEntryMap<T extends { updatedAt?: number }>(
  local: Record<string, T> | undefined,
  remote: Record<string, T> | undefined,
  accept?: (value: T) => boolean
): Record<string, T> {
  const out: Record<string, T> = {}
  const keys = new Set([...Object.keys(local || {}), ...Object.keys(remote || {})])
  for (const key of [...keys].sort()) {
    const l = (local || {})[key]
    const r = (remote || {})[key]
    const lv = l && (!accept || accept(l)) ? l : undefined
    const rv = r && (!accept || accept(r)) ? r : undefined
    if (!lv && !rv) continue
    if (!lv) out[key] = rv as T
    else if (!rv) out[key] = lv
    else out[key] = pickNewerByUpdatedAt(lv, rv)
  }
  return out
}

function historyLogicalKey(track: Track, sourceOverrides?: Record<string, SourceOverride>): string {
  return logicalSongKey(track, sourceOverrides) || songIdentityKey(track) || trackKey(track)
}

function mergePlaylistTrackMeta(
  local: Record<string, { addedAt?: number; removedAt?: number }> | undefined,
  remote: Record<string, { addedAt?: number; removedAt?: number }> | undefined
): Record<string, { addedAt?: number; removedAt?: number }> {
  const out: Record<string, { addedAt?: number; removedAt?: number }> = {}
  const keys = new Set([...Object.keys(local || {}), ...Object.keys(remote || {})])
  for (const key of [...keys].sort()) {
    const l = (local || {})[key] || {}
    const r = (remote || {})[key] || {}
    // 添加/删除事件分别取最大时间戳：并发加歌与删歌按各自事件先后判定，满足交换律/幂等
    const addedAt = Math.max(Number(l.addedAt) || 0, Number(r.addedAt) || 0)
    const removedAt = Math.max(Number(l.removedAt) || 0, Number(r.removedAt) || 0)
    if (!addedAt && !removedAt) continue
    out[key] = {
      ...(addedAt ? { addedAt } : {}),
      ...(removedAt ? { removedAt } : {})
    }
  }
  return out
}

function mergePlaylistRecord(
  localP: UserPlaylist,
  remoteP: UserPlaylist,
  sourceOverrides: Record<string, SourceOverride>,
  canonicalTrack: (track: Track) => Track
): UserPlaylist {
  const base = pickDeterministicByTime(localP, remoteP, localP.updatedAt || 0, remoteP.updatedAt || 0)
  const orderKeysOf = (p: UserPlaylist): string[] =>
    (p.tracks || []).map((t) => historyLogicalKey(canonicalTrack(t), sourceOverrides))
  const orderValueKey = (p: UserPlaylist): string =>
    stableSerialized({ order: p.order ?? null, orderKeys: orderKeysOf(p) })
  const pickOrderSource = (): UserPlaylist => {
    const la = localP.orderUpdatedAt || 0
    const ra = remoteP.orderUpdatedAt || 0
    if (ra !== la) return ra > la ? remoteP : localP
    const lv = orderValueKey(localP)
    const rv = orderValueKey(remoteP)
    return rv > lv ? remoteP : localP
  }
  const orderSource = pickOrderSource()
  const localMetaAt = localP.metaUpdatedAt || 0
  const remoteMetaAt = remoteP.metaUpdatedAt || 0
  const metaValueKey = (p: UserPlaylist): string =>
    stableSerialized({ name: p.name ?? '', description: p.description ?? null, cover: p.cover ?? null })
  const metaSource = (() => {
    if (!localMetaAt && !remoteMetaAt) return base
    if (remoteMetaAt !== localMetaAt) return remoteMetaAt > localMetaAt ? remoteP : localP
    return metaValueKey(remoteP) > metaValueKey(localP) ? remoteP : localP
  })()

  const hasTrackMeta = Boolean(Object.keys(localP.trackMeta || {}).length || Object.keys(remoteP.trackMeta || {}).length)
  const minCreated = Math.min(localP.createdAt || Number.MAX_SAFE_INTEGER, remoteP.createdAt || Number.MAX_SAFE_INTEGER)
  const mergedCreatedAt = Number.isFinite(minCreated) ? minCreated : base.createdAt
  const mergedUpdatedAt = Math.max(localP.updatedAt || 0, remoteP.updatedAt || 0)
  const metaUpdatedAt = localMetaAt || remoteMetaAt ? Math.max(localMetaAt, remoteMetaAt) : undefined
  if (!hasTrackMeta) {
    // 旧版数据没有逐曲事件：沿用整条歌单最新 updatedAt 覆盖旧顺序的兼容策略
    // 仍需合并歌单元信息时间与最大 updatedAt，保证三端合并满足结合律
    return {
      ...base,
      name: metaSource.name ?? base.name,
      description: metaSource.description,
      cover: metaSource.cover,
      createdAt: mergedCreatedAt,
      updatedAt: mergedUpdatedAt,
      ...(metaUpdatedAt ? { metaUpdatedAt } : {}),
      order: orderSource.order ?? base.order,
      orderUpdatedAt: orderSource.orderUpdatedAt ?? base.orderUpdatedAt
    }
  }

  const mergedMeta = mergePlaylistTrackMeta(localP.trackMeta, remoteP.trackMeta)
  const tracksByKey = new Map<string, Track>()
  const keyOf = (track: Track): string => historyLogicalKey(canonicalTrack(track), sourceOverrides)
  // 曲目元数据候选也使用稳定序列化决胜，避免入参顺序影响产物
  const addCandidate = (track: Track) => {
    if (!track) return
    const candidate = canonicalTrack(track)
    const key = keyOf(candidate)
    if (!key) return
    const existing = tracksByKey.get(key)
    if (!existing) {
      tracksByKey.set(key, candidate)
      return
    }
    // 同一首歌同时存在本地绑定条目与在线条目时，优先保留本地文件绑定，再按稳定序列化决胜
    tracksByKey.set(key, preferLocalBindingTrack(candidate, existing, stableSerialized))
  }
  for (const t of orderSource.tracks || []) addCandidate(t)
  for (const t of base.tracks || []) addCandidate(t)
  for (const t of [...(localP.tracks || []), ...(remoteP.tracks || [])]) addCandidate(t)

  const isActive = (key: string): boolean => {
    const meta = mergedMeta[key]
    if (!meta) return tracksByKey.has(key)
    const addedAt = meta.addedAt || 0
    const removedAt = meta.removedAt || 0
    if (removedAt > addedAt) return false
    return tracksByKey.has(key)
  }
  // 歌单内曲目本身没有手动拖拽排序（现有 UI 仅按加入顺序展示）；
  // 统一按 (addedAt, 逻辑键) 排序，任何三端合并顺序都会收敛到同一结果，
  // 同时保留用户加歌的先后顺序语义。
  const orderedKeys = [...tracksByKey.keys()]
    .filter(isActive)
    .sort((a, b) => {
      const diff = (mergedMeta[a]?.addedAt || 0) - (mergedMeta[b]?.addedAt || 0)
      return diff || a.localeCompare(b)
    })
  const tracks: Track[] = orderedKeys.map((key) => tracksByKey.get(key) as Track)

  return {
    ...base,
    name: metaSource.name ?? base.name,
    description: metaSource.description,
    cover: metaSource.cover,
    tracks,
    createdAt: mergedCreatedAt,
    updatedAt: mergedUpdatedAt,
    ...(metaUpdatedAt ? { metaUpdatedAt } : {}),
    order: orderSource.order ?? base.order,
    orderUpdatedAt: orderSource.orderUpdatedAt ?? base.orderUpdatedAt,
    trackMeta: mergedMeta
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

function canonicalCoverForFingerprint(entry: CoverOverride): unknown {
  const url = String(entry?.url || '')
  const hash = entry?.blob?.hash || (url.startsWith('data:') ? cachedCoverDataUrlHash(url) : '')
  return {
    ref: hash ? `blob:${hash}` : url,
    sourceLabel: entry?.sourceLabel || '',
    updatedAt: entry?.updatedAt || 0,
    manual: entry?.manual === true ? true : entry?.manual === false ? false : undefined
  }
}

function canonicalCoverMapForFingerprint(overrides: Record<string, CoverOverride> | undefined): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(overrides || {})
      .map(([key, value]) => [key, canonicalCoverForFingerprint(value)] as const)
      .sort((a, b) => a[0].localeCompare(b[0]))
  )
}

function fingerprint(payload: SyncPayload): string {
  const canonical = JSON.stringify({
    schemaVersion: payload.schemaVersion || 1,
    settingsUpdatedAt: payload.settingsUpdatedAt,
    settingsMeta: payload.settingsMeta || {},
    data: {
      favorites: payload.data.favorites,
      playlists: payload.data.playlists,
      history: payload.data.history,
      searchHistory: payload.data.searchHistory,
      settings: pickSettings(payload.data.settings),
      lyricOverrides: Object.fromEntries(
        Object.entries(payload.data.lyricOverrides || {}).sort(([a], [b]) => a.localeCompare(b))
      ),
      coverOverrides: canonicalCoverMapForFingerprint(payload.data.coverOverrides),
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

export function buildLocalPayload(status: SyncStatus | null): SyncPayload {
  const lib = useLibraryStore.getState()
  const settings = useSettingsStore.getState().settings
  const meta = lib.syncMeta || {}
  const sourceOverrides = lib.sourceOverrides || {}
  // 上传前统一规范化：在线条目切到用户选定的云端音源；本地文件收藏保留本地来源，
  // 但带上逻辑 overrideKey 与下载来源 online 引用，其它端无本地文件时按这份来源解析，不误指到换源前音源。
  const resolveTrack = (t: Track) => applyLibrarySourceOverride(t, sourceOverrides)
  const favorites = lib.favorites.map((t) => toSyncLocalTrack(resolveTrack(t)))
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
  // 旧版歌词覆盖键会随换音源/本地元数据修正而失效；上传前统一迁到稳定逻辑身份键
  const localTracksForOverrides = [
    ...(lib.favorites || []),
    ...(lib.playlists || []).flatMap((p) => p.tracks || []),
    ...(lib.history || []).map((e) => e.track),
    ...(lib.localTracks || [])
  ]
  const lyricOverrides = canonicalizeLyricOverrides(lib.lyricOverrides, localTracksForOverrides, sourceOverrides)
  return {
    version: 1,
    schemaVersion: SYNC_SCHEMA_VERSION,
    updatedAt: Date.now(),
    deviceId: status?.config.deviceId || 'local',
    deviceName: status?.config.deviceName,
    settingsUpdatedAt: meta.settingsUpdatedAt || 0,
    settingsMeta: meta.settingsMeta || {},
    data: {
      favorites,
      playlists: lib.playlists.map((p) => toSyncPlaylist({ ...p, tracks: (p.tracks || []).map(resolveTrack) })),
      history: toSyncHistory(lib.history.map((e) => ({ ...e, track: resolveTrack(e.track) }))),
      searchHistory: lib.searchHistory,
      settings: pickSettings(settings),
      lyricOverrides,
      coverOverrides: lib.coverOverrides || {},
      sourceOverrides,
      lyricOffsets: lib.lyricOffsets || {}
    },
    tombstones: {
      deletedPlaylists: meta.deletedPlaylists || {},
      favoriteMeta,
      historyClearedAt: meta.historyClearedAt,
      historyRemoved: meta.historyRemoved || {},
      searchHistoryClearedAt: meta.searchHistoryClearedAt,
      searchHistoryMeta: meta.searchHistoryMeta || {}
    }
  }
}

function mergeFavoriteMeta(
  local: Record<string, FavoriteMetaEntry>,
  remote: Record<string, FavoriteMetaEntry>
): Record<string, FavoriteMetaEntry> {
  const out: Record<string, FavoriteMetaEntry> = {}
  const keys = new Set([...Object.keys(local || {}), ...Object.keys(remote || {})])
  for (const key of [...keys].sort()) {
    const l = local[key]
    const r = remote[key]
    if (!l) {
      if (r) out[key] = r
      continue
    }
    if (!r) {
      out[key] = l
      continue
    }
    // addedAt / removedAt 分别取最大事件时间；曲目快照来自较晚事件，时间相同则稳定序列化决胜
    const addedAt = Math.max(Number(l.addedAt) || 0, Number(r.addedAt) || 0)
    const removedAt = Math.max(Number(l.removedAt) || 0, Number(r.removedAt) || 0)
    const lAt = Math.max(Number(l.addedAt) || 0, Number(l.removedAt) || 0)
    const rAt = Math.max(Number(r.addedAt) || 0, Number(r.removedAt) || 0)
    let snapshot: Track | undefined
    if (rAt > lAt) snapshot = r.track || l.track
    else if (lAt > rAt) snapshot = l.track || r.track
    else if (l.track && r.track) snapshot = stableSerialized(r.track) > stableSerialized(l.track) ? r.track : l.track
    else snapshot = l.track || r.track
    out[key] = {
      addedAt,
      ...(removedAt ? { removedAt } : {}),
      ...(snapshot ? { track: snapshot } : {})
    }
  }
  return out
}

export interface MergePayloadOptions {
  /** 便于单元测试/属性测试注入确定性时间；默认 Date.now() */
  now?: number
  /** 墓碑 TTL（毫秒），默认 60 天 */
  ttlMs?: number
}

function remapOverrideKeysByAlias<T extends { updatedAt?: number }>(
  map: Record<string, T> | undefined,
  sourceAliasMap: Map<string, string>
): Record<string, T> {
  const out: Record<string, T> = {}
  for (const [rawKey, value] of Object.entries(map || {})) {
    const canonical = sourceAliasMap.get(rawKey) || rawKey
    const existing = out[canonical]
    if (!existing) {
      out[canonical] = value
      continue
    }
    const newer = (value.updatedAt || 0) > (existing.updatedAt || 0)
    const tie = (value.updatedAt || 0) === (existing.updatedAt || 0)
    const valueRemoved = Boolean((value as { removed?: boolean }).removed)
    const existingRemoved = Boolean((existing as { removed?: boolean }).removed)
    if (newer) out[canonical] = value
    else if (tie) {
      if (valueRemoved && !existingRemoved) out[canonical] = value
      else if (valueRemoved === existingRemoved && stableSerialized(value) > stableSerialized(existing)) out[canonical] = value
    }
  }
  return out
}

function buildSourceOverrideAliasMap(
  sourceOverrides: Record<string, SourceOverride> | undefined,
  tracks: Track[]
): Map<string, string> {
  const aliases = new Map<string, string>()
  const entries = Object.entries(sourceOverrides || {})
    .filter(([, ov]) => Boolean(ov && ov.track))
    .sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0) || a[0].localeCompare(b[0]))
  const add = (raw: string | null | undefined, canonical: string) => {
    const key = String(raw || '').trim()
    if (key && !aliases.has(key)) aliases.set(key, canonical)
  }
  for (const [key, ov] of entries) {
    add(key, key)
    add(songIdentityKey(ov.track), key)
    add(favoriteKey(ov.track), key)
    for (const track of tracks) {
      if (!track) continue
      if (trackMatchesSourceTarget(track, ov.track) || songIdentityKey(track) === key || track.overrideKey === key) {
        add(songIdentityKey(track), key)
        add(favoriteKey(track), key)
      }
    }
  }
  return aliases
}

export function mergePayloads(
  local: SyncPayload,
  remote: SyncPayload,
  options: MergePayloadOptions = {}
): { payload: SyncPayload; settingsFromRemote: boolean; settingsMeta: Record<string, number>; remoteWonSettingsKeys: string[] } {
  const deletedPlaylists: Record<string, number> = { ...(local.tombstones.deletedPlaylists || {}) }
  for (const [id, ts] of Object.entries(remote.tombstones.deletedPlaylists || {})) {
    if (!deletedPlaylists[id] || ts > deletedPlaylists[id]) deletedPlaylists[id] = ts
  }
  const favoriteMeta = mergeFavoriteMeta(
    local.tombstones.favoriteMeta || {},
    remote.tombstones.favoriteMeta || {}
  )
  const historyClearedAt = Math.max(local.tombstones.historyClearedAt || 0, remote.tombstones.historyClearedAt || 0) || undefined
  const historyRemoved = mergeTimestampMaps(local.tombstones.historyRemoved, remote.tombstones.historyRemoved)
  const searchHistoryClearedAt =
    Math.max(local.tombstones.searchHistoryClearedAt || 0, remote.tombstones.searchHistoryClearedAt || 0) || undefined
  const searchHistoryMeta = mergeSearchHistoryMeta(local.tombstones.searchHistoryMeta, remote.tombstones.searchHistoryMeta)

  // Favorites: union by key, then apply add/remove events by time.
  // 规则（收藏一致性，修改前先看 tests/unit/sync-favorites.test.ts）：
  // 1. 同键：addedAt 与 removedAt 谁晚谁生效（mergeFavoriteMeta 已处理）。
  // 2. 跨键（同歌换了文件/音质/来源，本地歌曲元数据被补全后 localSyncId 会变）：
  //    只有“取消时间晚于这首歌最近一次收藏时间”的墓碑才能删除收藏；
  //    反之，较新的收藏会把旧墓碑标记为已覆盖，以后不再误删。
  // 3. 自愈：元数据里最后一次事件是“收藏”（带曲目快照）但收藏列表里没有这首歌
  //    （历史版本合并 bug 丢过收藏），且没有更新的取消记录时，恢复这条收藏。
  // Manual cover / source / lyric / offset overrides: per-song newest updatedAt wins,
  // deterministic tie-break keeps merge commutative and idempotent.
  const coverOverrides = mergeNewestEntryMap<CoverOverride>(local.data.coverOverrides, remote.data.coverOverrides, Boolean)
  const sourceOverrides = mergeNewestEntryMap<SourceOverride>(
    local.data.sourceOverrides,
    remote.data.sourceOverrides,
    (value) => Boolean(value && value.track)
  )
  // 每首歌的歌词快慢调整：同为歌曲元信息，按 updatedAt 最新者生效（0 复位记录也参与合并）
  const lyricOffsets = mergeNewestEntryMap<LyricOffsetOverride>(
    local.data.lyricOffsets,
    remote.data.lyricOffsets,
    (value) => Boolean(value && typeof value.offsetMs === 'number')
  )
  const canonicalTrack = (track: Track): Track => {
    const resolved = applyLibrarySourceOverride(track, sourceOverrides)
    // 冗余的 overrideKey（等于当前曲目自身的逻辑身份）不参与同步，避免不同端
    // 有的带字段、有的靠默认计算导致合并结果不一致（属性测试：结合律）。
    const direct = songIdentityKey(resolved)
    if (resolved.overrideKey && direct && resolved.overrideKey === direct) {
      const { overrideKey: _drop, ...rest } = resolved
      return rest as Track
    }
    return resolved
  }

  // Playlists: merge by id; per-track add/remove events preserve concurrent edits from
  // different devices (new version), legacy playlists fall back to newest whole-playlist wins.
  const playlistMap = new Map<string, UserPlaylist>()
  for (const p of local.data.playlists || []) playlistMap.set(p.id, p)
  for (const p of remote.data.playlists || []) {
    const existing = playlistMap.get(p.id)
    if (!existing) {
      playlistMap.set(p.id, p)
      continue
    }
    playlistMap.set(p.id, mergePlaylistRecord(existing, p, sourceOverrides, canonicalTrack))
  }
  const playlists = [...playlistMap.values()]
    .filter((p) => !(deletedPlaylists[p.id] && deletedPlaylists[p.id] > p.updatedAt))
    .sort((a, b) => {
      const ao = a.order ?? Number.MAX_SAFE_INTEGER
      const bo = b.order ?? Number.MAX_SAFE_INTEGER
      if (ao !== bo) return ao - bo
      if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
      return a.id.localeCompare(b.id)
    })
    .map(toSyncPlaylist)

  // Favorites: gather candidates from both sides and choose deterministically per key so
  // merge(local, remote) === merge(remote, local) even when metadata differs slightly.
  const favCandidates = new Map<string, Track[]>()
  for (const source of [local.data.favorites || [], remote.data.favorites || []]) {
    for (const t of source) {
      const c = canonicalTrack(t)
      const key = favoriteTrackKey(c)
      const list = favCandidates.get(key)
      if (list) list.push(c)
      else favCandidates.set(key, [c])
    }
  }
  const favMap = new Map<string, Track>()
  for (const key of [...favCandidates.keys()].sort()) {
    const list = favCandidates.get(key)!
    // 首选字段更完整/稳定序列化更大者，保证不同端到达顺序不影响结果
    let chosen = list[0]
    for (let i = 1; i < list.length; i++) {
      if (stableSerialized(list[i]) > stableSerialized(chosen)) chosen = list[i]
    }
    favMap.set(key, chosen)
  }

  // 本地收藏与同一首歌的在线解析条目等价折叠：任一端存在本地绑定（含下载来源/逻辑键）时，
  // 合并结果只保留本地条目，避免新端点击播放本地收藏后云端同时出现 local 占位与 online 两份。
  const localFavoriteEquivalent = (localFav: Track, other: Track): boolean => {
    if (localFav.source !== 'local' || other.source === 'local') return false
    if (localFav.downloadSource && sourceRefMatchesTrack(localFav.downloadSource, other)) return true
    if (localFav.online && sourceRefMatchesTrack(localFav.online, other)) return true
    const lk = logicalSongKey(localFav, sourceOverrides)
    if (lk) {
      if (other.overrideKey && other.overrideKey === lk) return true
      const target = sourceOverrides[lk]?.track
      if (target && trackMatchesSourceTarget(other, target)) return true
    }
    return isSameLogicalSong(localFav, other)
  }
  const sameRef = (a: Track['downloadSource'] | undefined, b: Track['downloadSource'] | undefined): boolean => {
    if (!a || !b) return false
    if (a.source !== b.source) return false
    if (String(a.id) !== String(b.id)) return false
    if (a.source === 'musicfree' && a.mfPlatform && b.mfPlatform && a.mfPlatform !== b.mfPlatform) return false
    return true
  }
  const localDupEquivalent = (a: Track, b: Track): boolean => {
    if (sameRef(a.downloadSource, b.downloadSource)) return true
    if (a.overrideKey && b.overrideKey && a.overrideKey === b.overrideKey) return true
    return isSameLogicalSong(a, b)
  }
  const droppedFavKeys = new Set<string>()
  // 本地 ↔ 本地同曲重复键折叠：元数据修正/占位解析导致 localSyncId 变化时，旧端与云端可能残留两个本地键，
  // 保留来源字段更完整/下载来源更明确的一条，删掉旧键并禁止其收藏事件再自愈。
  const localKeysForDedup = [...favMap.keys()].filter((k) => favMap.get(k)?.source === 'local').sort()
  for (let i = 0; i < localKeysForDedup.length; i++) {
    const ka = localKeysForDedup[i]
    if (!favMap.has(ka)) continue
    for (let j = i + 1; j < localKeysForDedup.length; j++) {
      const kb = localKeysForDedup[j]
      if (ka === kb || !favMap.has(kb)) continue
      const a = favMap.get(ka)!
      const b = favMap.get(kb)!
      if (!localDupEquivalent(a, b)) continue
      const preferred = preferLocalBindingTrack(a, b, stableSerialized)
      const droppedKey = preferred === a ? kb : ka
      favMap.delete(droppedKey)
      droppedFavKeys.add(droppedKey)
      if (droppedKey === ka) break
    }
  }

  const localFavKeys = [...favMap.keys()].filter((k) => favMap.get(k)?.source === 'local').sort()
  for (const localKey of localFavKeys) {
    const localFav = favMap.get(localKey)!
    const otherKeys = [...favMap.keys()].filter((k) => k !== localKey && favMap.get(k)?.source !== 'local').sort()
    for (const otherKey of otherKeys) {
      if (droppedFavKeys.has(otherKey)) continue
      if (localFavoriteEquivalent(localFav, favMap.get(otherKey)!)) droppedFavKeys.add(otherKey)
    }
  }
  for (const key of droppedFavKeys) favMap.delete(key)

  const mergedFavoriteMeta: Record<string, FavoriteMetaEntry> = { ...favoriteMeta }
  const metaIndex = buildFavoriteMetaIndex(mergedFavoriteMeta)

  const favoriteRemovalMatches = (fav: Track, tombTrack: Track): boolean => {
    if (!fav || !tombTrack) return false
    if (isSameTrack(fav, tombTrack)) return true
    // 本地文件与在线条目互相折叠：取消收藏的墓碑可能是另一端的在线/本地占位，必须按来源绑定与逻辑同曲识别
    if (fav.source === 'local' && tombTrack.source !== 'local' && localFavoriteEquivalent(fav, tombTrack)) return true
    if (tombTrack.source === 'local' && fav.source !== 'local' && localFavoriteEquivalent(tombTrack, fav)) return true
    if (fav.downloadSource && sourceRefMatchesTrack(fav.downloadSource, tombTrack)) return true
    if (tombTrack.downloadSource && sourceRefMatchesTrack(tombTrack.downloadSource, fav)) return true
    if (fav.online && sourceRefMatchesTrack(fav.online, tombTrack)) return true
    if (tombTrack.online && sourceRefMatchesTrack(tombTrack.online, fav)) return true
    if (fav.overrideKey && tombTrack.overrideKey && fav.overrideKey === tombTrack.overrideKey) return true
    // 跨端同一首歌的线上短版（2:46）与本机完整版（4:16）时长不同，但同歌名、兼容歌手、同版本：
    // 清空收藏时必须一起清掉，不能因 12 秒时长容差漏删另一端收藏。
    return Boolean(
      fav.name &&
        tombTrack.name &&
        titlesCompatible(fav.name, tombTrack.name, fav.artist, tombTrack.artist) &&
        artistsCompatible(fav.artist, tombTrack.artist)
    )
  }
  const refKeyCandidates = (ref: Track['downloadSource'] | Track['online'] | null | undefined): string[] => {
    if (!ref || !ref.source || ref.source === 'local' || !ref.id) return []
    const base = `${ref.source}\u0000${String(ref.id)}`
    const keys = [base]
    if (ref.source === 'musicfree' && ref.mfPlatform) keys.unshift(`${base}\u0000${String(ref.mfPlatform)}`)
    return keys
  }
  // 同时按歌名与歌手名建索引：本地文件歌名/歌手写反时，取消墓碑仍要能找到云端旧收藏。
  const favNameIndex = new Map<string, string[]>()
  const favRefIndex = new Map<string, string[]>()
  const favOverrideIndex = new Map<string, string[]>()
  const pushIndex = (index: Map<string, string[]>, token: string, key: string) => {
    if (!token) return
    const list = index.get(token)
    if (list) {
      if (!list.includes(key)) list.push(key)
    } else index.set(token, [key])
  }
  const indexFavorite = (key: string, track: Track) => {
    const tokens = new Set<string>()
    const name = normalizeText(track.name)
    if (name) tokens.add(name)
    const artistTokens = (track.artist || []).map(normalizeText).filter(Boolean)
    for (const a of artistTokens) tokens.add(a)
    if (artistTokens.length > 1) tokens.add(artistTokens.join(' '))
    for (const token of tokens) pushIndex(favNameIndex, token, key)
    for (const ref of [track.downloadSource, track.online]) {
      for (const refKey of refKeyCandidates(ref)) pushIndex(favRefIndex, refKey, key)
    }
    if (track.source !== 'local') {
      for (const refKey of refKeyCandidates({ source: track.source, id: track.id, mfPlatform: track.mfPlatform })) {
        pushIndex(favRefIndex, refKey, key)
      }
    }
    if (track.overrideKey) pushIndex(favOverrideIndex, track.overrideKey, key)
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
  const removalFavoriteKeys = (track: Track, skipKey?: string): string[] => {
    const candidates = new Set<string>()
    const tokens = new Set<string>()
    const name = normalizeText(track.name)
    if (name) tokens.add(name)
    const artistTokens = (track.artist || []).map(normalizeText).filter(Boolean)
    for (const a of artistTokens) tokens.add(a)
    if (artistTokens.length > 1) tokens.add(artistTokens.join(' '))
    for (const token of tokens) for (const key of favNameIndex.get(token) || []) candidates.add(key)
    for (const ref of [track.downloadSource, track.online]) {
      for (const refKey of refKeyCandidates(ref)) for (const key of favRefIndex.get(refKey) || []) candidates.add(key)
    }
    if (track.source !== 'local') {
      for (const refKey of refKeyCandidates({ source: track.source, id: track.id, mfPlatform: track.mfPlatform })) {
        for (const key of favRefIndex.get(refKey) || []) candidates.add(key)
      }
    }
    if (track.overrideKey) for (const key of favOverrideIndex.get(track.overrideKey) || []) candidates.add(key)
    const out: string[] = []
    for (const key of [...candidates].sort()) {
      if (key === skipKey) continue
      const fav = favMap.get(key)
      if (fav && favoriteRemovalMatches(fav, track)) out.push(key)
    }
    return out
  }

  // Self-heal lost favorites from their last "add" event snapshot.
  const activeAddEvents = Object.entries(mergedFavoriteMeta)
    .filter(([, m]) => m && isFavoriteAddActive(m) && m.track)
    .sort(([, a], [, b]) => (a.addedAt || 0) - (b.addedAt || 0))
  const activeRemovals = Object.entries(mergedFavoriteMeta).filter(([, m]) => m && isFavoriteRemovalActive(m) && m.track)
  for (const [key, entry] of activeAddEvents) {
    if (droppedFavKeys.has(key)) continue
    const track = entry.track as Track
    const canonicalEventTrack = canonicalTrack(track)
    // 云端可能保留旧收藏的“收藏事件”，但同曲收藏已存在时（尤其本地/在线元数据写法不同或下载来源相同），
    // 不能再从快照自愈出一条重复项。
    if (
      [...favMap.values()].some(
        (fav) =>
          (fav.source === 'local' && localFavoriteEquivalent(fav, canonicalEventTrack)) ||
          isSameLogicalSong(fav, canonicalEventTrack) ||
          (fav.downloadSource && sourceRefMatchesTrack(fav.downloadSource, canonicalEventTrack)) ||
          (canonicalEventTrack.downloadSource && sourceRefMatchesTrack(canonicalEventTrack.downloadSource, fav)) ||
          Boolean(fav.overrideKey && canonicalEventTrack.overrideKey && fav.overrideKey === canonicalEventTrack.overrideKey)
      )
    ) {
      continue
    }
    if (looseFavoriteKeys(track, key).some((k) => favMap.has(k)) || favMap.has(key)) continue
    const addedAt = entry.addedAt || 0
    const newerRemoval = activeRemovals.some(
      ([rk, rm]) => rk !== key && (rm.removedAt || 0) > addedAt && favoriteRemovalMatches(track, rm.track as Track)
    )
    if (newerRemoval) continue
    const healed = toSyncLocalTrack(canonicalTrack(track))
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
      ? [...new Set([...removalFavoriteKeys(meta.track, key), ...(favMap.has(key) ? [key] : [])])]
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
      for (const fk of removalFavoriteKeys(meta.track, key)) {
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

  // 收藏排序必须与合并入参顺序无关：按收藏事件时间倒序（新收藏在前），同时间按稳定键排序。
  const favorites = [...favMap.entries()]
    .sort(([ka, a], [kb, b]) => {
      const ta = favoriteAddedTime(mergedFavoriteMeta, a, ka, alignedIndex)
      const tb = favoriteAddedTime(mergedFavoriteMeta, b, kb, alignedIndex)
      if (tb !== ta) return tb - ta
      return ka.localeCompare(kb)
    })
    .map(([, track]) => toSyncLocalTrack(track))

  // History: union by logical song identity (not source:id), so the same song played from a
  // different source/device doesn't duplicate; newest playedAt wins, playCount max; respect
  // clear and per-song removal tombstones.
  const histMap = new Map<string, HistoryEntry>()
  const addHistory = (entry: HistoryEntry) => {
    if (!entry?.track) return
    if (historyClearedAt && entry.playedAt <= historyClearedAt) return
    const mapped: HistoryEntry = { ...entry, track: canonicalTrack(entry.track) }
    const logicalKey = historyLogicalKey(mapped.track, sourceOverrides)
    const removedAt = historyRemoved[logicalKey] || 0
    if (removedAt && mapped.playedAt <= removedAt) return
    const existing = histMap.get(logicalKey)
    if (!existing) {
      histMap.set(logicalKey, mapped)
      return
    }
    // 同一时间戳时以稳定序列化曲目信息决胜，避免到达顺序影响结果（交换律）
    const newer =
      mapped.playedAt > existing.playedAt
        ? mapped
        : mapped.playedAt < existing.playedAt
          ? existing
          : stableSerialized(mapped.track) > stableSerialized(existing.track)
            ? mapped
            : existing
    const pm = localBindingPriority(mapped.track)
    const pe = localBindingPriority(existing.track)
    const chosenTrack =
      pm !== pe
        ? pm > pe
          ? mapped.track
          : existing.track
        : mapped.playedAt !== existing.playedAt
          ? mapped.playedAt > existing.playedAt
            ? mapped.track
            : existing.track
          : preferLocalBindingTrack(mapped.track, existing.track, stableSerialized)
    histMap.set(logicalKey, {
      ...newer,
      track: chosenTrack,
      id: mapped.playedAt === existing.playedAt ? (existing.id <= mapped.id ? existing.id : mapped.id) : newer.id,
      playedAt: Math.max(existing.playedAt, mapped.playedAt),
      playCount: Math.max(existing.playCount || 1, mapped.playCount || 1)
    })
  }
  for (const e of local.data.history || []) addHistory(e)
  for (const e of remote.data.history || []) addHistory(e)
  const history = toSyncHistory(
    [...histMap.entries()]
      .sort(([ka, a], [kb, b]) => b.playedAt - a.playedAt || ka.localeCompare(kb))
      .map(([, entry]) => entry)
      .slice(0, 300)
  )

  // Search history: merge per-keyword latest add/remove event; legacy entries without meta
  // keep the old union behavior, while explicit removals/clears never resurrect from old devices.
  const searchHistoryMetaOut = { ...searchHistoryMeta }
  const searchKeywordActive = (keyword: string): boolean => {
    const meta = searchHistoryMetaOut[keyword]
    if (meta) {
      const addedAt = meta.addedAt || 0
      const removedAt = meta.removedAt || 0
      if (searchHistoryClearedAt && addedAt <= searchHistoryClearedAt) return false
      return addedAt > 0 && addedAt > removedAt
    }
    return !searchHistoryClearedAt
  }
  const searchSeen = new Set<string>()
  const searchHistory: string[] = []
  // 按最近一次添加/删除事件时间倒序排列，时间相同按关键词稳定排序：与两端合并顺序无关
  const keywordTime = (keyword: string): number => {
    const meta = searchHistoryMetaOut[keyword]
    return Math.max(Number(meta?.addedAt) || 0, Number(meta?.removedAt) || 0)
  }
  const searchCandidates = [...new Set([...(local.data.searchHistory || []), ...(remote.data.searchHistory || [])])]
    .filter((keyword): keyword is string => typeof keyword === 'string' && Boolean(keyword))
    .sort((a, b) => keywordTime(b) - keywordTime(a) || a.localeCompare(b))
  for (const keyword of searchCandidates) {
    if (searchSeen.has(keyword)) continue
    searchSeen.add(keyword)
    if (!searchKeywordActive(keyword)) continue
    searchHistory.push(keyword)
    if (searchHistory.length >= 12) break
  }

  // Settings: per-field last-writer-wins (newer per-key timestamp; deterministic tie-break),
  // so concurrent edits to different settings keys on different devices never clobber each other.
  const settingsMerge = mergeSettingsByField(local, remote)
  const settings = settingsMerge.settings
  const settingsMeta = settingsMerge.settingsMeta
  const settingsUpdatedAt = settingsMerge.settingsUpdatedAt
  const settingsFromRemote = settingsMerge.settingsFromRemote

  const mergedPlaylists = playlists.map((p) => {
    let changed = false
    const tracks = (p.tracks || []).map((t) => {
      const c = canonicalTrack(t)
      if (c !== t) changed = true
      return c
    })
    return changed ? { ...p, tracks } : p
  })

  // Lyric overrides: merge newest record per key (删除墓碑也参与合并), then migrate legacy
  // source:id / localSyncId keys to the stable logical song identity key.
  const rawLyricOverrides = mergeNewestEntryMap<LyricOverride>(
    local.data.lyricOverrides,
    remote.data.lyricOverrides,
    (value) => isUsableLyricOverrideRecord(value)
  )
  const lyricTracks: Track[] = [
    ...favorites,
    ...mergedPlaylists.flatMap((p) => p.tracks || []),
    ...history.map((e) => e.track),
    ...collectTracksFromSyncData(local.data),
    ...collectTracksFromSyncData(remote.data)
  ]
  const lyricOverridesRaw = canonicalizeLyricOverrides(rawLyricOverrides, lyricTracks, sourceOverrides)

  // 多源同一首歌的封面/歌词/偏移可能分散在不同写法生成的逻辑键上（例如另一端的旧曲目名
  // 与当前端换源后的曲目名不同）。统一把逻辑同曲的覆盖键归并到最新 sourceOverride 键，
  // 保证任何端解析封面/歌词都能命中用户手机上调好的元信息。
  const sourceAliasMap = buildSourceOverrideAliasMap(sourceOverrides, lyricTracks)
  const coverOverridesOut = remapOverrideKeysByAlias(coverOverrides, sourceAliasMap)
  const lyricOverrides = remapOverrideKeysByAlias(lyricOverridesRaw, sourceAliasMap)
  const lyricOffsetsOut = remapOverrideKeysByAlias(lyricOffsets, sourceAliasMap)

  const mergedPayload: SyncPayload = {
    version: 1,
    schemaVersion: SYNC_SCHEMA_VERSION,
    updatedAt: Math.max(Date.now(), local.updatedAt || 0, remote.updatedAt || 0),
    deviceId: local.deviceId,
    deviceName: local.deviceName,
    settingsUpdatedAt,
    settingsMeta,
    data: {
      favorites,
      playlists: mergedPlaylists,
      history,
      searchHistory,
      settings,
      lyricOverrides,
      coverOverrides: coverOverridesOut,
      sourceOverrides,
      lyricOffsets: lyricOffsetsOut
    },
    tombstones: {
      deletedPlaylists,
      favoriteMeta: mergedFavoriteMeta,
      historyClearedAt,
      historyRemoved,
      searchHistoryClearedAt,
      searchHistoryMeta: searchHistoryMetaOut
    }
  }
  // TTL 压缩：回收超过保留期的墓碑，避免云端同步文件随使用年限无限膨胀
  const compacted = pruneSyncTombstones(mergedPayload, options.now ?? Date.now(), options.ttlMs)
  return {
    payload: compacted,
    settingsFromRemote,
    settingsMeta,
    remoteWonSettingsKeys: settingsMerge.remoteWonKeys
  }
}

function applyPayload(payload: SyncPayload, settingsFromRemote: boolean): void {
  const data = payload.data || ({} as SyncPayload['data'])
  const dataTracks: Track[] = [
    ...(data.favorites || []),
    ...(data.playlists || []).flatMap((p) => p?.tracks || []),
    ...(data.history || []).map((e) => e?.track).filter(Boolean),
    ...Object.values(data.sourceOverrides || {})
      .map((ov) => ov?.track)
      .filter(Boolean)
  ]
  const aliasMap = buildSourceOverrideAliasMap(data.sourceOverrides, dataTracks as Track[])
  useLibraryStore.getState().applySyncData({
    favorites: data.favorites || [],
    playlists: data.playlists || [],
    history: data.history || [],
    searchHistory: data.searchHistory || [],
    syncMeta: {
      settingsUpdatedAt: payload.settingsUpdatedAt || 0,
      settingsMeta: payload.settingsMeta || {},
      deletedPlaylists: payload.tombstones.deletedPlaylists || {},
      favoriteMeta: payload.tombstones.favoriteMeta || {},
      historyClearedAt: payload.tombstones.historyClearedAt,
      historyRemoved: payload.tombstones.historyRemoved || {},
      searchHistoryClearedAt: payload.tombstones.searchHistoryClearedAt,
      searchHistoryMeta: payload.tombstones.searchHistoryMeta || {}
    },
    lyricOverrides: remapOverrideKeysByAlias(data.lyricOverrides, aliasMap),
    coverOverrides: remapOverrideKeysByAlias(data.coverOverrides, aliasMap),
    sourceOverrides: data.sourceOverrides || {},
    lyricOffsets: remapOverrideKeysByAlias(data.lyricOffsets, aliasMap)
  })
  // 字段级合并后 payload.data.settings 已包含本端与云端各自最新的设置；仅当云端有胜出键时写回，
  // 避免本地未变化时触发无意义的设置持久化与自动同步循环。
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
      settingsMeta: {},
      deletedPlaylists: {},
      favoriteMeta: {},
      historyClearedAt: 0,
      historyRemoved: {},
      searchHistoryClearedAt: 0,
      searchHistoryMeta: {}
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
let lastSetLastSyncAt = 0
let checkpointScope = ''
let autoTimer: ReturnType<typeof setTimeout> | null = null
let pollTimer: ReturnType<typeof setTimeout> | null = null
let autoSyncFailures = 0

// 同步热路径缓存：
// 1) 本地 payload 依赖的 zustand 切片引用不变时复用构建结果与指纹，避免每次切页/轮询都 JSON.stringify 整库；
// 2) 云端版本未变化时复用本会话已拉取并解密/还原封面后的远端 payload，避免重复 PBKDF2+AES-GCM+封面下载；
// 3) 首页/切页等高频交互只做一次 HEAD 版本检查，不再反复拉整份正文导致主线程长任务。
interface LocalSnapshotCache {
  deps: unknown[]
  payload: SyncPayload
  fp: string
}
interface RemoteSnapshotCache {
  version: string
  payload: SyncPayload
  fp: string
}
let localSnapshotCache: LocalSnapshotCache | null = null
let remoteSnapshotCache: RemoteSnapshotCache | null = null
let diagnosticsMemory: SyncDiagnosticEntry[] | null = null
let diagnosticsPersistTimer: ReturnType<typeof setTimeout> | null = null

function localSnapshotDeps(status: SyncStatus | null): unknown[] {
  const lib = useLibraryStore.getState()
  const settings = useSettingsStore.getState().settings
  return [
    lib.favorites,
    lib.playlists,
    lib.history,
    lib.searchHistory,
    lib.lyricOverrides,
    lib.coverOverrides,
    lib.sourceOverrides,
    lib.lyricOffsets,
    lib.localTracks,
    lib.syncMeta,
    settings,
    status?.config?.deviceId || '',
    status?.config?.deviceName || ''
  ]
}

function sameDeps(a: unknown[], b: unknown[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/** 获取当前本地同步快照（payload + 指纹），引用未变时零重建/零序列化 */
function getLocalSnapshot(status: SyncStatus | null): { payload: SyncPayload; fp: string } {
  const deps = localSnapshotDeps(status)
  if (localSnapshotCache && sameDeps(localSnapshotCache.deps, deps)) {
    return { payload: { ...localSnapshotCache.payload, updatedAt: Date.now() }, fp: localSnapshotCache.fp }
  }
  const payload = buildLocalPayload(status)
  const fp = fingerprint(payload)
  localSnapshotCache = { deps, payload, fp }
  return { payload, fp }
}

function cacheRemoteSnapshot(version: string, payload: SyncPayload, fp?: string): void {
  if (!version) {
    remoteSnapshotCache = null
    return
  }
  remoteSnapshotCache = { version, payload, fp: fp || fingerprint(payload) }
}

function invalidateSyncRuntimeCaches(clearRemote = true): void {
  localSnapshotCache = null
  if (clearRemote) remoteSnapshotCache = null
}

function sameSyncStatus(a: SyncStatus | null, b: SyncStatus | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (a.configured !== b.configured || a.hasPassword !== b.hasPassword || a.hasPassphrase !== b.hasPassphrase) return false
  const ca = a.config || ({} as SyncStatus['config'])
  const cb = b.config || ({} as SyncStatus['config'])
  return (
    ca.provider === cb.provider &&
    ca.url === cb.url &&
    ca.username === cb.username &&
    ca.accountId === cb.accountId &&
    ca.remotePath === cb.remotePath &&
    ca.autoSync === cb.autoSync &&
    ca.lastSyncAt === cb.lastSyncAt &&
    ca.deviceId === cb.deviceId &&
    ca.deviceName === cb.deviceName
  )
}

const CHECKPOINT_KEY = 'qiyin_sync_checkpoint_v1'
// 冷启动后给本地库/设置恢复留出短暂稳定时间，随后立即做一次轻量 HEAD/合并，尽快追平另一端改动
const AUTO_SYNC_BOOT_DELAY_MS = 6_000
const SYNC_MODULE_BOOT_AT = Date.now()
// 其他设备改云端时，自动同步最少间隔多久才做一次完整正文拉取（交互/起播刷新可绕过该冷却）
const AUTO_PULL_COOLDOWN_MS = 30_000
const AUTO_POLL_BASE_MS = 20_000
const AUTO_POLL_JITTER_MS = 10_000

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
  remoteSnapshotCache = null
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
  lastSetLastSyncAt = 0
  remoteSnapshotCache = null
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

const DIAGNOSTICS_KEY = 'qiyin_sync_diagnostics_v1'
const SNAPSHOT_KEY = 'qiyin_sync_snapshot_v1'
const SNAPSHOT_META_KEY = 'qiyin_sync_snapshot_meta_v1'
const MAX_DIAGNOSTIC_ENTRIES = 50
const MAX_SNAPSHOT_CHARS = 4_000_000

function errorMessage(err: unknown): string {
  if (!err) return '未知错误'
  const raw = String((err as any)?.message || err)
  // Electron/Android 桥可能把错误包装成 "Error invoking remote method 'sync:push': Error: SYNC_CONFLICT"
  if (raw.includes('SYNC_CONFLICT')) return '云端已被其他设备更新，正在重新合并'
  return raw
}

function isConflictError(err: unknown): boolean {
  const raw = String((err as any)?.message || err || '')
  return raw.includes('SYNC_CONFLICT') || /HTTP 412\b/.test(raw)
}

function loadDiagnosticsFromStorage(): SyncDiagnosticEntry[] {
  if (diagnosticsMemory) return diagnosticsMemory
  try {
    if (typeof localStorage === 'undefined') return (diagnosticsMemory = [])
    const raw = localStorage.getItem(DIAGNOSTICS_KEY)
    if (!raw) return (diagnosticsMemory = [])
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return (diagnosticsMemory = [])
    return (diagnosticsMemory = parsed
      .filter((e) => e && typeof e === 'object' && typeof e.at === 'number' && typeof e.message === 'string')
      .slice(-MAX_DIAGNOSTIC_ENTRIES) as SyncDiagnosticEntry[])
  } catch {
    return (diagnosticsMemory = [])
  }
}

function appendDiagnostic(entry: SyncDiagnosticEntry): SyncDiagnosticEntry[] {
  const list = [...loadDiagnosticsFromStorage(), entry].slice(-MAX_DIAGNOSTIC_ENTRIES)
  diagnosticsMemory = list
  // 高频无变化轮询/切页校准也会写诊断；延后合并落盘，避免在切页动画期间同步写 localStorage
  if (!diagnosticsPersistTimer && typeof setTimeout === 'function') {
    diagnosticsPersistTimer = setTimeout(() => {
      diagnosticsPersistTimer = null
      try {
        if (typeof localStorage !== 'undefined' && diagnosticsMemory) {
          localStorage.setItem(DIAGNOSTICS_KEY, JSON.stringify(diagnosticsMemory))
        }
      } catch {
        // ignore storage quota
      }
    }, 400)
  }
  return list
}

function readSnapshotMeta(): { scope: string; at: number } | null {
  try {
    if (typeof localStorage === 'undefined') return null
    const raw = localStorage.getItem(SNAPSHOT_META_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed.at !== 'number' || typeof parsed.scope !== 'string') return null
    return parsed
  } catch {
    return null
  }
}

function saveSyncSnapshot(scope: string, payload: SyncPayload): boolean {
  try {
    if (typeof localStorage === 'undefined') return false
    const at = Date.now()
    const text = JSON.stringify({ scope, at, payload })
    if (text.length > MAX_SNAPSHOT_CHARS) return false
    localStorage.setItem(SNAPSHOT_KEY, text)
    localStorage.setItem(SNAPSHOT_META_KEY, JSON.stringify({ scope, at }))
    return true
  } catch {
    return false
  }
}

function clearSyncSnapshot(): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.removeItem(SNAPSHOT_KEY)
    localStorage.removeItem(SNAPSHOT_META_KEY)
  } catch {
    // ignore
  }
}

function readSyncSnapshot(scope: string): { at: number; payload: SyncPayload } | null {
  try {
    if (typeof localStorage === 'undefined') return null
    const raw = localStorage.getItem(SNAPSHOT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || parsed.scope !== scope || !parsed.payload) return null
    const validation = validateAndMigrateSyncPayload(parsed.payload)
    if (!validation.ok || !validation.payload) return null
    return { at: Number(parsed.at) || 0, payload: validation.payload }
  } catch {
    return null
  }
}

function pushOptionsForMeta(meta: { exists: boolean; etag?: string } | null): { ifMatch?: string; ifNoneMatch?: boolean } {
  if (!meta) return {}
  if (!meta.exists) return { ifNoneMatch: true }
  return meta.etag ? { ifMatch: meta.etag } : {}
}

function validatedRemotePayload(raw: unknown): SyncPayload {
  const validation = validateAndMigrateSyncPayload(raw)
  if (!validation.ok || !validation.payload) {
    throw new Error(`云端同步数据格式异常，已拒绝覆盖本地数据（${validation.errors.join('；') || '未知错误'}）`)
  }
  return validation.payload
}

interface SyncState {
  status: SyncStatus | null
  syncing: boolean
  lastMessage: string
  diagnostics: SyncDiagnosticEntry[]
  snapshotAt: number | null
  loadStatus: () => Promise<SyncStatus>
  login: (input: { phone: string; password: string }) => Promise<{ status: SyncStatus; switched: boolean }>
  saveConfig: (input: SyncConfigInput) => Promise<SyncStatus>
  test: (input?: Partial<SyncConfigInput>) => Promise<SyncTestResult>
  syncNow: (
    mode: 'merge' | 'push' | 'pull',
    options?: { auto?: boolean; startup?: boolean; interactive?: boolean }
  ) => Promise<{ ok: boolean; message: string }>
  logout: () => Promise<SyncStatus>
  refreshDiagnostics: () => void
  clearDiagnostics: () => void
  restoreLastSnapshot: () => Promise<{ ok: boolean; message: string }>
  scheduleAutoSync: (delayMs?: number) => void
  startAutoSync: () => () => void
}

const initialSnapshotMeta = readSnapshotMeta()

export const useSyncStore = create<SyncState>((set, get) => ({
  status: null,
  syncing: false,
  lastMessage: '',
  diagnostics: loadDiagnosticsFromStorage(),
  snapshotAt: initialSnapshotMeta?.at ?? null,

  loadStatus: async () => {
    const status = await window.pulque.sync.status()
    // 状态没有变化时复用同一个 status 引用，避免常驻的顶部栏/我的页订阅者被无意义重绘
    if (!sameSyncStatus(get().status, status)) set({ status })
    return status
  },

  login: async (input) => {
    const result = await window.pulque.sync.login(input)
    if (result.switched) {
      clearLocalCloudData()
      clearSyncSnapshot()
    }
    invalidateSyncRuntimeCaches()
    set({ status: result.status, lastMessage: '', ...(result.switched ? { snapshotAt: null } : {}) })
    resetCheckpoint()
    useCloudMusicStore.getState().onAuthChanged().catch(() => undefined)
    return result
  },

  saveConfig: async (input) => {
    const status = await window.pulque.sync.saveConfig(input)
    clearSyncSnapshot()
    invalidateSyncRuntimeCaches()
    set({ status, snapshotAt: null })
    resetCheckpoint()
    useCloudMusicStore.getState().onAuthChanged().catch(() => undefined)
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
    const startedAt = Date.now()
    let conflictRetries = 0
    let downloadedBytes = 0
    let uploadedBytes = 0
    let snapshotSaved = false

    const done = (message: string, ok = true, detail?: string) => {
      const entry: SyncDiagnosticEntry = {
        at: Date.now(),
        mode,
        ok,
        message,
        durationMs: Date.now() - startedAt,
        ...(downloadedBytes ? { downloadedBytes } : {}),
        ...(uploadedBytes ? { uploadedBytes } : {}),
        ...(conflictRetries ? { conflictRetries } : {}),
        deviceId: get().status?.config.deviceId,
        ...(detail ? { detail: detail.slice(0, 400) } : {})
      }
      set({ lastMessage: message, diagnostics: appendDiagnostic(entry) })
      return { ok, message }
    }

    try {
      let status = get().status
      if (!status) status = await get().loadStatus()
      if (!status.configured) {
        throw new Error('请先登录 PQ 云账号（账号 + 密码）')
      }
      hydrateCheckpoint(status)
      const scope = checkpointScope || syncScopeOf(status)

      const pullRemote = async () => {
        const remote = await window.pulque.sync.pull()
        if (remote.exists && remote.payload) {
          try {
            downloadedBytes += JSON.stringify(remote.payload).length
          } catch {
            // approximate only
          }
        }
        return remote
      }

      const doPush = async (payload: SyncPayload, meta: { exists: boolean; etag?: string } | null) => {
        const res = await window.pulque.sync.push(payload, pushOptionsForMeta(meta))
        if (res && typeof res.bytes === 'number' && res.bytes > 0) uploadedBytes += res.bytes
      }

      const touchLastSync = async (force = false) => {
        const now = Date.now()
        // 高频自动校准/切页 HEAD 不需要每次都写 Preferences（还会让 status.lastSyncAt 变化触发顶部栏重绘）
        if (!force && now - lastSetLastSyncAt < 60_000) return
        lastSetLastSyncAt = now
        await window.pulque.sync.setLastSync(now)
      }

      const snapshotBeforeApply = () => {
        if (snapshotSaved) return
        snapshotSaved = true
        const saved = saveSyncSnapshot(scope, getLocalSnapshot(status!).payload)
        if (saved) set({ snapshotAt: readSnapshotMeta()?.at ?? Date.now() })
      }

      type FinalizeRemote =
        | { mode: 'pushed'; payload: SyncPayload; fp: string }
        | { mode: 'known'; version: string; payload?: SyncPayload; fp?: string }
      const finalize = async (message: string, syncedLocalHash?: string, remoteInfo?: FinalizeRemote) => {
        // lastSyncedHash 必须代表“这次真正与云端对齐的本地快照”，不能等网络收尾后再读当前状态：
        // 同步过程中用户新点的收藏/清空收藏如果被误记成已同步，之后自动同步会因指纹相等而永久跳过上传。
        const syncedHash = syncedLocalHash || getLocalSnapshot(status!).fp
        lastSyncedHash = syncedHash
        await touchLastSync(!options?.auto)
        if (remoteInfo?.mode === 'pushed') {
          // 只有真正上传后云端版本才变化，这里重新 HEAD 记录新 ETag 并缓存本次上传内容
          const metaAfter = await inspectRemoteMeta()
          if (metaAfter?.exists && metaAfter.version) {
            lastRemoteVersion = metaAfter.version
            cacheRemoteSnapshot(lastRemoteVersion, remoteInfo.payload, remoteInfo.fp)
          } else if (metaAfter && !metaAfter.exists) {
            lastRemoteVersion = ''
            remoteSnapshotCache = null
          } else {
            remoteSnapshotCache = null
          }
        } else if (remoteInfo?.mode === 'known') {
          lastRemoteVersion = remoteInfo.version
          if (remoteInfo.version && remoteInfo.payload) {
            cacheRemoteSnapshot(remoteInfo.version, remoteInfo.payload, remoteInfo.fp)
          } else if (!remoteInfo.version) {
            remoteSnapshotCache = null
          }
        } else {
          const metaAfter = await inspectRemoteMeta()
          if (metaAfter?.exists && metaAfter.version) lastRemoteVersion = metaAfter.version
          else if (metaAfter && !metaAfter.exists) lastRemoteVersion = ''
        }
        persistCheckpoint()
        const latest = await get().loadStatus()
        const latestFp = getLocalSnapshot(latest).fp
        const hasPendingLocalChanges = latestFp !== lastSyncedHash
        const result = done(message)
        // 同步完成顺带校准自建云端曲库清单（内部 12s 节流）：另一端刚上传的歌曲无需等重启即可命中云端音源
        useCloudMusicStore.getState().revalidate()
        if (hasPendingLocalChanges) get().scheduleAutoSync(600)
        return result
      }

      if (mode === 'push') {
        for (let attempt = 0; attempt < 3; attempt++) {
          const meta = await inspectRemoteMeta()
          let snap = getLocalSnapshot(status)
          let payloadToPush = snap.payload
          let payloadFp = snap.fp
          if (attempt > 0) {
            // 条件写入失败（其他设备并发修改云端）：重新拉取合并，绝不静默覆盖对端改动
            const remote = await pullRemote()
            if (remote.exists && remote.payload) {
              const remotePayload = validatedRemotePayload(remote.payload)
              const current = getLocalSnapshot(status)
              const merged = mergePayloads(current.payload, remotePayload)
              snapshotBeforeApply()
              applyPayload(merged.payload, merged.settingsFromRemote)
              payloadToPush = merged.payload
              payloadFp = fingerprint(merged.payload)
            }
          }
          try {
            await doPush(payloadToPush, meta)
            return await finalize('已上传到云端', payloadFp, { mode: 'pushed', payload: payloadToPush, fp: payloadFp })
          } catch (err) {
            if (isConflictError(err) && attempt < 2) {
              conflictRetries += 1
              continue
            }
            throw err
          }
        }
        throw new Error('云端同步冲突重试次数过多，请稍后重试')
      }

      if (mode === 'pull') {
        const remote = await pullRemote()
        if (!remote.exists || !remote.payload) throw new Error('云端还没有同步数据')
        const remotePayload = validatedRemotePayload(remote.payload)
        snapshotBeforeApply()
        applyPayload(remotePayload, true)
        const appliedHash = getLocalSnapshot(status).fp
        return await finalize('已从云端恢复数据', appliedHash)
      }

      // merge：先用 HEAD/PROPFIND 查云端版本，未变化时零正文下载；
      // 写入使用 ETag 条件 PUT（If-Match / If-None-Match），并发冲突时自动重新拉取合并重试。
      for (let attempt = 0; attempt < 3; attempt++) {
        const remoteMeta = await inspectRemoteMeta()
        const localSnap = getLocalSnapshot(status)
        const localNow = localSnap.payload
        let localFp = localSnap.fp
        let localDirty = !lastSyncedHash || localFp !== lastSyncedHash
        // 本地收藏/歌单/历史携带本地文件或下载来源绑定时，不能走“云端没变直接上传本地/本地没变直接采用云端”的快路径，
        // 否则会把另一端的本地文件收藏或播放列表/历史覆盖成在线条目或相反；必须走 mergePayloads 的等价折叠。
        const bindingTracksOf = (p: SyncPayload): Track[] => [
          ...(p.data.favorites || []),
          ...(p.data.playlists || []).flatMap((pl) => pl.tracks || []),
          ...(p.data.history || []).map((e) => e.track).filter(Boolean)
        ]
        const hasBindingSensitiveFavorite = (p: SyncPayload) =>
          bindingTracksOf(p).some((t) => t.source === 'local' || Boolean(t.downloadSource))
        const localHasPinnedOnlineFavorite = bindingTracksOf(localNow).some(
          (t) => t.source !== 'local' && Boolean(t.downloadSource)
        )
        const remoteUnchanged = Boolean(
          attempt === 0 && remoteMeta && remoteMeta.exists && lastRemoteVersion && remoteMeta.version === lastRemoteVersion
        )

        if (remoteUnchanged) {
          if (!localDirty) {
            // 云端版本与上次同步一致、本地也自上次同步后未改动：零正文、零解密、零重建直接返回。
            // 即使存在 downloadSource 固定的在线收藏也可以安全跳过（两边都未变化，不可能覆盖任何一端的绑定）。
            await touchLastSync(!options?.auto)
            const latest = await get().loadStatus()
            if (getLocalSnapshot(latest).fp !== lastSyncedHash) get().scheduleAutoSync(600)
            return done('已是最新，云端无变化')
          }
          if (!localHasPinnedOnlineFavorite) {
            // 云端没变、只有本地新增了改动：直接条件上传本地，无需先下载整份再合并。
            try {
              await doPush(localNow, remoteMeta)
              return await finalize('同步完成，云端已更新', localFp, { mode: 'pushed', payload: localNow, fp: localFp })
            } catch (err) {
              if (isConflictError(err) && attempt < 2) {
                conflictRetries += 1
                continue
              }
              throw err
            }
          }
        }

        if (attempt === 0 && !remoteUnchanged) {
          // 其他设备在频繁改动云端但本地并无新改动时，自动同步对完整正文拉取做冷却，
          // 避免每次轮询/每次冷启动都下载整份同步文件（手动同步不受限）。
          if (
            options?.auto &&
            !options?.interactive &&
            !localDirty &&
            remoteMeta &&
            remoteMeta.exists &&
            lastPullAt &&
            Date.now() - lastPullAt < AUTO_PULL_COOLDOWN_MS
          ) {
            return done('云端有更新，稍后自动同步')
          }
          // 冷启动后的首次自动检查只做轻量 HEAD：确认云端有更新也不在刚打开软件时拉整份正文。
          if (options?.startup && !localDirty && remoteMeta && remoteMeta.exists) {
            return done('检测到云端更新，稍后自动同步')
          }
        }

        let remoteVersion = remoteMeta?.exists && remoteMeta.version ? remoteMeta.version : ''
        let remote: SyncPullResult
        let remotePayload: SyncPayload | null = null
        let remoteFp = ''
        let pulled = false
        if (remoteMeta && remoteMeta.exists === false) {
          // HEAD 已明确云端不存在：无需再 GET 一次空文件
          remote = { exists: false }
        } else if (
          remoteMeta &&
          remoteUnchanged &&
          remoteSnapshotCache &&
          remoteSnapshotCache.version === remoteMeta.version
        ) {
          // 云端版本没变，直接复用本会话上次拉取/上传后的已校验、已解密、已还原封面的 payload：
          // 既保留固定来源收藏的等价折叠语义，又不需要重新下载正文/PBKDF2/AES-GCM/封面 SHA-256。
          remote = { exists: true, payload: remoteSnapshotCache.payload }
          remotePayload = remoteSnapshotCache.payload
          remoteFp = remoteSnapshotCache.fp
        } else {
          remote = await pullRemote()
          pulled = true
          lastPullAt = Date.now()
        }
        // 必须在真正发生过网络拉取之后再读取本地状态：pull() 期间用户新点的收藏、歌单改动
        // 如果用在请求前拍的旧快照去合并并 applyPayload，会被整体覆盖丢失（读-改-写竞态）。
        let local = localNow
        if (pulled) {
          const latestSnap = getLocalSnapshot(status)
          local = latestSnap.payload
          localFp = latestSnap.fp
          localDirty = !lastSyncedHash || localFp !== lastSyncedHash
        }
        if (!remote.exists || !remote.payload) {
          try {
            await doPush(local, remoteMeta)
            return await finalize('云端暂无数据，已上传本地数据', localFp, { mode: 'pushed', payload: local, fp: localFp })
          } catch (err) {
            if (isConflictError(err) && attempt < 2) {
              conflictRetries += 1
              continue
            }
            throw err
          }
        }
        if (!remotePayload) {
          remotePayload = validatedRemotePayload(remote.payload)
          remoteFp = fingerprint(remotePayload)
        }
        if (remoteVersion) cacheRemoteSnapshot(remoteVersion, remotePayload, remoteFp)
        const resolveRemoteVersion = async (): Promise<string> => {
          if (remoteVersion) return remoteVersion
          const metaAfter = await inspectRemoteMeta()
          remoteVersion = metaAfter?.exists && metaAfter.version ? metaAfter.version : ''
          if (remoteVersion) cacheRemoteSnapshot(remoteVersion, remotePayload!, remoteFp)
          return remoteVersion
        }
        const localUnchanged = Boolean(lastSyncedHash && localFp === lastSyncedHash)
        const bindingSensitive = hasBindingSensitiveFavorite(local) || hasBindingSensitiveFavorite(remotePayload)
        if (localUnchanged && !bindingSensitive) {
          if (remoteFp === localFp) {
            const version = await resolveRemoteVersion()
            return await finalize(
              '已是最新，云端无变化',
              localFp,
              version ? { mode: 'known', version, payload: remotePayload, fp: remoteFp } : undefined
            )
          }
          // 本地自上次同步后没有任何改动，云端变化来自其他设备：
          // 直接采用云端数据并落盘，不再把本地旧顺序/元数据差异合并后回传。
          snapshotBeforeApply()
          applyPayload(remotePayload, true)
          const appliedHash = getLocalSnapshot(status).fp
          const version = await resolveRemoteVersion()
          return await finalize(
            '已从云端更新',
            appliedHash,
            version ? { mode: 'known', version, payload: remotePayload, fp: remoteFp } : undefined
          )
        }
        // mergePayloads 与 applyPayload 在同一个同步执行片段里完成，中间没有 await，
        // 不会再有本地写入插入其间。
        const { payload, settingsFromRemote } = mergePayloads(local, remotePayload)
        const mergedFp = fingerprint(payload)
        let appliedHash = localFp
        if (mergedFp !== localFp) {
          snapshotBeforeApply()
          applyPayload(payload, settingsFromRemote)
          appliedHash = getLocalSnapshot(status).fp
        }
        if (mergedFp === remoteFp) {
          const version = await resolveRemoteVersion()
          return await finalize(
            '已是最新，无需上传',
            appliedHash,
            version ? { mode: 'known', version, payload: remotePayload, fp: remoteFp } : undefined
          )
        }
        try {
          await doPush(payload, remoteMeta)
          return await finalize('同步完成，云端与本地已合并', mergedFp, { mode: 'pushed', payload, fp: mergedFp })
        } catch (err) {
          if (isConflictError(err) && attempt < 2) {
            conflictRetries += 1
            continue
          }
          throw err
        }
      }
      throw new Error('云端同步冲突重试次数过多，请稍后重试')
    } catch (err) {
      const message = errorMessage(err)
      done(message, false, message === String((err as any)?.message || err) ? '' : String((err as any)?.message || err))
      throw err
    } finally {
      set({ syncing: false })
    }
  },

  refreshDiagnostics: () => {
    diagnosticsMemory = null
    set({ diagnostics: loadDiagnosticsFromStorage(), snapshotAt: readSnapshotMeta()?.at ?? null })
  },

  clearDiagnostics: () => {
    diagnosticsMemory = []
    try {
      if (typeof localStorage !== 'undefined') localStorage.removeItem(DIAGNOSTICS_KEY)
    } catch {
      // ignore
    }
    set({ diagnostics: [] })
  },

  restoreLastSnapshot: async () => {
    try {
      let status = get().status
      if (!status) status = await get().loadStatus()
      const scope = syncScopeOf(status)
      const snap = readSyncSnapshot(scope)
      if (!snap) return { ok: false, message: '没有可恢复的同步前备份' }
      applyPayload(snap.payload, true)
      const message = `已恢复到 ${new Date(snap.at).toLocaleString()} 的同步前数据`
      const entry: SyncDiagnosticEntry = {
        at: Date.now(),
        mode: 'restore',
        ok: true,
        message,
        durationMs: 0,
        deviceId: status.config.deviceId
      }
      set({ diagnostics: appendDiagnostic(entry), lastMessage: message })
      // 恢复后本地与云端可能不同，清空基线让下一次同步做完整合并，而不是把恢复数据当“未改动”
      lastSyncedHash = null
      persistCheckpoint()
      return { ok: true, message }
    } catch (err) {
      const message = errorMessage(err)
      set({
        diagnostics: appendDiagnostic({
          at: Date.now(),
          mode: 'restore',
          ok: false,
          message,
          durationMs: 0
        })
      })
      return { ok: false, message }
    }
  },

  logout: async () => {
    const status = await window.pulque.sync.logout()
    clearSyncSnapshot()
    invalidateSyncRuntimeCaches()
    set({ status, lastMessage: '', snapshotAt: null })
    resetCheckpoint()
    useCloudMusicStore.getState().resetForLogout()
    return status
  },

  scheduleAutoSync: (delayMs = 8000) => {
    // 调用方（App 订阅 / 持久化层）已经排除了 hydrate 之前的初始状态；
    // 用户刚打开软件就修改收藏/歌词/封面/音源时也必须尽快上传，不能因为冷启动保护窗口被跳过。
    if (autoTimer) clearTimeout(autoTimer)
    autoTimer = setTimeout(async () => {
      autoTimer = null
      let s = get()
      let status = s.status
      if (!status) {
        // 冷启动/刚登录时本地写入可能早于 sync.status 加载完成：这里补加载一次，避免本地改动永远排不进同步
        try {
          status = await s.loadStatus()
        } catch {
          return
        }
        s = get()
      }
      if (s.syncing) {
        get().scheduleAutoSync(1200)
        return
      }
      if (!status?.configured || !status.config.autoSync) return
      hydrateCheckpoint(status)
      const local = buildLocalPayload(status)
      const localFp = fingerprint(local)
      if (lastSyncedHash && localFp === lastSyncedHash) return
      try {
        const res = await get().syncNow('merge', { auto: true })
        if (res.ok) {
          autoSyncFailures = 0
          // 兜底：如果同步期间本地又发生改动（例如收藏/清空收藏），确保再排一次追平
          const after = buildLocalPayload(status)
          if (!lastSyncedHash || fingerprint(after) !== lastSyncedHash) get().scheduleAutoSync(1000)
        } else if (res.message === '正在同步中') {
          get().scheduleAutoSync(1000)
        }
      } catch {
        // 本地有未上传改动但网络暂时失败：指数退避重试，恢复后无需用户手动点同步
        autoSyncFailures += 1
        if (typeof navigator === 'undefined' || navigator.onLine !== false) {
          get().scheduleAutoSync(Math.min(30_000, 4000 * Math.pow(2, Math.min(3, autoSyncFailures - 1))))
        }
      }
    }, Math.max(0, delayMs))
  },

  startAutoSync: () => {
    let disposed = false
    let failures = 0
    const isForeground = () => {
      if (typeof document === 'undefined') return true
      try {
        if (document.visibilityState === 'hidden') return false
        return !document.documentElement.classList.contains('app-background')
      } catch {
        return document.visibilityState !== 'hidden'
      }
    }
    const schedulePoll = (delay?: number) => {
      if (disposed) return
      if (pollTimer) clearTimeout(pollTimer)
      const wait = delay ?? AUTO_POLL_BASE_MS + Math.random() * AUTO_POLL_JITTER_MS
      pollTimer = setTimeout(async () => {
        pollTimer = null
        if (disposed) return
        const s = get()
        if (isForeground() && !s.syncing && s.status?.configured && s.status.config.autoSync) {
          try {
            const res = await s.syncNow('merge', { auto: true })
            if (res.ok) failures = 0
          } catch {
            failures++
            const retry = Math.min(120_000, 12_000 * Math.pow(2, failures - 1)) + Math.random() * 3_000
            schedulePoll(retry)
            return
          }
        }
        schedulePoll()
      }, wait)
    }
    // 更多自动同步场景：网络恢复时立即做一次轻量、节流的云端校准
    // （回到前台/页面可见由 App 统一监听触发 refreshCloudFromRemote，避免同一事件重复发起两次完整同步）
    const wake = (delay = 250) => {
      if (disposed) return
      if (!isForeground()) return
      get().scheduleAutoSync(delay)
    }
    const onOnline = () => wake(200)
    try {
      window.addEventListener('online', onOnline)
    } catch {
      // ignore
    }
    let removeNetworkListener: (() => void) | null = null
    import('@capacitor/network')
      .then(({ Network }) => {
        if (disposed) return
        Network.addListener('networkStatusChange', (status) => {
          if (status?.connected) wake(300)
        })
          .then((handle) => {
            if (disposed) handle.remove().catch(() => undefined)
            else removeNetworkListener = () => {
              handle.remove().catch(() => undefined)
            }
          })
          .catch(() => undefined)
      })
      .catch(() => undefined)
    get()
      .loadStatus()
      .then((status) => {
        if (disposed) return
        if (status.configured && status.config.autoSync) {
          setTimeout(() => {
            if (disposed) return
            const s = get()
            if (s.status?.configured && s.status.config.autoSync) {
              // 启动后做一次交互式轻量合并：云端无变化时只有 HEAD/PROPFIND 零正文，有变化时立即追平
              refreshCloudFromRemote({ force: true }).catch(() => {
                failures++
                schedulePoll(20_000)
              })
            }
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
      try {
        window.removeEventListener('online', onOnline)
      } catch {
        // ignore
      }
      removeNetworkListener?.()
    }
  }
}))

let lastCloudRefreshAt = 0
let lastCloudRefreshStartedAt = 0
let lastPlaybackCloudRefreshAt = 0
let cloudRefreshInFlight: Promise<void> | null = null
let cloudRefreshQueued: { force: boolean } | null = null
let cloudRefreshRetryTimer: ReturnType<typeof setTimeout> | null = null

function waitForSyncIdle(maxWaitMs = 2500): Promise<void> {
  return new Promise((resolve) => {
    if (!useSyncStore.getState().syncing) {
      resolve()
      return
    }
    let settled = false
    let unsubscribe: (() => void) | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = () => {
      if (settled) return
      settled = true
      try {
        unsubscribe?.()
      } catch {
        // ignore
      }
      if (timer) clearTimeout(timer)
      resolve()
    }
    unsubscribe = useSyncStore.subscribe((state) => {
      if (!state.syncing) finish()
    })
    timer = setTimeout(finish, maxWaitMs)
  })
}

/**
 * 前台恢复/切页/打开最近播放等交互时立即做一次轻量云端校准（HEAD 不变零正文，交互绕过自动拉取冷却），
 * 避免另一端的封面/歌词/音源覆盖要等最多数分钟才同步过来。
 *
 * 性能保护：
 * - 同一时刻只跑一个校准任务，正在同步时合并等待而不是并发发起第二个 syncNow；
 * - 同一事件里多个监听器（visibilitychange + native-foreground + 页面挂载）在 300ms 内只执行一次；
 * - 非强制切页校准 1.5 秒节流；完成后若期间有新的强制请求，只补跑一次。
 */
export async function refreshCloudFromRemote(options?: { force?: boolean }): Promise<void> {
  if (typeof window === 'undefined') return
  const syncApi = (window as any).pulque?.sync
  if (!syncApi || typeof syncApi.status !== 'function') return
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return
  const force = Boolean(options?.force)
  const now = Date.now()
  if (!force && now - lastCloudRefreshAt < 15_000) return
  if (force && now - lastCloudRefreshStartedAt < 300) return
  if (cloudRefreshInFlight) {
    if (!cloudRefreshQueued) cloudRefreshQueued = { force }
    else if (force) cloudRefreshQueued.force = true
    return cloudRefreshInFlight
  }
  lastCloudRefreshStartedAt = now
  const run = (async () => {
    let store = useSyncStore.getState()
    if (!store.status) {
      try {
        await store.loadStatus()
      } catch {
        return
      }
      store = useSyncStore.getState()
    }
    const status = store.status
    if (!status?.configured || !status.config.autoSync) return
    if (useSyncStore.getState().syncing) {
      // 正在进行的同步本身会做 merge/HEAD；等它收尾后再补一次轻量校准，确保期间发生的云端变化不被丢掉
      await waitForSyncIdle()
      if (useSyncStore.getState().syncing) {
        cloudRefreshQueued = { force: true }
        return
      }
    }
    lastCloudRefreshAt = Date.now()
    try {
      const res = await useSyncStore.getState().syncNow('merge', { auto: true, interactive: true })
      if (!res.ok && res.message === '正在同步中') {
        cloudRefreshQueued = { force: true }
      }
    } catch {
      // 交互式刷新是 best-effort，不打断当前操作
    }
  })()
  cloudRefreshInFlight = run
  try {
    await run
  } finally {
    if (cloudRefreshInFlight === run) cloudRefreshInFlight = null
    if (cloudRefreshQueued && !cloudRefreshRetryTimer) {
      const next = cloudRefreshQueued
      cloudRefreshQueued = null
      cloudRefreshRetryTimer = setTimeout(() => {
        cloudRefreshRetryTimer = null
        refreshCloudFromRemote(next).catch(() => undefined)
      }, 320)
    }
  }
}

/**
 * 起播前轻量校准云端数据：本地云数据可能落后于另一端的手动封面/歌词/音源调整。
 * 有节流且最多等待 1.2 秒；网络慢时让同步在后台继续，不阻塞本地歌曲起播。
 */
export async function ensureCloudFreshBeforePlayback(): Promise<void> {
  if (typeof window === 'undefined') return
  const syncApi = (window as any).pulque?.sync
  if (!syncApi || typeof syncApi.status !== 'function') return
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return
  const now = Date.now()
  if (now - lastPlaybackCloudRefreshAt < 8000) return
  let store = useSyncStore.getState()
  if (!store.status) {
    try {
      await store.loadStatus()
    } catch {
      return
    }
    store = useSyncStore.getState()
  }
  const status = store.status
  lastPlaybackCloudRefreshAt = now
  const shouldMergeSync = Boolean(status?.configured && status.config.autoSync && !store.syncing)
  const run = (async () => {
    if (shouldMergeSync) {
      await useSyncStore
        .getState()
        .syncNow('merge', { auto: true, interactive: true })
        .catch(() => undefined)
    }
    if (status?.configured) {
      await useCloudMusicStore
        .getState()
        .refresh({ revalidate: true })
        .catch(() => undefined)
    }
  })()
  await Promise.race([run, new Promise<void>((resolve) => window.setTimeout(resolve, 1200))])
}
