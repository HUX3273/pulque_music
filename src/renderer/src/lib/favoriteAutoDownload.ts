import { Preferences } from '@capacitor/preferences'
import { Network, type ConnectionStatus } from '@capacitor/network'
import type { DownloadQuality, Track } from '@shared/types'
import { useLibraryStore } from '@/store/library'
import { useDownloadsStore } from '@/store/downloads'
import { useSettingsStore } from '@/store/settings'
import { toast } from '@/store/toast'
import { favoriteKey, isSameTrack } from '@/lib/localSync'
import { getDownloadedTrackInfo } from '@/lib/downloadStatus'
import { isMobileApp } from '@/lib/platform'

const PENDING_PREF_KEY = 'qiyin_favorite_auto_download_pending_v1'

export const FAVORITE_ADDED_EVENT = 'pulque:favorite-added'

interface PendingFavorite {
  key: string
  track: Track
  addedAt: number
}

let initialized = false
let pending: PendingFavorite[] = []
let pendingKeys = new Set<string>()
let processing = false
let currentNetwork: { connected: boolean; wifi: boolean } = { connected: true, wifi: false }

function normalizeStatus(status: ConnectionStatus | null | undefined): { connected: boolean; wifi: boolean } {
  const connected = Boolean(status?.connected)
  const type = String(status?.connectionType || '')
  return { connected, wifi: connected && (type === 'wifi' || type === 'ethernet') }
}

async function getNetworkStatus(): Promise<{ connected: boolean; wifi: boolean }> {
  try {
    const status = await Network.getStatus()
    return normalizeStatus(status)
  } catch {
    const online = typeof navigator !== 'undefined' ? navigator.onLine : true
    const conn = typeof navigator !== 'undefined' ? (navigator as any).connection : null
    const type = String(conn?.type || '')
    return { connected: online, wifi: online && (type === 'wifi' || type === 'ethernet') }
  }
}

async function discardLegacyPending(): Promise<void> {
  // 1.7.24：旧版本把“流量下收藏过的全部歌曲”长期持久化在待下载队列里，
  // 每次进入软件只要检测到 WiFi 就会把整批积压歌曲重新加入下载队列，造成大量流量消耗。
  // 自动下载只响应当前会话内用户明确点的“收藏”，彻底丢弃历史上遗留的积压队列。
  pending = []
  pendingKeys = new Set()
  try {
    await Preferences.remove({ key: PENDING_PREF_KEY })
  } catch {
    // 忽略清除失败
  }
}

async function persistPending(): Promise<void> {
  // 待下载队列只保存在内存中，不再跨会话持久化，避免重进软件重复触发积压下载
}

function removePending(key: string): void {
  if (!pendingKeys.has(key)) return
  pendingKeys.delete(key)
  pending = pending.filter((item) => item.key !== key)
}

function hasActiveOrCompletedDownload(track: Track): boolean {
  const tasks = useDownloadsStore.getState().tasks
  if (getDownloadedTrackInfo(track, tasks, useLibraryStore.getState().localTracks)) return true
  const active = new Set(['queued', 'resolving', 'downloading', 'processing'])
  return tasks.some((task) => {
    if (!task || !task.track) return false
    if (!active.has(task.status) && task.status !== 'completed') return false
    const same =
      (task.track.source === track.source && task.track.id === track.id) ||
      (task.resolvedTrack && task.resolvedTrack.source === track.source && task.resolvedTrack.id === track.id)
    return Boolean(same)
  })
}

async function processPending(notify: boolean): Promise<void> {
  if (!initialized || processing || !pending.length) return
  const status = await getNetworkStatus()
  currentNetwork = status
  if (!status.wifi) return
  processing = true
  let started = 0
  try {
    const batch = [...pending]
    const quality = (useSettingsStore.getState().settings.defaultQuality || 320) as DownloadQuality
    for (const item of batch) {
      const track = item.track
      if (!track || track.source === 'local') {
        removePending(item.key)
        continue
      }
      if (hasActiveOrCompletedDownload(track)) {
        removePending(item.key)
        continue
      }
      try {
        await useDownloadsStore.getState().add(track, quality)
        removePending(item.key)
        started++
      } catch {
        // 单个任务入队失败时保留在待下载队列，下次切回 WiFi / 回到前台时重试
      }
    }
    await persistPending()
    if (notify && started > 0) {
      toast.success(`已自动下载 ${started} 首收藏歌曲`, '当前为 WiFi 环境，已加入下载队列')
    }
  } finally {
    processing = false
  }
}

async function handleAddedFavorites(tracks: Track[]): Promise<void> {
  const candidates = tracks.filter((track) => track && track.source && track.source !== 'local')
  if (!candidates.length) return
  let queued = 0
  for (const track of candidates) {
    if (hasActiveOrCompletedDownload(track)) continue
    const key = favoriteKey(track)
    if (pendingKeys.has(key)) continue
    pending.push({ key, track, addedAt: Date.now() })
    pendingKeys.add(key)
    queued++
  }
  if (!queued) return
  await persistPending()
  const status = await getNetworkStatus()
  currentNetwork = status
  if (status.wifi) {
    // WiFi 下立即自动下载，不额外弹提示（收藏按钮本身已有提示）
    await processPending(false)
  } else {
    toast.info('已收藏', '当前不是 WiFi 环境，连接 WiFi 后将自动下载到本地')
  }
}

function bindFavoritesSubscription(): void {
  useLibraryStore.subscribe((state, prev) => {
    if (state.favorites === prev.favorites) return
    const nextFavorites = state.favorites || []

    // 取消收藏的歌曲不再自动下载
    if (pending.length) {
      const before = pending.length
      pending = pending.filter((item) => nextFavorites.some((fav) => isSameTrack(fav, item.track)))
      if (pending.length !== before) {
        pendingKeys = new Set(pending.map((item) => item.key))
        void persistPending()
      }
    }
  })
}

function bindFavoriteEvents(): void {
  if (typeof window === 'undefined') return
  // 只响应用户主动收藏（toggleFavorite / addFavorites 派发的事件）；
  // 云同步、启动恢复、自动清洗引起的 favorites 数组变化绝不触发自动下载。
  window.addEventListener(FAVORITE_ADDED_EVENT, (event) => {
    const detail = (event as CustomEvent<{ tracks?: Track[] }>).detail
    const tracks = Array.isArray(detail?.tracks) ? detail!.tracks! : []
    if (tracks.length) void handleAddedFavorites(tracks).catch(() => undefined)
  })
}

function bindLifecycle(): void {
  const refresh = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    void getNetworkStatus()
      .then((status) => {
        currentNetwork = status
        if (status.wifi) return processPending(true)
        return undefined
      })
      .catch(() => undefined)
  }
  try {
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
  } catch {
    // ignore
  }
  try {
    void Network.addListener('networkStatusChange', (status) => {
      const prev = currentNetwork
      currentNetwork = normalizeStatus(status)
      if (currentNetwork.wifi) {
        void processPending(true)
      } else if (prev.wifi && !currentNetwork.connected) {
        // 离开 WiFi 后新收藏会继续进入待下载队列，等下次 WiFi 自动触发
      }
    }).catch(() => undefined)
  } catch {
    // 插件不可用时依赖前台刷新兜底
  }
}

/**
 * 仅 Android 端启用：
 * - WiFi 下新收藏歌曲自动按默认下载音质加入下载队列；
 * - 移动网络/离线时先持久化到待下载队列，不主动消耗流量，切回 WiFi 或回到前台后自动下载。
 */
export async function initFavoriteAutoDownload(): Promise<void> {
  if (!isMobileApp() || initialized) return
  initialized = true
  await discardLegacyPending()
  bindFavoritesSubscription()
  bindFavoriteEvents()
  bindLifecycle()
  void getNetworkStatus()
    .then((status) => {
      currentNetwork = status
    })
    .catch(() => undefined)
}
