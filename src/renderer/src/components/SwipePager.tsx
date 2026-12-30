import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'

/**
 * 通用横向分页器：复用播放页封面/歌词切换的动效语言
 * - 1:1 跟手拖动，越界 0.28 阻尼，松手弹性吸附（cubic-bezier(0.22, 1, 0.36, 1) 0.36s）
 * - 当前页/相邻页按进度做 scale(0.94→1) 与 opacity(0.65→1) 视差过渡
 * - 纵向手势完全放行给子页面滚动
 * - 兼容只派发 touchstart + touchend（无 touchmove）的 WebView/输入注入
 */
interface SwipePagerProps {
  index: number
  count: number
  onIndexChange: (index: number) => void
  /** 拖动进度：0=第一页，1.5=第一与第二页中间，可用于 tab 高亮插值 */
  onProgress?: (pos: number) => void
  ignoreSelector?: string
  className?: string
  children: ReactNode
}

const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'

export function SwipePager({ index, count, onIndexChange, onProgress, ignoreSelector, className, children }: SwipePagerProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const trackRef = useRef<HTMLDivElement | null>(null)
  const indexRef = useRef(index)
  indexRef.current = index
  const posRef = useRef(index)
  const liveRef = useRef({ count, onIndexChange, onProgress, ignoreSelector })
  liveRef.current = { count, onIndexChange, onProgress, ignoreSelector }
  const settleTimerRef = useRef<number | null>(null)

  const paint = (pos: number, dx: number, withTransition: boolean) => {
    const track = trackRef.current
    const viewport = viewportRef.current
    if (!track || !viewport) return
    const width = viewport.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 400) || 400
    track.style.transition = withTransition ? `transform 0.36s ${EASE}` : 'none'
    track.style.transform = `translate3d(${-pos * width + dx}px, 0, 0)`
    const pages = track.children
    for (let i = 0; i < pages.length; i++) {
      const el = pages[i] as HTMLElement
      const d = Math.abs(i - (pos - dx / width))
      const p = Math.max(0, 1 - d)
      const scale = 0.94 + 0.06 * p
      const opacity = d >= 1 ? 0.65 : 0.65 + 0.35 * p
      el.style.transition = withTransition ? `transform 0.36s ${EASE}, opacity 0.28s ease` : 'none'
      el.style.transform = `scale(${scale.toFixed(4)})`
      el.style.opacity = opacity.toFixed(3)
    }
    if (withTransition) {
      if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current)
      settleTimerRef.current = window.setTimeout(() => {
        settleTimerRef.current = null
        const tr = trackRef.current
        if (tr) {
          tr.style.transition = ''
          for (let i = 0; i < tr.children.length; i++) {
            ;(tr.children[i] as HTMLElement).style.transition = ''
          }
        }
      }, 420)
    }
  }

  useLayoutEffect(() => {
    posRef.current = index
    paint(index, 0, false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 外部切换（点击 tab 等）
  useEffect(() => {
    if (Math.abs(posRef.current - index) < 0.001) return
    posRef.current = index
    paint(index, 0, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, count])

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    let resizeTimer = 0
    const onResize = () => {
      if (resizeTimer) window.clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(() => paint(indexRef.current, 0, false), 80)
    }
    window.addEventListener('resize', onResize)
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null
    ro?.observe(viewport)

    let start: { x: number; y: number; t: number } | null = null
    let locked: 'h' | 'v' | null = null
    let dx = 0
    let raf = 0
    let pendingDx = 0

    const commit = (delta: number, dt: number, allow: boolean) => {
      const { count: total, onIndexChange: change } = liveRef.current
      const idx = indexRef.current
      const width = viewport.clientWidth || window.innerWidth || 400
      const threshold = Math.max(64, width * 0.18)
      const fast = Math.abs(delta) / Math.max(1, dt) > 0.45 && Math.abs(delta) > 36
      let target = idx
      if (allow && Math.sign(delta) !== 0 && (Math.abs(delta) > threshold || fast)) {
        target = Math.max(0, Math.min(total - 1, idx + (delta < 0 ? 1 : -1)))
      }
      posRef.current = target
      paint(target, 0, true)
      if (target !== idx) {
        change(target)
      }
    }

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return
      const target = e.target as HTMLElement | null
      const ignore = liveRef.current.ignoreSelector
      if (target && ignore && target.closest(ignore)) return
      const t = e.touches[0]
      start = { x: t.clientX, y: t.clientY, t: Date.now() }
      locked = null
      dx = 0
      pendingDx = 0
      if (settleTimerRef.current) {
        window.clearTimeout(settleTimerRef.current)
        settleTimerRef.current = null
      }
    }

    const applyDrag = () => {
      raf = 0
      const idx = indexRef.current
      const width = viewport.clientWidth || window.innerWidth || 400
      paint(idx, pendingDx, false)
      const pos = Math.max(0, Math.min(liveRef.current.count - 1, idx - pendingDx / Math.max(1, width)))
      liveRef.current.onProgress?.(pos)
    }

    const onMove = (e: TouchEvent) => {
      if (!start) return
      const t = e.touches[0]
      if (!t) return
      const mx = t.clientX - start.x
      const my = t.clientY - start.y
      if (!locked) {
        if (Math.abs(mx) < 8 && Math.abs(my) < 8) return
        locked = Math.abs(mx) >= Math.abs(my) * 1.15 ? 'h' : 'v'
        if (locked === 'v') {
          start = null
          return
        }
      }
      if (locked !== 'h') return
      if (e.cancelable) e.preventDefault()
      const idx = indexRef.current
      const width = viewport.clientWidth || window.innerWidth || 400
      let nx = mx
      if ((idx === 0 && nx > 0) || (idx === liveRef.current.count - 1 && nx < 0)) nx *= 0.28
      const max = width * 0.94
      pendingDx = Math.max(-max, Math.min(max, nx))
      dx = mx
      if (!raf) raf = window.requestAnimationFrame(applyDrag)
    }

    const onEnd = (e: TouchEvent) => {
      if (!start) return
      const st = start
      start = null
      if (raf) {
        window.cancelAnimationFrame(raf)
        raf = 0
      }
      const dt = Math.max(1, Date.now() - st.t)
      if (locked === 'h') {
        const delta = pendingDx
        locked = null
        commit(delta, dt, true)
        return
      }
      // 兜底：无 touchmove 时用起止坐标判断横向滑动
      const ct = e.changedTouches?.[0]
      if (ct && !locked) {
        const mx = ct.clientX - st.x
        const my = ct.clientY - st.y
        if (dt < 1500 && Math.abs(mx) >= 48 && Math.abs(mx) > Math.abs(my) * 1.35) {
          commit(mx, dt, true)
        }
      }
      locked = null
      dx = 0
    }

    const onCancel = () => {
      if (!start) return
      start = null
      locked = null
      dx = 0
      if (raf) {
        window.cancelAnimationFrame(raf)
        raf = 0
      }
      paint(indexRef.current, 0, true)
      liveRef.current.onProgress?.(indexRef.current)
    }

    viewport.addEventListener('touchstart', onStart, { passive: true })
    viewport.addEventListener('touchmove', onMove, { passive: false })
    viewport.addEventListener('touchend', onEnd, { passive: true })
    viewport.addEventListener('touchcancel', onCancel, { passive: true })
    return () => {
      if (raf) window.cancelAnimationFrame(raf)
      if (resizeTimer) window.clearTimeout(resizeTimer)
      if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current)
      ro?.disconnect()
      window.removeEventListener('resize', onResize)
      viewport.removeEventListener('touchstart', onStart)
      viewport.removeEventListener('touchmove', onMove)
      viewport.removeEventListener('touchend', onEnd)
      viewport.removeEventListener('touchcancel', onCancel)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className={`swipe-pager${className ? ` ${className}` : ''}`} ref={viewportRef}>
      <div className="swipe-pager-track" ref={trackRef}>
        {children}
      </div>
    </div>
  )
}