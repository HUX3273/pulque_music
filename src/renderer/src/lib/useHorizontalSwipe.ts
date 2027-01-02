import { useEffect, useRef, type RefObject } from 'react'
import { MOTION_EASE, swipeCommitDirection } from '@/lib/motion'

interface HorizontalSwipeOptions {
  enabled?: boolean
  canNext: boolean
  canPrev: boolean
  onNext: () => void
  onPrev: () => void
  ignoreSelector?: string
  /** 忽略距离屏幕左边缘小于该像素数的起手：把系统返回手势区域留给 pulque:back，避免与系统预测返回重复关闭两层 */
  minStartX?: number
  /** 手势监听热区（默认是元素自身）；可指向全屏层，让面板外沿/屏幕边缘滑动也能拖动面板 */
  surfaceRef?: RefObject<HTMLElement | null>
}

/**
 * 子页面的横向滑动手势：
 * - 向左滑（手指向左）→ onNext；向右滑 → onPrev
 * - 1:1 跟手位移，边缘带阻尼
 * - 松手时根据位移距离和速度决定切换或回弹
 */
export function useHorizontalSwipe<T extends HTMLElement>(ref: RefObject<T | null>, options: HorizontalSwipeOptions): void {
  const optsRef = useRef(options)
  optsRef.current = options
  const enabled = options.enabled !== false
  const surfaceRef = options.surfaceRef

  useEffect(() => {
    const el = ref.current
    const surface = surfaceRef?.current || el
    if (!el || !surface || !enabled) return
    let start: { x: number; y: number; t: number } | null = null
    let locked: 'h' | 'v' | null = null
    let dx = 0
    let resetTimer = 0
    let commitTimer = 0
    let width = 0
    let samples: { x: number; t: number }[] = []

    const measure = () => {
      width = el.clientWidth || window.innerWidth || 400
      return width
    }

    const apply = (x: number) => {
      const w = width || measure()
      el.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0)`
      el.style.opacity = String(1 - Math.min(0.18, (Math.abs(x) / Math.max(1, w)) * 0.18))
    }

    const reset = () => {
      if (resetTimer) window.clearTimeout(resetTimer)
      el.style.transition = `transform 0.3s ${MOTION_EASE}, opacity 0.24s ease`
      el.style.transform = 'translate3d(0, 0, 0)'
      el.style.opacity = '1'
      resetTimer = window.setTimeout(() => {
        el.style.transition = ''
        el.style.willChange = ''
      }, 320)
    }

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return
      const target = e.target as HTMLElement | null
      const ignore = optsRef.current.ignoreSelector
      if (ignore && target && target.closest(ignore)) return
      const t = e.touches[0]
      if (optsRef.current.minStartX && t.clientX < optsRef.current.minStartX) return
      // 竖向滚动是列表里最高频的手势：touchstart 阶段不读布局（clientWidth）、不写 willChange/transition，
      // 只有真正锁定为横向滑动时才做一次测量并启用合成层，避免每次上下滚动都触发整页重排/建层。
      start = { x: t.clientX, y: t.clientY, t: Date.now() }
      locked = null
      dx = 0
      samples = [{ x: t.clientX, t: Date.now() }]
    }

    const onMove = (e: TouchEvent) => {
      if (!start) return
      const t = e.touches[0]
      if (!t) return
      const mx = t.clientX - start.x
      const my = t.clientY - start.y
      if (!locked) {
        if (Math.abs(mx) < 10 && Math.abs(my) < 10) return
        locked = Math.abs(mx) >= Math.abs(my) * 1.18 ? 'h' : 'v'
        if (locked === 'v') {
          start = null
          dx = 0
          return
        }
        if (locked === 'h') {
          if (resetTimer) {
            window.clearTimeout(resetTimer)
            resetTimer = 0
          }
          measure()
          el.style.transition = 'none'
          el.style.willChange = 'transform, opacity'
        }
      }
      if (locked !== 'h') return
      if (e.cancelable) e.preventDefault()
      const opts = optsRef.current
      // 手指向左 (mx < 0) 进入下一页；向右 (mx > 0) 回到上一页
      const blocked = (mx < 0 && !opts.canNext) || (mx > 0 && !opts.canPrev)
      dx = blocked ? mx * 0.22 : mx
      samples.push({ x: t.clientX, t: Date.now() })
      if (samples.length > 6) samples.shift()
      // 直接在 touchmove 内应用位移，省掉 rAF 排队带来的一帧跟手延迟
      apply(dx)
    }

    const finish = (commit: boolean) => {
      const st = start
      start = null
      if (!st || locked !== 'h') {
        if (locked === 'h') reset()
        locked = null
        return
      }
      locked = null
      const opts = optsRef.current
      const w = width || measure()
      const now = Date.now()
      const first = samples.find((s) => now - s.t <= 120) || samples[0]
      const last = samples[samples.length - 1]
      const dt = Math.max(1, last.t - first.t)
      const movingNext = dx < 0
      const allowed = movingNext ? opts.canNext : opts.canPrev
      const direction = swipeCommitDirection(dx, dt, {
        farDistance: w * 0.22,
        fastVelocity: 0.42,
        fastMinDistance: 20
      })
      if (commit && allowed && direction !== 0) {
        el.style.transition = `transform 0.22s ${MOTION_EASE}, opacity 0.2s ease`
        el.style.transform = `translate3d(${movingNext ? -w : w}px, 0, 0)`
        el.style.opacity = '0.4'
        if (commitTimer) window.clearTimeout(commitTimer)
        commitTimer = window.setTimeout(() => {
          commitTimer = 0
          if (movingNext) opts.onNext()
          else opts.onPrev()
          el.style.transition = 'none'
          el.style.transform = 'translate3d(0, 0, 0)'
          el.style.opacity = '1'
          if (resetTimer) window.clearTimeout(resetTimer)
          resetTimer = window.setTimeout(() => {
            el.style.transition = ''
            el.style.willChange = ''
          }, 40)
        }, 200)
        return
      }
      dx = 0
      reset()
    }

    const onEnd = () => finish(true)
    const onCancel = () => finish(false)

    surface.addEventListener('touchstart', onStart, { passive: true })
    surface.addEventListener('touchmove', onMove, { passive: false })
    surface.addEventListener('touchend', onEnd, { passive: true })
    surface.addEventListener('touchcancel', onCancel, { passive: true })
    return () => {
      if (resetTimer) window.clearTimeout(resetTimer)
      if (commitTimer) window.clearTimeout(commitTimer)
      surface.removeEventListener('touchstart', onStart)
      surface.removeEventListener('touchmove', onMove)
      surface.removeEventListener('touchend', onEnd)
      surface.removeEventListener('touchcancel', onCancel)
    }
  }, [ref, enabled, surfaceRef])
}