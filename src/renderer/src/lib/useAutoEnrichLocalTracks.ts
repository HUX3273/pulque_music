import { useEffect } from 'react'
import type { Track } from '@shared/types'
import { useLibraryStore } from '@/store/library'
import { isLocalPlaceholder, isOnlineMatchCoolingDown, matchOnlineTrackDetailed, onlineRefFromTrack } from './localSync'

const inFlight = new Set<string>()
// 未匹配到线上结果的 key 在本次会话内记住，避免 localTracks 每次更新都重新对同一批歌发起匹配，
// 造成无尽的重渲染（本地歌曲列表滚动抖动/回跳）。
const unmatchedUntil = new Map<string, number>()
const UNMATCHED_RETRY_MS = 10 * 60_000
let retryTimer: ReturnType<typeof setTimeout> | null = null

export function useAutoEnrichLocalTracks(tracks: Track[], enabled = true): void {
  const enrichLocalTrack = useLibraryStore((s) => s.enrichLocalTrack)
  const replaceLocalTrack = useLibraryStore((s) => s.replaceLocalTrack)

  useEffect(() => {
    if (!enabled) return
    let disposed = false
    const run = async () => {
      if (disposed) return
      const now = Date.now()
      const targets = tracks
        .filter(
          (t) =>
            t.source === 'local' &&
            (isLocalPlaceholder(t) || !t.pic || !t.online || !t.metaVerified) &&
            (unmatchedUntil.get(`${t.source}:${t.id}:${t.filePath || ''}`) || 0) <= now
        )
        .slice(0, 12)
      for (const t of targets) {
        if (disposed) return
        const key = `${t.source}:${t.id}:${t.filePath || ''}`
        if (inFlight.has(key)) continue
        if (isOnlineMatchCoolingDown()) {
          if (!retryTimer) {
            retryTimer = setTimeout(() => {
              retryTimer = null
              run().catch(() => undefined)
            }, 30_000)
          }
          return
        }
        inFlight.add(key)
        try {
          const result = await matchOnlineTrackDetailed(t)
          if (disposed) return
          if (result) {
            const matched = result.match
            if (isLocalPlaceholder(t)) {
              replaceLocalTrack(t, matched)
            } else {
              const patch: Partial<Track> = {
                pic: t.pic || matched.pic || null,
                online: onlineRefFromTrack(matched),
                metaVerified: true
              }
              if (result.corrected) {
                patch.name = result.corrected.name
                patch.artist = result.corrected.artist
                if (result.corrected.album) patch.album = result.corrected.album
              }
              enrichLocalTrack(t, patch)
            }
            unmatchedUntil.delete(key)
          } else {
            unmatchedUntil.set(key, Date.now() + UNMATCHED_RETRY_MS)
          }
        } finally {
          inFlight.delete(key)
        }
        await new Promise((resolve) => setTimeout(resolve, 450))
      }
    }
    run().catch(() => undefined)
    return () => {
      disposed = true
    }
  }, [tracks, enabled, enrichLocalTrack, replaceLocalTrack])
}
