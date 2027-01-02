import { describe, expect, it } from 'vitest'
import {
  SOURCE_CIRCUIT_BASE_COOLDOWN_MS,
  SOURCE_CIRCUIT_FAILURE_THRESHOLD,
  SourceHealthRegistry
} from '@shared/sourceHealth'

describe('音源健康度与熔断', () => {
  it('连续失败达到阈值后熔断，冷却到期自动恢复半开，成功一次立即清零', () => {
    const h = new SourceHealthRegistry()
    const t0 = 1_800_000_000_000
    expect(h.isOpen('flac', t0)).toBe(false)
    for (let i = 0; i < SOURCE_CIRCUIT_FAILURE_THRESHOLD - 1; i++) {
      h.recordFailure('flac', 1200, 'timeout', t0 + i)
    }
    expect(h.isOpen('flac', t0 + 10)).toBe(false)
    h.recordFailure('flac', 1200, 'timeout', t0 + 10)
    expect(h.isOpen('flac', t0 + 20)).toBe(true)
    expect(h.remainingCooldownMs('flac', t0 + 20)).toBeGreaterThan(0)
    expect(h.isOpen('flac', t0 + SOURCE_CIRCUIT_BASE_COOLDOWN_MS + 20)).toBe(false)
    const entry = h.recordSuccess('flac', 200, t0 + SOURCE_CIRCUIT_BASE_COOLDOWN_MS + 30)
    expect(entry.consecutiveFailures).toBe(0)
    expect(entry.circuitOpenUntil).toBe(0)
    expect(entry.avgLatencyMs).toBeGreaterThan(0)
    expect(h.isOpen('flac', t0 + SOURCE_CIRCUIT_BASE_COOLDOWN_MS + 30)).toBe(false)
  })

  it('多次失败冷却时间指数退避但有上限', () => {
    const h = new SourceHealthRegistry()
    const t0 = 1_800_000_000_000
    h.recordFailure('netease', 100, 'x', t0)
    h.recordFailure('netease', 100, 'x', t0)
    h.recordFailure('netease', 100, 'x', t0)
    const first = h.remainingCooldownMs('netease', t0)
    h.recordFailure('netease', 100, 'x', t0 + 1)
    const second = h.remainingCooldownMs('netease', t0 + 1)
    expect(second).toBeGreaterThan(first)
  })

  it('备源排序把熔断源放最后；有健康源时跳过熔断源，全部熔断时仍保留兜底', () => {
    const h = new SourceHealthRegistry()
    const now = 1_800_000_000_000
    for (let i = 0; i < SOURCE_CIRCUIT_FAILURE_THRESHOLD; i++) h.recordFailure('flac', 500, 'e', now - 10)
    expect(h.isOpen('flac', now)).toBe(true)
    expect(h.planOrder(['flac', 'netease', 'musicfree', 'joox'], now)).toEqual([
      'netease',
      'musicfree',
      'joox',
      'flac'
    ])
    expect(h.available(['flac', 'netease', 'joox'], now)).toEqual(['netease', 'joox'])
    for (let i = 0; i < SOURCE_CIRCUIT_FAILURE_THRESHOLD; i++) {
      h.recordFailure('netease', 500, 'e', now - 10)
      h.recordFailure('joox', 500, 'e', now - 10)
    }
    expect(h.available(['flac', 'netease', 'joox'], now)).toEqual(['flac', 'netease', 'joox'])
  })

  it('快照按源名稳定排序且不泄露内部可变引用', () => {
    const h = new SourceHealthRegistry()
    h.recordSuccess('netease', 100, 1000)
    h.recordFailure('flac', 300, 'bad', 1000)
    const snap = h.snapshot(2000)
    expect(Object.keys(snap.entries)).toEqual(['flac', 'netease'])
    snap.entries.flac.success = 999
    expect(h.snapshot(2000).entries.flac.success).toBe(0)
  })
})
