import type { LyricCandidate, LyricResult, Track } from '@shared/types'
import { normalizeText, sourceLabel } from './utils'
import { parseLyrics } from './lrc'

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

export function hasSyncedLyrics(lyric: string): boolean {
  return /\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/.test(lyric || '')
}

/** 判断歌词源是否自带译文：独立 tlyric 非空，或主歌词为内嵌双语 LRC。 */
export function candidateHasTranslation(lyric: string, tlyric: string | undefined, track: Track): boolean {
  if ((tlyric || '').trim()) return true
  try {
    return parseLyrics(lyric || '', '', track).hasTranslation
  } catch {
    return false
  }
}

function lyricFingerprint(lyric: string): string {
  return (lyric || '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\s+/g, '')
    .slice(0, 160)
}

function artistNames(track: Pick<Track, 'artist'>): string[] {
  return (track.artist || []).map(normalizeText).filter((a) => a && a !== '未知歌手')
}

export function scoreLyricCandidate(candidate: LyricCandidate, track: Track): number {
  let score = 0
  const targetName = normalizeText(track.name)
  const candName = normalizeText(candidate.title)
  if (targetName && candName) {
    if (targetName === candName) score += 6
    else if (candName.includes(targetName) || targetName.includes(candName)) score += 3
  }
  const targetArtists = artistNames(track)
  const candArtists = (candidate.artist || '').split(/[\/,&、]/).map(normalizeText).filter(Boolean)
  if (targetArtists.length && candArtists.length) {
    if (targetArtists.some((a) => candArtists.some((b) => a === b || a.includes(b) || b.includes(a)))) score += 4
  }
  if (track.duration && candidate.duration) {
    const diff = Math.abs(track.duration - candidate.duration)
    if (diff <= 3000) score += 2
    else if (diff <= 8000) score += 1
    else if (diff > 30000) score -= 1
  }
  if (candidate.synced) score += 2
  if (candidate.channel === 'current') score += 1
  if (candidate.channel === 'local') score += 1
  return score
}

function sortCandidates(list: LyricCandidate[], track: Track): LyricCandidate[] {
  return [...list].sort((a, b) => scoreLyricCandidate(b, track) - scoreLyricCandidate(a, track))
}

export async function collectLyricCandidates(
  track: Track,
  onUpdate?: (candidates: LyricCandidate[]) => void
): Promise<LyricCandidate[]> {
  const api = (window.pulque.api as any) || {}
  const candidates: LyricCandidate[] = []
  const seen = new Set<string>()
  const seenIds = new Set<string>()
  const query = `${track.name} ${track.artist?.[0] || ''}`.trim()

  const emit = () => {
    onUpdate?.(sortCandidates(candidates, track))
  }

  const push = (candidate: LyricCandidate) => {
    const lyric = (candidate.lyric || '').trim()
    if (!lyric) return
    const fp = lyricFingerprint(lyric)
    if (!fp || seen.has(fp) || seenIds.has(candidate.id)) return
    seen.add(fp)
    seenIds.add(candidate.id)
    const cleanLyric = lyric
    const cleanTlyric = candidate.tlyric?.trim() || ''
    candidates.push({
      ...candidate,
      lyric: cleanLyric,
      tlyric: cleanTlyric,
      synced: candidate.synced ?? hasSyncedLyrics(cleanLyric),
      hasTranslation: candidateHasTranslation(cleanLyric, cleanTlyric, track)
    })
    emit()
  }

  const fetchOnlineLyric = async (onlineTrack: Track, force: boolean): Promise<LyricResult> => {
    if (force && typeof api.lyricReload === 'function') {
      const fresh = await withTimeout(api.lyricReload(onlineTrack), 8500, { lyric: '', tlyric: '' })
      if (fresh?.lyric) return fresh
    }
    // MusicFree 插件歌词避免“快取超时 + 完整重试”双倍耗时
    const fastSupported = onlineTrack.source === 'netease'
    if (fastSupported && typeof api.lyricFast === 'function') {
      const fast = await withTimeout(api.lyricFast(onlineTrack), 4500, { lyric: '', tlyric: '' })
      if (fast?.lyric) return fast
    }
    if (typeof api.lyric === 'function') {
      return await withTimeout(api.lyric(onlineTrack), 8000, { lyric: '', tlyric: '' })
    }
    return { lyric: '', tlyric: '' }
  }

  const currentSource = (async () => {
    if (track.source === 'local') {
      if (track.filePath && window.pulque.local?.getLyric) {
        const raw = await withTimeout(window.pulque.local.getLyric(track.filePath), 3000, '')
        if (raw) {
          push({
            id: `local:${track.id}`,
            channel: 'local',
            sourceLabel: '本地 LRC 歌词',
            title: track.name,
            artist: (track.artist || []).join(' / ') || '未知歌手',
            album: track.album,
            duration: track.duration,
            lyric: raw
          })
        }
      }
      if (track.online) {
        const onlineTrack: Track = {
          ...track,
          source: track.online.source,
          id: track.online.id,
          lyric_id: track.online.lyric_id,
          url_id: track.online.url_id,
          pic: track.online.pic || track.pic
        }
        const res = await fetchOnlineLyric(onlineTrack, false)
        if (res?.lyric) {
          push({
            id: `online-match:${track.online.source}:${track.online.id}`,
            channel: 'current',
            sourceLabel: `匹配音源 · ${sourceLabel(track.online.source)}`,
            title: track.name,
            artist: (track.artist || []).join(' / ') || '未知歌手',
            album: track.album,
            duration: track.duration,
            lyric: res.lyric,
            tlyric: res.tlyric
          })
        }
      }
      return
    }
    const res = await fetchOnlineLyric(track, true)
    if (res?.lyric) {
      const platform = track.mfPlatform ? ` · ${track.mfPlatform}` : ''
      push({
        id: `current:${track.source}:${track.id}`,
        channel: 'current',
        sourceLabel: `当前音源 · ${sourceLabel(track.source)}${platform}`,
        title: track.name,
        artist: (track.artist || []).join(' / ') || '未知歌手',
        album: track.album,
        duration: track.duration,
        lyric: res.lyric,
        tlyric: res.tlyric
      })
    }
  })()

  const lrclibSource = (async () => {
    if (typeof api.fetchJson !== 'function') return
    const params = new URLSearchParams()
    params.set('track_name', track.name)
    if (track.artist?.[0]) params.set('artist_name', track.artist[0])
    if (track.album) params.set('album_name', track.album)
    const urls = [`https://lrclib.net/api/search?${params.toString()}`]
    const qp = new URLSearchParams()
    qp.set('q', query)
    urls.push(`https://lrclib.net/api/search?${qp.toString()}`)
    const headers = {
      'User-Agent': 'PulqueMusic/1.7.4 (https://github.com/HUX3273/pulque_music)',
      Accept: 'application/json'
    }
    for (const url of urls) {
      const data = await withTimeout(api.fetchJson(url, { headers }, 9000), 9500, null as any).catch(() => null)
      if (!Array.isArray(data) || !data.length) continue
      for (const item of data.slice(0, 8)) {
        if (!item || item.instrumental) continue
        const lyric = item.syncedLyrics || item.plainLyrics || ''
        if (!lyric) continue
        push({
          id: `lrclib:${item.id}`,
          channel: 'lrclib',
          sourceLabel: 'LRCLIB',
          title: String(item.trackName || track.name),
          artist: String(item.artistName || (track.artist || []).join(' / ')),
          album: item.albumName ? String(item.albumName) : undefined,
          duration: item.duration ? Math.round(Number(item.duration) * 1000) : undefined,
          lyric,
          synced: Boolean(item.syncedLyrics)
        })
      }
      if (candidates.some((c) => c.channel === 'lrclib')) break
    }
  })()

  const neteaseSource = (async () => {
    if (typeof api.search !== 'function') return
    const res = await withTimeout(api.search(query, 'netease', 1, 6), 9500, { items: [] } as any).catch(() => ({ items: [] }))
    const items: Track[] = (res?.items || []).filter((t: Track) => t && t.source === 'netease')
    const targetName = normalizeText(track.name)
    const sorted = items
      .filter((t) => !(track.source === 'netease' && t.id === track.id))
      .sort((a, b) => {
        const an = normalizeText(a.name)
        const bn = normalizeText(b.name)
        return Number(bn === targetName) - Number(an === targetName)
      })
      .slice(0, 4)
    await Promise.allSettled(
      sorted.slice(0, 3).map(async (item) => {
        const lyric = await fetchOnlineLyric(item, false)
        if (!lyric?.lyric) return
        push({
          id: `netease:${item.id}`,
          channel: 'netease',
          sourceLabel: `网易云音乐 · ${item.album || '搜索匹配'}`,
          title: item.name,
          artist: (item.artist || []).join(' / ') || '未知歌手',
          album: item.album,
          duration: item.duration,
          lyric: lyric.lyric,
          tlyric: lyric.tlyric
        })
      })
    )
  })()

  const musicFreeSource = (async () => {
    if (typeof api.search !== 'function') return
    const res = await withTimeout(api.search(query, 'musicfree', 1, 6), 12000, { items: [] } as any).catch(() => ({ items: [] }))
    const items: Track[] = (res?.items || []).filter((t: Track) => t && t.source === 'musicfree')
    const targetName = normalizeText(track.name)
    const sorted = items
      .filter((t) => !(track.source === 'musicfree' && t.id === track.id))
      .sort((a, b) => {
        const an = normalizeText(a.name)
        const bn = normalizeText(b.name)
        return Number(bn === targetName) - Number(an === targetName)
      })
      .slice(0, 3)
    await Promise.allSettled(
      sorted.map(async (item) => {
        const lyric = await fetchOnlineLyric(item, false)
        if (!lyric?.lyric) return
        const platform = item.mfPlatform ? ` · ${item.mfPlatform}` : ''
        push({
          id: `musicfree:${item.mfPlatform || 'mf'}:${item.id}`,
          channel: 'musicfree',
          sourceLabel: `MusicFree${platform}`,
          title: item.name,
          artist: (item.artist || []).join(' / ') || '未知歌手',
          album: item.album,
          duration: item.duration,
          lyric: lyric.lyric,
          tlyric: lyric.tlyric
        })
      })
    )
  })()

  await Promise.allSettled([currentSource, lrclibSource, neteaseSource, musicFreeSource])
  const finalList = sortCandidates(candidates, track)
  onUpdate?.(finalList)
  return finalList
}
