import { describe, expect, it } from 'vitest'
import {
  AUTO_RETRY_MAX,
  autoRetryDelayMs,
  autoRetryStatusText,
  canAutoRetryDownload,
  exhaustedRetryError,
  isPermanentDownloadError
} from '@shared/downloadRetry'

describe('下载自动重试策略', () => {
  it('音源暂时不可用 / 超时 / 网络错误均允许自动重试', () => {
    expect(canAutoRetryDownload('暂时没有找到可用的播放地址，请稍后重试或切换音质', 1)).toBe(true)
    expect(canAutoRetryDownload('解析下载地址超时', 2)).toBe(true)
    expect(canAutoRetryDownload('下载失败：HTTP 503', AUTO_RETRY_MAX)).toBe(true)
  })

  it('试听片段等永久性错误不自动重试', () => {
    expect(isPermanentDownloadError('该歌曲仅提供试听片段，无法下载完整版')).toBe(true)
    expect(canAutoRetryDownload('该歌曲仅提供试听片段，无法下载完整版', 1)).toBe(false)
    expect(isPermanentDownloadError('暂时没有找到可用的播放地址，请稍后重试或切换音质')).toBe(false)
  })

  it('超过自动重试预算后停止，避免无限循环烧流量', () => {
    expect(canAutoRetryDownload('暂时没有找到可用的播放地址', AUTO_RETRY_MAX)).toBe(true)
    expect(canAutoRetryDownload('暂时没有找到可用的播放地址', AUTO_RETRY_MAX + 1)).toBe(false)
    expect(canAutoRetryDownload('暂时没有找到可用的播放地址', 0)).toBe(false)
  })

  it('退避时间递增并限制抖动上限', () => {
    expect(autoRetryDelayMs(1)).toBe(5_000)
    expect(autoRetryDelayMs(2)).toBe(12_000)
    expect(autoRetryDelayMs(3)).toBe(28_000)
    expect(autoRetryDelayMs(4)).toBe(60_000)
    expect(autoRetryDelayMs(5)).toBe(120_000)
    expect(autoRetryDelayMs(6)).toBe(180_000)
    expect(autoRetryDelayMs(7)).toBe(180_000)
    expect(autoRetryDelayMs(1, 9_999)).toBe(7_000)
    expect(autoRetryDelayMs(1, -10)).toBe(5_000)
  })

  it('重试中与最终失败文案清晰可辨', () => {
    expect(autoRetryStatusText(2)).toContain('2/6')
    expect(exhaustedRetryError('暂时没有找到可用的播放地址', 6)).toContain('已自动重试 6 次仍失败')
  })
})
