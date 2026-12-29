import { useEffect } from 'react'
import type { Track } from '@shared/types'
import { useLibraryStore } from '@/store/library'
import { isLocalPlaceholder, isOnlineMatchCoolingDown, matchOnlineTrackDetailed, onlineRefFromTrack } from './localSync'

const inFlight = new Set<string>()
let retryTimer: ReturnType<typeof setTimeout> | null = null

export function useAutoEnrichLocalTracks(tracks: Track[], enabled = true): void {
  const enrichLocalTrack = useLibraryStore((s) => s.enrichLocalTrack)
  const replaceLocalTrack = useLibraryStore((s) => s.replaceLocalTrack)

  useEffect(() => {
    if (!enabled) return
    let disposed = false
    const run = async () => {
      if (disposed) return
      const targets = tracks
        .filter((t) => t.source === 'local' && (isLocalPlaceholder(t) || !t.pic || !t.online || !t.metaVerified))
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
