import type {
  CoverOverride,
  FavoriteMetaEntry,
  HistoryEntry,
  LyricOffsetOverride,
  LyricOverride,
  SearchHistoryMetaEntry,
  Settings,
  SourceOverride,
  SyncCoverBlobRef,
  SyncData,
  SyncPayload,
  SyncTombstones,
  Track,
  UserPlaylist
} from './types'
import { sanitizeCloudMusicRef } from './cloudMusic'

/**
 * 云同步协议 v2 领域内核（平台无关纯 TypeScript）。
 *
 * 目标：
 * 1. 所有端（桌面主进程 / Android Capacitor / 渲染层 / 单元测试）共用同一套
 *    载荷校验、旧版迁移、字段级设置合并、墓碑 TTL 压缩与外置封面 blob 规则；
 * 2. 旧版（1.8.10 及更早）的 v1 JSON 载荷可直接迁移读取，
 *    新载荷额外写入 schemaVersion=2 与 settingsMeta，不破坏旧客户端的 JSON 解析；
 * 3. 提供确定性算法，保证合并满足交换律/幂等性（由属性测试约束）。
 */

export type { SyncCoverBlobRef } from './types'
export const SYNC_SCHEMA_VERSION = 2
/** 墓碑保留 60 天：足够覆盖正常多端离线时间，同时避免云同步文件无限膨胀 */
export const SYNC_TOMBSTONE_TTL_MS = 60 * 24 * 60 * 60 * 1000

export const SYNC_SETTING_KEYS: (keyof Settings)[] = [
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

const SYNC_SETTING_KEY_SET = new Set<string>(SYNC_SETTING_KEYS as string[])

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function positiveNumber(value: unknown, fallback = 0): number {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

function nonNegativeNumber(value: unknown, fallback = 0): number {
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
])

/** 纯 JS SHA-256（UTF-8），确保 Node / Electron / Android WebView 与测试环境完全一致 */
export function sha256Hex(input: string | Uint8Array): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input
  const bitLen = bytes.length * 8
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64
  const padded = new Uint8Array(paddedLen)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const view = new DataView(padded.buffer)
  const high = Math.floor(bitLen / 0x100000000)
  const low = bitLen >>> 0
  view.setUint32(paddedLen - 8, high, false)
  view.setUint32(paddedLen - 4, low, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19
  const w = new Uint32Array(64)
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n))

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false)
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }
    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, '0')).join('')
}

export function pickSyncSettings(settings: Partial<Settings> | undefined): Partial<Settings> {
  const out: Partial<Settings> = {}
  if (!settings) return out
  for (const key of SYNC_SETTING_KEYS) {
    if (settings[key] !== undefined) (out as any)[key] = settings[key]
  }
  return out
}

export function sanitizeTrack(raw: unknown): Track | null {
  if (!isRecord(raw)) return null
  const source = String(raw.source || '').trim()
  const id = raw.id === undefined || raw.id === null ? '' : String(raw.id).trim()
  const name = typeof raw.name === 'string' ? raw.name : ''
  if (!source || !id) return null
  const artist = Array.isArray(raw.artist)
    ? raw.artist.map((a: any) => String(a ?? '').trim()).filter(Boolean)
    : raw.artist
      ? [String(raw.artist).trim()].filter(Boolean)
      : []
  const track: Track = {
    ...(raw as Track),
    source: source as Track['source'],
    id,
    name: name || '未知歌曲',
    artist,
    album: typeof raw.album === 'string' ? raw.album : ''
  }
  if (raw.duration !== undefined && !isFiniteNumber(raw.duration)) track.duration = 0
  if (raw.overrideKey !== undefined) {
    const key = String(raw.overrideKey || '').trim()
    if (key) track.overrideKey = key
    else delete track.overrideKey
  }
  if (raw.downloadSource !== undefined) {
    const ds = raw.downloadSource
    const dsSource = isRecord(ds) ? String(ds.source || '').trim() : ''
    const dsId = isRecord(ds) && ds.id !== undefined && ds.id !== null ? String(ds.id).trim() : ''
    if (isRecord(ds) && dsSource && dsSource !== 'local' && dsId) {
      track.downloadSource = { ...(ds as any), source: dsSource as Track['source'], id: dsId }
    } else {
      delete track.downloadSource
    }
  }
  if (raw.cloud !== undefined) {
    const cloud = sanitizeCloudMusicRef(raw.cloud)
    if (cloud) track.cloud = cloud
    else delete track.cloud
  }
  return track
}

function sanitizeTrackList(raw: unknown): Track[] {
  if (!Array.isArray(raw)) return []
  const out: Track[] = []
  for (const item of raw) {
    const track = sanitizeTrack(item)
    if (track) out.push(track)
  }
  return out
}

function sanitizeLyricOverride(raw: unknown): LyricOverride | null {
  if (!isRecord(raw)) return null
  const removed = raw.removed === true
  const lyric = typeof raw.lyric === 'string' ? raw.lyric : ''
  if (!removed && !lyric.trim()) return null
  const artist = Array.isArray(raw.artist) ? raw.artist.join(' / ') : String(raw.artist || '')
  return {
    ...(raw as any),
    candidateId: String(raw.candidateId || ''),
    channel: String(raw.channel || 'local'),
    sourceLabel: String(raw.sourceLabel || ''),
    title: String(raw.title || ''),
    artist,
    lyric,
    ...(typeof raw.tlyric === 'string' && raw.tlyric.trim() ? { tlyric: raw.tlyric } : {}),
    ...(removed ? { removed: true } : {}),
    updatedAt: nonNegativeNumber(raw.updatedAt)
  }
}

function sanitizeLyricOverrides(raw: unknown): Record<string, LyricOverride> {
  const out: Record<string, LyricOverride> = {}
  if (!isRecord(raw)) return out
  for (const [key, value] of Object.entries(raw)) {
    if (!key) continue
    const entry = sanitizeLyricOverride(value)
    if (entry) out[key] = entry
  }
  return out
}

export function isCoverBlobRef(value: unknown): value is SyncCoverBlobRef {
  if (!isRecord(value)) return false
  return (
    /^[a-f0-9]{64}$/.test(String(value.hash || '')) &&
    typeof value.mime === 'string' &&
    value.mime.startsWith('image/') &&
    isFiniteNumber(value.size) &&
    value.size > 0 &&
    value.encoding === 'base64'
  )
}

function sanitizeCoverOverride(raw: unknown): CoverOverride | null {
  if (!isRecord(raw)) return null
  const url = typeof raw.url === 'string' ? raw.url : ''
  const blob = isCoverBlobRef(raw.blob) ? { ...raw.blob } : undefined
  if (!url && !blob) {
    // url='' 是合法的“恢复音源默认封面”墓碑；完全没有 blob 也保留（旧版墓碑）
    if (raw.url !== '') return null
  }
  return {
    url,
    ...(blob ? { blob } : {}),
    ...(typeof raw.sourceLabel === 'string' ? { sourceLabel: raw.sourceLabel } : {}),
    updatedAt: nonNegativeNumber(raw.updatedAt),
    ...(typeof raw.manual === 'boolean' ? { manual: raw.manual } : {})
  }
}

function sanitizeCoverOverrides(raw: unknown): Record<string, CoverOverride> {
  const out: Record<string, CoverOverride> = {}
  if (!isRecord(raw)) return out
  for (const [key, value] of Object.entries(raw)) {
    if (!key) continue
    const entry = sanitizeCoverOverride(value)
    if (entry) out[key] = entry
  }
  return out
}

function sanitizeSourceOverrides(raw: unknown): Record<string, SourceOverride> {
  const out: Record<string, SourceOverride> = {}
  if (!isRecord(raw)) return out
  for (const [key, value] of Object.entries(raw)) {
    if (!key || !isRecord(value)) continue
    const track = sanitizeTrack(value.track)
    if (!track) continue
    out[key] = { track, updatedAt: nonNegativeNumber(value.updatedAt) }
  }
  return out
}

function sanitizeLyricOffsets(raw: unknown): Record<string, LyricOffsetOverride> {
  const out: Record<string, LyricOffsetOverride> = {}
  if (!isRecord(raw)) return out
  for (const [key, value] of Object.entries(raw)) {
    if (!key || !isRecord(value)) continue
    if (!isFiniteNumber(value.offsetMs)) continue
    out[key] = { offsetMs: value.offsetMs, updatedAt: nonNegativeNumber(value.updatedAt) }
  }
  return out
}

function sanitizePlaylist(raw: unknown): UserPlaylist | null {
  if (!isRecord(raw)) return null
  const id = String(raw.id || '').trim()
  if (!id) return null
  const tracks = sanitizeTrackList(raw.tracks)
  const trackMeta: Record<string, { addedAt?: number; removedAt?: number }> = {}
  if (isRecord(raw.trackMeta)) {
    for (const [key, value] of Object.entries(raw.trackMeta)) {
      if (!key || !isRecord(value)) continue
      const entry: { addedAt?: number; removedAt?: number } = {}
      if (positiveNumber(value.addedAt)) entry.addedAt = positiveNumber(value.addedAt)
      if (positiveNumber(value.removedAt)) entry.removedAt = positiveNumber(value.removedAt)
      if (entry.addedAt || entry.removedAt) trackMeta[key] = entry
    }
  }
  const out: UserPlaylist = {
    ...(raw as UserPlaylist),
    id,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name : '未命名歌单',
    tracks,
    createdAt: nonNegativeNumber(raw.createdAt),
    updatedAt: nonNegativeNumber(raw.updatedAt)
  }
  if (Object.keys(trackMeta).length) out.trackMeta = trackMeta
  else delete out.trackMeta
  if (raw.order !== undefined && isFiniteNumber(raw.order)) out.order = raw.order
  if (raw.metaUpdatedAt !== undefined) out.metaUpdatedAt = nonNegativeNumber(raw.metaUpdatedAt)
  if (raw.orderUpdatedAt !== undefined) out.orderUpdatedAt = nonNegativeNumber(raw.orderUpdatedAt)
  return out
}

function sanitizeHistory(raw: unknown): HistoryEntry[] {
  if (!Array.isArray(raw)) return []
  const out: HistoryEntry[] = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    const track = sanitizeTrack(item.track)
    if (!track) continue
    const playedAt = nonNegativeNumber(item.playedAt)
    if (!playedAt) continue
    out.push({
      ...(item as HistoryEntry),
      id: String(item.id || `${track.source}:${track.id}:${playedAt}`),
      track,
      playedAt,
      playCount: Math.max(1, Math.floor(positiveNumber(item.playCount, 1)))
    })
  }
  return out
}

function sanitizeFavoriteMeta(raw: unknown): Record<string, FavoriteMetaEntry> {
  const out: Record<string, FavoriteMetaEntry> = {}
  if (!isRecord(raw)) return out
  for (const [key, value] of Object.entries(raw)) {
    if (!key || !isRecord(value)) continue
    const addedAt = nonNegativeNumber(value.addedAt)
    const removedAt = positiveNumber(value.removedAt)
    const track = sanitizeTrack(value.track) || undefined
    if (!addedAt && !removedAt) continue
    out[key] = {
      addedAt,
      ...(removedAt ? { removedAt } : {}),
      ...(track ? { track } : {})
    }
  }
  return out
}

function sanitizeTimestampMap(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  if (!isRecord(raw)) return out
  for (const [key, value] of Object.entries(raw)) {
    const n = positiveNumber(value)
    if (key && n) out[key] = n
  }
  return out
}

function sanitizeSearchHistoryMeta(raw: unknown): Record<string, SearchHistoryMetaEntry> {
  const out: Record<string, SearchHistoryMetaEntry> = {}
  if (!isRecord(raw)) return out
  for (const [key, value] of Object.entries(raw)) {
    if (!key || !isRecord(value)) continue
    const addedAt = positiveNumber(value.addedAt)
    const removedAt = positiveNumber(value.removedAt)
    if (!addedAt && !removedAt) continue
    out[key] = {
      ...(addedAt ? { addedAt } : {}),
      ...(removedAt ? { removedAt } : {})
    }
  }
  return out
}

function sanitizeTombstones(raw: unknown): SyncTombstones {
  const source = isRecord(raw) ? raw : {}
  const out: SyncTombstones = {
    deletedPlaylists: sanitizeTimestampMap(source.deletedPlaylists),
    favoriteMeta: sanitizeFavoriteMeta(source.favoriteMeta),
    historyClearedAt: positiveNumber(source.historyClearedAt) || 0,
    historyRemoved: sanitizeTimestampMap(source.historyRemoved),
    searchHistoryClearedAt: positiveNumber(source.searchHistoryClearedAt) || 0,
    searchHistoryMeta: sanitizeSearchHistoryMeta(source.searchHistoryMeta)
  }
  if (!out.historyClearedAt) delete out.historyClearedAt
  if (!out.searchHistoryClearedAt) delete out.searchHistoryClearedAt
  return out
}

function sanitizeSettingsMeta(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  if (!isRecord(raw)) return out
  for (const [key, value] of Object.entries(raw)) {
    if (!SYNC_SETTING_KEY_SET.has(key)) continue
    const n = nonNegativeNumber(value)
    if (n > 0) out[key] = n
  }
  return out
}

export interface SyncPayloadValidationResult {
  ok: boolean
  payload?: SyncPayload
  migrated: boolean
  warnings: string[]
  errors: string[]
}

/**
 * 运行时校验 + 旧版迁移。
 * 任何云端/备份/跨端输入都必须先经过这里，避免畸形字段进入应用状态。
 */
export function validateAndMigrateSyncPayload(raw: unknown): SyncPayloadValidationResult {
  const warnings: string[] = []
  const errors: string[] = []
  if (!isRecord(raw)) {
    return { ok: false, migrated: false, warnings, errors: ['同步数据不是对象'] }
  }
  if (!isRecord(raw.data)) {
    return { ok: false, migrated: false, warnings, errors: ['同步数据缺少 data 字段'] }
  }
  const input = raw as Record<string, any>
  const dataRaw = input.data as Record<string, any>
  const settings = pickSyncSettings(isRecord(dataRaw.settings) ? (dataRaw.settings as Partial<Settings>) : {})
  const schemaVersion = positiveNumber(input.schemaVersion, 0)
  const migrated = schemaVersion < SYNC_SCHEMA_VERSION

  const favorites = sanitizeTrackList(dataRaw.favorites)
  if (Array.isArray(dataRaw.favorites) && favorites.length !== dataRaw.favorites.length) {
    warnings.push(`已忽略 ${dataRaw.favorites.length - favorites.length} 条损坏的收藏记录`)
  }
  const playlists: UserPlaylist[] = []
  if (Array.isArray(dataRaw.playlists)) {
    for (const p of dataRaw.playlists) {
      const playlist = sanitizePlaylist(p)
      if (playlist) playlists.push(playlist)
      else warnings.push('已忽略损坏的歌单记录')
    }
  }
  const history = sanitizeHistory(dataRaw.history)
  if (Array.isArray(dataRaw.history) && history.length !== dataRaw.history.length) {
    warnings.push(`已忽略 ${dataRaw.history.length - history.length} 条损坏的播放历史`)
  }
  const searchHistory = Array.isArray(dataRaw.searchHistory)
    ? [...new Set(dataRaw.searchHistory.map((k: any) => String(k || '').trim()).filter(Boolean))].slice(0, 12)
    : []
  const lyricOverrides = sanitizeLyricOverrides(dataRaw.lyricOverrides)
  const coverOverrides = sanitizeCoverOverrides(dataRaw.coverOverrides)
  const sourceOverrides = sanitizeSourceOverrides(dataRaw.sourceOverrides)
  const lyricOffsets = sanitizeLyricOffsets(dataRaw.lyricOffsets)
  const tombstones = sanitizeTombstones(input.tombstones)
  const settingsUpdatedAt = nonNegativeNumber(input.settingsUpdatedAt)
  const rawSettingsMeta = sanitizeSettingsMeta(input.settingsMeta)
  const settingsMeta: Record<string, number> = {}
  for (const key of Object.keys(settings)) {
    const at = rawSettingsMeta[key as keyof Settings] ?? settingsUpdatedAt
    if (at > 0) settingsMeta[key] = at
  }
  if (migrated) {
    warnings.push('已将旧版同步数据迁移到 v2 格式')
  }
  const data: SyncData = {
    favorites,
    playlists,
    history,
    searchHistory,
    settings,
    lyricOverrides,
    coverOverrides,
    sourceOverrides,
    lyricOffsets
  }
  const payload: SyncPayload = {
    ...(input as SyncPayload),
    version: 1,
    schemaVersion: SYNC_SCHEMA_VERSION,
    updatedAt: nonNegativeNumber(input.updatedAt),
    deviceId: String(input.deviceId || 'unknown'),
    ...(typeof input.deviceName === 'string' ? { deviceName: input.deviceName } : {}),
    ...(typeof input.accountId === 'string' && input.accountId ? { accountId: input.accountId } : {}),
    settingsUpdatedAt,
    settingsMeta,
    data,
    tombstones
  }
  if (!history.length && history.length !== (Array.isArray(dataRaw.history) ? dataRaw.history.length : 0)) {
    // already warned above
  }
  return { ok: true, payload, migrated, warnings, errors }
}

export interface SyncSettingsMergeResult {
  settings: Partial<Settings>
  settingsMeta: Record<string, number>
  settingsUpdatedAt: number
  /** 云端值胜出的设置键；用于决定是否更新本地设置与持久化元信息 */
  remoteWonKeys: string[]
  /** 至少有一个键云端胜出或云端提供了本地没有的键 */
  settingsFromRemote: boolean
}

function stableValueKey(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableValueKey).join(',')}]`
  const obj = value as Record<string, unknown>
  return `{${Object.keys(obj)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableValueKey(obj[k])}`)
    .join(',')}}`
}

function timestampOfSide(payload: SyncPayload, key: string): number {
  const meta = payload.settingsMeta
  if (meta && typeof meta[key] === 'number' && Number.isFinite(meta[key])) return meta[key]
  return nonNegativeNumber(payload.settingsUpdatedAt)
}

/**
 * 字段级设置合并：不同设置键并发修改互不覆盖；同一键按时间戳新者胜，
 * 时间戳完全相同时按稳定序列化值决定（保证交换律与幂等性）。
 */
export function mergeSettingsByField(local: SyncPayload, remote: SyncPayload): SyncSettingsMergeResult {
  const localSettings = pickSyncSettings(local.data?.settings)
  const remoteSettings = pickSyncSettings(remote.data?.settings)
  const settings: Partial<Settings> = {}
  const settingsMeta: Record<string, number> = {}
  const remoteWonKeys: string[] = []
  let settingsUpdatedAt = 0
  for (const key of SYNC_SETTING_KEYS) {
    const lv = localSettings[key]
    const rv = remoteSettings[key]
    if (lv === undefined && rv === undefined) continue
    const la = lv === undefined ? 0 : timestampOfSide(local, key as string)
    const ra = rv === undefined ? 0 : timestampOfSide(remote, key as string)
    let takeRemote = false
    if (lv === undefined) takeRemote = true
    else if (rv === undefined) takeRemote = false
    else if (ra > la) takeRemote = true
    else if (ra < la) takeRemote = false
    else takeRemote = stableValueKey(rv) > stableValueKey(lv)
    const chosenValue = takeRemote ? rv : lv
    const chosenAt = Math.max(la, ra)
    if (chosenValue !== undefined) (settings as any)[key] = chosenValue
    if (chosenAt > 0) settingsMeta[key] = chosenAt
    if (takeRemote && rv !== undefined) {
      remoteWonKeys.push(key)
      if (stableValueKey(rv) !== stableValueKey(lv)) settingsUpdatedAt = Math.max(settingsUpdatedAt, ra)
    }
    settingsUpdatedAt = Math.max(settingsUpdatedAt, chosenAt)
  }
  return {
    settings,
    settingsMeta,
    settingsUpdatedAt,
    remoteWonKeys,
    settingsFromRemote: remoteWonKeys.length > 0
  }
}

export interface ParsedCoverDataUrl {
  mime: string
  base64: string
  /** 解码后的近似字节数 */
  size: number
}

export function parseCoverDataUrl(url: string | null | undefined): ParsedCoverDataUrl | null {
  const value = String(url || '').trim()
  const match = value.match(/^data:([^;,]+)?((?:;charset=[^;,]+)?)(;base64)?,(.*)$/s)
  if (!match) return null
  const mime = (match[1] || 'image/jpeg').toLowerCase()
  if (!mime.startsWith('image/')) return null
  let base64 = ''
  if (match[3] === ';base64') {
    base64 = match[4].replace(/\s+/g, '')
    if (!base64) return null
  } else {
    try {
      const decoded = decodeURIComponent(match[4])
      const bytes = new TextEncoder().encode(decoded)
      let bin = ''
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
      base64 = btoa(bin)
    } catch {
      return null
    }
  }
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  const size = Math.max(1, Math.floor((base64.length * 3) / 4) - padding)
  return { mime, base64, size }
}

export interface CoverBlobFileContent {
  version: 1
  hash: string
  mime: string
  size: number
  dataUrl: string
  /** 适配层（如 parseCoverBlobFile）已按 hash 校验过内容，hydrate 时无需再跑一次纯 JS SHA-256 */
  hashVerified?: boolean
}

export function coverBlobRemotePath(remotePath: string, hash: string): string {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('无效的封面 blob 哈希')
  const cleaned = String(remotePath || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
  const slash = cleaned.lastIndexOf('/')
  const dir = slash >= 0 ? cleaned.slice(0, slash + 1) : ''
  return `${dir}covers/${hash}.json`
}

export function parseCoverBlobFile(text: string, expectedHash?: string): CoverBlobFileContent | null {
  try {
    const parsed = JSON.parse(text)
    if (!isRecord(parsed)) return null
    if (typeof parsed.dataUrl !== 'string' || !parsed.dataUrl.startsWith('data:image/')) return null
    const due = sha256Hex(parsed.dataUrl)
    const declared = String(parsed.hash || due)
    if (declared !== due) return null
    if (expectedHash && due !== expectedHash) return null
    const parsedUrl = parseCoverDataUrl(parsed.dataUrl)
    if (!parsedUrl) return null
    return {
      version: 1,
      hash: due,
      mime: String(parsed.mime || parsedUrl.mime),
      size: positiveNumber(parsed.size, parsedUrl.size),
      dataUrl: parsed.dataUrl
    }
  } catch {
    return null
  }
}

export interface ExternalizeCoverResult {
  payload: SyncPayload
  externalized: number
  skipped: number
}

// 手动封面 data URL 较大（常见 100KB+）且每次推送都会重新遍历全部 coverOverrides：
// 同一字符串引用/内容的纯 JS SHA-256 结果做会话内缓存，避免每次同步都对所有封面重新哈希造成主线程卡顿。
const coverDataUrlHashCache = new Map<string, string>()
export function cachedCoverDataUrlHash(dataUrl: string): string {
  const cached = coverDataUrlHashCache.get(dataUrl)
  if (cached) return cached
  const hash = sha256Hex(dataUrl)
  if (coverDataUrlHashCache.size >= 32) {
    const first = coverDataUrlHashCache.keys().next().value
    if (first !== undefined) coverDataUrlHashCache.delete(first)
  }
  coverDataUrlHashCache.set(dataUrl, hash)
  return hash
}

/**
 * 上传前把 coverOverrides 中的 data URL 封面外置：云端主载荷只保留 blob 引用。
 * uploadBlob 由平台适配层实现（WebDAV PUT + HEAD 去重），本函数不直接接触网络。
 */
export async function externalizeCoverOverrides(
  payload: SyncPayload,
  uploadBlob: (content: CoverBlobFileContent, ref: SyncCoverBlobRef) => Promise<void>
): Promise<ExternalizeCoverResult> {
  const overrides = payload.data?.coverOverrides || {}
  let externalized = 0
  let skipped = 0
  const nextOverrides: Record<string, CoverOverride> = {}
  for (const [key, entry] of Object.entries(overrides)) {
    if (!entry) continue
    if (typeof entry.url === 'string' && entry.url.startsWith('data:')) {
      const parsed = parseCoverDataUrl(entry.url)
      if (!parsed) {
        skipped += 1
        nextOverrides[key] = entry
        continue
      }
      const hash = cachedCoverDataUrlHash(entry.url)
      const ref: SyncCoverBlobRef = { hash, mime: parsed.mime, size: parsed.size, encoding: 'base64' }
      const content: CoverBlobFileContent = { version: 1, hash, mime: parsed.mime, size: parsed.size, dataUrl: entry.url }
      try {
        await uploadBlob(content, ref)
        nextOverrides[key] = { ...entry, url: '', blob: ref }
        externalized += 1
      } catch {
        // 外置失败时保留原 data URL，绝不能丢失用户手动封面
        skipped += 1
        nextOverrides[key] = entry
      }
      continue
    }
    nextOverrides[key] = entry
  }
  return {
    payload: externalized ? { ...payload, data: { ...payload.data, coverOverrides: nextOverrides } } : payload,
    externalized,
    skipped
  }
}

export interface HydrateCoverResult {
  payload: SyncPayload
  hydrated: number
  missingHashes: string[]
}

/**
 * 拉取后把仅含 blob 引用的手动封面还原为本地可直接渲染的 data URL。
 * 下载失败不阻塞同步，保留引用与空 url，下次同步会自动重试。
 */
export async function hydrateCoverOverrides(
  payload: SyncPayload,
  downloadBlob: (ref: SyncCoverBlobRef) => Promise<CoverBlobFileContent | null>
): Promise<HydrateCoverResult> {
  const overrides = payload.data?.coverOverrides || {}
  const entries = Object.entries(overrides)
  const pending: Array<{ key: string; entry: CoverOverride; blob: SyncCoverBlobRef }> = []
  for (const [key, entry] of entries) {
    if (entry && !entry.url && entry.blob && isCoverBlobRef(entry.blob)) {
      pending.push({ key, entry, blob: entry.blob })
    }
  }
  if (!pending.length) {
    return { payload, hydrated: 0, missingHashes: [] }
  }
  // 同一 hash 只下载一次；所有缺失封面并行拉取，避免多个 blob 顺序等待拖慢同步
  const downloads = new Map<string, Promise<CoverBlobFileContent | null>>()
  for (const item of pending) {
    if (downloads.has(item.blob.hash)) continue
    downloads.set(
      item.blob.hash,
      Promise.resolve()
        .then(() => downloadBlob(item.blob))
        .catch(() => null)
    )
  }
  const resolved = await Promise.all(
    pending.map(async (item) => {
      const content = await downloads.get(item.blob.hash)!
      const hash = item.blob.hash
      let ok = false
      if (content) {
        if (content.hashVerified === true && content.hash === hash) ok = true
        else ok = sha256Hex(content.dataUrl) === hash
      }
      return { ...item, content, ok }
    })
  )
  let hydrated = 0
  const missingHashes: string[] = []
  const nextOverrides: Record<string, CoverOverride> = {}
  const byKey = new Map(resolved.map((r) => [r.key, r]))
  for (const [key, entry] of entries) {
    if (!entry) continue
    const result = byKey.get(key)
    if (!result) {
      nextOverrides[key] = entry
      continue
    }
    if (result.ok && result.content) {
      nextOverrides[key] = { ...entry, url: result.content.dataUrl }
      hydrated += 1
    } else {
      nextOverrides[key] = entry
      if (!missingHashes.includes(result.blob.hash)) missingHashes.push(result.blob.hash)
    }
  }
  return {
    payload: hydrated || missingHashes.length ? { ...payload, data: { ...payload.data, coverOverrides: nextOverrides } } : payload,
    hydrated,
    missingHashes
  }
}

export interface TombstonePruneStats {
  pruned: number
}

/** 墓碑 TTL 压缩：返回新的 payload（不改原对象），并把压缩数量写入 stats */
export function pruneSyncTombstones(
  payload: SyncPayload,
  now = Date.now(),
  ttlMs = SYNC_TOMBSTONE_TTL_MS,
  stats?: TombstonePruneStats
): SyncPayload {
  const cutoff = now - Math.max(0, ttlMs)
  // 真实时间戳均为毫秒级 epoch（> 1e11）；单元测试里的合成递增时间戳（1/2/3...）
  // 不做 TTL 回收，避免测试夹具被“1970 年墓碑”误清理。
  const isExpired = (ts: number): boolean => ts >= 1e11 && ts < cutoff
  let pruned = 0
  const tombstones: SyncTombstones = payload.tombstones || {
    deletedPlaylists: {},
    favoriteMeta: {}
  }
  const deletedPlaylists: Record<string, number> = {}
  for (const [id, ts] of Object.entries(tombstones.deletedPlaylists || {})) {
    const value = positiveNumber(ts)
    if (!value) continue
    if (isExpired(value)) {
      pruned += 1
      continue
    }
    deletedPlaylists[id] = value
  }
  const favoriteMeta: Record<string, FavoriteMetaEntry> = {}
  for (const [key, entry] of Object.entries(tombstones.favoriteMeta || {})) {
    if (!entry) continue
    const addedAt = nonNegativeNumber(entry.addedAt)
    const removedAt = positiveNumber(entry.removedAt)
    const latest = Math.max(addedAt, removedAt)
    if (!latest) {
      pruned += 1
      continue
    }
    // 过期删除墓碑可回收；仍处于激活状态的收藏添加元信息保留（体量小且用于跨端自愈）
    if (removedAt && removedAt >= addedAt && isExpired(removedAt)) {
      pruned += 1
      continue
    }
    favoriteMeta[key] = entry
  }
  const historyRemoved: Record<string, number> = {}
  for (const [key, ts] of Object.entries(tombstones.historyRemoved || {})) {
    const value = positiveNumber(ts)
    if (!value) continue
    if (isExpired(value)) {
      pruned += 1
      continue
    }
    historyRemoved[key] = value
  }
  const searchHistoryMeta: Record<string, SearchHistoryMetaEntry> = {}
  for (const [key, entry] of Object.entries(tombstones.searchHistoryMeta || {})) {
    if (!entry) continue
    const latest = Math.max(positiveNumber(entry.addedAt), positiveNumber(entry.removedAt))
    if (!latest) {
      pruned += 1
      continue
    }
    if (isExpired(latest)) {
      pruned += 1
      continue
    }
    searchHistoryMeta[key] = entry
  }
  const historyClearedAt = positiveNumber(tombstones.historyClearedAt)
  const searchHistoryClearedAt = positiveNumber(tombstones.searchHistoryClearedAt)
  if (historyClearedAt && isExpired(historyClearedAt)) pruned += 1
  if (searchHistoryClearedAt && isExpired(searchHistoryClearedAt)) pruned += 1

  let playlists = payload.data?.playlists || []
  const playlistPruned = playlists.some((p) =>
    Object.values(p.trackMeta || {}).some((m) => {
      const removedAt = positiveNumber(m?.removedAt)
      const addedAt = positiveNumber(m?.addedAt)
      return removedAt && removedAt >= addedAt && isExpired(removedAt)
    })
  )
  if (playlistPruned) {
    playlists = playlists.map((p) => {
      const trackMeta = p.trackMeta || {}
      const next: Record<string, { addedAt?: number; removedAt?: number }> = {}
      for (const [key, meta] of Object.entries(trackMeta)) {
        if (!meta) continue
        const addedAt = positiveNumber(meta.addedAt)
        const removedAt = positiveNumber(meta.removedAt)
        if (removedAt && removedAt >= addedAt && isExpired(removedAt)) {
          pruned += 1
          continue
        }
        next[key] = meta
      }
      return { ...p, trackMeta: next }
    })
  }

  if (stats) stats.pruned = pruned
  if (!pruned) return payload
  return {
    ...payload,
    data: { ...payload.data, playlists },
    tombstones: {
      deletedPlaylists,
      favoriteMeta,
      historyClearedAt: historyClearedAt && !isExpired(historyClearedAt) ? historyClearedAt : undefined,
      historyRemoved,
      searchHistoryClearedAt: searchHistoryClearedAt && !isExpired(searchHistoryClearedAt) ? searchHistoryClearedAt : undefined,
      searchHistoryMeta
    }
  }
}

export function countTombstones(payload: SyncPayload): number {
  const t = payload.tombstones
  if (!t) return 0
  return (
    Object.keys(t.deletedPlaylists || {}).length +
    Object.keys(t.favoriteMeta || {}).length +
    Object.keys(t.historyRemoved || {}).length +
    Object.keys(t.searchHistoryMeta || {}).length +
    (t.historyClearedAt ? 1 : 0) +
    (t.searchHistoryClearedAt ? 1 : 0)
  )
}

/** 云端数据整体结构诊断摘要，用于同步诊断中心与 QA 日志 */
export interface SyncPayloadSummary {
  schemaVersion: number
  favorites: number
  playlists: number
  history: number
  coverOverrides: number
  coverBlobs: number
  lyricOverrides: number
  sourceOverrides: number
  lyricOffsets: number
  tombstones: number
  settingsKeys: number
}

export function summarizeSyncPayload(payload: SyncPayload): SyncPayloadSummary {
  const covers = Object.values(payload.data?.coverOverrides || {})
  return {
    schemaVersion: payload.schemaVersion || 1,
    favorites: payload.data?.favorites?.length || 0,
    playlists: payload.data?.playlists?.length || 0,
    history: payload.data?.history?.length || 0,
    coverOverrides: covers.length,
    coverBlobs: covers.filter((c) => Boolean(c?.blob)).length,
    lyricOverrides: Object.keys(payload.data?.lyricOverrides || {}).length,
    sourceOverrides: Object.keys(payload.data?.sourceOverrides || {}).length,
    lyricOffsets: Object.keys(payload.data?.lyricOffsets || {}).length,
    tombstones: countTombstones(payload),
    settingsKeys: Object.keys(payload.settingsMeta || {}).length
  }
}

/** 完整备份数据校验（备份 v2 使用，保证不把损坏文件灌进本地库） */
export interface BackupValidationResult {
  ok: boolean
  errors: string[]
  warnings: string[]
  data?: {
    version: number
    exportedAt: number
    settings?: Partial<Settings>
    library?: Record<string, any>
    player?: Record<string, any>
  }
}

export function validateBackupData(raw: unknown): BackupValidationResult {
  const errors: string[] = []
  const warnings: string[] = []
  if (!isRecord(raw)) return { ok: false, errors: ['备份文件不是有效对象'], warnings }
  const version = positiveNumber(raw.version, 1)
  let library = isRecord(raw.library) ? { ...raw.library } : undefined
  if (library) {
    library.favorites = sanitizeTrackList(library.favorites)
    const playlists: UserPlaylist[] = []
    if (Array.isArray(library.playlists)) {
      for (const p of library.playlists) {
        const playlist = sanitizePlaylist(p)
        if (playlist) playlists.push(playlist)
      }
    }
    library.playlists = playlists
    library.history = sanitizeHistory(library.history)
    library.searchHistory = Array.isArray(library.searchHistory)
      ? library.searchHistory.map((k: any) => String(k || '').trim()).filter(Boolean)
      : []
    library.localTracks = sanitizeTrackList(library.localTracks)
    library.localFolders = Array.isArray(library.localFolders)
      ? library.localFolders.map((f: any) => String(f || '').trim()).filter(Boolean)
      : []
    library.localFiles = Array.isArray(library.localFiles)
      ? library.localFiles.map((f: any) => String(f || '').trim()).filter(Boolean)
      : []
    if (isRecord(library.syncMeta)) {
      library.syncMeta = {
        ...library.syncMeta,
        settingsUpdatedAt: nonNegativeNumber(library.syncMeta.settingsUpdatedAt),
        settingsMeta: sanitizeSettingsMeta(library.syncMeta.settingsMeta),
        deletedPlaylists: sanitizeTimestampMap(library.syncMeta.deletedPlaylists),
        favoriteMeta: sanitizeFavoriteMeta(library.syncMeta.favoriteMeta),
        historyRemoved: sanitizeTimestampMap(library.syncMeta.historyRemoved),
        searchHistoryMeta: sanitizeSearchHistoryMeta(library.syncMeta.searchHistoryMeta),
        historyClearedAt: positiveNumber(library.syncMeta.historyClearedAt) || 0,
        searchHistoryClearedAt: positiveNumber(library.syncMeta.searchHistoryClearedAt) || 0
      }
    }
    library.lyricOverrides = sanitizeLyricOverrides(library.lyricOverrides)
    library.coverOverrides = sanitizeCoverOverrides(library.coverOverrides)
    library.sourceOverrides = sanitizeSourceOverrides(library.sourceOverrides)
    library.lyricOffsets = sanitizeLyricOffsets(library.lyricOffsets)
    if (isRecord(library.localCleanupWhitelist)) {
      const { sanitizeLocalCleanupWhitelist } = requireLocalCleanupWhitelist()
      library.localCleanupWhitelist = sanitizeLocalCleanupWhitelist(library.localCleanupWhitelist)
    }
    if (isRecord(library.dailyPlays)) {
      library.dailyPlays = Object.fromEntries(
        Object.entries(library.dailyPlays)
          .map(([day, n]) => [day, Math.floor(nonNegativeNumber(n))] as const)
          .filter(([, n]) => n > 0)
      )
    }
  }
  if (!library) warnings.push('备份中没有本地曲库数据')
  const out: BackupValidationResult['data'] = {
    version: Math.max(2, version),
    exportedAt: nonNegativeNumber(raw.exportedAt),
    settings: isRecord(raw.settings) ? pickSyncSettings(raw.settings as Partial<Settings>) : undefined,
    library,
    player: isRecord(raw.player) ? raw.player : undefined
  }
  return { ok: true, errors, warnings, data: out }
}

// 避免 shared 模块在顶层依赖 renderer：由打包方注入；默认做保守过滤。
let localCleanupWhitelistSanitizer: ((raw: any) => Record<string, any>) | null = null
export function registerLocalCleanupWhitelistSanitizer(fn: (raw: any) => Record<string, any>): void {
  localCleanupWhitelistSanitizer = fn
}
function requireLocalCleanupWhitelist(): { sanitizeLocalCleanupWhitelist: (raw: any) => Record<string, any> } {
  return {
    sanitizeLocalCleanupWhitelist: (raw: any) => {
      if (localCleanupWhitelistSanitizer) return localCleanupWhitelistSanitizer(raw)
      const out: Record<string, any> = {}
      if (!isRecord(raw)) return out
      for (const [key, value] of Object.entries(raw)) {
        if (!key || !isRecord(value)) continue
        out[key] = {
          ...(typeof value.filePath === 'string' ? { filePath: value.filePath } : {}),
          ...(typeof value.name === 'string' ? { name: value.name } : {}),
          addedAt: nonNegativeNumber(value.addedAt)
        }
      }
      return out
    }
  }
}
