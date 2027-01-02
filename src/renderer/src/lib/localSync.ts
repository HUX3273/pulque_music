import type { FavoriteMetaEntry, HistoryEntry, Track, UserPlaylist } from '@shared/types'
import {
  artistsCompatible,
  durationWithinTolerance,
  getTitleInfo,
  getTitleLookupKeys,
  localTrackQualityScore,
  titlesCompatible,
  titlesFuzzyCompatible
} from '@shared/localCleanup'
import { repairMojibakeText } from '@shared/mojibake'
import { isLocalCoverUrl, songIdentityKey } from '@shared/cover'
import { logicalSongKey, sourceRefMatchesTrack } from '@shared/songOverrides'
import { normalizeText } from './utils'

function hash(input: string): string {
  let h1 = 0xdeadbeef ^ input.length
  let h2 = 0x41c6ce57 ^ input.length
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16)
}

function durationSec(track: Pick<Track, 'duration'>): number {
  return Math.round((track.duration || 0) / 1000)
}

function artistKey(track: Pick<Track, 'artist'>): string {
  return (track.artist || []).map(normalizeText).filter(Boolean).sort().join('/')
}

export function normalizeLocalTrackMeta(track: Track): Track {
  if (track.source !== 'local') return track
  // 旧版本 Android 本地扫描直接信任 MediaStore 中的乱码歌手/专辑，读取与重扫时统一修复
  let name = repairMojibakeText((track.name || '').trim()).trim()
  let artist = (track.artist || []).map((a) => repairMojibakeText(String(a || '').trim())).filter(Boolean)
  let album = repairMojibakeText(track.album || '').trim()
  const match = name.match(/^(.+?)\s+[-–—]\s+(.+)$/)
  if (match) {
    const left = match[1].trim()
    const right = match[2].trim()
    const unknown = artist.length === 0 || artist.every((a) => !a || a === '未知歌手' || a === '<unknown>')
    if (unknown) {
      artist = [left]
      name = right
    } else if (artist.some((a) => a.toLowerCase() === left.toLowerCase())) {
      name = right
    }
  }
  name = name.replace(/\.(mp3|flac|m4a|aac|ogg|opus|wav|wma|ape|aiff|webm)$/i, '').trim()
  if (!name) name = track.name || '未知歌曲'
  if (!album) album = track.album || ''
  return { ...track, name, artist: artist.length ? artist : ['未知歌手'], album: album || '未知专辑' }
}

/**
 * 本地文件标签偶尔会把歌名与歌手写反（例如「周杰伦」/「晴天」）。
 * 这类反向元数据会让同一首歌在手机、桌面上算出两个 localSyncId，导致取消收藏后云端旧收藏又复活。
 * 这里用曲库内的歌手出现频次 + 文件名同时包含两项作为保守证据，把明显写反的本地曲目翻正。
 */
export function repairSwappedLocalTrackOrientations(tracks: Track[]): Track[] {
  const artistCounts = new Map<string, number>()
  for (const t of tracks) {
    if (t.source !== 'local') continue
    for (const a of knownArtists(t)) {
      const key = normalizeText(a)
      if (key) artistCounts.set(key, (artistCounts.get(key) || 0) + 1)
    }
  }
  let changed = false
  const out = tracks.map((t) => {
    if (t.source !== 'local') return t
    const artists = knownArtists(t)
    if (artists.length !== 1 || !t.name) return t
    const nameKey = normalizeText(t.name)
    const artistKey = normalizeText(artists[0])
    if (!nameKey || !artistKey || nameKey === artistKey) return t
    // 当前“歌名”本来就是曲库里反复出现的歌手；当前“歌手”却很少作为歌手出现
    if ((artistCounts.get(nameKey) || 0) < 2) return t
    if ((artistCounts.get(artistKey) || 0) > 1) return t
    const stem = normalizeText(
      (t.fileName || '').replace(/\.(mp3|flac|m4a|aac|ogg|opus|wav|wma|ape|aiff|webm)$/i, '')
    )
    // 文件名必须同时包含两项，避免仅凭频次误翻正常歌曲
    if (!stem || !stem.includes(nameKey) || !stem.includes(artistKey)) return t
    changed = true
    return { ...t, name: artists[0], artist: [t.name] }
  })
  return changed ? out : tracks
}

export function localSyncId(track: Pick<Track, 'name' | 'artist' | 'album' | 'duration'> & { cloud?: Track['cloud'] }): string {
  // 已绑定自建云端曲库的曲目使用上传时固化的稳定同步身份，跨端/元数据微调都不会漂移
  if (track.cloud?.syncId) return track.cloud.syncId
  if (track.cloud?.entryId) return `cloud:${track.cloud.entryId}`
  const key = [normalizeText(track.name), artistKey(track), normalizeText(track.album || ''), String(durationSec(track))].join('|')
  return `local:sync:${hash(key)}`
}

export function favoriteKey(track: Pick<Track, 'source' | 'id' | 'name' | 'artist' | 'album' | 'duration'>): string {
  return track.source === 'local' ? localSyncId(track) : `${track.source}:${track.id}`
}

export function isLocalPlaceholder(track: Track | null | undefined): boolean {
  return Boolean(track && track.source === 'local' && !track.filePath)
}

export function toSyncLocalTrack(track: Track): Track {
  if (track.source !== 'local') return track
  const cloudRemotePic =
    track.cloud && typeof track.pic === 'string' && /^https?:\/\//i.test(track.pic) ? track.pic : ''
  const { cloudSource: _runtimeCloudSource, ...rest } = track
  return {
    ...rest,
    id: localSyncId(track),
    filePath: undefined,
    pic: cloudRemotePic || track.downloadSource?.pic || track.online?.pic || null,
    url_id: undefined,
    lyric_id: undefined,
    mtimeMs: undefined,
    metaVerified: undefined
  }
}

export function toSyncPlaylist(playlist: UserPlaylist): UserPlaylist {
  return { ...playlist, tracks: (playlist.tracks || []).map(toSyncLocalTrack) }
}

export function toSyncHistory(history: HistoryEntry[]): HistoryEntry[] {
  return history.map((entry) => ({ ...entry, track: toSyncLocalTrack(entry.track) }))
}

function metaKey(track: Pick<Track, 'name' | 'artist' | 'album' | 'duration'>): string {
  return [normalizeText(track.name), artistKey(track), normalizeText(track.album || ''), String(durationSec(track))].join('|')
}

function nameArtistKey(track: Pick<Track, 'name' | 'artist' | 'duration'>): string {
  return [normalizeText(track.name), artistKey(track), String(durationSec(track))].join('|')
}

function refLookupKeys(ref: Track['downloadSource'] | Track['online'] | null | undefined): string[] {
  if (!ref || !ref.source || ref.source === 'local' || !ref.id) return []
  const base = `${ref.source}\u0000${String(ref.id)}`
  const keys = [base]
  if (ref.source === 'musicfree' && ref.mfPlatform) keys.unshift(`${base}\u0000${String(ref.mfPlatform)}`)
  return keys
}

/** 两个来源引用是否指向同一个实际音源（MusicFree 同时比较插件平台，缺省字段按通配兼容旧数据） */
function sourceRefsEquivalent(
  a: Track['downloadSource'] | Track['online'] | null | undefined,
  b: Track['downloadSource'] | Track['online'] | null | undefined
): boolean {
  if (!a || !b || !a.source || a.source === 'local' || !a.id) return false
  if (a.source !== b.source || String(a.id) !== String(b.id)) return false
  if (a.source === 'musicfree' && a.mfPlatform && b.mfPlatform && String(a.mfPlatform) !== String(b.mfPlatform)) return false
  return true
}

function buildLocalResolver(localTracks: Track[]): (fav: Track) => Track | null {
  const byFile = new Map<string, Track[]>()
  const byMeta = new Map<string, Track>()
  const byNameArtist = new Map<string, Track>()
  const byId = new Map<string, Track>()
  const byRef = new Map<string, Track[]>()
  const byCloudEntry = new Map<string, Track>()
  const byCloudHash = new Map<string, Track>()
  for (const t of localTracks) {
    if (t.source !== 'local' || !t.filePath) continue
    if (t.cloud?.entryId && !byCloudEntry.has(t.cloud.entryId)) byCloudEntry.set(t.cloud.entryId, t)
    if (t.cloud?.contentHash && !byCloudHash.has(t.cloud.contentHash)) byCloudHash.set(t.cloud.contentHash, t)
    if (t.fileName) {
      const fk = t.fileName.toLowerCase()
      const list = byFile.get(fk)
      if (list) list.push(t)
      else byFile.set(fk, [t])
    }
    byMeta.set(metaKey(t), t)
    const na = nameArtistKey(t)
    if (!byNameArtist.has(na)) byNameArtist.set(na, t)
    byId.set(t.id, t)
    byId.set(localSyncId(t), t)
    for (const ref of [t.downloadSource, t.online]) {
      for (const key of refLookupKeys(ref)) {
        const list = byRef.get(key)
        if (list) {
          if (!list.includes(t)) list.push(t)
        } else byRef.set(key, [t])
      }
    }
  }
  const findLocal = (fav: Track): Track | null => {
    if (fav.source !== 'local') return fav
    // 云端曲库条目绑定精确优先：同一 entryId/contentHash 的本地文件就是它在本机的实体
    if (fav.cloud?.entryId) {
      const directCloud = byCloudEntry.get(fav.cloud.entryId) || byCloudHash.get(fav.cloud.contentHash)
      if (directCloud) return directCloud
    }
    // 来源引用优先：即使云端占位元数据与本机扫描标签不一致，只要 downloadSource/online 精确匹配就能绑定本机文件
    for (const ref of [fav.downloadSource, fav.online]) {
      for (const key of refLookupKeys(ref)) {
        const list = byRef.get(key)
        if (list?.length) return list[0]
      }
    }
    const fileCandidates = fav.fileName ? byFile.get(fav.fileName.toLowerCase()) || [] : []
    const fileMatch =
      fileCandidates.find((t) => metaKey(t) === metaKey(fav) || nameArtistKey(t) === nameArtistKey(fav)) ||
      (fileCandidates.length === 1 ? fileCandidates[0] : null)
    const direct =
      fileMatch ||
      byMeta.get(metaKey(fav)) ||
      byNameArtist.get(nameArtistKey(fav)) ||
      byId.get(fav.id) ||
      null
    if (direct) return direct
    const artistText = (fav.artist || []).filter(Boolean).join(' / ')
    if (fav.name && artistText) {
      const swapped: Track = { ...fav, name: artistText, artist: [fav.name] }
      const swappedFile =
        swapped.fileName && byFile.get(swapped.fileName.toLowerCase())?.length === 1
          ? byFile.get(swapped.fileName.toLowerCase())![0]
          : null
      return (
        swappedFile ||
        byMeta.get(metaKey(swapped)) ||
        byNameArtist.get(nameArtistKey(swapped)) ||
        byId.get(localSyncId(swapped)) ||
        null
      )
    }
    // 最后兜底：同歌名/歌手/同版本且本机不是更短片段的本地文件（跨端线上短版 2:46 对应本机完整版 4:16）
    return findCompatibleLocalTrack(fav, localTracks)
  }
  return (fav: Track) => {
    if (fav.source !== 'local') return fav
    const found = findLocal(fav)
    if (found) return found
    return null
  }
}

function placeholder(track: Track): Track {
  const cloudRemotePic =
    track.cloud && typeof track.pic === 'string' && /^https?:\/\//i.test(track.pic) ? track.pic : ''
  return {
    ...track,
    id: localSyncId(track),
    source: 'local',
    filePath: undefined,
    pic: cloudRemotePic || track.downloadSource?.pic || track.online?.pic || track.pic || null,
    url_id: undefined,
    lyric_id: undefined,
    mtimeMs: undefined
  }
}

function mergeLocalMatch(track: Track, match: Track): Track {
  // 本地曲库/云同步里可能残留历史线上封面缓存；本地歌曲自身的封面（内嵌或同目录）
  // 必须优先于收藏/歌单/历史里的旧缓存，只有本地没有封面时才回退到旧缓存与线上封面。
  const localPic = match.pic && isLocalCoverUrl(match.pic) ? match.pic : ''
  const cachedPic = track.pic && isLocalCoverUrl(track.pic) ? track.pic : ''
  const merged: Track = {
    ...match,
    pic: localPic || cachedPic || match.pic || track.pic || track.online?.pic || null,
    online: track.online || match.online,
    downloadSource: track.downloadSource || match.downloadSource,
    manualCoverUrl: track.manualCoverUrl || match.manualCoverUrl,
    ...(track.cloud
      ? { cloud: { ...track.cloud, ...(match.cloud || {}) } }
      : match.cloud
        ? { cloud: match.cloud }
        : {})
  }
  // 云端条目与本地文件标签写法不完全一致（例如本地元数据被修正/未补全）时，
  // 保留云端的逻辑身份 overrideKey，让手动封面/歌词/偏移仍能按原歌找到。
  const cloudLogical = logicalSongKey(track) || songIdentityKey(track)
  const localLogical = logicalSongKey(match) || songIdentityKey(match)
  const inheritedKey = (track as Track & { overrideKey?: string }).overrideKey
  if (inheritedKey && !merged.overrideKey) merged.overrideKey = inheritedKey
  else if (cloudLogical && localLogical && cloudLogical !== localLogical && !merged.overrideKey) merged.overrideKey = cloudLogical
  return merged
}

export function resolveLocalTracks(tracks: Track[], localTracks: Track[]): Track[] {
  const resolve = buildLocalResolver(localTracks)
  return tracks.map((track) => {
    if (track.source !== 'local') return track
    const match = resolve(track)
    return match ? mergeLocalMatch(track, match) : placeholder(track)
  })
}

export function resolveLocalFavorites(favorites: Track[], localTracks: Track[]): Track[] {
  return resolveLocalTracks(favorites, localTracks)
}

export function resolvePlaylistsLocal(playlists: UserPlaylist[], localTracks: Track[]): UserPlaylist[] {
  const resolve = buildLocalResolver(localTracks)
  return playlists.map((playlist) => ({
    ...playlist,
    tracks: (playlist.tracks || []).map((track) => {
      if (track.source !== 'local') return track
      const match = resolve(track)
      return match ? mergeLocalMatch(track, match) : placeholder(track)
    })
  }))
}

export function resolveHistoryLocal(history: HistoryEntry[], localTracks: Track[]): HistoryEntry[] {
  const resolve = buildLocalResolver(localTracks)
  return history.map((entry) => {
    if (entry.track.source !== 'local') return entry
    const match = resolve(entry.track)
    return { ...entry, track: match ? mergeLocalMatch(entry.track, match) : placeholder(entry.track) }
  })
}

interface LocalMatchIndex {
  find(track: Track): Track | null
}

const localMatchIndexCache = new WeakMap<Track[], { length: number; index: LocalMatchIndex }>()

function localMatchLookupKeys(name: string): string[] {
  const keys = new Set<string>()
  const normalized = normalizeText(name || '')
  if (normalized) keys.add(`n:${normalized}`)
  try {
    for (const key of getTitleLookupKeys(name || '')) keys.add(`t:${key}`)
  } catch {
    // ignore malformed title
  }
  return [...keys]
}

/** 线上→本地匹配评分：只对同一歌名桶里的少量候选做完整判断，避免大歌单 O(N×M) 卡顿 */
function scoreLocalCandidate(track: Track, localTrack: Track): number {
  if (!titlesCompatible(track.name || '', localTrack.name || '')) return -1
  if (!artistsCompatible(track.artist, localTrack.artist)) return -1
  const durDiff = track.duration && localTrack.duration ? Math.abs(track.duration - localTrack.duration) : 0
  if (track.duration && localTrack.duration && durDiff > 4000) return -1
  const albumMatch =
    !track.album || !localTrack.album || normalizeText(track.album) === normalizeText(localTrack.album)
  let score = 1
  if (albumMatch) score += 2
  if (durDiff <= 1500) score += 2
  if (localTrack.lossless) score += 1
  return score
}

function buildLocalMatchIndex(localTracks: Track[]): LocalMatchIndex {
  const buckets = new Map<string, Track[]>()
  for (const localTrack of localTracks || []) {
    if (!localTrack || localTrack.source !== 'local' || !localTrack.filePath) continue
    for (const key of localMatchLookupKeys(localTrack.name || '')) {
      const list = buckets.get(key)
      if (list) {
        if (!list.includes(localTrack)) list.push(localTrack)
      } else {
        buckets.set(key, [localTrack])
      }
    }
  }
  const memo = new WeakMap<Track, Track | null>()
  return {
    find(track: Track): Track | null {
      if (!track || !track.name) return null
      if (memo.has(track)) return memo.get(track) ?? null
      const candidates = new Set<Track>()
      for (const key of localMatchLookupKeys(track.name)) {
        const list = buckets.get(key)
        if (!list) continue
        for (const candidate of list) candidates.add(candidate)
      }
      let best: Track | null = null
      let bestScore = -1
      for (const candidate of candidates) {
        const score = scoreLocalCandidate(track, candidate)
        if (score > bestScore) {
          best = candidate
          bestScore = score
        }
      }
      memo.set(track, best)
      return best
    }
  }
}

function getLocalMatchIndex(localTracks: Track[]): LocalMatchIndex {
  const list = localTracks || []
  const cached = localMatchIndexCache.get(list)
  if (cached && cached.length === list.length) return cached.index
  const index = buildLocalMatchIndex(list)
  localMatchIndexCache.set(list, { length: list.length, index })
  return index
}

/**
 * 在线歌曲优先匹配本地曲库（歌名/别名桶 + 歌手兼容 + 时长/专辑评分）。
 * 通过按 localTracks 引用缓存的索引查找，大歌单逐行解析也不会卡顿。
 */
export function findLocalTrackForOnline(track: Track, localTracks: Track[]): Track | null {
  if (track.source === 'local') return track.filePath ? track : null
  if (!track.name) return null
  return getLocalMatchIndex(localTracks).find(track)
}

export type LocalSourceRelation = 'same' | 'different' | 'unknown'

/**
 * 本地文件与某个在线曲目在“实际下载来源”上的关系：
 * - 有 downloadSource 时只认 downloadSource（真实写入音频文件的来源）；
 * - 旧数据退回 online 引用；
 * - 两者都没有则 unknown（调用方保留旧行为，按同曲元数据判断）。
 */
export function localTrackSourceRelation(localTrack: Track | null | undefined, onlineTrack: Track | null | undefined): LocalSourceRelation {
  if (!localTrack || localTrack.source !== 'local' || !onlineTrack || onlineTrack.source === 'local') return 'unknown'
  const ref = localTrack.downloadSource || localTrack.online
  if (!ref || !ref.source || ref.source === 'local' || !ref.id) return 'unknown'
  return sourceRefMatchesTrack(ref, onlineTrack) ? 'same' : 'different'
}

/** 精确按下载来源（downloadSource/旧 online 引用）查找本地文件，不依赖元数据是否被改写 */
export function findLocalTrackByDownloadSource(track: Track | null | undefined, localTracks: Track[]): Track | null {
  if (!track) return null
  if (track.source === 'local') {
    // 云端本地占位自身带 downloadSource/online 引用：与本地文件的来源引用精确比对（本地↔本地）
    const refs = [track.downloadSource, track.online]
    if (!refs.some((ref) => ref && ref.source && ref.source !== 'local' && ref.id)) return null
    for (const local of localTracks || []) {
      if (!local || local.source !== 'local' || !local.filePath || local === track) continue
      if (local.filePath === track.filePath) continue
      for (const ref of refs) {
        if (!ref) continue
        if (sourceRefsEquivalent(local.downloadSource, ref) || sourceRefsEquivalent(local.online, ref)) return local
      }
    }
    return null
  }
  for (const local of localTracks || []) {
    if (local?.source !== 'local' || !local.filePath) continue
    if (local.downloadSource && sourceRefMatchesTrack(local.downloadSource, track)) return local
  }
  for (const local of localTracks || []) {
    if (local?.source !== 'local' || !local.filePath) continue
    if (local.online && sourceRefMatchesTrack(local.online, track)) return local
  }
  return null
}

const relaxedLocalIndexCache = new WeakMap<Track[], { length: number; index: LocalMatchIndex }>()

function scoreRelaxedLocalCandidate(track: Track, localTrack: Track): number {
  // 同一歌名与歌手、同版本（Live/伴奏/Remix 等版本标记仍严格区分），但允许时长不同：
  // 典型场景是线上音源把 4:16 的完整版误标成 2:46 短版，本机只有完整本地文件时优先本地完整音频。
  if (!titlesCompatible(track.name || '', localTrack.name || '', track.artist, localTrack.artist)) return -1
  if (!artistsCompatible(track.artist, localTrack.artist)) return -1
  const td = Number(track.duration || 0)
  const ld = Number(localTrack.duration || 0)
  // 本机文件明显更短（如 30 秒试听片段）时不替代线上完整版
  if (td && ld && ld + 12_000 < td) return -1
  const diff = td && ld ? Math.abs(td - ld) : 0
  const albumMatch =
    !track.album || !localTrack.album || normalizeText(track.album) === normalizeText(localTrack.album)
  let score = 1
  if (td && ld) {
    if (diff <= 4000) score += 4
    else if (diff <= 15000) score += 2
    else if (ld > td) score += 3
  } else {
    score += 1
  }
  if (albumMatch) score += 2
  if (localTrack.lossless) score += 1
  return score
}

function buildRelaxedLocalMatchIndex(localTracks: Track[]): LocalMatchIndex {
  const buckets = new Map<string, Track[]>()
  for (const localTrack of localTracks || []) {
    if (!localTrack || localTrack.source !== 'local' || !localTrack.filePath) continue
    for (const key of localMatchLookupKeys(localTrack.name || '')) {
      const list = buckets.get(key)
      if (list) {
        if (!list.includes(localTrack)) list.push(localTrack)
      } else buckets.set(key, [localTrack])
    }
  }
  const memo = new WeakMap<Track, Track | null>()
  return {
    find(track: Track): Track | null {
      if (!track || !track.name) return null
      if (memo.has(track)) return memo.get(track) ?? null
      const candidates = new Set<Track>()
      for (const key of localMatchLookupKeys(track.name)) {
        const list = buckets.get(key)
        if (!list) continue
        for (const candidate of list) candidates.add(candidate)
      }
      let best: Track | null = null
      let bestScore = -1
      for (const candidate of candidates) {
        const score = scoreRelaxedLocalCandidate(track, candidate)
        if (score > bestScore) {
          best = candidate
          bestScore = score
        }
      }
      memo.set(track, best)
      return best
    }
  }
}

/** 宽松但受控的本地匹配：歌名与歌手兼容，本机文件不能是明显更短的片段；用于完整本地音频优先于线上短版/试听版 */
export function findCompatibleLocalTrack(track: Track | null | undefined, localTracks: Track[]): Track | null {
  if (!track || !track.name) return null
  const list = localTracks || []
  const cached = relaxedLocalIndexCache.get(list)
  const index = cached && cached.length === list.length ? cached.index : buildRelaxedLocalMatchIndex(list)
  if (!cached || cached.length !== list.length) relaxedLocalIndexCache.set(list, { length: list.length, index })
  return index.find(track)
}

/** 云端曲库绑定精确匹配本机已上传/已扫描到的同一文件 */
export function findLocalTrackByCloud(track: Track | null | undefined, localTracks: Track[]): Track | null {
  if (!track?.cloud?.entryId) return null
  for (const local of localTracks || []) {
    if (!local || local.source !== 'local' || !local.filePath) continue
    if (local.cloud?.entryId === track.cloud.entryId || local.cloud?.contentHash === track.cloud.contentHash) return local
  }
  return null
}

/** 本地占位/在线曲目优先绑定本机文件：来源引用精确匹配 > 严格元数据匹配 > 受控宽松匹配 */
export function findLocalTrackForPlaceholder(track: Track | null | undefined, localTracks: Track[]): Track | null {
  if (!track) return null
  if (track.source === 'local' && track.filePath) return track
  const cloudExact = findLocalTrackByCloud(track, localTracks)
  if (cloudExact) return cloudExact
  const exact = findLocalTrackByDownloadSource(track, localTracks)
  if (exact) return exact
  const strict = track.name ? getLocalMatchIndex(localTracks).find(track) : null
  if (strict) return strict
  return findCompatibleLocalTrack(track, localTracks)
}

export function findPreferredLocalTrack(
  track: Track | null | undefined,
  localTracks: Track[],
  options: { allowRelaxed?: boolean } = {}
): Track | null {
  if (!track) return null
  if (track.source === 'local') return track.filePath ? track : findLocalTrackForPlaceholder(track, localTracks)
  const cloudExact = findLocalTrackByCloud(track, localTracks)
  if (cloudExact) return cloudExact
  return (() => {
    const exact = findLocalTrackByDownloadSource(track, localTracks)
    if (exact) return exact
    const strict = track.name ? getLocalMatchIndex(localTracks).find(track) : null
    if (strict) return strict
    return options.allowRelaxed === false ? null : findCompatibleLocalTrack(track, localTracks)
  })()
}

/**
 * 收藏/歌单查重时决定同组重复优先保留哪一条：
 * 本地实际文件 > 能匹配到本地资源的在线条目 > 普通在线条目（同优先级保留原顺序靠前者）。
 * 预览确认弹层与真正执行删除的 store 共用这一函数，避免显示保留项和实际保留项不一致。
 */
export function duplicateKeepPriority(track: Track, localTracks: Track[]): number {
  if (!track) return 0
  if (track.source === 'local' && track.filePath) return 2
  return findLocalTrackForOnline(track, localTracks) ? 1 : 0
}

/**
 * 任意曲目优先匹配本地曲库：
 * - 已有本地文件的曲目直接返回自身；
 * - 本地占位曲目（跨端同步的无文件条目）和在线曲目都先按元数据找本地文件，找不到再返回 null 由调用方走线上。
 */
export function findLocalLibraryMatch(track: Track, localTracks: Track[]): Track | null {
  if (!track || !track.name) return null
  if (track.source === 'local' && track.filePath) return track
  const matched = findLocalTrackForPlaceholder(track, localTracks)
  if (!matched) return null
  if (track.source === 'local' && matched.id === track.id) return matched
  return matched
}

export interface OnlineMatchResult {
  match: Track
  corrected?: {
    name: string
    artist: string[]
    album?: string
  }
}

const onlineMatchCache = new Map<string, OnlineMatchResult | null>()
const onlineMatchNegativeUntil = new Map<string, number>()
const NEGATIVE_MEMORY_TTL_MS = 60_000
let onlineMatchCooldownUntil = 0

// 本地歌曲的线上匹配结果（含封面/歌词对应的 online 元信息）跨重启持久化：
// 同一本地文件匹配成功后再次播放、扫描或重启都不再发起搜索请求。
// 只持久化正向结果：旧版本曾把一次网络抖动/超时的 null 结果缓存 24 小时，
// 导致跨端新设备一直误报“仅原设备可用”；读取时忽略历史负缓存并允许显式播放强制重查。
const ONLINE_MATCH_PERSIST_KEY = 'qiyin_local_online_match_v2'
const MATCH_POSITIVE_TTL_MS = 90 * 24 * 60 * 60_000
const MAX_PERSISTED_MATCHES = 300
type PersistedMatchEntry = { result: OnlineMatchResult | null; savedAt: number }
let persistedMatches: Record<string, PersistedMatchEntry> | null = null

function localFileMatchKey(track: Track): string {
  // 真实本地文件用路径+大小定位（不随元数据修正或歌名/歌手补全变化）；没有大小信息时追加曲目身份兜底。
  // 云端同步来的占位曲目没有 filePath，退回同步身份键。
  if (track.filePath && track.size) return `file:${track.filePath}|${track.size}`
  if (track.filePath) return `file:${track.filePath}|${localSyncId(track)}`
  return `meta:${localSyncId(track)}`
}

function loadPersistedMatches(): Record<string, PersistedMatchEntry> {
  if (persistedMatches) return persistedMatches
  try {
    if (typeof localStorage === 'undefined') return (persistedMatches = {})
    const raw = localStorage.getItem(ONLINE_MATCH_PERSIST_KEY)
    const parsed = raw ? JSON.parse(raw) : null
    persistedMatches = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    persistedMatches = {}
  }
  return persistedMatches!
}

function savePersistedMatches(): void {
  try {
    if (typeof localStorage === 'undefined' || !persistedMatches) return
    const entries = Object.entries(persistedMatches).sort((a, b) => (b[1]?.savedAt || 0) - (a[1]?.savedAt || 0))
    const kept: Record<string, PersistedMatchEntry> = {}
    for (const [key, entry] of entries.slice(0, MAX_PERSISTED_MATCHES)) kept[key] = entry
    persistedMatches = kept
    localStorage.setItem(ONLINE_MATCH_PERSIST_KEY, JSON.stringify(kept))
  } catch {
    // 本地存储不可用/配额不足时保留内存结果，不影响播放
  }
}

function readPersistedMatch(key: string): { found: boolean; result: OnlineMatchResult | null } {
  const entry = loadPersistedMatches()[key]
  if (!entry || typeof entry !== 'object' || !Number.isFinite(entry.savedAt) || !entry.result) {
    // 历史负缓存（result=null）一律忽略：无法区分“搜索结果为空”与“当时网络失败”，不能让一次失败卡死 24 小时
    return { found: false, result: null }
  }
  if (Date.now() - entry.savedAt > MATCH_POSITIVE_TTL_MS) return { found: false, result: null }
  return { found: true, result: entry.result }
}

function writePersistedMatch(key: string, result: OnlineMatchResult | null): void {
  const map = loadPersistedMatches()
  if (!result) {
    if (map[key]) {
      delete map[key]
      savePersistedMatches()
    }
    return
  }
  map[key] = { result, savedAt: Date.now() }
  savePersistedMatches()
}

export function isOnlineMatchCoolingDown(): boolean {
  return Date.now() < onlineMatchCooldownUntil
}

export function clearOnlineMatchCache(track?: Track): void {
  onlineMatchCooldownUntil = 0
  if (!track) {
    onlineMatchCache.clear()
    onlineMatchNegativeUntil.clear()
    persistedMatches = null
    try {
      if (typeof localStorage !== 'undefined') localStorage.removeItem(ONLINE_MATCH_PERSIST_KEY)
    } catch {
      // ignore
    }
    return
  }
  onlineMatchCache.delete(localSyncId(track))
  onlineMatchNegativeUntil.delete(localSyncId(track))
  const map = loadPersistedMatches()
  const fileKey = localFileMatchKey(track)
  if (map[fileKey]) {
    delete map[fileKey]
    savePersistedMatches()
  }
}

function isUnknownArtistName(value: string): boolean {
  const v = (value || '').trim().toLowerCase()
  return !v || v === '未知歌手' || v === '<unknown>' || v === 'unknown' || v === '未知艺术家'
}

function knownArtists(track: Pick<Track, 'artist'>): string[] {
  return (track.artist || []).map((a) => String(a || '').trim()).filter((a) => !isUnknownArtistName(a))
}

function pickBestOnlineMatch(localTrack: Track, items: Track[]): Track | null {
  const targetName = normalizeText(localTrack.name)
  if (!targetName) return null
  const targetArtists = knownArtists(localTrack).map(normalizeText).filter(Boolean)
  let best: Track | null = null
  let bestScore = -Infinity
  const seen = new Set<string>()
  for (const item of items) {
    if (!item || item.source === 'local' || !item.name) continue
    const dedupeKey = item.id ? `${item.source}:${item.id}` : ''
    if (dedupeKey && seen.has(dedupeKey)) continue
    if (dedupeKey) seen.add(dedupeKey)
    const titleExact = titlesCompatible(item.name, localTrack.name, item.artist, localTrack.artist)
    const titleFuzzy = !titleExact && titlesFuzzyCompatible(item.name, localTrack.name, item.artist, localTrack.artist)
    if (!titleExact && !titleFuzzy) continue
    // 歌手未知（本地文件名/标签缺失）时允许放行；双方歌手都已知但没有交集则拒绝，避免匹配到同名不同歌手
    if (targetArtists.length && !artistsCompatible(targetArtists, item.artist)) continue
    const itemArtists = knownArtists(item).map(normalizeText).filter(Boolean)
    let score = titleExact ? 8 : 5
    if (normalizeText(item.name) === targetName) score += 2
    if (targetArtists.length && itemArtists.some((b) => targetArtists.includes(b))) score += 4
    if (localTrack.album && item.album && normalizeText(localTrack.album) === normalizeText(item.album)) score += 2
    // 时长改为“软惩罚”：跨端本地完整版 4:16 对应的线上条目可能只有 2:46，不能用 12 秒硬阈值直接判无结果；
    // 同版本（Live/伴奏/Remix 已在歌名兼容里排除）下优先选时长最接近的候选。
    if (localTrack.duration && item.duration) {
      const durDiff = Math.abs(localTrack.duration - item.duration)
      if (durDiff <= 1500) score += 4
      else if (durDiff <= 5000) score += 2
      else if (durDiff <= 15000) score += 1
      else if (durDiff > 90_000) score -= 3
      else if (durDiff > 30_000) score -= 1
    }
    if (item.source === 'netease') score += 1
    if (item.pic) score += 0.2
    if (score > bestScore) {
      best = item
      bestScore = score
    }
  }
  return best
}

function orientationCandidates(track: Track): { name: string; artist: string[] }[] {
  const out: { name: string; artist: string[] }[] = []
  const seen = new Set<string>()
  const push = (name: string, artist: string[]) => {
    const n = (name || '').trim()
    const a = artist.map((x) => (x || '').trim()).filter((x) => !isUnknownArtistName(x))
    if (!n) return
    const key = `${normalizeText(n)}|${a.map(normalizeText).sort().join('/')}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({ name: n, artist: a })
  }
  const artists = knownArtists(track)
  const rawName = String(track.name || '').trim()
  push(rawName, artists)
  // 常见本地文件名结构：去扩展名、去音轨序号前缀；歌名/歌手被写反或没有空格分隔（歌手-歌名）时增加反序候选
  const cleaned = rawName
    .replace(/\.(?:mp3|flac|wav|m4a|aac|ogg|opus|ape|wma|wav)$/i, '')
    .replace(/^\s*(?:track\s*)?\d{1,3}\s*[.\-、_\s]+\s*/i, '')
    .trim()
  if (cleaned && cleaned !== rawName) push(cleaned, artists)
  const spaced = cleaned.match(/^(.+?)\s+[-–—－]\s+(.+)$/)
  const tight = !spaced && (!artists.length || /[\u4e00-\u9fff\u3040-\u30ff]/.test(cleaned))
    ? cleaned.match(/^(.+?)[-–—－](.+)$/)
    : null
  const match = spaced || tight
  if (match) {
    const left = match[1].trim()
    const right = match[2].trim()
    if (left && right) {
      push(left, [right])
      push(right, [left])
    }
  }
  if (artists.length) {
    push(artists[0], [rawName])
    if (cleaned !== rawName) push(artists[0], [cleaned])
  }
  return out
}

function orientationChanged(localTrack: Track, cand: { name: string; artist: string[] }): boolean {
  return normalizeText(localTrack.name) !== normalizeText(cand.name) || artistKey(localTrack) !== artistKey({ artist: cand.artist } as Track)
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve(fallback)
    }, ms)
    promise
      .then((value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      })
      .catch(() => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(fallback)
      })
  })
}

async function searchFastItems(keyword: string, timeoutMs: number): Promise<Track[]> {
  const api = window.pulque?.api as any
  if (!api || typeof api.searchFast !== 'function') return []
  try {
    const res = await withTimeout(Promise.resolve().then(() => api.searchFast(keyword, 12)), Math.max(800, timeoutMs), null)
    return Array.isArray(res?.items) ? (res.items as Track[]) : []
  } catch {
    return []
  }
}

/**
 * 聚合多音源搜索：searchFast 只是网易云快速搜索（4.5 秒超时且内部吞异常），
 * 跨端新设备遇到非网易云曲目或网易云接口抖动时必须继续查 joox / flac / musicfree，
 * 否则会错误落到“该歌曲仅原设备可用”。各源并行且有独立超时，避免整条播放被单个慢源卡住。
 */
async function searchFallbackProviders(
  keyword: string,
  timeoutMs: number
): Promise<{ items: Track[]; transient: boolean }> {
  const api = window.pulque?.api as any
  if (!api || typeof api.search !== 'function') return { items: [], transient: true }
  const sources: Array<{ source: string; limit: number; timeoutMs: number }> = [
    { source: 'netease', limit: 10, timeoutMs: 4000 },
    { source: 'joox', limit: 10, timeoutMs: 4500 },
    { source: 'flac', limit: 10, timeoutMs: 4000 },
    { source: 'musicfree', limit: 10, timeoutMs: 6000 }
  ]
  const results = await Promise.all(
    sources.map(async ({ source, limit, timeoutMs: cap }) => {
      const budget = Math.max(800, Math.min(cap, timeoutMs))
      try {
        const res = await withTimeout(
          Promise.resolve().then(() => api.search(keyword, source, 1, limit)),
          budget,
          null
        )
        if (!res || !Array.isArray(res.items)) return { items: [] as Track[], transient: true }
        return { items: res.items as Track[], transient: false }
      } catch {
        return { items: [] as Track[], transient: true }
      }
    })
  )
  const items: Track[] = []
  const seen = new Set<string>()
  let transient = false
  for (const result of results) {
    if (result.transient) transient = true
    for (const item of result.items) {
      if (!item || item.source === 'local') continue
      const key = `${item.source}:${item.id}`
      if (key && seen.has(key)) continue
      if (key) seen.add(key)
      items.push(item)
    }
  }
  return { items, transient }
}

export interface MatchOnlineTrackOptions {
  /** 用户显式点击播放/一键匹配时跳过负缓存、冷却与历史失败结果，强制重新联网匹配 */
  force?: boolean
}

export async function matchOnlineTrackDetailed(
  localTrack: Track,
  options?: MatchOnlineTrackOptions
): Promise<OnlineMatchResult | null> {
  if (localTrack.source !== 'local') return null
  const force = Boolean(options?.force)
  const key = localSyncId(localTrack)
  const positiveCached = onlineMatchCache.get(key)
  if (positiveCached) return positiveCached
  if (!force) {
    if (Date.now() < onlineMatchCooldownUntil) return null
    const negativeUntil = onlineMatchNegativeUntil.get(key) || 0
    if (negativeUntil > Date.now()) return null
  }
  const fileKey = localFileMatchKey(localTrack)
  const persisted = readPersistedMatch(fileKey)
  if (persisted.found && persisted.result) {
    onlineMatchCache.set(key, persisted.result)
    return persisted.result
  }
  const candidates = orientationCandidates(localTrack)
  if (!candidates.length) return null
  const deadline = Date.now() + (force ? 14_000 : 8_000)
  let hadTransient = false
  try {
    for (const cand of candidates) {
      if (Date.now() >= deadline) break
      const probe: Track = { ...localTrack, name: cand.name, artist: cand.artist.length ? cand.artist : ['未知歌手'] }
      const keyword = [cand.name, ...cand.artist].filter(Boolean).join(' ').trim()
      if (!keyword) continue
      const fastBudget = Math.min(4500, Math.max(1000, deadline - Date.now()))
      const fastItems = await searchFastItems(keyword, fastBudget)
      let best = pickBestOnlineMatch(probe, fastItems)
      if (!best && Date.now() < deadline - 800) {
        const remaining = deadline - Date.now()
        const fallback = await searchFallbackProviders(keyword, Math.min(6500, remaining))
        if (fallback.transient) hadTransient = true
        best = pickBestOnlineMatch(probe, [...fastItems, ...fallback.items])
        if (!best && fallback.items.length) best = pickBestOnlineMatch(probe, fallback.items)
      }
      if (best) {
        const result: OnlineMatchResult = { match: best }
        if (orientationChanged(localTrack, cand)) {
          const correctedName = String(best.name || cand.name || '').trim()
          const correctedArtist = (best.artist || []).map((a) => String(a || '').trim()).filter(Boolean)
          result.corrected = {
            name: correctedName || cand.name,
            artist: correctedArtist.length ? correctedArtist : cand.artist.length ? cand.artist : ['未知歌手'],
            album: localTrack.album && localTrack.album !== '未知专辑' ? localTrack.album : best.album || undefined
          }
        }
        onlineMatchCache.set(key, result)
        onlineMatchNegativeUntil.delete(key)
        writePersistedMatch(fileKey, result)
        return result
      }
    }
    if (!hadTransient) {
      // 只做 60 秒会话内短负缓存；绝不写入持久化，下次显式播放会强制重查
      onlineMatchNegativeUntil.set(key, Date.now() + NEGATIVE_MEMORY_TTL_MS)
    }
    return null
  } catch {
    // 临时异常不再全局冷却 30 秒；只设置极短冷却避免自动补全在故障期间反复打请求，显式播放 force 可绕过
    onlineMatchCooldownUntil = Date.now() + 10_000
    return null
  }
}

export async function matchOnlineTrack(localTrack: Track, options?: MatchOnlineTrackOptions): Promise<Track | null> {
  const result = await matchOnlineTrackDetailed(localTrack, options)
  return result?.match || null
}

export function onlineRefFromTrack(track: Track): NonNullable<Track['online']> {
  const sourceRaw =
    track.source === 'musicfree' && track.mfRaw ? compactSourceRaw(track.mfRaw) : undefined
  return {
    source: track.source,
    id: track.id,
    lyric_id: track.lyric_id,
    url_id: track.url_id,
    pic: track.pic || null,
    flacTime: track.flacTime,
    flacSign: track.flacSign,
    flacPlatform: track.flacPlatform,
    flacSize: track.flacSize,
    ...(track.mfPlatform ? { mfPlatform: track.mfPlatform } : {}),
    ...(track.mfId ? { mfId: track.mfId } : {}),
    ...(sourceRaw ? { sourceRaw } : {})
  }
}

/** 下载来源引用保留 MusicFree 插件原始曲目字段的精简 JSON 快照（限制深度/长度，避免同步载荷膨胀） */
export function compactSourceRaw(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const seen = new Set<unknown>()
  const compactValue = (value: unknown, depth: number): unknown => {
    if (value === null) return null
    if (typeof value === 'string') return value.length <= 1024 && !/^data:/i.test(value) ? value : undefined
    if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
    if (typeof value === 'boolean') return value
    if (depth <= 0 || typeof value !== 'object' || seen.has(value)) return undefined
    seen.add(value)
    if (Array.isArray(value)) {
      const arr = value
        .slice(0, 24)
        .map((item) => compactValue(item, depth - 1))
        .filter((item) => item !== undefined)
      return arr
    }
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, 48)) {
      const next = compactValue(item, depth - 1)
      if (next !== undefined) out[key] = next
    }
    return out
  }
  const result = compactValue(raw, 3)
  return result && typeof result === 'object' && !Array.isArray(result)
    ? (result as Record<string, unknown>)
    : undefined
}

/** 合并本地文件与来源元数据时，保留本地曲目字段，同时补齐缺失的逻辑键/下载来源/在线关联/手动封面 */
export function inheritMissingSourceMeta(localTrack: Track, source: Track | null | undefined): Track {
  if (!localTrack || !source) return localTrack
  let changed = false
  const out: Track = { ...localTrack }
  if (!out.overrideKey && source.overrideKey) {
    out.overrideKey = source.overrideKey
    changed = true
  }
  if (!out.downloadSource && source.downloadSource) {
    out.downloadSource = { ...source.downloadSource }
    changed = true
  }
  if (!out.online && source.online) {
    out.online = { ...source.online }
    changed = true
  }
  if (!out.manualCoverUrl && source.manualCoverUrl) {
    out.manualCoverUrl = source.manualCoverUrl
    changed = true
  }
  return changed ? out : localTrack
}

/** 本地文件是否已有其它来源的同曲文件：用于下载弹窗提示下载新来源并替换 */
export function findOtherSourceLocalTrack(
  target: Track | null | undefined,
  localTracks: Track[]
): Track | null {
  if (!target || target.source === 'local') return null
  if (findLocalTrackByDownloadSource(target, localTracks)) return null
  const metadata = findLocalTrackForOnline(target, localTracks)
  if (metadata?.filePath && localTrackSourceRelation(metadata, target) === 'different') return metadata
  return null
}

/** 跨端合并时本地文件绑定的优先级：本地文件 > 本地占位 > 钉住下载来源的在线条目 > 普通在线条目 */
export function localBindingPriority(track: Track | null | undefined): number {
  if (!track) return 0
  if (track.source === 'local') return track.filePath ? 3 : 2
  if (track.downloadSource) return 1
  return 0
}

/** 先按本地绑定优先级，再按稳定序列化确定性决胜，保持合并交换律 */
export function preferLocalBindingTrack(a: Track, b: Track, stableKey: (track: Track) => string): Track {
  const pa = localBindingPriority(a)
  const pb = localBindingPriority(b)
  if (pa !== pb) return pa > pb ? a : b
  return stableKey(a) > stableKey(b) ? a : b
}

/** 本地文件歌名/歌手被写反时，仍然判定为同一首歌（需两项交叉匹配且时长接近） */
function isSwappedLocalTrack(a: Track, b: Track): boolean {
  if (a.source !== 'local' || b.source !== 'local') return false
  const aArtists = knownArtists(a)
  const bArtists = knownArtists(b)
  if (!aArtists.length || !bArtists.length) return false
  if (!a.name || !b.name) return false
  if (!durationWithinTolerance(a.duration, b.duration)) return false
  const aArtistText = aArtists.join(' ')
  const bArtistText = bArtists.join(' ')
  return titlesCompatible(a.name, bArtistText) && titlesCompatible(b.name, aArtistText)
}

export function isSameTrackStrong(a: Track, b: Track): boolean {
  if (!a || !b) return false
  if (a.source === b.source && a.id === b.id) return true
  if (a.online && a.online.source === b.source && String(a.online.id) === String(b.id)) return true
  if (b.online && b.online.source === a.source && String(b.online.id) === String(a.id)) return true
  if (a.source === 'local' && b.source === 'local') {
    if (a.filePath && b.filePath && a.filePath.replace(/\\/g, '/').toLowerCase() === b.filePath.replace(/\\/g, '/').toLowerCase()) {
      return true
    }
    // 只有路径相同，或至少一方没有路径时才允许按文件名判断；
    // 不同目录下的同名文件（如各专辑的 01.mp3 / track01.flac）不是同一首歌。
    if (a.fileName && b.fileName && a.fileName.toLowerCase() === b.fileName.toLowerCase()) {
      const ap = a.filePath ? a.filePath.replace(/\\/g, '/').toLowerCase() : ''
      const bp = b.filePath ? b.filePath.replace(/\\/g, '/').toLowerCase() : ''
      if (!ap || !bp || ap === bp) return true
    }
    if (isSwappedLocalTrack(a, b)) return true
  }
  // 兼容旧逻辑（保留繁简转换兜底）：仅按归一化歌名完全一致 + 歌手/时长容差判断
  const an = normalizeText(a.name)
  const bn = normalizeText(b.name)
  if (!an || !bn || an !== bn) return false
  const la = (a.artist || []).map(normalizeText).filter((x) => x && x !== '未知歌手' && x !== 'unknown' && x !== '<unknown>')
  const lb = (b.artist || []).map(normalizeText).filter((x) => x && x !== '未知歌手' && x !== 'unknown' && x !== '<unknown>')
  const artistMatch = !la.length || !lb.length || la.some((x) => lb.some((y) => x === y || x.includes(y) || y.includes(x)))
  if (!artistMatch) return false
  if (a.duration && b.duration && Math.abs(a.duration - b.duration) > 10000) return false
  return true
}

export function isSameTrack(a: Track, b: Track): boolean {
  if (isSameTrackStrong(a, b)) return true
  if (!a || !b) return false
  // 新版匹配：统一全半角、括号/合作艺人/复制后缀、跨语言别名/假名注音，保留 Live/伴奏/Remix 等版本差异
  if (titlesCompatible(a.name || '', b.name || '')) {
    if (artistsCompatible(a.artist, b.artist) && durationWithinTolerance(a.duration, b.duration)) {
      return true
    }
  }
  return false
}

export interface TrackMatchIndex {
  has(track: Track): boolean
  find(track: Track): Track | null
  add(track: Track): void
}

/**
 * 宽松曲目匹配（isSameTrack）的候选分桶器：
 * 只有命中同一 id / 文件 / 核心歌名 / 归一化文本桶的曲目才需要真正做 isSameTrack 比较，
 * 供大歌单批量收藏、收藏态渲染等高频路径使用，避免 O(N×M) 次重型归一化阻塞主线程。
 */
function trackMatchKeys(track: Track): string[] {
  const keys: string[] = []
  if (!track) return keys
  if (track.id) keys.push(`id:${track.source || ''}:${track.id}`)
  if (track.online && (track.online as any).id) {
    keys.push(`id:${(track.online as any).source || ''}:${String((track.online as any).id)}`)
  }
  const addText = (text: string) => {
    if (!text) return
    const normalized = normalizeText(text)
    if (normalized) keys.push(`n:${normalized}`)
    try {
      const info = getTitleInfo(text)
      if (info.base) keys.push(`t:${info.base}|${info.edition}`)
    } catch {
      // ignore malformed text
    }
  }
  addText(track.name || '')
  if (track.source === 'local') {
    if (track.filePath) keys.push(`f:${track.filePath.replace(/\\/g, '/').toLowerCase()}`)
    if (track.fileName) keys.push(`f:${String(track.fileName).toLowerCase()}`)
    const artistText = (track.artist || []).filter(Boolean).join(' ')
    if (artistText) addText(artistText)
    for (const artist of track.artist || []) {
      const n = normalizeText(artist || '')
      if (n) keys.push(`n:${n}`)
    }
  }
  return keys
}

export function createTrackMatchIndex(initialTracks: Track[]): TrackMatchIndex {
  const buckets = new Map<string, Track[]>()
  const add = (track: Track) => {
    for (const key of trackMatchKeys(track)) {
      const list = buckets.get(key)
      if (list) {
        if (!list.includes(track)) list.push(track)
      } else {
        buckets.set(key, [track])
      }
    }
  }
  for (const track of initialTracks) add(track)
  const find = (track: Track): Track | null => {
    if (!track) return null
    const checked = new Set<Track>()
    for (const key of trackMatchKeys(track)) {
      const list = buckets.get(key)
      if (!list) continue
      for (const candidate of list) {
        if (checked.has(candidate)) continue
        checked.add(candidate)
        if (isSameTrack(candidate, track)) return candidate
      }
    }
    return null
  }
  return {
    has: (track) => Boolean(find(track)),
    find,
    add
  }
}

const favoriteMatchIndexCache = new WeakMap<Track[], TrackMatchIndex>()

export function findFavoriteMatch(favorites: Track[], track: Track | null | undefined): Track | null {
  if (!track || !Array.isArray(favorites) || !favorites.length) return null
  let index = favoriteMatchIndexCache.get(favorites)
  if (!index) {
    index = createTrackMatchIndex(favorites)
    favoriteMatchIndexCache.set(favorites, index)
  }
  return index.find(track)
}

export function isFavoriteTrack(favorites: Track[], track: Track | null | undefined): boolean {
  return Boolean(findFavoriteMatch(favorites, track))
}

function trackPreferenceScore(track: Track): number {
  let score = localTrackQualityScore(track)
  if (track.source === 'local' && track.filePath) score += 6000
  if (track.online) score += 40
  if (track.pic) score += 35
  if (track.album) score += 15
  if (track.artist && track.artist.length && !track.artist.every((a) => !a || a === '未知歌手' || a === '<unknown>')) score += 15
  return score
}

function mergePreferredTrack(keep: Track, other: Track): Track {
  const merged: Track = { ...keep }
  if (!merged.pic && other.pic) merged.pic = other.pic
  if (!merged.album && other.album) merged.album = other.album
  if (!merged.duration && other.duration) merged.duration = other.duration
  if (!merged.filePath && other.filePath) merged.filePath = other.filePath
  if (!merged.fileName && other.fileName) merged.fileName = other.fileName
  if (!merged.online && other.online) merged.online = { ...other.online }
  if (!merged.downloadSource && other.downloadSource) merged.downloadSource = { ...other.downloadSource }
  if (!merged.overrideKey && other.overrideKey) merged.overrideKey = other.overrideKey
  if (!merged.manualCoverUrl && other.manualCoverUrl) merged.manualCoverUrl = other.manualCoverUrl
  const keepArtistBad = !merged.artist?.length || merged.artist.every((a) => !a || a === '未知歌手' || a === '<unknown>')
  if (keepArtistBad && other.artist?.length) merged.artist = [...other.artist]
  return merged
}

/**
 * 同一首歌去重：优先保留可播放、音质更高、元数据更完整的一份，并把另一份的封面/专辑/在线引用合并进来。
 */
export function dedupeSameTracks(tracks: Track[]): Track[] {
  const out: Track[] = []
  for (const track of tracks) {
    const idx = out.findIndex((item) => isSameTrack(item, track))
    if (idx < 0) {
      out.push(track)
    } else {
      const existing = out[idx]
      const existingScore = trackPreferenceScore(existing)
      const candidateScore = trackPreferenceScore(track)
      if (candidateScore > existingScore) {
        out[idx] = mergePreferredTrack(track, existing)
      } else {
        out[idx] = mergePreferredTrack(existing, track)
      }
    }
  }
  return out
}

/**
 * 仅合并“确定是同一首”的条目（同 id / 同文件 / 归一化歌名与歌手完全一致）。
 * 跨语言别名等疑似重复只由“清除重复歌曲”检出并交用户确认，不在加载/同步时静默合并。
 */
export function dedupeSameTracksStrict(tracks: Track[]): Track[] {
  const out: Track[] = []
  for (const track of tracks) {
    const idx = out.findIndex((item) => isSameTrackStrong(item, track))
    if (idx < 0) {
      out.push(track)
    } else {
      const existing = out[idx]
      const existingScore = trackPreferenceScore(existing)
      const candidateScore = trackPreferenceScore(track)
      if (candidateScore > existingScore) {
        out[idx] = mergePreferredTrack(track, existing)
      } else {
        out[idx] = mergePreferredTrack(existing, track)
      }
    }
  }
  return out
}

export interface FavoriteLookup {
  keys: Set<string>
  byName: Map<string, Track[]>
}

function favoriteNameKey(track: Pick<Track, 'name'>): string {
  return normalizeText(track.name)
}

export function buildFavoriteLookup(favorites: Track[]): FavoriteLookup {
  const keys = new Set<string>()
  const byName = new Map<string, Track[]>()
  for (const fav of favorites) {
    if (!fav) continue
    keys.add(`${fav.source}:${fav.id}`)
    if (fav.source === 'local') {
      keys.add(localSyncId(fav))
      if (fav.fileName) keys.add(`local-file:${favoriteNameKey(fav)}\u0000${fav.fileName.toLowerCase()}`)
      if (fav.online?.source && fav.online.id) keys.add(`${fav.online.source}:${String(fav.online.id)}`)
    }
    const nameKey = favoriteNameKey(fav)
    if (!nameKey) continue
    const list = byName.get(nameKey)
    if (list) list.push(fav)
    else byName.set(nameKey, [fav])
  }
  return { keys, byName }
}

export function isFavoriteInLookup(lookup: FavoriteLookup, track: Track | null | undefined): boolean {
  if (!track) return false
  if (lookup.keys.has(`${track.source}:${track.id}`)) return true
  if (track.source === 'local') {
    if (lookup.keys.has(localSyncId(track))) return true
    if (track.fileName && lookup.keys.has(`local-file:${favoriteNameKey(track)}\u0000${track.fileName.toLowerCase()}`)) return true
  }
  if (track.online?.source && track.online.id && lookup.keys.has(`${track.online.source}:${String(track.online.id)}`)) {
    return true
  }
  const nameKey = favoriteNameKey(track)
  if (!nameKey) return false
  const candidates = lookup.byName.get(nameKey)
  if (!candidates || !candidates.length) return false
  return candidates.some((fav) => isSameTrack(fav, track))
}

export function favoriteTrackSnapshot(track: Track): Track {
  return {
    id: track.id,
    name: track.name,
    artist: [...(track.artist || [])],
    album: track.album || '',
    duration: track.duration || 0,
    source: track.source,
    fileName: track.fileName,
    online: track.online ? { ...track.online } : undefined,
    downloadSource: track.downloadSource ? { ...track.downloadSource } : undefined,
    overrideKey: track.overrideKey,
    manualCoverUrl: track.manualCoverUrl
  }
}

export function isSameFavoriteLoose(a: Track | null | undefined, b: Track | null | undefined): boolean {
  if (!a || !b) return false
  return isSameTrack(a, b)
}

/**
 * 收藏元数据（syncMeta.favoriteMeta）同时承担两种角色：
 * - 收藏事件：addedAt 晚于 removedAt（或没有 removedAt）
 * - 取消收藏墓碑：removedAt 晚于 addedAt
 * 合并与清理收藏时必须比较这两个时间，较新的用户操作生效。
 */
export type FavoriteMetaMap = Record<string, FavoriteMetaEntry>

export function isFavoriteRemovalActive(entry: FavoriteMetaEntry | null | undefined): boolean {
  return Boolean(entry && entry.removedAt && entry.removedAt > (entry.addedAt || 0))
}

export function isFavoriteAddActive(entry: FavoriteMetaEntry | null | undefined): boolean {
  return Boolean(entry && (entry.addedAt || 0) > 0 && (!entry.removedAt || (entry.addedAt || 0) > entry.removedAt))
}

export interface FavoriteMetaIndex {
  byName: Map<string, Array<{ key: string; entry: FavoriteMetaEntry; track: Track }>>
}

function metaTokens(track: Pick<Track, 'name' | 'artist'>): string[] {
  const tokens = new Set<string>()
  const name = normalizeText(track.name)
  if (name) tokens.add(name)
  const artists = (track.artist || []).map(normalizeText).filter(Boolean)
  for (const a of artists) tokens.add(a)
  if (artists.length > 1) tokens.add(artists.join(' '))
  return [...tokens]
}

export function buildFavoriteMetaIndex(meta: FavoriteMetaMap | null | undefined): FavoriteMetaIndex {
  const byName = new Map<string, Array<{ key: string; entry: FavoriteMetaEntry; track: Track }>>()
  for (const [key, entry] of Object.entries(meta || {})) {
    if (!entry || !entry.track) continue
    for (const token of metaTokens(entry.track)) {
      const item = { key, entry, track: entry.track }
      const list = byName.get(token)
      if (list) {
        if (!list.some((x) => x.key === key)) list.push(item)
      } else byName.set(token, [item])
    }
  }
  return { byName }
}

function looseMetaMatches(
  index: FavoriteMetaIndex,
  track: Track,
  skipKey?: string
): Array<{ key: string; entry: FavoriteMetaEntry; track: Track }> {
  const tokens = metaTokens(track)
  if (!tokens.length) return []
  const seen = new Map<string, { key: string; entry: FavoriteMetaEntry; track: Track }>()
  for (const token of tokens) {
    const bucket = index.byName.get(token)
    if (!bucket || !bucket.length) continue
    for (const item of bucket) {
      if (item.key === skipKey || seen.has(item.key)) continue
      if (isSameFavoriteLoose(track, item.track)) seen.set(item.key, item)
    }
  }
  return [...seen.values()]
}

/**
 * 这首歌最近一次“收藏”的时间。先看自身键，再看同歌（宽松匹配）的其它键；
 * 本地曲库元数据被补全（专辑/时长/歌手名变化）、换来源、换音质文件都会换键，
 * 所以不能只看自身键。
 */
export function favoriteAddedTime(
  meta: FavoriteMetaMap | null | undefined,
  track: Track,
  key = favoriteKey(track),
  index?: FavoriteMetaIndex
): number {
  if (!meta || !track) return 0
  const exact = meta[key]
  if (exact && isFavoriteAddActive(exact)) return exact.addedAt || 0
  let best = 0
  for (const item of looseMetaMatches(index || buildFavoriteMetaIndex(meta), track, key)) {
    if (isFavoriteAddActive(item.entry)) best = Math.max(best, item.entry.addedAt || 0)
  }
  return best
}

/**
 * 新的收藏动作（含一键全选收藏）晚于旧的取消记录时，把旧的取消墓碑标记为“已被覆盖”，
 * 避免它们在同歌换了键之后继续误删新收藏。
 */
export function supersedeFavoriteTombstones(
  meta: FavoriteMetaMap,
  track: Track,
  now: number,
  skipKey?: string,
  index?: FavoriteMetaIndex
): number {
  let count = 0
  const ownKey = skipKey || favoriteKey(track)
  for (const item of looseMetaMatches(index || buildFavoriteMetaIndex(meta), track, ownKey)) {
    const entry = meta[item.key]
    if (!entry || !isFavoriteRemovalActive(entry)) continue
    if (now > (entry.removedAt || 0)) {
      meta[item.key] = { ...entry, addedAt: now }
      count++
    }
  }
  return count
}

/**
 * 让 favoriteMeta 与当前实际收藏列表对齐（applySyncData / hydrate / 本地元数据变化后调用）：
 * - 解析本地歌曲后收藏键可能改变，把原键上的添加时间迁移/推断到新键
 * - 当前仍存在的收藏，若其添加时间晚于某条旧取消墓碑，则中和这条旧墓碑
 */
export function reconcileFavoriteMeta(
  favorites: Track[],
  meta: FavoriteMetaMap | null | undefined
): FavoriteMetaMap {
  const out: FavoriteMetaMap = { ...(meta || {}) }
  if (!favorites || !favorites.length) return out
  const index = buildFavoriteMetaIndex(out)
  for (const fav of favorites) {
    if (!fav) continue
    const key = favoriteKey(fav)
    const own = out[key]
    let added = isFavoriteAddActive(own) ? own.addedAt || 0 : 0
    if (!added) added = favoriteAddedTime(out, fav, key, index)
    if (!added) continue
    if (!own) {
      out[key] = { addedAt: added }
    } else if (!isFavoriteRemovalActive(own) && (own.addedAt || 0) < added) {
      out[key] = { ...own, addedAt: added }
    }
    supersedeFavoriteTombstones(out, fav, added, key, index)
  }
  return out
}
