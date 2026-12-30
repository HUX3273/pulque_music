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
const MAX_PENDING = 500
const MAX_PENDING_CHARS = 1_200_000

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

async function loadPending(): Promise<void> {
  try {
    const { value } = await Preferences.get({ key: PENDING_PREF_KEY })
    const parsed = value ? JSON.parse(value) : []
    if (!Array.isArray(parsed)) return
    const seen = new Set<string>()
    const list: PendingFavorite[] = []
    for (const item of parsed.slice(0, MAX_PENDING)) {
      const track = item?.track as Track | undefined
      if (!track || !track.source || !track.id || track.source === 'local') continue
      const key = typeof item?.key === 'string' && item.key ? item.key : favoriteKey(track)
      if (seen.has(key)) continue
      seen.add(key)
      list.push({
        key,
        track,
        addedAt: Number(item?.addedAt) || Date.now()
      })
    }
    pending = list
    pendingKeys = seen
  } catch {
    // 忽略损坏的待下载记录
  }
}

async function persistPending(): Promise<void> {
  try {
    if (!pending.length) {
      await Preferences.remove({ key: PENDING_PREF_KEY }).catch(() => undefined)
      return
    }
    let list = [...pending].sort((a, b) => a.addedAt - b.addedAt).slice(-MAX_PENDING)
    let value = JSON.stringify(list)
    while (value.length > MAX_PENDING_CHARS && list.length > 1) {
      list = list.slice(Math.ceil(list.length / 2))
      value = JSON.stringify(list)
    }
    const validKeys = new Set(list.map((item) => item.key))
    pending = pending.filter((item) => validKeys.has(item.key))
    pendingKeys = validKeys
    await Preferences.set({ key: PENDING_PREF_KEY, value }).catch(() => undefined)
  } catch {
    // 本地存储失败时保留内存队列，本次运行内仍会在 WiFi 下自动下载
  }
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
    const prevFavorites = prev.favorites || []

    // 取消收藏的歌曲不再自动下载
    if (pending.length) {
      const before = pending.length
      pending = pending.filter((item) => nextFavorites.some((fav) => isSameTrack(fav, item.track)))
      if (pending.length !== before) {
        pendingKeys = new Set(pending.map((item) => item.key))
        void persistPending()
      }
    }

    const prevKeys = new Set(prevFavorites.map(favoriteKey))
    const added = nextFavorites.filter((track) => !prevKeys.has(favoriteKey(track)))
    if (added.length) {
      void handleAddedFavorites(added).catch(() => undefined)
    }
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
  await loadPending()
  bindFavoritesSubscription()
  bindLifecycle()
  void getNetworkStatus()
    .then((status) => {
      currentNetwork = status
      if (status.wifi && pending.length) void processPending(true)
    })
    .catch(() => undefined)
}
