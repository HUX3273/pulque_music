/**
 * 音源健康度与熔断（平台无关纯 TS）。
 *
 * 目的：
 * - 记录每个音源（netease / flac / joox / musicfree）的成功率、平均耗时与连续失败；
 * - 连续失败达到阈值时短时熔断（指数退避），起播/下载排序时把熔断源放到最后或跳过，
 *   减少每次在坏源上干等 graceMs 才切备源；
 * - 成功一次立即恢复（半开探测由到期后的正常请求自然完成），不永久封禁。
 */

export interface SourceHealthEntry {
  source: string
  success: number
  failure: number
  consecutiveFailures: number
  totalLatencyMs: number
  avgLatencyMs: number
  lastSuccessAt?: number
  lastFailureAt?: number
  lastError?: string
  circuitOpenUntil: number
}

export interface SourceHealthSnapshot {
  at: number
  entries: Record<string, SourceHealthEntry>
}

export const SOURCE_CIRCUIT_FAILURE_THRESHOLD = 3
export const SOURCE_CIRCUIT_BASE_COOLDOWN_MS = 30_000
export const SOURCE_CIRCUIT_MAX_COOLDOWN_MS = 5 * 60_000

export function emptySourceHealthEntry(source: string): SourceHealthEntry {
  return {
    source,
    success: 0,
    failure: 0,
    consecutiveFailures: 0,
    totalLatencyMs: 0,
    avgLatencyMs: 0,
    circuitOpenUntil: 0
  }
}

export class SourceHealthRegistry {
  private entries = new Map<string, SourceHealthEntry>()

  private entry(source: string): SourceHealthEntry {
    const key = String(source || 'unknown')
    let e = this.entries.get(key)
    if (!e) {
      e = emptySourceHealthEntry(key)
      this.entries.set(key, e)
    }
    return e
  }

  recordSuccess(source: string, latencyMs = 0, now = Date.now()): SourceHealthEntry {
    const e = this.entry(source)
    const latency = Math.max(0, Number.isFinite(latencyMs) ? latencyMs : 0)
    e.success += 1
    e.consecutiveFailures = 0
    e.totalLatencyMs += latency
    const total = e.success + e.failure
    // 指数移动平均，既反映近期质量又避免单次抖动
    e.avgLatencyMs = e.avgLatencyMs > 0 ? Math.round(e.avgLatencyMs * 0.7 + latency * 0.3) : Math.round(latency)
    void total
    e.lastSuccessAt = now
    e.circuitOpenUntil = 0
    return { ...e }
  }

  recordFailure(source: string, latencyMs = 0, error?: string, now = Date.now()): SourceHealthEntry {
    const e = this.entry(source)
    const latency = Math.max(0, Number.isFinite(latencyMs) ? latencyMs : 0)
    e.failure += 1
    e.consecutiveFailures += 1
    e.totalLatencyMs += latency
    e.avgLatencyMs = e.avgLatencyMs > 0 ? Math.round(e.avgLatencyMs * 0.7 + latency * 0.3) : Math.round(latency)
    e.lastFailureAt = now
    if (error) e.lastError = String(error).slice(0, 160)
    if (e.consecutiveFailures >= SOURCE_CIRCUIT_FAILURE_THRESHOLD) {
      const exponent = Math.min(4, e.consecutiveFailures - SOURCE_CIRCUIT_FAILURE_THRESHOLD)
      const cooldown = Math.min(SOURCE_CIRCUIT_MAX_COOLDOWN_MS, SOURCE_CIRCUIT_BASE_COOLDOWN_MS * 2 ** exponent)
      e.circuitOpenUntil = now + cooldown
    }
    return { ...e }
  }

  isOpen(source: string, now = Date.now()): boolean {
    const e = this.entries.get(String(source || 'unknown'))
    return Boolean(e && e.circuitOpenUntil > now)
  }

  remainingCooldownMs(source: string, now = Date.now()): number {
    const e = this.entries.get(String(source || 'unknown'))
    return e ? Math.max(0, e.circuitOpenUntil - now) : 0
  }

  /**
   * 备源排序：健康源保持原优先级；熔断中的源移到末尾（仍保留作为最后兜底，避免全部不可用时直接失败）。
   */
  planOrder<T extends string>(sources: T[], now = Date.now()): T[] {
    const healthy: T[] = []
    const open: Array<{ source: T; until: number; index: number }> = []
    sources.forEach((source, index) => {
      const e = this.entries.get(String(source))
      if (e && e.circuitOpenUntil > now) open.push({ source, until: e.circuitOpenUntil, index })
      else healthy.push(source)
    })
    open.sort((a, b) => a.until - b.until || a.index - b.index)
    return [...healthy, ...open.map((x) => x.source)]
  }

  /** 若存在健康备源则跳过熔断源；全部熔断时保留原列表（至少还能探测恢复） */
  available<T extends string>(sources: T[], now = Date.now()): T[] {
    const healthy = sources.filter((s) => !this.isOpen(s, now))
    return healthy.length ? healthy : [...sources]
  }

  reset(): void {
    this.entries.clear()
  }

  snapshot(now = Date.now()): SourceHealthSnapshot {
    const entries: Record<string, SourceHealthEntry> = {}
    for (const key of [...this.entries.keys()].sort()) {
      const e = this.entries.get(key)!
      entries[key] = { ...e, circuitOpenUntil: e.circuitOpenUntil > now ? e.circuitOpenUntil : 0 }
    }
    return { at: now, entries }
  }
}

/** 全局单例：主进程 / Android API 模块各自内存独立，但使用同一套算法与阈值 */
export const sourceHealth = new SourceHealthRegistry()
