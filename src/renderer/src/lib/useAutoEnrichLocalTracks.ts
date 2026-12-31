import { useEffect } from 'react'
import type { Track } from '@shared/types'
import { useLibraryStore } from '@/store/library'
import { findLocalLibraryMatch, isLocalPlaceholder, isOnlineMatchCoolingDown, matchOnlineTrackDetailed, onlineRefFromTrack } from './localSync'

const inFlight = new Set<string>()
// 未匹配到线上结果的 key 在本次会话内记住，避免 localTracks 每次更新都重新对同一批歌发起匹配，
// 造成无尽的重渲染（本地歌曲列表滚动抖动/回跳）。
const unmatchedUntil = new Map<string, number>()
const UNMATCHED_RETRY_MS = 10 * 60_000
let retryTimer: ReturnType<typeof setTimeout> | null = null

export function useAutoEnrichLocalTracks(tracks: Track[], enabled = true): void {
  const enrichLocalTrack = useLibraryStore((s) => s.enrichLocalTrack)
  const replaceLocalTrack = useLibraryStore((s) => s.replaceLocalTrack)
  const resolveLocalPlaceholder = useLibraryStore((s) => s.resolveLocalPlaceholder)
  const localTracks = useLibraryStore((s) => s.localTracks)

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
            // 只为真正的“无文件占位曲目”（通常是跨端同步后本机还没有文件）自动补线上身份。
            // 本地已有完整元数据/封面/歌词的歌曲不再自动批量搜索：只会在用户真正播放且需要歌词时按需匹配一次，
            // 并把结果与匹配歌词持久缓存，避免每次进入本地页或重启都重复消耗流量。
            isLocalPlaceholder(t) &&
            (unmatchedUntil.get(`${t.source}:${t.id}:${t.filePath || ''}`) || 0) <= now
        )
        .slice(0, 6)
      for (const t of targets) {
        if (disposed) return
        // 先查本地曲库：当前设备已有同一首歌的文件时直接绑定本地曲目，绝不发起线上搜索。
        const localMatch = findLocalLibraryMatch(t, useLibraryStore.getState().localTracks || localTracks)
        if (localMatch) {
          resolveLocalPlaceholder(t, localMatch)
          unmatchedUntil.delete(`${t.source}:${t.id}:${t.filePath || ''}`)
          continue
        }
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
  }, [tracks, enabled, localTracks, enrichLocalTrack, replaceLocalTrack, resolveLocalPlaceholder])
}
