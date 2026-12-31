import { useEffect, useRef } from 'react'

interface BackLayer {
  id: number
  close: () => void
}

const stack: BackLayer[] = []
let seq = 0

/** 注册一个可被系统返回键/边缘返回手势优先关闭的浮层（设置子页、底部弹层等）。 */
export function useBackLayer(active: boolean, onClose: () => void): void {
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    if (!active) return
    const id = ++seq
    const layer: BackLayer = { id, close: () => closeRef.current() }
    stack.push(layer)
    return () => {
      const idx = stack.findIndex((item) => item.id === id)
      if (idx >= 0) stack.splice(idx, 1)
    }
  }, [active])
}

/** 关闭最上层浮层；没有浮层时返回 false，让调用方继续执行页面返回逻辑。 */
export function closeTopBackLayer(): boolean {
  while (stack.length) {
    const layer = stack.pop()
    if (!layer) break
    try {
      layer.close()
      return true
    } catch {
      // 当前层关闭失败时继续尝试上一层，避免吞掉返回事件
    }
  }
  return false
}

export function hasBackLayers(): boolean {
  return stack.length > 0
}
