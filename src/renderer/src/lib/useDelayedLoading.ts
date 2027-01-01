import { useEffect, useState } from 'react'

/**
 * 加载动效延迟显示：本地歌词/快速接口在很短时间内完成时完全不显示加载态，避免闪烁；
 * 超过 delayMs 才真正渲染加载动效，同时调用方仍应保持“加载中”逻辑状态（不误显示暂无歌词）。
 */
export function useDelayedFlag(active: boolean, delayMs = 140): boolean {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!active) {
      setShown(false)
      return
    }
    const timer = window.setTimeout(() => setShown(true), Math.max(0, delayMs))
    return () => window.clearTimeout(timer)
  }, [active, delayMs])
  return active ? shown : false
}
