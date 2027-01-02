/**
 * 云同步触发：歌曲相关的本地改动（收藏/歌单/封面覆盖/音源覆盖/歌词覆盖等）落盘后，
 * 自动把云同步排进最近的合并周期，避免只能等 90 秒轮询才上传。
 * 动态导入 sync store，避免和 library store 形成循环依赖。
 */
let timer: number | null = null

export function requestCloudAutoSync(delay = 300): void {
  if (typeof window === 'undefined' || typeof window.setTimeout !== 'function') return
  if (timer) window.clearTimeout(timer)
  timer = window.setTimeout(() => {
    timer = null
    import('@/store/sync')
      .then(({ useSyncStore }) => {
        // status 尚未加载时 scheduleAutoSync 内部会补加载 status，再判断是否已配置自动同步
        useSyncStore.getState().scheduleAutoSync(700)
      })
      .catch(() => undefined)
  }, delay)
}
