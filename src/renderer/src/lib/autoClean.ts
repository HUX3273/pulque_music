import { pruneCoverCacheNow } from './coverCache'

export interface AutoCleanResult {
  at: number
  removedApiEntries: number
  freedApiChars: number
  removedCoverFiles: number
  freedCoverBytes: number
  freedTotalBytes: number
}

const LAST_RESULT_KEY = 'qiyin:auto_clean_last_result_v1'

export function getLastAutoCleanResult(): AutoCleanResult | null {
  try {
    const raw = localStorage.getItem(LAST_RESULT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object') return parsed as AutoCleanResult
  } catch {
    // ignore
  }
  return null
}

function saveLastResult(result: AutoCleanResult): void {
  try {
    localStorage.setItem(LAST_RESULT_KEY, JSON.stringify(result))
  } catch {
    // ignore
  }
}

/**
 * 即时自动清洗：只清理可安全再生的缓存，不删除或改动任何用户歌单、收藏、历史与本地曲库数据。
 * 查重删除必须由用户在对应页面或本地音乐体检中勾选并二次确认后执行，任何后台流程都不静默去重。
 * - 接口缓存：过期超过 24 小时或损坏的条目、超出内存上限的最旧条目
 * - 封面缓存：按 LRU 上限淘汰音源基础封面，保留用户手动指定封面
 */
export async function runAutoCleanup(): Promise<AutoCleanResult> {
  let removedApiEntries = 0
  let freedApiChars = 0
  try {
    const api: any = (window as any).pulque?.api
    if (typeof api?.autoCleanCache === 'function') {
      const r = await api.autoCleanCache()
      if (r && typeof r === 'object') {
        removedApiEntries = Math.max(0, Number(r.removed) || 0)
        freedApiChars = Math.max(0, Number(r.freedChars) || 0)
      }
    }
  } catch {
    // 接口缓存清理失败不影响其他清洗
  }

  let removedCoverFiles = 0
  let freedCoverBytes = 0
  try {
    const r = pruneCoverCacheNow()
    removedCoverFiles = Math.max(0, Number(r.removedFiles) || 0)
    freedCoverBytes = Math.max(0, Number(r.freedBytes) || 0)
  } catch {
    // ignore
  }

  const result: AutoCleanResult = {
    at: Date.now(),
    removedApiEntries,
    freedApiChars,
    removedCoverFiles,
    freedCoverBytes,
    freedTotalBytes: freedCoverBytes + freedApiChars * 2
  }
  saveLastResult(result)
  return result
}

export async function runAutoCleanupIfNeeded(): Promise<AutoCleanResult | null> {
  try {
    const last = getLastAutoCleanResult()
    // 10 分钟内不重复触发，避免回到前台时频繁扫描存储
    if (last && Date.now() - (last.at || 0) < 10 * 60 * 1000) return null
    return await runAutoCleanup()
  } catch {
    return null
  }
}
