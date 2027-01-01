import { useEffect, useState } from 'react'

/**
 * 运行时性能分级：播放器打开并稳定 1.2s 后实测约 2 秒 rAF 帧间隔，
 * 只有确实低帧率/高卡顿比例才进入低档；低档仅减少一层装饰光斑与扫光，保留主体动效节奏与所有过渡。
 * 结果写入 sessionStorage，避免来回抖动；下次冷启动重新实测。
 */
export function usePerfTier(active: boolean): 'high' | 'low' {
  const [tier, setTier] = useState<'high' | 'low'>(() => {
    try {
      return sessionStorage.getItem('pq_perf_tier') === 'low' ? 'low' : 'high'
    } catch {
      return 'high'
    }
  })
  useEffect(() => {
    if (!active) return
    try {
      if (sessionStorage.getItem('pq_perf_tier')) return
    } catch {
      // ignore
    }
    let raf = 0
    let cancelled = false
    const samples: number[] = []
    let last = 0
    let startedAt = 0
    const begin = () => {
      if (cancelled) return
      last = performance.now()
      startedAt = last
      raf = window.requestAnimationFrame(tick)
    }
    const tick = (now: number) => {
      if (cancelled) return
      const dt = now - last
      last = now
      if (dt > 0 && dt < 400) samples.push(dt)
      if (now - startedAt < 1800 && samples.length < 100) {
        raf = window.requestAnimationFrame(tick)
        return
      }
      const sorted = [...samples].sort((a, b) => a - b)
      const total = sorted.reduce((sum, v) => sum + v, 0)
      const avgFrame = total / Math.max(1, sorted.length)
      const jankRatio = sorted.filter((v) => v > 34).length / Math.max(1, sorted.length)
      // 阈值偏保守：模拟器/省电模式常见 30~32ms 帧间隔仍属正常档，只有明显低于约 26fps 或近半帧卡顿才降档
      const nextTier = samples.length >= 20 && (avgFrame > 38 || jankRatio > 0.45) ? 'low' : 'high'
      try {
        sessionStorage.setItem('pq_perf_tier', nextTier)
      } catch {
        // ignore
      }
      if (nextTier === 'low') setTier('low')
    }
    const delay = window.setTimeout(() => {
      raf = window.requestAnimationFrame(begin)
    }, 1500)
    return () => {
      cancelled = true
      window.clearTimeout(delay)
      window.cancelAnimationFrame(raf)
    }
  }, [active])
  return tier
}
