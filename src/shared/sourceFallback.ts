export interface SourceRaceOptions<T> {
  /** 判断结果是否可用；不可用（如试听片段）时继续等待或切换到其它音源 */
  isValid?: (value: T | null | undefined) => boolean
  /** 主音源超过该时长仍未返回时，立即并行尝试备用音源；主音源之后若更快成功仍可胜出 */
  graceMs?: number
  /** 整个解析链的硬上限，避免慢音源拖死播放或下载 */
  timeoutMs?: number
  /**
   * 所有备用音源都已明确失败后，最多再给仍在等待的主音源一点收尾时间；
   * 超时即结束并中止主音源请求，避免一个卡死的主音源把播放/下载拖到 timeoutMs。
   * 不设置或 <=0 时保持旧行为（继续等到主音源返回或整体超时）。
   */
  settleAfterAlternatesFailMs?: number
  /** 结束后会置为 aborted，供后台任务检查并尽早停止后续网络请求 */
  signal?: { aborted: boolean }
}

function isPresent<T>(value: T | null | undefined): value is T {
  return value !== null && value !== undefined
}

/**
 * 音源解析竞速：
 * - 主音源可用时优先使用；
 * - 主音源明确不可用/超时后，立刻并行匹配并切换到备用音源，谁先返回有效直链就用谁；
 * - 所有备用音源都失败时，保留主音源返回的降级结果（例如试听），没有则返回 null。
 */
export function resolveFirstAvailable<T>(
  primary: () => Promise<T | null | undefined> | T | null | undefined,
  alternates: Array<() => Promise<T | null | undefined> | T | null | undefined>,
  options: SourceRaceOptions<T> = {}
): Promise<T | null> {
  const isValid = options.isValid || isPresent
  const graceMs = Math.max(0, options.graceMs ?? 2200)
  const timeoutMs = Math.max(1, options.timeoutMs ?? 24_000)
  return new Promise<T | null>((resolve) => {
    let settled = false
    let alternatesStarted = false
    let primaryFinished = false
    let alternatesFinished = false
    let pendingAlternates = 0
    let degraded: T | null = null
    let graceTimer: ReturnType<typeof setTimeout> | null = null
    let overallTimer: ReturnType<typeof setTimeout> | null = null
    let settleTimer: ReturnType<typeof setTimeout> | null = null

    const cleanup = () => {
      if (graceTimer) clearTimeout(graceTimer)
      if (overallTimer) clearTimeout(overallTimer)
      if (settleTimer) clearTimeout(settleTimer)
      graceTimer = null
      overallTimer = null
      settleTimer = null
    }
    const finish = (value: T | null) => {
      if (settled) return
      settled = true
      if (options.signal) options.signal.aborted = true
      cleanup()
      resolve(value)
    }
    const maybeFinish = () => {
      if (settled) return
      if (alternatesStarted && alternatesFinished && primaryFinished) {
        finish(degraded)
        return
      }
      if (alternatesStarted && alternatesFinished && !primaryFinished) {
        const waitMs = options.settleAfterAlternatesFailMs ?? 0
        if (waitMs > 0 && !settleTimer) {
          settleTimer = setTimeout(() => finish(degraded), waitMs)
        }
      }
    }
    const accept = (value: T | null | undefined): boolean => {
      if (value == null) return false
      if (isValid(value)) {
        finish(value)
        return true
      }
      if (!degraded) degraded = value
      return false
    }
    const startAlternates = () => {
      if (settled || alternatesStarted) return
      alternatesStarted = true
      if (graceTimer) {
        clearTimeout(graceTimer)
        graceTimer = null
      }
      if (!alternates.length) {
        alternatesFinished = true
        maybeFinish()
        return
      }
      pendingAlternates = alternates.length
      for (const run of alternates) {
        Promise.resolve()
          .then(run)
          .then((value) => {
            if (settled) return
            if (accept(value)) return
            pendingAlternates -= 1
            if (pendingAlternates <= 0) {
              alternatesFinished = true
              maybeFinish()
            }
          })
          .catch(() => {
            if (settled) return
            pendingAlternates -= 1
            if (pendingAlternates <= 0) {
              alternatesFinished = true
              maybeFinish()
            }
          })
      }
    }

    overallTimer = setTimeout(() => finish(degraded), timeoutMs)
    graceTimer = setTimeout(startAlternates, graceMs)
    Promise.resolve()
      .then(primary)
      .then((value) => {
        if (settled) return
        primaryFinished = true
        if (accept(value)) return
        startAlternates()
        maybeFinish()
      })
      .catch(() => {
        if (settled) return
        primaryFinished = true
        startAlternates()
        maybeFinish()
      })
  })
}
