import type { Track } from '@shared/types'
import type { SearchPersonalization } from '@shared/searchRank'
import { canonicalArtistKey, canonicalTitleKey } from '@shared/searchRank'
import { readSearchClicks, recordSearchClick, registerSearchPersonalizationProvider } from '@shared/searchPersonalization'
import { useLibraryStore } from '@/store/library'

let installed = false

function add(map: Record<string, number>, key: string, value: number) {
  if (!key || !Number.isFinite(value) || value <= 0) return
  map[key] = (map[key] || 0) + value
}

function recencyWeight(ts: number): number {
  const days = Math.max(0, (Date.now() - ts) / 86_400_000)
  if (days <= 7) return 1
  if (days <= 30) return 0.65
  if (days <= 90) return 0.35
  return 0.15
}

function buildFromLocalState(): SearchPersonalization | undefined {
  if (typeof window === 'undefined') return undefined
  const state = useLibraryStore.getState()
  const artistAffinity: Record<string, number> = {}
  const titleArtistAffinity: Record<string, number> = {}
  const trackAffinity: Record<string, number> = {}

  const addTrack = (track: Track, weight: number) => {
    if (!track) return
    const titleKey = canonicalTitleKey(track.name)
    const artistKey = canonicalArtistKey(track.artist)
    if (titleKey && artistKey) add(titleArtistAffinity, `${titleKey}|${artistKey}`, weight)
    for (const artist of track.artist || []) {
      const norm = canonicalArtistKey(artist)
      if (norm) add(artistAffinity, norm, weight)
    }
    add(trackAffinity, `${track.source}:${track.id}`, weight)
  }

  // 收藏：最强显式偏好
  for (const track of state.favorites || []) addTrack(track, 7)

  // 最近播放：播放次数 × 时间衰减
  for (const entry of state.history || []) {
    if (!entry?.track) continue
    const weight = Math.min(6, 1 + Math.floor(entry.playCount || 1)) * recencyWeight(entry.playedAt || Date.now()) * 1.8
    addTrack(entry.track, weight)
  }

  // 自建歌单：较弱但稳定的口味信号，限量避免大歌单拖慢搜索
  let playlistBudget = 320
  for (const pl of (state.playlists || []).slice(0, 24)) {
    for (const track of pl.tracks || []) {
      if (playlistBudget <= 0) break
      playlistBudget--
      addTrack(track, 0.8)
    }
    if (playlistBudget <= 0) break
  }

  // 搜索点击：即时、强反馈信号
  for (const click of readSearchClicks()) {
    const weight = recencyWeight(click.ts) * 1.4 * Math.min(8, click.count || 1)
    add(trackAffinity, `${click.source}:${click.id}`, weight)
    if (click.titleKey && click.artistKey) {
      add(titleArtistAffinity, `${click.titleKey}|${click.artistKey}`, weight)
      add(artistAffinity, click.artistKey, weight * 0.7)
    }
  }

  if (!Object.keys(artistAffinity).length && !Object.keys(titleArtistAffinity).length && !Object.keys(trackAffinity).length) {
    return undefined
  }
  return { artistAffinity, titleArtistAffinity, trackAffinity }
}

export function installSearchPersonalization(): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  registerSearchPersonalizationProvider(buildFromLocalState)
}

export function recordSearchResultClick(track: Track): void {
  installSearchPersonalization()
  recordSearchClick(track)
}
