import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { MOTION_EASE, MOTION_SETTLE_MS, resolvePagerTarget } from '@/lib/motion'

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
  /** 自适应内容高度（用于页面内嵌的 tab 子页）：容器高度跟随当前页内容，其余页仍可跟手露出 */
  autoHeight?: boolean
  children: ReactNode
}

const SETTLE_RESET_MS = MOTION_SETTLE_MS + 60

export function SwipePager({ index, count, onIndexChange, onProgress, ignoreSelector, className, autoHeight, children }: SwipePagerProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const trackRef = useRef<HTMLDivElement | null>(null)
  const indexRef = useRef(index)
  indexRef.current = index
  const posRef = useRef(index)
  const widthRef = useRef(0)
  const liveRef = useRef({ count, onIndexChange, onProgress, ignoreSelector })
  liveRef.current = { count, onIndexChange, onProgress, ignoreSelector }
  const settleTimerRef = useRef<number | null>(null)
  const pagesCacheRef = useRef<HTMLElement[]>([])

  const measure = () => {
    const viewport = viewportRef.current
    widthRef.current = viewport?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 400) || 400
    const track = trackRef.current
    if (track) pagesCacheRef.current = Array.from(track.children) as HTMLElement[]
    return widthRef.current
  }

  const paint = (pos: number, dx: number, withTransition: boolean) => {
    const track = trackRef.current
    const viewport = viewportRef.current
    if (!track || !viewport) return
    const width = widthRef.current || measure()
    let pages = pagesCacheRef.current
    if (!pages.length || pages.length !== track.children.length) {
      pages = Array.from(track.children) as HTMLElement[]
      pagesCacheRef.current = pages
    }
    track.style.transition = withTransition ? `transform ${MOTION_SETTLE_MS}ms ${MOTION_EASE}` : 'none'
    track.style.transform = `translate3d(${(-pos * width + dx).toFixed(2)}px, 0, 0)`
    const activePos = pos - dx / width
    for (let i = 0; i < pages.length; i++) {
      const el = pages[i]
      const d = Math.abs(i - activePos)
      const p = Math.max(0, 1 - d)
      const scale = 0.94 + 0.06 * p
      const opacity = d >= 1 ? 0.65 : 0.65 + 0.35 * p
      el.style.transition = withTransition ? `transform ${MOTION_SETTLE_MS}ms ${MOTION_EASE}, opacity 0.28s ease` : 'none'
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
          for (let i = 0; i < pagesCacheRef.current.length; i++) {
            pagesCacheRef.current[i].style.transition = ''
          }
        }
      }, SETTLE_RESET_MS)
    }
  }

  const syncAutoHeight = () => {
    if (!autoHeight) return
    const viewport = viewportRef.current
    const track = trackRef.current
    if (!viewport || !track) return
    const active = track.children[indexRef.current] as HTMLElement | undefined
    if (!active) return
    const h = Math.ceil(active.getBoundingClientRect().height)
    if (h > 0) viewport.style.height = `${h}px`
  }

  useLayoutEffect(() => {
    measure()
    posRef.current = index
    paint(index, 0, false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 仅在切换页/页数变化时同步高度；其余内容变化由 ResizeObserver / MutationObserver 接管，
  // 避免父级每次状态更新都强制读取布局（getBoundingClientRect）造成掉帧。
  useLayoutEffect(() => {
    if (autoHeight) syncAutoHeight()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, count, autoHeight])

  useEffect(() => {
    if (!autoHeight) return
    const track = trackRef.current
    const viewport = viewportRef.current
    if (!track || !viewport) return
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncAutoHeight) : null
    for (let i = 0; i < track.children.length; i++) ro?.observe(track.children[i] as HTMLElement)
    const mo = typeof MutationObserver !== 'undefined'
      ? new MutationObserver(() => {
          for (let i = 0; i < track.children.length; i++) ro?.observe(track.children[i] as HTMLElement)
          syncAutoHeight()
        })
      : null
    mo?.observe(track, { childList: true, subtree: true, characterData: true })
    const onResize = () => syncAutoHeight()
    window.addEventListener('resize', onResize)
    return () => {
      ro?.disconnect()
      mo?.disconnect()
      window.removeEventListener('resize', onResize)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoHeight, count])

  // 外部切换（点击 tab 等）
  useEffect(() => {
    if (Math.abs(posRef.current - index) < 0.001) return
    posRef.current = index
    paint(index, 0, true)
    syncAutoHeight()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, count])

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    let resizeTimer = 0
    const onResize = () => {
      if (resizeTimer) window.clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(() => {
        measure()
        paint(indexRef.current, 0, false)
        if (autoHeight) syncAutoHeight()
      }, 80)
    }
    window.addEventListener('resize', onResize)
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null
    ro?.observe(viewport)

    let start: { x: number; y: number; t: number } | null = null
    let locked: 'h' | 'v' | null = null
    let dx = 0
    let raf = 0
    let pendingDx = 0
    let suppressClick = false
    let clickResetTimer = 0

    const onClickCapture = (e: MouseEvent) => {
      if (!suppressClick) return
      suppressClick = false
      e.preventDefault()
      e.stopPropagation()
    }

    const commit = (delta: number, dt: number, allow: boolean) => {
      const { count: total, onIndexChange: change } = liveRef.current
      const idx = indexRef.current
      const width = widthRef.current || measure()
      // 统一的横向滑动判定：距离阈值（宽 18% / 最小 64px）或快速甩动（>0.45px/ms 且 >36px）
      const target = allow ? resolvePagerTarget(idx, total, delta, dt, width) : idx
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
      suppressClick = false
      // 手势开始时只测量一次宽度，拖动过程逐帧只用缓存值，避免每帧触发布局计算
      measure()
      if (settleTimerRef.current) {
        window.clearTimeout(settleTimerRef.current)
        settleTimerRef.current = null
      }
    }

    const applyDrag = () => {
      raf = 0
      const idx = indexRef.current
      const width = widthRef.current || measure()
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
      const width = widthRef.current || measure()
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
        // 横向拖动结束后 WebView 仍可能派发一次 click，捕获阶段拦截避免误触子页内的按钮/歌曲行
        if (Math.abs(delta) > 6) {
          suppressClick = true
          if (clickResetTimer) window.clearTimeout(clickResetTimer)
          clickResetTimer = window.setTimeout(() => {
            suppressClick = false
          }, 320)
        }
        commit(delta, dt, true)
        return
      }
      // 兜底：无 touchmove 时用起止坐标判断横向滑动
      const ct = e.changedTouches?.[0]
      if (ct && !locked) {
        const mx = ct.clientX - st.x
        const my = ct.clientY - st.y
        if (dt < 1500 && Math.abs(mx) >= 48 && Math.abs(mx) > Math.abs(my) * 1.35) {
          suppressClick = true
          if (clickResetTimer) window.clearTimeout(clickResetTimer)
          clickResetTimer = window.setTimeout(() => {
            suppressClick = false
          }, 320)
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
    viewport.addEventListener('click', onClickCapture, true)
    return () => {
      if (raf) window.cancelAnimationFrame(raf)
      if (resizeTimer) window.clearTimeout(resizeTimer)
      if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current)
      if (clickResetTimer) window.clearTimeout(clickResetTimer)
      ro?.disconnect()
      window.removeEventListener('resize', onResize)
      viewport.removeEventListener('touchstart', onStart)
      viewport.removeEventListener('touchmove', onMove)
      viewport.removeEventListener('touchend', onEnd)
      viewport.removeEventListener('touchcancel', onCancel)
      viewport.removeEventListener('click', onClickCapture, true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className={`swipe-pager${autoHeight ? ' swipe-pager-auto' : ''}${className ? ` ${className}` : ''}`} ref={viewportRef}>
      <div className="swipe-pager-track" ref={trackRef}>
        {children}
      </div>
    </div>
  )
}