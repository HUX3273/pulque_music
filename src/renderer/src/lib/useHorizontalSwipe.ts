import { useEffect, useRef, type RefObject } from 'react'

interface HorizontalSwipeOptions {
  enabled?: boolean
  canNext: boolean
  canPrev: boolean
  onNext: () => void
  onPrev: () => void
  ignoreSelector?: string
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

  useEffect(() => {
    const el = ref.current
    if (!el || !enabled) return
    let start: { x: number; y: number; t: number } | null = null
    let locked: 'h' | 'v' | null = null
    let dx = 0
    let raf = 0
    let resetTimer = 0
    let samples: { x: number; t: number }[] = []

    const apply = (x: number) => {
      const width = el.clientWidth || window.innerWidth || 400
      el.style.transform = `translate3d(${x}px, 0, 0)`
      el.style.opacity = String(1 - Math.min(0.18, (Math.abs(x) / Math.max(1, width)) * 0.18))
    }
    const schedule = () => {
      if (raf) return
      raf = window.requestAnimationFrame(() => {
        raf = 0
        apply(dx)
      })
    }
    const reset = () => {
      if (resetTimer) window.clearTimeout(resetTimer)
      el.style.transition = 'transform 0.3s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.24s ease'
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
      if (resetTimer) {
        window.clearTimeout(resetTimer)
        resetTimer = 0
      }
      start = { x: t.clientX, y: t.clientY, t: Date.now() }
      locked = null
      dx = 0
      samples = [{ x: t.clientX, t: Date.now() }]
      el.style.transition = 'none'
      el.style.willChange = 'transform, opacity'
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
          reset()
          return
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
      schedule()
    }

    const finish = (commit: boolean) => {
      if (raf) {
        window.cancelAnimationFrame(raf)
        raf = 0
      }
      const st = start
      start = null
      if (!st || locked !== 'h') {
        if (locked === 'h') reset()
        locked = null
        return
      }
      locked = null
      const opts = optsRef.current
      const width = el.clientWidth || window.innerWidth || 400
      const now = Date.now()
      const first = samples.find((s) => now - s.t <= 120) || samples[0]
      const last = samples[samples.length - 1]
      const dt = Math.max(1, last.t - first.t)
      const v = (last.x - first.x) / dt
      const movingNext = dx < 0
      const allowed = movingNext ? opts.canNext : opts.canPrev
      const fast = Math.abs(v) > 0.42 && Math.abs(dx) > 20 && Math.sign(v) === Math.sign(dx)
      const far = Math.abs(dx) > width * 0.22
      if (commit && allowed && Math.abs(dx) > 0 && (far || fast)) {
        el.style.transition = 'transform 0.22s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.2s ease'
        el.style.transform = `translate3d(${movingNext ? -width : width}px, 0, 0)`
        el.style.opacity = '0.4'
        window.setTimeout(() => {
          if (movingNext) opts.onNext()
          else opts.onPrev()
          el.style.transition = 'none'
          el.style.transform = 'translate3d(0, 0, 0)'
          el.style.opacity = '1'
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

    el.addEventListener('touchstart', onStart, { passive: true })
    el.addEventListener('touchmove', onMove, { passive: false })
    el.addEventListener('touchend', onEnd, { passive: true })
    el.addEventListener('touchcancel', onCancel, { passive: true })
    return () => {
      if (raf) window.cancelAnimationFrame(raf)
      if (resetTimer) window.clearTimeout(resetTimer)
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', onMove)
      el.removeEventListener('touchend', onEnd)
      el.removeEventListener('touchcancel', onCancel)
    }
  }, [ref, enabled])
}