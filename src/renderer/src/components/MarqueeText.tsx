import { useEffect, useRef } from 'react'

export function MarqueeText({
  text,
  className,
  speed = 36,
  hold = 2000,
  holdStart = 800
}: {
  text: string
  className?: string
  speed?: number
  hold?: number
  holdStart?: number
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const innerRef = useRef<HTMLSpanElement | null>(null)

  useEffect(() => {
    const wrap = wrapRef.current
    const inner = innerRef.current
    if (!wrap || !inner) return
    let raf = 0
    let cancelled = false
    let lastX: number | null = null

    const start = () => {
      window.cancelAnimationFrame(raf)
      raf = 0
      lastX = null
      inner.style.transform = 'translateX(0)'
      if (document.visibilityState === 'hidden') return
      const overflow = inner.scrollWidth - wrap.clientWidth
      if (overflow <= 2) return
      const scrollMs = Math.max(1600, (overflow / speed) * 1000)
      const cycle = scrollMs * 2 + hold + holdStart
      const startedAt = performance.now()
      const tick = (now: number) => {
        if (cancelled) return
        if (document.visibilityState === 'hidden') {
          raf = 0
          return
        }
        const t = (now - startedAt) % cycle
        let x = 0
        if (t < scrollMs) x = -overflow * (t / scrollMs)
        else if (t < scrollMs + hold) x = -overflow
        else if (t < scrollMs * 2 + hold) x = -overflow * (1 - (t - scrollMs - hold) / scrollMs)
        else x = 0
        // 停留段不重复写 transform，减少 60fps 无意义样式失效
        if (lastX === null || Math.abs(x - lastX) > 0.02) {
          lastX = x
          inner.style.transform = `translateX(${x}px)`
        }
        raf = window.requestAnimationFrame(tick)
      }
      raf = window.requestAnimationFrame(tick)
    }

    const schedule = () => {
      window.requestAnimationFrame(start)
    }
    const onVisibility = () => {
      if (document.visibilityState !== 'hidden') start()
    }
    schedule()
    window.addEventListener('resize', schedule)
    document.addEventListener('visibilitychange', onVisibility)
    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(schedule)
      observer.observe(wrap)
    }
    return () => {
      cancelled = true
      window.cancelAnimationFrame(raf)
      window.removeEventListener('resize', schedule)
      document.removeEventListener('visibilitychange', onVisibility)
      observer?.disconnect()
    }
  }, [text, speed, hold, holdStart])

  return (
    <div ref={wrapRef} className={`qq-marquee${className ? ` ${className}` : ''}`}>
      <span ref={innerRef} className="qq-marquee-inner">
        {text}
      </span>
    </div>
  )
}
