import { useEffect } from 'react'
import type { Track } from '@shared/types'
import { useLibraryStore } from '@/store/library'
import { isLocalPlaceholder, isOnlineMatchCoolingDown, matchOnlineTrack, onlineRefFromTrack } from './localSync'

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
      const targets = tracks.filter((t) => t.source === 'local' && (isLocalPlaceholder(t) || !t.pic || !t.online))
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
          const matched = await matchOnlineTrack(t)
          if (disposed) return
          if (matched) {
            if (isLocalPlaceholder(t)) replaceLocalTrack(t, matched)
            else enrichLocalTrack(t, { pic: t.pic || matched.pic || null, online: onlineRefFromTrack(matched) })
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
