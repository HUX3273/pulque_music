import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { songIdentityKey } from '@shared/cover'
import type { Track } from '@shared/types'
import { useLibraryStore } from '@/store/library'
import {
  coverCacheKey,
  getCoverKeyVersion,
  resolveCoverPlan,
  runCoverCacheTask,
  subscribeCoverKey,
  type CoverPlan
} from './coverCache'

type CoverTrack = Pick<Track, 'source' | 'id' | 'name' | 'artist' | 'pic'>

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
    return s.coverOverrides?.[songIdentityKey(track as Track)]?.url || ''
  })
  const cacheKey = coverCacheKey(track as any)
  const subscribe = useCallback(
    (cb: () => void) => subscribeCoverKey(cacheKey, cb),
    [cacheKey]
  )
  const getSnapshot = useCallback(() => getCoverKeyVersion(cacheKey), [cacheKey])
  const cacheVersion = useSyncExternalStore(subscribe, getSnapshot, () => 0)
  const artistSig = Array.isArray(track?.artist) ? track.artist.join('\u0001') : ''
  const plan = useMemo(
    () => resolveCoverPlan(track, src, manualUrl),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [track?.source, track?.id, track?.name, artistSig, track?.pic, src, manualUrl, cacheKey, cacheVersion]
  )

  useEffect(() => {
    const allTasks = plan.tasks
    if (!allTasks.length) return
    // 列表中的普通封面只走展示链（优先已有本地缓存，否则在线加载并由 WebView HTTP 缓存复用），
    // 不再在启动/渲染时为每一张列表封面额外发起一次原生下载，避免进首页就产生大量重复流量。
    // 仅手动封面（用户主动设置）与播放器/通知栏等当前曲目封面需要主动落盘。
    const eagerCache = options?.eagerCache === true
    const tasks = allTasks.filter((task) => task.variant === 'manual' || eagerCache)
    if (!tasks.length) return
    let cancelled = false
    const run = () => {
      if (cancelled) return
      for (const task of tasks) runCoverCacheTask(task).catch(() => undefined)
    }
    // 用户手动换封面：立即缓存，保证离线可用；普通封面放到空闲帧，优先保证滑动/切页流畅。
    if (tasks.some((task) => task.variant === 'manual')) {
      run()
      return () => {
        cancelled = true
      }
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
  }, [plan, options?.eagerCache])

  return plan
}

/** 单个最佳封面地址（优先本地/缓存），适合背景、桌面歌词、媒体通知等直接使用 URL 的场景。 */
export function useResolvedCoverUrl(track: CoverTrack | null | undefined, src?: string | null): string {
  const plan = useCoverPlan(track, src, { eagerCache: true })
  return plan.items[0]?.url || ''
}
