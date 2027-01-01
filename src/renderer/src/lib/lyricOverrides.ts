import type { LyricOverride, SourceOverride, Track } from '@shared/types'
import { songIdentityKey } from '@shared/cover'
import { logicalSongKey, songOverrideKeys } from '@shared/songOverrides'
import { favoriteKey, localSyncId } from './localSync'

function safeFavoriteKey(track: Track | null | undefined): string {
  if (!track) return ''
  try {
    return favoriteKey(track as any) || ''
  } catch {
    return ''
  }
}

function safeLocalSyncId(track: Track | null | undefined): string {
  if (!track) return ''
  try {
    return localSyncId(track as any) || ''
  } catch {
    return ''
  }
}

/**
 * 旧版 lyricOverrides 使用 source:id 或 localSyncId 作为键；换音源、换端或本地元数据修正后
 * 这些键会变化导致歌词云数据查不到。这里构建「旧键 → 逻辑歌曲身份(songIdentityKey)」映射，
 * 用于合并/落盘时的无感迁移。
 */
export function buildLyricOverrideAliasMap(
  tracks: Track[],
  sourceOverrides?: Record<string, SourceOverride>
): Map<string, string> {
  const map = new Map<string, string>()
  const add = (alias: string | null | undefined, canonical: string | null | undefined) => {
    const a = String(alias || '').trim()
    const c = String(canonical || '').trim()
    if (!a || !c) return
    if (!map.has(a)) map.set(a, c)
  }
  for (const [key, ov] of Object.entries(sourceOverrides || {})) {
    if (!key || !ov?.track) continue
    add(key, key)
    add(songIdentityKey(ov.track), key)
    add(safeFavoriteKey(ov.track), key)
    add(safeLocalSyncId(ov.track), key)
    if (ov.track.source !== 'local') {
      add(`${ov.track.source}:${ov.track.id}`, key)
      if (ov.track.online?.source && ov.track.online.id) {
        add(`${ov.track.online.source}:${ov.track.online.id}`, key)
      }
    }
  }
  for (const track of tracks || []) {
    if (!track) continue
    const canonical = logicalSongKey(track, sourceOverrides) || songIdentityKey(track)
    if (!canonical) continue
    add(canonical, canonical)
    add(songIdentityKey(track), canonical)
    add(safeFavoriteKey(track), canonical)
    add(safeLocalSyncId(track), canonical)
    if (track.source !== 'local') {
      add(`${track.source}:${track.id}`, canonical)
      if (track.online?.source && track.online.id) add(`${track.online.source}:${track.online.id}`, canonical)
    } else if (track.id) {
      add(track.id, canonical)
    }
  }
  return map
}

export function isLiveLyricOverride(entry: LyricOverride | null | undefined): entry is LyricOverride {
  return Boolean(entry && !entry.removed && typeof entry.lyric === 'string' && entry.lyric.trim())
}

export function isUsableLyricOverrideRecord(entry: LyricOverride | null | undefined): entry is LyricOverride {
  return Boolean(entry && (entry.removed || (typeof entry.lyric === 'string' && entry.lyric.trim())))
}

/** 把旧版 source:id / localSyncId 键的歌词覆盖迁移到稳定逻辑身份键；同键按 updatedAt 新者生效 */
export function canonicalizeLyricOverrides(
  overrides: Record<string, LyricOverride> | null | undefined,
  tracks: Track[],
  sourceOverrides?: Record<string, SourceOverride>
): Record<string, LyricOverride> {
  const src = overrides || {}
  if (!Object.keys(src).length) return {}
  const aliases = buildLyricOverrideAliasMap(tracks, sourceOverrides)
  const out: Record<string, LyricOverride> = {}
  for (const [rawKey, value] of Object.entries(src)) {
    if (!isUsableLyricOverrideRecord(value)) continue
    const canonical = aliases.get(rawKey) || rawKey
    const existing = out[canonical]
    if (!existing || (value.updatedAt || 0) > (existing.updatedAt || 0)) {
      out[canonical] = value
    }
  }
  return out
}

/** 查找当前歌曲可用的逻辑键候选（新版稳定键 + 旧版兼容键） */
export function lyricOverrideCandidateKeys(
  track: Track | null | undefined,
  sourceOverrides?: Record<string, SourceOverride>
): string[] {
  const keys: string[] = []
  const add = (key: string | null | undefined) => {
    const value = String(key || '').trim()
    if (value && !keys.includes(value)) keys.push(value)
  }
  if (!track) return keys
  for (const key of songOverrideKeys(track, sourceOverrides)) add(key)
  add(safeFavoriteKey(track))
  add(safeLocalSyncId(track))
  if (track.source === 'local' && track.id) add(track.id)
  const logical = logicalSongKey(track, sourceOverrides)
  const ov = logical ? sourceOverrides?.[logical] : undefined
  if (ov?.track) {
    add(songIdentityKey(ov.track))
    add(safeFavoriteKey(ov.track))
    add(safeLocalSyncId(ov.track))
  }
  return keys
}

/** 取当前歌曲最新生效的歌词覆盖；最新记录是删除墓碑或空歌词时返回 undefined */
export function findLyricOverride(
  track: Track | null | undefined,
  overrides: Record<string, LyricOverride> | null | undefined,
  sourceOverrides?: Record<string, SourceOverride>
): LyricOverride | undefined {
  if (!track || !overrides) return undefined
  let best: LyricOverride | undefined
  let bestAt = -Infinity
  for (const key of lyricOverrideCandidateKeys(track, sourceOverrides)) {
    const entry = overrides[key]
    if (!entry || !isUsableLyricOverrideRecord(entry)) continue
    const at = Number(entry.updatedAt) || 0
    if (!best || at > bestAt || (at === bestAt && entry.removed && !best.removed)) {
      best = entry
      bestAt = at
    }
  }
  return isLiveLyricOverride(best) ? best : undefined
}

export function buildRemovedLyricOverride(track: Track, now = Date.now()): LyricOverride {
  return {
    candidateId: '',
    channel: 'local',
    sourceLabel: '',
    title: String(track?.name || ''),
    artist: (track?.artist || []).join(' / '),
    lyric: '',
    removed: true,
    updatedAt: now
  }
}

/** 设置新覆盖/墓碑前，清理该歌曲所有旧版键，避免旧键上的记录在跨端合并时复活 */
export function withoutLyricOverrideAliases(
  overrides: Record<string, LyricOverride> | null | undefined,
  track: Track,
  canonicalKey: string,
  sourceOverrides?: Record<string, SourceOverride>
): Record<string, LyricOverride> {
  const out: Record<string, LyricOverride> = { ...(overrides || {}) }
  for (const key of lyricOverrideCandidateKeys(track, sourceOverrides)) {
    if (key && key !== canonicalKey) delete out[key]
  }
  return out
}
