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
  // 注意：不能在这里 pop。部分浮层（如播放页更多菜单子页 → 主菜单）关闭一层后
  // 自身仍处于激活状态，依赖 effect cleanup 在真正失活时出栈；提前 pop 会让下一次
  // 返回键直接落到页面级返回逻辑（例如误退出整个播放页）。
  while (stack.length) {
    const layer = stack[stack.length - 1]
    if (!layer) break
    try {
      layer.close()
      return true
    } catch {
      // 当前层关闭失败时移除这一层并继续尝试上一层，避免吞掉返回事件
      stack.pop()
    }
  }
  return false
}

export function hasBackLayers(): boolean {
  return stack.length > 0
}
