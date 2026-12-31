import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { effectiveCoverOverride, songIdentityKey } from '@shared/cover'
import type { Track } from '@shared/types'
import { useLibraryStore } from '@/store/library'
import { ensureLocalCoverResource, hasLocalCoverResource, isLocalCoverProbeDone } from './localResources'
import {
  coverCacheKey,
  getCoverKeyVersion,
  resolveCoverPlan,
  runCoverCacheTask,
  subscribeCoverKey,
  type CoverPlan
} from './coverCache'
type CoverTrack = Pick<Track, 'source' | 'id' | 'name' | 'artist' | 'pic'> & { filePath?: string }

/**
 * 解析一首歌封面的完整候选链：
 * 手动封面 > 本地内嵌封面 > 本地 base 缓存 > 在线音源封面 > 备用地址。
 *
 * 性能约束：
 * - 每首歌只订阅自己的缓存版本，列表里某张封面缓存完成不会让所有 Cover 一起重渲染；
 * - 普通音源封面的缓存任务在浏览器空闲时排队执行（并发上限 3），避免列表滚动时
 *   同时发起几十个下载/落盘任务抢占主线程与磁盘 IO；
 * - 手动封面（用户主动操作）立即执行，不等待空闲。
 */
export function useCoverPlan(
  track: CoverTrack | null | undefined,
  src?: string | null,
  options?: { eagerCache?: boolean }
): CoverPlan {
  const manualUrl = useLibraryStore((s) => {
    if (!track) return ''
    return effectiveCoverOverride(track as any, s.coverOverrides, songIdentityKey(track as Track))?.url || ''
  })
  const cacheKey = coverCacheKey(track as any)
  const subscribe = useCallback(
    (cb: () => void) => subscribeCoverKey(cacheKey, cb),
    [cacheKey]
  )
  const getSnapshot = useCallback(() => getCoverKeyVersion(cacheKey), [cacheKey])
  const cacheVersion = useSyncExternalStore(subscribe, getSnapshot, () => 0)
  const artistSig = Array.isArray(track?.artist) ? track.artist.join('\u0001') : ''
  const eagerCache = options?.eagerCache === true
  const [probeVersion, setProbeVersion] = useState(0)
  const needsLocalCoverProbe =
    Boolean(track) &&
    track!.source === 'local' &&
    Boolean(track!.filePath) &&
    !hasLocalCoverResource(track as any) &&
    !isLocalCoverProbeDone(track as any)

  // 本地歌曲尚未确认本地封面：先做本地文件探测（带并发上限，不联网），完成后再决定是否允许线上兜底。
  useEffect(() => {
    if (!needsLocalCoverProbe) return
    let cancelled = false
    const run = () => {
      ensureLocalCoverResource(track as any)
        .then((cover) => {
          if (cancelled) return
          if (cover) {
            try {
              useLibraryStore.getState().enrichLocalTrack(track as Track, { pic: cover })
            } catch {
              // ignore library update failure
            }
          }
          setProbeVersion((v) => v + 1)
        })
        .catch(() => {
          if (!cancelled) setProbeVersion((v) => v + 1)
        })
    }
    const w = window as any
    let idleId = 0
    let timer = 0
    if (!eagerCache && typeof w.requestIdleCallback === 'function') {
      idleId = w.requestIdleCallback(run, { timeout: 1200 })
    } else {
      timer = window.setTimeout(run, eagerCache ? 0 : 80)
    }
    return () => {
      cancelled = true
      if (idleId && typeof w.cancelIdleCallback === 'function') w.cancelIdleCallback(idleId)
      if (timer) window.clearTimeout(timer)
    }
  }, [needsLocalCoverProbe, eagerCache, track?.source, track?.id, track?.filePath])

  const plan = useMemo(
    () => resolveCoverPlan(track, src, manualUrl),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [track?.source, track?.id, track?.name, artistSig, track?.pic, track?.filePath, src, manualUrl, cacheKey, cacheVersion, probeVersion]
  )
  const displayPlan = useMemo(() => {
    if (eagerCache) return plan
    // 列表页不为了显示一张尚未落盘的手动封面立刻在线拉取 1000px 大图：有本地缓存/音源封面时优先展示已有封面，
    // 等用户真正打开播放页或对该歌曲进行操作时（eagerCache）再落盘并全局替换。
    const uncachedManualRemote = (item: CoverPlan['items'][number]) =>
      item.origin === 'manual' && !item.cached && /^https?:\/\//i.test(item.url)
    const fallbackItems = plan.items.filter((item) => !uncachedManualRemote(item))
    if (!fallbackItems.length || fallbackItems.length === plan.items.length) return plan
    return { ...plan, items: fallbackItems }
  }, [plan, eagerCache])

  useEffect(() => {
    if (!eagerCache) return
    const tasks = plan.tasks
    if (!tasks.length) return
    // 只有播放器/歌词页/通知栏等当前实际访问的曲目（eagerCache）才主动落盘封面缓存；
    // 首页/列表中的封面只走展示链（优先已有本地缓存，否则由 WebView HTTP 缓存复用），
    // 避免冷启动批量下载高清封面消耗流量。
    let cancelled = false
    const run = () => {
      if (cancelled) return
      for (const task of tasks) runCoverCacheTask(task).catch(() => undefined)
    }
    const w = window as any
    if (typeof w.requestIdleCallback === 'function' && typeof w.cancelIdleCallback === 'function') {
      const idleId = w.requestIdleCallback(run, { timeout: 700 })
      return () => {
        cancelled = true
        w.cancelIdleCallback(idleId)
      }
    }
    const timer = window.setTimeout(run, 90)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [plan, eagerCache])

  return displayPlan
}

/** 单个最佳封面地址（优先本地/缓存），适合背景、桌面歌词、媒体通知等直接使用 URL 的场景。 */
export function useResolvedCoverUrl(track: CoverTrack | null | undefined, src?: string | null): string {
  const plan = useCoverPlan(track, src, { eagerCache: true })
  return plan.items[0]?.url || ''
}
