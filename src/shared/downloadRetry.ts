/**
 * 安卓下载失败自动恢复策略（纯函数，便于单测）。
 * 目标：音源/网络短暂波动时不需要用户手动点“重试”，由下载队列按退避策略自动恢复；
 * 永久性错误（如试听片段）不浪费重试次数，超过预算后仍保留原有错误信息方便用户排查。
 */
export const AUTO_RETRY_MAX = 6

/** 每次自动重试前的等待时间：约覆盖 5 分钟左右的短时故障，之后再由网络恢复事件兜底重来 */
export const AUTO_RETRY_DELAYS_MS = [5_000, 12_000, 28_000, 60_000, 120_000, 180_000] as const

export function isPermanentDownloadError(message: string): boolean {
  const text = String(message || '')
  return /仅提供试听|无法下载完整版|本地歌曲无需下载|本地文件路径缺失/.test(text)
}

export function autoRetryDelayMs(attempt: number, jitterMs = 0): number {
  const index = Math.min(Math.max(0, Math.floor(attempt) - 1), AUTO_RETRY_DELAYS_MS.length - 1)
  const jitter = Math.max(0, Math.min(2_000, Math.floor(jitterMs) || 0))
  return AUTO_RETRY_DELAYS_MS[index] + jitter
}

export function canAutoRetryDownload(message: string, nextAttempt: number, maxAttempts = AUTO_RETRY_MAX): boolean {
  if (nextAttempt < 1) return false
  if (isPermanentDownloadError(message)) return false
  return nextAttempt <= maxAttempts
}

export function autoRetryStatusText(attempt: number, maxAttempts = AUTO_RETRY_MAX): string {
  return `音源暂时不可用，自动重试中（第 ${Math.max(1, attempt)}/${maxAttempts} 次）…`
}

export function exhaustedRetryError(message: string, retries: number): string {
  return `${message || '下载失败'}（已自动重试 ${Math.max(0, retries)} 次仍失败）`
}
