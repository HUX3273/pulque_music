import { useEffect, useRef, type RefObject } from 'react'

interface HorizontalSwipeOptions {
  canNext: boolean
  canPrev: boolean
  onNext: () => void
  onPrev: () => void
  ignoreSelector?: string
}

export function useHorizontalSwipe<T extends HTMLElement>(ref: RefObject<T | null>, options: HorizontalSwipeOptions): void {
  const optsRef = useRef(options)
  optsRef.current = options

  useEffect(() => {
    const el = ref.current
    if (!el) return
    let start: { x: number; y: number; t: number } | null = null
    let locked: 'h' | 'v' | null = null
    let dx = 0
    let raf = 0
    let resetTimer = 0

    const apply = (x: number) => {
      el.style.transform = `translate3d(${x}px, 0, 0)`
      el.style.opacity = String(1 - Math.min(0.2, (Math.abs(x) / Math.max(1, el.clientWidth || 400)) * 0.2))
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
      el.style.transition = 'transform 0.26s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.2s ease'
      el.style.transform = 'translate3d(0, 0, 0)'
      el.style.opacity = '1'
      resetTimer = window.setTimeout(() => {
        el.style.transition = ''
        el.style.willChange = ''
      }, 280)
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
        locked = Math.abs(mx) >= Math.abs(my) * 1.25 ? 'h' : 'v'
        if (locked === 'v') {
          start = null
          dx = 0
          reset()
          return
        }
      }
      if (locked !== 'h') return
      const opts = optsRef.current
      const blocked = (mx > 0 && !opts.canNext) || (mx < 0 && !opts.canPrev)
      dx = mx * (blocked ? 0.18 : 0.42)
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
      const dir: 1 | -1 = dx > 0 ? 1 : -1
      const allowed = dir > 0 ? opts.canNext : opts.canPrev
      const width = el.clientWidth || window.innerWidth || 400
      const threshold = Math.max(64, width * 0.16)
      const dt = Date.now() - st.t
      const fast = Math.abs(dx) / Math.max(1, dt) > 0.45 && Math.abs(dx) > 30
      if (commit && allowed && (Math.abs(dx) > threshold || fast)) {
        el.style.transition = 'transform 0.2s cubic-bezier(0.4, 0, 1, 1), opacity 0.18s ease'
        el.style.transform = `translate3d(${dir > 0 ? width * 0.48 : -width * 0.48}px, 0, 0)`
        el.style.opacity = '0.2'
        window.setTimeout(() => {
          if (dir > 0) opts.onNext()
          else opts.onPrev()
          reset()
        }, 150)
        return
      }
      dx = 0
      reset()
    }

    const onEnd = () => finish(true)
    const onCancel = () => finish(false)

    el.addEventListener('touchstart', onStart, { passive: true })
    el.addEventListener('touchmove', onMove, { passive: true })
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
  }, [ref])
}
