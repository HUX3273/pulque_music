import { useEffect, useRef } from 'react'

// 全应用共享的 ResizeObserver / IntersectionObserver：
// 列表与首页可能同时挂载几十个跑马灯文本，逐实例创建观察器会让滚动时 computeIntersections O(n) 卡顿。
const marqueeResizeCallbacks = new WeakMap<Element, () => void>()
let sharedMarqueeResizeObserver: ResizeObserver | null = null
function observeMarqueeResize(el: Element, cb: () => void): () => void {
  if (typeof ResizeObserver === 'undefined') return () => undefined
  if (!sharedMarqueeResizeObserver) {
    sharedMarqueeResizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) marqueeResizeCallbacks.get(entry.target)?.()
    })
  }
  marqueeResizeCallbacks.set(el, cb)
  sharedMarqueeResizeObserver.observe(el)
  return () => {
    marqueeResizeCallbacks.delete(el)
    sharedMarqueeResizeObserver?.unobserve(el)
  }
}

const marqueeIntersectionCallbacks = new WeakMap<Element, (visible: boolean) => void>()
let sharedMarqueeIntersectionObserver: IntersectionObserver | null = null
function observeMarqueeVisibility(el: Element, cb: (visible: boolean) => void): () => void {
  if (typeof IntersectionObserver === 'undefined') return () => undefined
  if (!sharedMarqueeIntersectionObserver) {
    sharedMarqueeIntersectionObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) marqueeIntersectionCallbacks.get(entry.target)?.(Boolean(entry.isIntersecting))
      },
      { threshold: 0.01 }
    )
  }
  marqueeIntersectionCallbacks.set(el, cb)
  sharedMarqueeIntersectionObserver.observe(el)
  return () => {
    marqueeIntersectionCallbacks.delete(el)
    sharedMarqueeIntersectionObserver?.unobserve(el)
  }
}

/**
 * 长文本横向跑马灯。
 *
 * 关键点：动画由 Web Animations API 在合成线程/GPU 上执行（仅 transform + 固定 keyframes），
 * 主线程不再每帧写 style / 请求 rAF；同时按需启停：
 * - 只有真正溢出且可见的元素才有动画与合成层，长列表里不会为每一行常驻 will-change；
 * - 离屏（IntersectionObserver）/页面隐藏/减少动态效果偏好时自动取消动画释放合成层；
 * - 尺寸或字体加载变化时做一次 rAF 合并测量，避免 ResizeObserver 回调里反复强制布局。
 */
export function MarqueeText({
  text,
  className,
  speed = 36,
  hold = 2000,
  holdStart = 800,
  paused = false
}: {
  text: string
  className?: string
  speed?: number
  hold?: number
  holdStart?: number
  /** 暂停时完全取消合成层动画（如迷你播放条在未播放状态不再空耗合成帧） */
  paused?: boolean
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const innerRef = useRef<HTMLSpanElement | null>(null)

  useEffect(() => {
    const wrap = wrapRef.current
    const inner = innerRef.current
    if (!wrap || !inner) return

    let disposed = false
    let raf = 0
    let animation: Animation | null = null
    let visible = true
    let inView = true
    let unobserveIntersection: (() => void) | null = null

    const stopObservingVisibility = () => {
      unobserveIntersection?.()
      unobserveIntersection = null
    }
    const ensureVisibilityObserved = () => {
      if (unobserveIntersection) return
      unobserveIntersection = observeMarqueeVisibility(wrap, (next) => {
        if (next === inView) return
        inView = next
        if (inView) schedule()
        else stop()
      })
    }

    const stop = () => {
      if (animation) {
        animation.cancel()
        animation = null
      }
      wrap.classList.remove('is-scrolling')
      inner.style.transform = ''
    }

    const start = () => {
      if (disposed) return
      stop()
      if (document.visibilityState === 'hidden' || !visible || !inView) return
      if (paused) return
      if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
      // 仅在文本真正溢出时测量；transform 动画不影响布局尺寸
      const wrapWidth = wrap.clientWidth
      if (wrapWidth <= 0) return
      const overflow = inner.scrollWidth - wrapWidth
      // 仅超出几个像素时来回跑既看不出滚动效果，又会让合成层整帧常驻
      if (overflow <= 12) {
        stopObservingVisibility()
        return
      }
      ensureVisibilityObserved()

      const pxPerSec = Math.max(8, speed)
      const scrollMs = Math.max(1600, (overflow / pxPerSec) * 1000)
      const holdStartMs = Math.max(0, holdStart)
      const holdMs = Math.max(0, hold)
      const total = scrollMs * 2 + holdMs + holdStartMs
      if (total <= 0 || typeof inner.animate !== 'function') return

      const o1 = holdStartMs / total
      const o2 = (holdStartMs + scrollMs) / total
      const o3 = (holdStartMs + scrollMs + holdMs) / total
      const o4 = (holdStartMs + scrollMs * 2 + holdMs) / total

      const rawFrames: Array<{ offset: number; transform: string }> = [
        { offset: 0, transform: 'translate3d(0px, 0px, 0px)' },
        { offset: o1, transform: 'translate3d(0px, 0px, 0px)' },
        { offset: o2, transform: `translate3d(${-overflow}px, 0px, 0px)` },
        { offset: o3, transform: `translate3d(${-overflow}px, 0px, 0px)` },
        { offset: o4, transform: 'translate3d(0px, 0px, 0px)' },
        { offset: 1, transform: 'translate3d(0px, 0px, 0px)' }
      ]
      // hold/holdStart 为 0 时可能产生重复 offset，Web Animations 要求严格递增
      const frames: Keyframe[] = []
      for (const frame of rawFrames) {
        const offset = Math.min(1, Math.max(0, frame.offset))
        const prev = frames[frames.length - 1]
        if (prev && offset <= Number(prev.offset || 0)) continue
        frames.push({ transform: frame.transform, offset })
      }
      if (frames.length < 2) return

      try {
        wrap.classList.add('is-scrolling')
        animation = inner.animate(frames, {
          duration: total,
          iterations: Infinity,
          easing: 'linear',
          fill: 'both'
        })
      } catch {
        stop()
      }
    }

    // 合并多次尺寸/字体变化通知，只做一次测量
    const schedule = () => {
      if (disposed || raf) return
      raf = window.requestAnimationFrame(() => {
        raf = 0
        start()
      })
    }

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') stop()
      else schedule()
    }

    schedule()
    window.addEventListener('resize', schedule)
    document.addEventListener('visibilitychange', onVisibility)

    const unobserveResizeWrap = observeMarqueeResize(wrap, schedule)
    const unobserveResizeInner = observeMarqueeResize(inner, schedule)

    // 字体晚到会改变文本宽度，字体就绪后补测一次
    const fonts = (document as any).fonts
    if (fonts?.ready && typeof fonts.ready.then === 'function') {
      fonts.ready.then(() => {
        if (!disposed) schedule()
      })
    }

    return () => {
      disposed = true
      if (raf) window.cancelAnimationFrame(raf)
      stop()
      window.removeEventListener('resize', schedule)
      document.removeEventListener('visibilitychange', onVisibility)
      unobserveResizeWrap()
      unobserveResizeInner()
      stopObservingVisibility()
    }
  }, [text, speed, hold, holdStart, paused])

  return (
    <div ref={wrapRef} className={`qq-marquee${className ? ` ${className}` : ''}`}>
      <span ref={innerRef} className="qq-marquee-inner">
        {text}
      </span>
    </div>
  )
}
