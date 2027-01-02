import type {
  CoverOverride,
  HistoryEntry,
  LyricOffsetOverride,
  SourceOverride,
  Track,
  TrackSourceRef,
  UserPlaylist
} from './types'
import { effectiveCoverOverride, songIdentityKey } from './cover'
import { artistsCompatible, durationWithinTolerance, titlesCompatible, titlesFuzzyCompatible } from './localCleanup'

/**
 * 跨端歌曲云数据（音源覆盖 / 封面覆盖 / 歌词覆盖 / 歌词偏移）的统一身份解析。
 *
 * 歌曲在不同音源里的 id、甚至标题写法都可能略有差异；用户手动选择音源后，
 * 播放队列里的曲目会被替换成目标音源的曲目。如果后续继续用替换后曲目的
 * songIdentityKey 去查封面/歌词/歌词偏移，就会因为标题或首位歌手写法不同而查不到。
 *
 * 因此 sourceOverrides 的键始终代表「这首歌的逻辑身份」，被替换出的曲目会带上
 * overrideKey（也兼容旧数据通过 sourceOverrides 反向匹配），所有覆盖数据都以
 * 这个逻辑身份为第一优先级查找。
 */

/**
 * 多源音乐里同一首歌在不同平台的歌名写法、歌手顺序、括号说明常不同（如
 * 「Lemon」与「Lemon-《Unnatural》日剧主题曲」）。判断「逻辑同一首歌」时必须同时
 * 约束歌名核心、版本标记、歌手交集和时长，避免误伤 Live/伴奏/Remix 等不同版本。
 */
const logicalSongCache = new WeakMap<object, WeakMap<object, boolean>>()

export function isSameLogicalSong(a: Track | null | undefined, b: Track | null | undefined): boolean {
  if (!a || !b) return false
  if (a === b) return true
  if (sameSourceTrackRef(a, b)) return true
  const cached = logicalSongCache.get(a)?.get(b)
  if (cached !== undefined) return cached
  let result = false
  const ak = songIdentityKey(a)
  const bk = songIdentityKey(b)
  if (ak && bk && ak === bk) {
    result = true
  } else {
    const aName = String(a.name || '').trim()
    const bName = String(b.name || '').trim()
    if (aName && bName && artistsCompatible(a.artist, b.artist) && durationWithinTolerance(a.duration, b.duration)) {
      result =
        titlesCompatible(aName, bName, a.artist, b.artist) ||
        titlesFuzzyCompatible(aName, bName, a.artist, b.artist)
    }
  }
  let mapA = logicalSongCache.get(a)
  if (!mapA) {
    mapA = new WeakMap()
    logicalSongCache.set(a, mapA)
  }
  mapA.set(b, result)
  let mapB = logicalSongCache.get(b)
  if (!mapB) {
    mapB = new WeakMap()
    logicalSongCache.set(b, mapB)
  }
  mapB.set(a, result)
  return result
}

export function sameSourceTrackRef(a: Track | null | undefined, b: Track | null | undefined): boolean {
  if (!a || !b) return false
  if (a.source !== b.source) return false
  if (String(a.id || '') !== String(b.id || '')) return false
  if (a.source === 'musicfree') return String(a.mfPlatform || '') === String(b.mfPlatform || '')
  return true
}

/** 下载来源引用（或 online 引用）与在线曲目是否是同一来源 */
export function sourceRefMatchesTrack(ref: TrackSourceRef | null | undefined, target: Track | null | undefined): boolean {
  if (!ref || !target) return false
  if (!ref.source || ref.source === 'local' || !ref.id) return false
  if (ref.source !== target.source || String(ref.id) !== String(target.id)) return false
  if (ref.source === 'musicfree' && ref.mfPlatform && target.mfPlatform && String(ref.mfPlatform) !== String(target.mfPlatform)) {
    return false
  }
  return true
}

/** 本地文件下载来源（优先 downloadSource，兼容旧数据的 online 引用）是否就是某个在线音源曲目：不依赖本地标签被改写 */
export function localOriginMatchesTrack(localTrack: Track | null | undefined, target: Track | null | undefined): boolean {
  if (!localTrack || !target || localTrack.source !== 'local') return false
  if (sourceRefMatchesTrack(localTrack.downloadSource, target)) return true
  return sourceRefMatchesTrack(localTrack.online, target)
}

/** 是否是把本地下载音频解析成在线条目后保留下来的“实际下载来源钉住”曲目 */
export function isPinnedDownloadSource(track: Track | null | undefined): boolean {
  if (!track || track.source === 'local') return false
  const ds = track.downloadSource
  return Boolean(ds && sourceRefMatchesTrack(ds, track))
}

/** 从本地曲目携带的来源引用构造可播放的在线曲目；不复制本地文件路径等设备私有字段 */
export function trackFromSourceRef(
  base: Track,
  ref: TrackSourceRef | null | undefined,
  overrideKey?: string
): Track | null {
  if (!ref || !ref.source || ref.source === 'local' || !ref.id) return null
  const out: Track = {
    source: ref.source,
    id: String(ref.id),
    name: base.name,
    artist: [...(base.artist || [])],
    album: base.album || '',
    duration: base.duration || 0,
    pic: ref.pic || base.pic || null,
    ...(base.manualCoverUrl ? { manualCoverUrl: base.manualCoverUrl } : {}),
    ...(ref.lyric_id ? { lyric_id: ref.lyric_id } : {}),
    ...(ref.url_id ? { url_id: ref.url_id } : {}),
    ...(ref.flacTime !== undefined ? { flacTime: ref.flacTime } : {}),
    ...(ref.flacSign ? { flacSign: ref.flacSign } : {}),
    ...(ref.flacPlatform ? { flacPlatform: ref.flacPlatform } : {}),
    ...(ref.flacSize !== undefined ? { flacSize: ref.flacSize } : {}),
    ...(ref.mfPlatform ? { mfPlatform: ref.mfPlatform } : {}),
    ...(ref.mfId ? { mfId: ref.mfId } : {}),
    ...(ref.sourceRaw ? { mfRaw: ref.sourceRaw } : {}),
    ...(overrideKey ? { overrideKey } : {})
  }
  return out
}

/**
 * 无本地文件的本地收藏占位曲目解析为在线播放源：
 * 1. 实际下载来源 downloadSource（真实写入音频文件的来源，最高优先级；即使与全局换源目标不同也以实际文件为准）；
 * 2. 用户选定的云端音源 sourceOverrides（兼容旧数据/没有下载来源记录的占位）；
 * 3. 旧数据的 online 来源引用；
 * 4. 都没有返回 null，由调用方做自动匹配。
 */
export function resolveLocalPlaceholderTrack(
  track: Track,
  sourceOverrides?: Record<string, SourceOverride>
): Track | null {
  if (!track || track.source !== 'local' || track.filePath) return null
  const logical = logicalSongKey(track, sourceOverrides) || songIdentityKey(track)
  const hasExplicitOverride = Boolean(
    (logical && sourceOverrides?.[logical]?.track) ||
      (track.overrideKey && sourceOverrides?.[track.overrideKey]?.track)
  )
  const overrideKey = track.overrideKey || (hasExplicitOverride ? logical : undefined)
  const cloudTarget = logical ? sourceOverrides?.[logical]?.track : undefined
  if (track.downloadSource && sourceRefMatchesTrack(track.downloadSource, cloudTarget || undefined)) {
    // 实际下载来源恰好与云端选定音源一致时，采用元数据更完整的云端目标曲目，并固定住实际下载来源
    return { ...cloudTarget!, overrideKey: logical, downloadSource: { ...track.downloadSource } }
  }
  if (track.downloadSource) {
    const byDownload = trackFromSourceRef(track, track.downloadSource, overrideKey)
    if (byDownload) {
      // 解析出的在线条目固定 downloadSource：播放/同步都知道它代表本机实际下载来源，
      // 避免下次合并被当成普通在线收藏丢掉本地占位绑定。
      return { ...byDownload, downloadSource: { ...track.downloadSource } }
    }
  }
  if (cloudTarget && cloudTarget.source !== 'local') {
    return { ...cloudTarget, overrideKey: logical }
  }
  if (track.online) {
    const byOnline = trackFromSourceRef(track, track.online, overrideKey)
    if (byOnline) {
      // 旧数据只有 online 引用：同样升级为固定下载来源，保持跨端本地绑定语义
      return { ...byOnline, downloadSource: { ...track.online } }
    }
  }
  return null
}

export function trackMatchesSourceTarget(track: Track, target: Track): boolean {
  if (sameSourceTrackRef(track, target)) return true
  if (localOriginMatchesTrack(track, target)) return true
  return isSameLogicalSong(track, target)
}

function directOverrideKey(track: Track | null | undefined): string {
  if (!track) return ''
  const stored = String((track as Track & { overrideKey?: string }).overrideKey || '').trim()
  if (stored) return stored
  return songIdentityKey(track)
}

function matchingOverrideKeys(track: Track, sourceOverrides: Record<string, SourceOverride> | undefined): string[] {
  const out: string[] = []
  if (!track || !sourceOverrides) return out
  const fuzzy: string[] = []
  for (const [key, ov] of Object.entries(sourceOverrides)) {
    if (!key || !ov?.track) continue
    if (sameSourceTrackRef(ov.track, track) || localOriginMatchesTrack(track, ov.track)) out.push(key)
    else if (isSameLogicalSong(track, ov.track)) fuzzy.push(key)
  }
  for (const key of fuzzy) {
    if (!out.includes(key)) out.push(key)
  }
  return out
}

function newestOverrideKey(keys: string[], sourceOverrides: Record<string, SourceOverride>): string {
  let bestKey = ''
  let bestAt = -1
  for (const key of keys) {
    const at = sourceOverrides[key]?.updatedAt || 0
    if (!bestKey || at > bestAt || (at === bestAt && key.localeCompare(bestKey) < 0)) {
      bestKey = key
      bestAt = at
    }
  }
  return bestKey
}

/** 这首歌在覆盖数据中的逻辑键（优先已绑定的 overrideKey，其次反向匹配用户选择的音源，最后为 songIdentityKey） */
export function logicalSongKey(track: Track | null | undefined, sourceOverrides?: Record<string, SourceOverride>): string {
  if (!track) return ''
  const stored = String((track as Track & { overrideKey?: string }).overrideKey || '').trim()
  if (stored) return stored
  const direct = songIdentityKey(track)
  if (!sourceOverrides) return direct
  if (sourceOverrides[direct]?.track) return direct
  // 本地文件（如手动换源后下载的音频）也要能通过下载来源 online 引用或逻辑同曲匹配，找到用户选定的音源
  const matched = matchingOverrideKeys(track, sourceOverrides)
  if (!matched.length) return direct
  return newestOverrideKey(matched, sourceOverrides) || direct
}

/** 依次尝试的逻辑键：当前逻辑身份、原始 songIdentityKey、源音源主曲的身份键，以及反向命中的覆盖键 */
export function songOverrideKeys(track: Track | null | undefined, sourceOverrides?: Record<string, SourceOverride>): string[] {
  const keys: string[] = []
  const add = (key: string | null | undefined) => {
    const value = String(key || '').trim()
    if (value && !keys.includes(value)) keys.push(value)
  }
  if (!track) return keys
  const logical = logicalSongKey(track, sourceOverrides)
  add(logical)
  add((track as Track & { overrideKey?: string }).overrideKey)
  add(songIdentityKey(track))
  if (sourceOverrides) {
    const own = logical ? sourceOverrides[logical] : undefined
    if (own?.track) add(songIdentityKey(own.track))
    for (const key of matchingOverrideKeys(track, sourceOverrides)) {
      add(key)
      add(songIdentityKey(sourceOverrides[key]?.track))
    }
    const direct = songIdentityKey(track)
    const directOv = direct ? sourceOverrides[direct] : undefined
    if (directOv?.track) add(songIdentityKey(directOv.track))
  }
  return keys
}

/** 应用跨端手动音源覆盖（返回的曲目带 overrideKey 以免换源后丢失原歌身份） */
export function applySourceOverride(track: Track, overrides: Record<string, SourceOverride> | undefined): Track {
  return applySourceOverrideInternal(track, overrides, false)
}

/**
 * 曲库（收藏/歌单/历史）解析专用：
 * - 在线条目按手动音源覆盖切换；但从本地下载来源解析出来并钉住 downloadSource 的在线条目保持实际下载来源；
 * - 本地文件条目保留本地来源（本机仍播放本地文件），补上/保留逻辑 overrideKey 与下载来源，
 *   供其它端在没有本地文件时还原到下载该文件时的音源。
 */
export function applyLibrarySourceOverride(track: Track, overrides: Record<string, SourceOverride> | undefined): Track {
  if (!track || !overrides) return track
  if (track.source === 'local') {
    const logical = logicalSongKey(track, overrides)
    if (logical && logical !== songIdentityKey(track) && overrides[logical]?.track && track.overrideKey !== logical) {
      return { ...track, overrideKey: logical }
    }
    return track
  }
  if (isPinnedDownloadSource(track)) {
    if (track.overrideKey) return track
    const logical = logicalSongKey(track, overrides)
    if (logical && overrides[logical]?.track) return { ...track, overrideKey: logical }
    return track
  }
  return applySourceOverrideInternal(track, overrides, false)
}

function applySourceOverrideInternal(
  track: Track,
  overrides: Record<string, SourceOverride> | undefined,
  allowLocal: boolean
): Track {
  if (!track || !overrides) return track
  if (track.source === 'local' && !allowLocal) return track
  if (isPinnedDownloadSource(track)) {
    if (track.overrideKey) return track
    const logical = logicalSongKey(track, overrides)
    if (logical && overrides[logical]?.track) return { ...track, overrideKey: logical }
    return track
  }
  const stored = String((track as Track & { overrideKey?: string }).overrideKey || '').trim()
  const direct = songIdentityKey(track)
  let key = stored || direct
  let ov = key ? overrides[key] : undefined
  if ((!ov || !ov.track) && stored && direct && direct !== stored) {
    key = direct
    ov = overrides[direct]
  }
  if (!ov?.track) {
    const reverseKeys = matchingOverrideKeys(track, overrides)
    const reverse = newestOverrideKey(reverseKeys, overrides)
    if (reverse) {
      const rev = overrides[reverse]
      if (rev?.track && sameSourceTrackRef(rev.track, track)) {
        return stored === reverse ? track : { ...track, overrideKey: reverse }
      }
      // 其它端的收藏可能停留在另一个音源且歌名写法略有差异：按逻辑同一首歌匹配到用户选定音源
      if (rev?.track && isSameLogicalSong(track, rev.track)) {
        return { ...rev.track, overrideKey: reverse }
      }
    }
    return track
  }
  if (ov.track.source === 'local' && !allowLocal) return track
  if (sameSourceTrackRef(ov.track, track)) {
    return stored === key ? track : { ...track, overrideKey: key }
  }
  if (isSameLogicalSong(track, ov.track) || songIdentityKey(track) === key || stored === key) {
    return { ...ov.track, overrideKey: key }
  }
  // 旧逻辑：直接 songIdentityKey 命中 key 时沿用用户选定的音源
  return { ...ov.track, overrideKey: key }
}

/**
 * 找到这首歌实际生效的封面覆盖：在所有逻辑键中取 updatedAt 最新的一条原始记录
 * （包括 url='' 的恢复默认墓碑），再交给 effectiveCoverOverride 处理本地封面优先级。
 */
export function effectiveCoverOverrideForTrack(
  track: Pick<Track, 'source' | 'pic' | 'name' | 'artist'> | null | undefined,
  overrides: Record<string, CoverOverride> | null | undefined,
  sourceOverrides?: Record<string, SourceOverride>
): CoverOverride | undefined {
  if (!track || !overrides) return undefined
  let newestKey = ''
  let newestAt = -Infinity
  for (const key of songOverrideKeys(track as Track, sourceOverrides)) {
    const entry = overrides[key]
    if (!entry) continue
    const at = Number(entry.updatedAt) || 0
    if (at > newestAt) {
      newestAt = at
      newestKey = key
    }
  }
  if (!newestKey) return undefined
  return effectiveCoverOverride(track as Track, overrides, newestKey)
}

export function effectiveCoverOverrideUrl(
  track: Pick<Track, 'source' | 'pic' | 'name' | 'artist'> | null | undefined,
  overrides: Record<string, CoverOverride> | null | undefined,
  sourceOverrides?: Record<string, SourceOverride>
): string {
  return effectiveCoverOverrideForTrack(track, overrides, sourceOverrides)?.url || ''
}

/** 读取歌曲歌词快慢偏移（同样按逻辑身份查找，换音源/换端后不丢失） */
export function lyricOffsetForTrack(
  track: Track | null | undefined,
  offsets: Record<string, LyricOffsetOverride> | null | undefined,
  sourceOverrides?: Record<string, SourceOverride>
): LyricOffsetOverride | undefined {
  if (!track || !offsets) return undefined
  let best: LyricOffsetOverride | undefined
  let bestAt = -Infinity
  for (const key of songOverrideKeys(track, sourceOverrides)) {
    const entry = offsets[key]
    if (!entry || typeof entry.offsetMs !== 'number') continue
    const at = Number(entry.updatedAt) || 0
    if (!best || at > bestAt) {
      best = entry
      bestAt = at
    }
  }
  return best
}

/** 收集 payload 中所有已知曲目，供旧版覆盖键迁移使用 */
export function collectTracksFromSyncData(data: {
  favorites?: Track[]
  playlists?: UserPlaylist[]
  history?: HistoryEntry[]
  sourceOverrides?: Record<string, SourceOverride>
}): Track[] {
  const out: Track[] = []
  for (const t of data.favorites || []) if (t) out.push(t)
  for (const p of data.playlists || []) for (const t of p?.tracks || []) if (t) out.push(t)
  for (const e of data.history || []) if (e?.track) out.push(e.track)
  for (const ov of Object.values(data.sourceOverrides || {})) if (ov?.track) out.push(ov.track)
  return out
}
