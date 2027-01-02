import { Preferences } from '@capacitor/preferences'
import { Network, type ConnectionStatus } from '@capacitor/network'
import type { DownloadQuality, Track } from '@shared/types'
import { useLibraryStore } from '@/store/library'
import { useDownloadsStore } from '@/store/downloads'
import { useSettingsStore } from '@/store/settings'
import { toast } from '@/store/toast'
import { createTrackMatchIndex, favoriteKey, findLocalTrackByDownloadSource, findLocalTrackForOnline, localTrackSourceRelation } from '@/lib/localSync'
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
let rerunRequested = false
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

function removePendingKeys(keys: Set<string>): void {
  if (!keys.size) return
  pending = pending.filter((item) => !keys.has(item.key))
  for (const key of keys) pendingKeys.delete(key)
}

function trackIdKey(track: Track): string {
  return `${track.source || ''}:${String(track.id ?? '')}`
}

/**
 * 一次性构建“已在下载队列/已完成/本地已存在”的快速判定器，
 * 避免批量收藏数百首时对每首歌反复全量扫描任务列表和本地曲库。
 */
function buildPresenceChecker(): (track: Track) => boolean {
  const tasks = useDownloadsStore.getState().tasks || []
  const localTracks = useLibraryStore.getState().localTracks || []
  const active = new Set(['queued', 'resolving', 'downloading', 'processing'])
  const taskKeys = new Set<string>()
  for (const task of tasks) {
    if (!task) continue
    if (!active.has(task.status) && task.status !== 'completed') continue
    // 任务实际下载来源：解析回退后的 resolvedTrack 优先；不能用请求曲目误代表实际已下载/下载中的来源
    const actual = task.resolvedTrack || task.track
    if (actual) taskKeys.add(trackIdKey(actual))
  }
  return (track: Track) => {
    if (!track) return true
    if (taskKeys.has(trackIdKey(track))) return true
    const online = (track as any).online
    if (online && online.id != null && taskKeys.has(`${online.source || ''}:${String(online.id)}`)) return true
    // 本地已有精确同来源文件（downloadSource/旧 online 引用）才视为已存在；同曲不同来源不能阻止自动下载
    if (localTracks.length) {
      if (findLocalTrackByDownloadSource(track, localTracks)) return true
      const metadataMatch = findLocalTrackForOnline(track, localTracks)
      if (metadataMatch && localTrackSourceRelation(metadataMatch, track) !== 'different') return true
    }
    return false
  }
}

async function processPending(notify: boolean): Promise<void> {
  if (!initialized || processing || !pending.length) return
  processing = true
  let started = 0
  try {
    const status = await getNetworkStatus()
    currentNetwork = status
    if (!status.wifi) return
    const isPresent = buildPresenceChecker()
    const quality = (useSettingsStore.getState().settings.defaultQuality || 320) as DownloadQuality
    const eligible: Track[] = []
    const doneKeys = new Set<string>()
    for (const item of [...pending]) {
      const track = item.track
      if (!track || track.source === 'local' || isPresent(track)) {
        doneKeys.add(item.key)
        continue
      }
      eligible.push(track)
      doneKeys.add(item.key)
    }
    if (eligible.length) {
      try {
        started = await useDownloadsStore.getState().addMany(eligible, quality)
      } catch {
        // 整批入队失败时保留在待下载队列，下次切回 WiFi / 回到前台时重试
        return
      }
    }
    removePendingKeys(doneKeys)
    await persistPending()
    if (notify && started > 0) {
      toast.success(`已自动下载 ${started} 首收藏歌曲`, '当前为 WiFi 环境，已加入下载队列')
    }
  } finally {
    processing = false
    if (rerunRequested) {
      rerunRequested = false
      if (pending.length) void processPending(false)
    }
  }
}

async function processAddedFavorites(tracks: Track[]): Promise<void> {
  const candidates = tracks.filter((track) => track && track.source && track.source !== 'local')
  if (!candidates.length) return
  const isPresent = buildPresenceChecker()
  let queued = 0
  for (const track of candidates) {
    if (isPresent(track)) continue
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
    if (processing) {
      rerunRequested = true
      return
    }
    // WiFi 下立即自动下载，不额外弹提示（收藏按钮本身已有提示）
    await processPending(false)
  } else {
    toast.info('已收藏', '当前不是 WiFi 环境，连接 WiFi 后将自动下载到本地')
  }
}

function handleAddedFavorites(tracks: Track[]): void {
  // 从收藏点击事件里脱钩，即使一次全选 800 首也不阻塞按钮响应与页面渲染
  window.setTimeout(() => {
    void processAddedFavorites(tracks).catch(() => undefined)
  }, 0)
}

function bindFavoritesSubscription(): void {
  useLibraryStore.subscribe((state, prev) => {
    if (state.favorites === prev.favorites) return
    const nextFavorites = state.favorites || []

    // 取消收藏的歌曲不再自动下载
    if (pending.length) {
      const before = pending.length
      const favoriteIndex = createTrackMatchIndex(nextFavorites)
      pending = pending.filter((item) => favoriteIndex.has(item.track))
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
    if (tracks.length) handleAddedFavorites(tracks)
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
