import type {
  CoverOverride,
  HistoryEntry,
  LyricOffsetOverride,
  SourceOverride,
  Track,
  UserPlaylist
} from './types'
import { effectiveCoverOverride, songIdentityKey } from './cover'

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

export function sameSourceTrackRef(a: Track | null | undefined, b: Track | null | undefined): boolean {
  if (!a || !b) return false
  if (a.source !== b.source) return false
  if (String(a.id || '') !== String(b.id || '')) return false
  if (a.source === 'musicfree') return String(a.mfPlatform || '') === String(b.mfPlatform || '')
  return true
}

function directOverrideKey(track: Track | null | undefined): string {
  if (!track) return ''
  const stored = String((track as Track & { overrideKey?: string }).overrideKey || '').trim()
  if (stored) return stored
  return songIdentityKey(track)
}

function matchingOverrideKeys(track: Track, sourceOverrides: Record<string, SourceOverride> | undefined): string[] {
  const out: string[] = []
  if (!track || track.source === 'local' || !sourceOverrides) return out
  for (const [key, ov] of Object.entries(sourceOverrides)) {
    if (!key || !ov?.track) continue
    if (sameSourceTrackRef(ov.track, track)) out.push(key)
  }
  return out
}

/** 这首歌在覆盖数据中的逻辑键（优先已绑定的 overrideKey，其次反向匹配用户选择的音源，最后为 songIdentityKey） */
export function logicalSongKey(track: Track | null | undefined, sourceOverrides?: Record<string, SourceOverride>): string {
  if (!track) return ''
  const stored = String((track as Track & { overrideKey?: string }).overrideKey || '').trim()
  if (stored) return stored
  const direct = songIdentityKey(track)
  if (track.source === 'local' || !sourceOverrides) return direct
  if (sourceOverrides[direct]?.track) return direct
  let bestKey = ''
  let bestAt = -1
  for (const key of matchingOverrideKeys(track, sourceOverrides)) {
    const at = sourceOverrides[key]?.updatedAt || 0
    if (!bestKey || at > bestAt) {
      bestKey = key
      bestAt = at
    }
  }
  return bestKey || direct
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

/** 应用跨端手动音源覆盖（本地曲目不覆盖；返回的曲目带 overrideKey 以免换源后丢失原歌身份） */
export function applySourceOverride(track: Track, overrides: Record<string, SourceOverride> | undefined): Track {
  if (!track || track.source === 'local' || !overrides) return track
  const stored = String((track as Track & { overrideKey?: string }).overrideKey || '').trim()
  const direct = songIdentityKey(track)
  let key = stored || direct
  let ov = key ? overrides[key] : undefined
  if ((!ov || !ov.track) && stored && direct && direct !== stored) {
    key = direct
    ov = overrides[direct]
  }
  if (!ov?.track) {
    const reverse = matchingOverrideKeys(track, overrides)[0]
    if (reverse) {
      const rev = overrides[reverse]
      if (rev?.track && sameSourceTrackRef(rev.track, track)) {
        return stored === reverse ? track : { ...track, overrideKey: reverse }
      }
    }
    return track
  }
  if (ov.track.source === 'local') return track
  if (sameSourceTrackRef(ov.track, track)) {
    return stored === key ? track : { ...track, overrideKey: key }
  }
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
