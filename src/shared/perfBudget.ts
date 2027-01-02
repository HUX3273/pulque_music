/**
 * 性能预算纯逻辑（1.9.0）：
 * 帧间隔统计、卡顿判定与页面预算评估；真实数据可由浏览器 rAF 采样或 Android dumpsys gfxinfo 生成。
 */

export interface FrameStats {
  samples: number
  avgMs: number
  p50Ms: number
  p95Ms: number
  p99Ms: number
  maxMs: number
  jankCount: number
  /** 超过 33ms（约两帧）的帧占比 */
  jankRatio: number
}

export interface PerfBudget {
  name: string
  /** 单帧 p95 上限（ms） */
  frameP95Ms: number
  /** 卡顿帧占比上限（0-1） */
  maxJankRatio: number
  /** 冷启动耗时上限（ms） */
  maxStartupMs?: number
  /** 内存 PSS 上限（MB） */
  maxPssMb?: number
}

export interface PerfSample {
  startupMs?: number
  pssMb?: number
  frames?: FrameStats
  /** 已由系统统计的卡顿比例（0-1），没有 frames 时可使用 */
  jankRatio?: number
  frameP95Ms?: number
}

export const DEFAULT_MOBILE_PERF_BUDGET: PerfBudget = {
  name: 'PQ音乐 Android 旗舰体验预算',
  frameP95Ms: 24,
  maxJankRatio: 0.08,
  maxStartupMs: 2500,
  maxPssMb: 420
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0
  const clamped = Math.min(100, Math.max(0, p))
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((clamped / 100) * (sorted.length - 1))))
  return sorted[idx]
}

export function computeFrameStats(durations: number[], jankThresholdMs = 33.34): FrameStats {
  const values = (durations || []).filter((v) => Number.isFinite(v) && v >= 0).map((v) => Math.round(v * 100) / 100)
  if (!values.length) {
    return { samples: 0, avgMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0, jankCount: 0, jankRatio: 0 }
  }
  const sorted = [...values].sort((a, b) => a - b)
  const sum = values.reduce((acc, v) => acc + v, 0)
  const jankCount = values.filter((v) => v > jankThresholdMs).length
  return {
    samples: values.length,
    avgMs: Math.round((sum / values.length) * 100) / 100,
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
    maxMs: sorted[sorted.length - 1],
    jankCount,
    jankRatio: Math.round((jankCount / values.length) * 10000) / 10000
  }
}

export interface PerfEvaluation {
  pass: boolean
  score: number
  violations: string[]
  summary: Record<string, number | undefined>
}

export function evaluatePerfBudget(sample: PerfSample, budget: PerfBudget = DEFAULT_MOBILE_PERF_BUDGET): PerfEvaluation {
  const violations: string[] = []
  const p95 = sample.frames?.p95Ms ?? sample.frameP95Ms
  const jankRatio = sample.frames?.jankRatio ?? sample.jankRatio
  if (typeof p95 === 'number' && p95 > budget.frameP95Ms) {
    violations.push(`帧间隔 p95 ${p95}ms 超过预算 ${budget.frameP95Ms}ms`)
  }
  if (typeof jankRatio === 'number' && jankRatio > budget.maxJankRatio) {
    violations.push(`卡顿帧占比 ${(jankRatio * 100).toFixed(1)}% 超过预算 ${(budget.maxJankRatio * 100).toFixed(1)}%`)
  }
  if (typeof budget.maxStartupMs === 'number' && typeof sample.startupMs === 'number' && sample.startupMs > budget.maxStartupMs) {
    violations.push(`冷启动 ${sample.startupMs}ms 超过预算 ${budget.maxStartupMs}ms`)
  }
  if (typeof budget.maxPssMb === 'number' && typeof sample.pssMb === 'number' && sample.pssMb > budget.maxPssMb) {
    violations.push(`内存 PSS ${sample.pssMb}MB 超过预算 ${budget.maxPssMb}MB`)
  }
  const checks: number[] = []
  if (typeof p95 === 'number') checks.push(Math.min(1, budget.frameP95Ms / Math.max(p95, 0.01)))
  if (typeof jankRatio === 'number') checks.push(Math.min(1, budget.maxJankRatio / Math.max(jankRatio, 0.0001)))
  if (typeof budget.maxStartupMs === 'number' && typeof sample.startupMs === 'number') {
    checks.push(Math.min(1, budget.maxStartupMs / Math.max(sample.startupMs, 1)))
  }
  if (typeof budget.maxPssMb === 'number' && typeof sample.pssMb === 'number') {
    checks.push(Math.min(1, budget.maxPssMb / Math.max(sample.pssMb, 1)))
  }
  const score = checks.length ? Math.round((checks.reduce((a, b) => a + b, 0) / checks.length) * 100) : 0
  return {
    pass: violations.length === 0,
    score,
    violations,
    summary: {
      frameP95Ms: p95,
      jankRatio,
      startupMs: sample.startupMs,
      pssMb: sample.pssMb
    }
  }
}

export interface FrameMonitor {
  stop: () => FrameStats
  peek: () => FrameStats
}

/**
 * 轻量 rAF 帧间隔采样器（页面性能自检/QA 调试使用），停止后不保留任何监听。
 * 在非浏览器环境（单元测试/SSR）安全返回空统计。
 */
export function startFrameMonitor(maxSamples = 600): FrameMonitor {
  const durations: number[] = []
  let rafId = 0
  let last = 0
  let stopped = false
  const g = globalThis as any
  const raf: ((cb: (now: number) => void) => number) | undefined = typeof g.requestAnimationFrame === 'function' ? g.requestAnimationFrame.bind(g) : undefined
  const caf: ((id: number) => void) | undefined = typeof g.cancelAnimationFrame === 'function' ? g.cancelAnimationFrame.bind(g) : undefined
  const canRun = Boolean(raf) && typeof performance !== 'undefined'
  const tick = (now: number) => {
    if (stopped || !raf) return
    if (last > 0) {
      const delta = now - last
      if (delta > 0 && delta < 1000) durations.push(delta)
      if (durations.length >= maxSamples) {
        stopped = true
        return
      }
    }
    last = now
    rafId = raf(tick)
  }
  if (canRun && raf) rafId = raf(tick)
  return {
    stop: () => {
      stopped = true
      if (canRun && rafId && caf) caf(rafId)
      return computeFrameStats(durations)
    },
    peek: () => computeFrameStats(durations)
  }
}
