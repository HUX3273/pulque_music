/**
 * 云同步触发：歌曲相关的本地改动（收藏/歌单/封面覆盖/音源覆盖/歌词覆盖等）落盘后，
 * 自动把云同步排进最近的合并周期，避免只能等 90 秒轮询才上传。
 * 动态导入 sync store，避免和 library store 形成循环依赖。
 */
let timer: number | null = null

export function requestCloudAutoSync(delay = 1200): void {
  if (typeof window === 'undefined' || typeof window.setTimeout !== 'function') return
  if (timer) window.clearTimeout(timer)
  timer = window.setTimeout(() => {
    timer = null
    import('@/store/sync')
      .then(({ useSyncStore }) => {
        const s = useSyncStore.getState()
        if (s.status?.configured && s.status.config.autoSync) s.scheduleAutoSync()
      })
      .catch(() => undefined)
  }, delay)
}
