import { Network, type ConnectionStatus } from '@capacitor/network'
import { isMobileApp } from './platform'

export interface UploadNetworkSnapshot {
  connected: boolean
  wifi: boolean
  type: string
}

export interface UploadNetworkDecision {
  allowed: boolean
  reason?: string
  snapshot: UploadNetworkSnapshot
}

export function normalizeUploadNetwork(status: ConnectionStatus | null | undefined): UploadNetworkSnapshot {
  const connected = Boolean(status?.connected)
  const type = String(status?.connectionType || '').toLowerCase()
  return {
    connected,
    wifi: connected && (type === 'wifi' || type === 'ethernet' || type === 'wired'),
    type
  }
}

/**
 * 云端上传网络策略：
 * - 离线一律拒绝；
 * - 开启「仅 Wi-Fi 上传」（默认）时，Android 仅在 Wi-Fi/有线网络允许上传；
 * - 桌面端（有线/未知网络类型）不被误判为蜂窝网络，保持可用。
 */
export function evaluateUploadNetworkPolicy(
  snapshot: UploadNetworkSnapshot,
  options: { wifiOnly: boolean; mobile: boolean }
): UploadNetworkDecision {
  if (!snapshot.connected) {
    return {
      allowed: false,
      reason: '当前没有网络连接，请连接 Wi-Fi 后再上传',
      snapshot
    }
  }
  if (!options.wifiOnly) return { allowed: true, snapshot }
  if (snapshot.wifi) return { allowed: true, snapshot }
  if (!options.mobile) return { allowed: true, snapshot }
  return {
    allowed: false,
    reason: '当前为移动网络，已按「仅 Wi-Fi 上传」暂停。请连接 Wi-Fi，或在云端曲库页关闭该限制',
    snapshot
  }
}

export async function getUploadNetworkSnapshot(): Promise<UploadNetworkSnapshot> {
  try {
    const status = await Network.getStatus()
    return normalizeUploadNetwork(status)
  } catch {
    const online = typeof navigator !== 'undefined' ? navigator.onLine !== false : true
    const conn = typeof navigator !== 'undefined' ? (navigator as any).connection : null
    const type = String(conn?.type || '').toLowerCase()
    const wifi = online && (type === 'wifi' || type === 'ethernet' || type === 'wired')
    return {
      connected: online,
      wifi,
      type: type || (isMobileApp() ? 'unknown' : 'wired')
    }
  }
}

export async function checkCloudUploadNetworkAllowed(wifiOnly: boolean): Promise<UploadNetworkDecision> {
  const snapshot = await getUploadNetworkSnapshot()
  return evaluateUploadNetworkPolicy(snapshot, { wifiOnly, mobile: isMobileApp() })
}

/** 监听网络变化（用于上传中切到移动网络/断网时立即停止继续消耗流量） */
export function watchUploadNetwork(onChange: (snapshot: UploadNetworkSnapshot) => void): () => void {
  let disposed = false
  let removeNative: (() => void) | null = null
  try {
    const handlePromise = Network.addListener('networkStatusChange', (status) => {
      if (!disposed) onChange(normalizeUploadNetwork(status))
    })
    handlePromise
      .then((handle) => {
        if (disposed) handle.remove?.()
        else removeNative = () => handle.remove?.()
      })
      .catch(() => undefined)
  } catch {
    // 非 Capacitor 环境忽略，下面仍有浏览器 online/offline 兜底
  }
  const onOffline = () => {
    if (!disposed) onChange({ connected: false, wifi: false, type: 'none' })
  }
  const onOnline = () => {
    void getUploadNetworkSnapshot().then((snapshot) => {
      if (!disposed) onChange(snapshot)
    })
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('offline', onOffline)
    window.addEventListener('online', onOnline)
  }
  return () => {
    disposed = true
    try {
      removeNative?.()
    } catch {
      // ignore
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('online', onOnline)
    }
  }
}

export function cloudUploadPercent(upload: {
  total: number
  done: number
  active?: boolean
  currentUploadedBytes?: number
  currentTotalBytes?: number
}): number {
  if (!upload.total) return 0
  const currentFraction =
    upload.active && upload.currentTotalBytes && upload.currentTotalBytes > 0
      ? Math.min(1, Math.max(0, (upload.currentUploadedBytes || 0) / upload.currentTotalBytes))
      : 0
  return Math.min(100, Math.round(((upload.done + currentFraction) / upload.total) * 100))
}

export interface CloudUploadToastLike {
  total: number
  uploaded: number
  deduped: number
  failed: number
  paused: number
  notice?: string
  errors: string[]
}

/** 统一云端上传结果的用户文案，避免“全部被 Wi-Fi 策略暂停”被误报成“上传完成 成功 0 首” */
export function formatCloudUploadSummary(summary: CloudUploadToastLike): {
  level: 'success' | 'warning' | 'info'
  title: string
  body: string
} {
  const succeeded = summary.uploaded + summary.deduped
  const detail: string[] = []
  if (summary.uploaded) detail.push(`新上传 ${summary.uploaded} 首`)
  if (summary.deduped) detail.push(`已存在 ${summary.deduped} 首`)
  if (summary.failed) detail.push(`失败 ${summary.failed} 首`)
  if (summary.paused) detail.push(`暂停 ${summary.paused} 首`)
  const firstError = summary.errors[0] ? `：${summary.errors[0]}` : ''

  if (!succeeded && !summary.failed && summary.paused > 0) {
    return {
      level: 'info',
      title: '云端上传已暂停',
      body: summary.notice || `${detail.join(' · ')}${firstError}`
    }
  }
  if (summary.paused > 0) {
    return {
      level: 'warning',
      title: `上传已暂停：成功 ${succeeded} 首`,
      body: `${detail.join(' · ')}${firstError}`
    }
  }
  if (summary.failed > 0) {
    return {
      level: succeeded > 0 ? 'warning' : 'warning',
      title: `上传完成：成功 ${succeeded} 首`,
      body: `${detail.join(' · ')}${firstError}`
    }
  }
  return {
    level: 'success',
    title: '已上传到自建云端曲库',
    body: `${detail.join(' · ') || '已完成'} · 跨端播放将优先使用云端音源`
  }
}
