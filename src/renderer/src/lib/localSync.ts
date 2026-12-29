import type { HistoryEntry, Track, UserPlaylist } from '@shared/types'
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
  let name = (track.name || '').trim()
  let artist = [...(track.artist || [])]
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
  return { ...track, name, artist: artist.length ? artist : ['未知歌手'] }
}

export function localSyncId(track: Pick<Track, 'name' | 'artist' | 'album' | 'duration'>): string {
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
  return {
    ...track,
    id: localSyncId(track),
    filePath: undefined,
    pic: track.online?.pic || null,
    url_id: undefined,
    lyric_id: undefined,
    mtimeMs: undefined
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

function buildLocalResolver(localTracks: Track[]): (fav: Track) => Track | null {
  const byFile = new Map<string, Track>()
  const byMeta = new Map<string, Track>()
  const byNameArtist = new Map<string, Track>()
  const byId = new Map<string, Track>()
  for (const t of localTracks) {
    if (t.source !== 'local' || !t.filePath) continue
    if (t.fileName) byFile.set(t.fileName.toLowerCase(), t)
    byMeta.set(metaKey(t), t)
    const na = nameArtistKey(t)
    if (!byNameArtist.has(na)) byNameArtist.set(na, t)
    byId.set(t.id, t)
  }
  return (fav: Track) => {
    if (fav.source !== 'local') return fav
    return (
      (fav.fileName && byFile.get(fav.fileName.toLowerCase())) ||
      byMeta.get(metaKey(fav)) ||
      byNameArtist.get(nameArtistKey(fav)) ||
      byId.get(fav.id) ||
      null
    )
  }
}

function placeholder(track: Track): Track {
  return {
    ...track,
    id: localSyncId(track),
    source: 'local',
    filePath: undefined,
    pic: track.online?.pic || null,
    url_id: undefined,
    lyric_id: undefined,
    mtimeMs: undefined
  }
}

function mergeLocalMatch(track: Track, match: Track): Track {
  return {
    ...match,
    pic: track.pic || match.pic || track.online?.pic || null,
    online: track.online || match.online
  }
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

export function findLocalTrackForOnline(track: Track, localTracks: Track[]): Track | null {
  if (track.source === 'local') return track.filePath ? track : null
  const name = normalizeText(track.name)
  if (!name) return null
  const artists = (track.artist || []).map(normalizeText).filter(Boolean)
  let best: Track | null = null
  let bestScore = -1
  for (const lt of localTracks) {
    if (lt.source !== 'local' || !lt.filePath) continue
    if (normalizeText(lt.name) !== name) continue
    const la = (lt.artist || []).map(normalizeText).filter(Boolean)
    const artistMatch = artists.length === 0 || artists.some((a) => la.some((b) => b === a || b.includes(a) || a.includes(b)))
    if (!artistMatch) continue
    const albumMatch = !track.album || !lt.album || normalizeText(track.album) === normalizeText(lt.album)
    const durDiff = track.duration && lt.duration ? Math.abs(track.duration - lt.duration) : 0
    if (track.duration && lt.duration && durDiff > 4000) continue
    let score = 1
    if (albumMatch) score += 2
    if (durDiff <= 1500) score += 2
    if (lt.lossless) score += 1
    if (score > bestScore) {
      best = lt
      bestScore = score
    }
  }
  return best
}

const onlineMatchCache = new Map<string, Track | null>()
let onlineMatchCooldownUntil = 0

export function isOnlineMatchCoolingDown(): boolean {
  return Date.now() < onlineMatchCooldownUntil
}

function pickBestOnlineMatch(localTrack: Track, items: Track[]): Track | null {
  const targetName = normalizeText(localTrack.name)
  if (!targetName) return null
  const targetArtists = (localTrack.artist || []).map(normalizeText).filter(Boolean)
  let best: Track | null = null
  let bestScore = -1
  for (const item of items) {
    if (item.source === 'local') continue
    const name = normalizeText(item.name)
    if (!name) continue
    const titleMatch = name === targetName || name.includes(targetName) || targetName.includes(name)
    if (!titleMatch) continue
    const artists = (item.artist || []).map(normalizeText).filter(Boolean)
    const artistMatch =
      targetArtists.length === 0 ||
      artists.length === 0 ||
      targetArtists.some((a) => artists.some((b) => b === a || b.includes(a) || a.includes(b)))
    if (!artistMatch) continue
    const durDiff = localTrack.duration && item.duration ? Math.abs(localTrack.duration - item.duration) : 0
    if (localTrack.duration && item.duration && durDiff > 12000) continue
    let score = 1
    if (name === targetName) score += 5
    if (artists.some((b) => targetArtists.includes(b))) score += 3
    if (localTrack.album && item.album && normalizeText(localTrack.album) === normalizeText(item.album)) score += 2
    if (durDiff <= 1500) score += 3
    else if (durDiff <= 5000) score += 1
    if (item.source === 'netease') score += 1
    if (score > bestScore) {
      best = item
      bestScore = score
    }
  }
  return best
}

export async function matchOnlineTrack(localTrack: Track): Promise<Track | null> {
  if (localTrack.source !== 'local') return localTrack
  if (Date.now() < onlineMatchCooldownUntil) return null
  const key = localSyncId(localTrack)
  if (onlineMatchCache.has(key)) return onlineMatchCache.get(key) || null
  const keyword = [localTrack.name, ...(localTrack.artist || [])].filter(Boolean).join(' ').trim()
  if (!keyword) return null
  try {
    const res = await window.pulque.api.search(keyword, 'netease', 1, 8)
    let best = pickBestOnlineMatch(localTrack, res?.items || [])
    if (!best) {
      const joox = await window.pulque.api.search(keyword, 'joox', 1, 6).catch(() => null)
      best = pickBestOnlineMatch(localTrack, joox?.items || [])
    }
    if (!best) {
      const flac = await window.pulque.api.search(keyword, 'flac', 1, 8).catch(() => null)
      best = pickBestOnlineMatch(localTrack, flac?.items || [])
    }
    onlineMatchCache.set(key, best)
    return best
  } catch {
    onlineMatchCooldownUntil = Date.now() + 30_000
    return null
  }
}


export function onlineRefFromTrack(track: Track): NonNullable<Track['online']> {
  return {
    source: track.source,
    id: track.id,
    lyric_id: track.lyric_id,
    url_id: track.url_id,
    pic: track.pic || null,
    flacTime: track.flacTime,
    flacSign: track.flacSign,
    flacPlatform: track.flacPlatform,
    flacSize: track.flacSize
  }
}
