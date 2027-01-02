import { describe, expect, it } from 'vitest'
import {
  DEFAULT_MOBILE_PERF_BUDGET,
  computeFrameStats,
  evaluatePerfBudget,
  startFrameMonitor
} from '@shared/perfBudget'

describe('性能预算评估', () => {
  it('分位数与卡顿帧占比计算正确', () => {
    const stats = computeFrameStats([16, 16, 16, 8, 20, 40, 60, 16, 16, 16])
    expect(stats.samples).toBe(10)
    expect(stats.p50Ms).toBe(16)
    expect(stats.p95Ms).toBe(40)
    expect(stats.maxMs).toBe(60)
    expect(stats.jankCount).toBe(2)
    expect(stats.jankRatio).toBe(0.2)
    expect(computeFrameStats([NaN, -1, Infinity, 0])).toMatchObject({ samples: 1, p95Ms: 0 })
    expect(computeFrameStats([]).samples).toBe(0)
  })

  it('达到预算通过；帧耗时/卡顿/启动/内存超限时给出具体原因', () => {
    const good = evaluatePerfBudget({
      startupMs: 1200,
      pssMb: 260,
      frames: computeFrameStats(Array.from({ length: 100 }, (_, i) => (i < 95 ? 16 : 22)))
    })
    expect(good.pass).toBe(true)
    expect(good.score).toBeGreaterThan(90)

    const bad = evaluatePerfBudget(
      {
        startupMs: 5000,
        pssMb: 700,
        frames: computeFrameStats([16, 16, 40, 40, 50, 60, 20, 20, 20, 20])
      },
      DEFAULT_MOBILE_PERF_BUDGET
    )
    expect(bad.pass).toBe(false)
    expect(bad.violations).toHaveLength(4)
    expect(bad.violations.join('\n')).toContain('冷启动')
  })

  it('非浏览器环境帧监控安全返回空统计', () => {
    const mon = startFrameMonitor(10)
    expect(mon.peek().samples).toBe(0)
    expect(mon.stop().samples).toBe(0)
  })
})
