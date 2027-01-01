import type { Track } from '@shared/types'

export const TRACKS_REMOVED_EVENT = 'pulque:tracks-removed'

/**
 * 通知播放器：这些歌曲资源已被删除，需要从播放队列移除；
 * 若当前正在播放其中一首，播放器会自动切到下一首而不是卡在失效资源上。
 */
export function notifyTracksRemoved(tracks: Track[]): void {
  const list = (Array.isArray(tracks) ? tracks : []).filter(Boolean)
  if (!list.length || typeof window === 'undefined') return
  try {
    window.dispatchEvent(new CustomEvent(TRACKS_REMOVED_EVENT, { detail: { tracks: list } }))
  } catch {
    // 忽略事件派发异常，不影响删除主流程
  }
}
