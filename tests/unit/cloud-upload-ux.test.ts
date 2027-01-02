import { describe, expect, it } from 'vitest'
import {
  cloudUploadPercent,
  evaluateUploadNetworkPolicy,
  formatCloudUploadSummary
} from '@/lib/cloudUploadUx'

describe('云端上传体验纯逻辑', () => {
  it('仅 Wi-Fi 上传策略默认拦截移动网络与离线，允许 Wi-Fi/有线与桌面网络', () => {
    expect(
      evaluateUploadNetworkPolicy({ connected: true, wifi: false, type: 'cellular' }, { wifiOnly: true, mobile: true }).allowed
    ).toBe(false)
    expect(
      evaluateUploadNetworkPolicy({ connected: true, wifi: true, type: 'wifi' }, { wifiOnly: true, mobile: true }).allowed
    ).toBe(true)
    expect(
      evaluateUploadNetworkPolicy({ connected: true, wifi: true, type: 'ethernet' }, { wifiOnly: true, mobile: true }).allowed
    ).toBe(true)
    expect(
      evaluateUploadNetworkPolicy({ connected: true, wifi: false, type: 'cellular' }, { wifiOnly: false, mobile: true }).allowed
    ).toBe(true)
    expect(
      evaluateUploadNetworkPolicy({ connected: false, wifi: false, type: 'none' }, { wifiOnly: false, mobile: true }).allowed
    ).toBe(false)
    expect(
      evaluateUploadNetworkPolicy({ connected: true, wifi: false, type: 'wired' }, { wifiOnly: true, mobile: false }).allowed
    ).toBe(true)
  })

  it('上传百分比可融合当前文件字节进度且不超过 100%', () => {
    expect(
      cloudUploadPercent({ total: 4, done: 1, active: true, currentUploadedBytes: 50, currentTotalBytes: 100 })
    ).toBe(38)
    expect(cloudUploadPercent({ total: 1, done: 1, active: false })).toBe(100)
    expect(cloudUploadPercent({ total: 0, done: 0 })).toBe(0)
    expect(
      cloudUploadPercent({ total: 100, done: 99, active: true, currentUploadedBytes: 150, currentTotalBytes: 100 })
    ).toBe(100)
  })

  it('被 Wi-Fi 策略暂停时不会被误报为上传完成成功 0 首', () => {
    const notice = formatCloudUploadSummary({
      total: 3,
      uploaded: 0,
      deduped: 0,
      failed: 0,
      paused: 3,
      notice: '当前为移动网络，已按「仅 Wi-Fi 上传」暂停',
      errors: ['当前为移动网络，已按「仅 Wi-Fi 上传」暂停']
    })
    expect(notice.level).toBe('info')
    expect(notice.title).toContain('已暂停')
    expect(notice.body).toContain('仅 Wi-Fi 上传')
  })

  it('部分成功且部分暂停/失败时汇总所有数量', () => {
    const notice = formatCloudUploadSummary({
      total: 5,
      uploaded: 1,
      deduped: 1,
      failed: 1,
      paused: 2,
      errors: ['某首歌：网络断开']
    })
    expect(notice.level).toBe('warning')
    expect(notice.title).toContain('成功 2 首')
    expect(notice.body).toContain('新上传 1 首')
    expect(notice.body).toContain('已存在 1 首')
    expect(notice.body).toContain('失败 1 首')
    expect(notice.body).toContain('暂停 2 首')
  })
})
