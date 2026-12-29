import { Preferences } from '@capacitor/preferences'
import type { DownloadQuality, DownloadTask, PlayUrlResult, Track } from '@shared/types'
import { mobileApi } from './api'
import { PulqueNative, type NativeDownloadInfo } from './native'

interface MobileTask extends DownloadTask {
  nativeId?: number
  localUri?: string
  retriedFresh?: boolean
  notifiedComplete?: boolean
}

const STORAGE_KEY = 'qiyin_downloads'
const ACTIVE = new Set(['queued', 'resolving', 'downloading', 'processing'])
let tasks: MobileTask[] = []
let loaded = false
let pollTimer: ReturnType<typeof setInterval> | null = null
let persistTimer: ReturnType<typeof setTimeout> | null = null
const changeListeners = new Set<(tasks: DownloadTask[]) => void>()
const completeListeners = new Set<(task: DownloadTask) => void>()
const speedState = new Map<string, { bytes: number; time: number }>()

function cloneTask(task: MobileTask): DownloadTask {
  const { nativeId, localUri, retriedFresh, notifiedComplete, ...rest } = task
  return { ...rest, track: { ...task.track } }
}

function emit(): void {
  const list = tasks.map(cloneTask).sort((a, b) => b.createdAt - a.createdAt)
  for (const cb of changeListeners) {
    try {
      cb(list)
    } catch {
      // ignore
    }
  }
}

function schedulePersist(): void {
  if (persistTimer) return
  persistTimer = setTimeout(() => {
    persistTimer = null
    persistNow()
  }, 400)
}

function persistNow(): void {
  Preferences.set({ key: STORAGE_KEY, value: JSON.stringify(tasks) }).catch(() => undefined)
}

async function loadTasks(): Promise<void> {
  if (loaded) return
  loaded = true
  try {
    const { value } = await Preferences.get({ key: STORAGE_KEY })
    if (value) {
      const parsed = JSON.parse(value) as MobileTask[]
      tasks = Array.isArray(parsed) ? parsed : []
    }
  } catch {
    tasks = []
  }
  for (const t of tasks) {
    t.speed = 0
    if (t.status === 'resolving' || t.status === 'processing') {
      t.status = 'paused'
      t.error = '上次下载已中断，点击继续'
    }
  }
}

function sanitizeFileName(input: string): string {
  let name = (input || '未知歌曲')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
  if (!name) name = '未知歌曲'
  if (name.length > 100) name = name.slice(0, 100).trim()
  return name
}

function extFromType(type?: string): string | null {
  const t = (type || '').toLowerCase()
  if (!t) return null
  if (t.includes('flac')) return '.flac'
  if (t.includes('mpeg') || t === 'mp3') return '.mp3'
  if (t.includes('mp4') || t.includes('m4a') || t.includes('aac')) return '.m4a'
  if (t.includes('ogg') || t.includes('opus')) return '.ogg'
  if (t.includes('wav')) return '.wav'
  return null
}

function extFromUrl(url: string): string | null {
  try {
    const ext = new URL(url).pathname.toLowerCase().match(/\.(mp3|flac|m4a|aac|ogg|opus|wav)$/)
    return ext ? ext[0] : null
  } catch {
    return null
  }
}

function guessExt(resolved: PlayUrlResult): string {
  return extFromType(resolved.type) || extFromUrl(resolved.url) || (resolved.br >= 740 ? '.flac' : '.mp3')
}

function mimeFromName(name: string): string {
  const ext = name.toLowerCase().split('.').pop() || ''
  if (ext === 'flac') return 'audio/flac'
  if (ext === 'm4a') return 'audio/mp4'
  if (ext === 'ogg' || ext === 'opus') return 'audio/ogg'
  if (ext === 'wav') return 'audio/wav'
  return 'audio/mpeg'
}

function startPolling(): void {
  if (pollTimer) return
  pollTimer = setInterval(() => {
    reconcile().catch(() => undefined)
  }, 900)
}

function stopPollingIfIdle(): void {
  if (tasks.some((t) => t.nativeId && (ACTIVE.has(t.status) || t.status === 'paused'))) return
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

function markCompleted(task: MobileTask): void {
  task.status = 'completed'
  task.progress = 100
  task.completedAt = Date.now()
  task.speed = 0
  task.eta = 0
  task.error = undefined
  if (!task.notifiedComplete) {
    task.notifiedComplete = true
    const snapshot = cloneTask(task)
    for (const cb of completeListeners) {
      try {
        cb(snapshot)
      } catch {
        // ignore
      }
    }
  }
}

async function reconcile(): Promise<void> {
  await loadTasks()
  const activeWithNative = tasks.filter((t) => t.nativeId && (ACTIVE.has(t.status) || t.status === 'paused'))
  if (!activeWithNative.length) {
    stopPollingIfIdle()
    return
  }
  let result: { items: NativeDownloadInfo[] }
  try {
    result = await PulqueNative.queryDownloads()
  } catch {
    return
  }
  const map = new Map<number, NativeDownloadInfo>()
  for (const item of result.items || []) map.set(item.id, item)
  let changed = false
  for (const task of tasks) {
    if (!task.nativeId) continue
    const info = map.get(task.nativeId)
    if (!info) {
      if (ACTIVE.has(task.status)) {
        task.status = 'error'
        task.error = '系统下载任务已丢失，请重试'
        task.speed = 0
        changed = true
      }
      continue
    }
    const prevStatus = task.status
    if (info.localUri) task.localUri = info.localUri
    if (info.localPath) task.filePath = info.localPath
    if (info.totalBytes > 0) task.totalBytes = info.totalBytes
    if (info.receivedBytes >= 0) task.receivedBytes = info.receivedBytes
    if (info.totalBytes > 0) task.progress = Math.min(99.9, (info.receivedBytes / info.totalBytes) * 100)
    const now = Date.now()
    const prev = speedState.get(task.id)
    if (info.status === 'running') {
      task.status = 'downloading'
      if (prev && now > prev.time) {
        const dt = (now - prev.time) / 1000
        if (dt >= 0.5) {
          task.speed = Math.max(0, (info.receivedBytes - prev.bytes) / dt)
          speedState.set(task.id, { bytes: info.receivedBytes, time: now })
        }
      } else {
        speedState.set(task.id, { bytes: info.receivedBytes, time: now })
      }
      if (task.totalBytes > 0 && task.speed > 0) {
        task.eta = Math.max(0, (task.totalBytes - task.receivedBytes) / task.speed)
      }
      if (prevStatus !== 'downloading') changed = true
    } else if (info.status === 'pending') {
      task.status = 'queued'
      if (prevStatus !== 'queued') changed = true
    } else if (info.status === 'paused') {
      const reason = info.reason || 0
      const waitingRetry = reason === 1006 || reason === 1007 || reason === 1008
      if (info.totalBytes > 0 && info.receivedBytes >= info.totalBytes) {
        task.receivedBytes = info.totalBytes
        task.totalBytes = info.totalBytes
        markCompleted(task)
        changed = true
      } else if (waitingRetry) {
        task.status = 'queued'
        task.error = '网络波动，等待系统重试…'
      } else {
        task.status = 'paused'
        task.error = '系统下载暂停，点击继续下载'
        task.speed = 0
        task.eta = undefined
      }
      if (prevStatus !== task.status) changed = true
    } else if (info.status === 'successful') {
      task.receivedBytes = info.totalBytes || task.receivedBytes
      task.totalBytes = info.totalBytes || task.totalBytes
      markCompleted(task)
      changed = true
    } else if (info.status === 'failed') {
      const reason = info.reason || 0
      const retryable = (reason >= 400 && reason < 600) || reason === 1001 || reason === 1004 || reason === 1008
      if (retryable && !task.retriedFresh) {
        task.retriedFresh = true
        const oldNativeId = task.nativeId
        task.nativeId = undefined
        if (oldNativeId) PulqueNative.removeDownload({ id: oldNativeId }).catch(() => undefined)
        task.status = 'resolving'
        task.error = undefined
        task.progress = 0
        task.receivedBytes = 0
        task.totalBytes = 0
        changed = true
        runTask(task).catch(() => undefined)
      } else {
        task.status = 'error'
        task.error = `系统下载失败（原因码 ${reason || '未知'}）`
        task.speed = 0
        task.eta = undefined
        changed = true
      }
    }
  }
  if (changed) {
    emit()
    schedulePersist()
  }
  stopPollingIfIdle()
}

async function runTask(task: MobileTask): Promise<void> {
  try {
    const resolved = await mobileApi.playUrl(task.track, task.quality, true)
    if (task.status !== 'resolving') return
    if (resolved.trial) throw new Error('该歌曲仅提供试听片段，无法下载完整版')
    task.resolvedTrack = resolved.resolvedTrack
    const ext = guessExt(resolved)
    const base = sanitizeFileName(`${(task.track.artist || []).join('、') || '未知歌手'} - ${task.track.name}`)
    const headers: Record<string, string> = {
      Referer:
        task.track.source === 'joox'
          ? 'https://www.joox.com/'
          : task.track.source === 'flac'
            ? 'https://www.kuwo.cn/'
            : 'https://music.163.com/'
    }
    const enqueued = await PulqueNative.enqueueDownload({ url: resolved.url, fileName: `${base}${ext}`, headers })
    if (task.status !== 'resolving') {
      PulqueNative.removeDownload({ id: enqueued.id }).catch(() => undefined)
      return
    }
    task.nativeId = enqueued.id
    task.fileName = enqueued.fileName
    task.actualBr = resolved.br
    task.fallback = resolved.fallback
    task.status = 'downloading'
    task.error = undefined
    task.progress = 0
    task.receivedBytes = 0
    task.totalBytes = 0
    task.speed = 0
    speedState.set(task.id, { bytes: 0, time: Date.now() })
    emit()
    schedulePersist()
    startPolling()
    setTimeout(() => reconcile().catch(() => undefined), 500)
  } catch (err: any) {
    if (task.status === 'resolving') {
      task.status = 'error'
      task.error = String(err?.message || err || '下载失败')
      task.speed = 0
      emit()
      schedulePersist()
    }
  }
}

export const mobileDownloads = {
  async list(): Promise<DownloadTask[]> {
    await loadTasks()
    await reconcile().catch(() => undefined)
    return tasks.map(cloneTask).sort((a, b) => b.createdAt - a.createdAt)
  },

  async add(track: Track, quality: DownloadQuality): Promise<DownloadTask> {
    await loadTasks()
    if (track.source === 'local') throw new Error('本地歌曲无需下载')
    const existing = tasks.find(
      (t) => t.track.id === track.id && t.quality === quality && (t.status === 'completed' || ACTIVE.has(t.status) || t.status === 'paused' || t.status === 'error')
    )
    if (existing) {
      if (existing.status === 'completed') return cloneTask(existing)
      if (existing.status === 'paused' || existing.status === 'error') {
        await this.resume(existing.id)
        return cloneTask(existing)
      }
      return cloneTask(existing)
    }
    const task: MobileTask = {
      id: `dl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      track: { ...track, artist: [...(track.artist || [])], url_id: track.url_id || track.id, lyric_id: track.lyric_id || track.id },
      quality,
      status: 'resolving',
      progress: 0,
      receivedBytes: 0,
      totalBytes: 0,
      speed: 0,
      createdAt: Date.now()
    }
    tasks.unshift(task)
    emit()
    schedulePersist()
    runTask(task).catch(() => undefined)
    return cloneTask(task)
  },

  async addMany(tracks: Track[], quality: DownloadQuality): Promise<number> {
    let count = 0
    for (const track of tracks) {
      try {
        await this.add(track, quality)
        count++
      } catch {
        // skip
      }
    }
    return count
  },

  async pause(id: string): Promise<void> {
    await loadTasks()
    const task = tasks.find((t) => t.id === id)
    if (!task) return
    if (task.nativeId) {
      await PulqueNative.removeDownload({ id: task.nativeId }).catch(() => undefined)
      task.nativeId = undefined
    }
    task.status = 'paused'
    task.speed = 0
    task.eta = undefined
    task.error = undefined
    emit()
    schedulePersist()
    stopPollingIfIdle()
  },

  async resume(id: string): Promise<void> {
    await loadTasks()
    const task = tasks.find((t) => t.id === id)
    if (!task) return
    if (task.status !== 'paused' && task.status !== 'error') return
    task.status = 'resolving'
    task.error = undefined
    task.progress = 0
    task.receivedBytes = 0
    task.totalBytes = 0
    task.speed = 0
    task.eta = undefined
    task.nativeId = undefined
    task.retriedFresh = false
    task.notifiedComplete = false
    emit()
    schedulePersist()
    runTask(task).catch(() => undefined)
  },

  async cancel(id: string): Promise<void> {
    await loadTasks()
    const task = tasks.find((t) => t.id === id)
    if (!task) return
    if (task.nativeId) await PulqueNative.removeDownload({ id: task.nativeId }).catch(() => undefined)
    tasks = tasks.filter((t) => t.id !== id)
    emit()
    schedulePersist()
    stopPollingIfIdle()
  },

  async remove(id: string, deleteFile = false): Promise<void> {
    await loadTasks()
    const task = tasks.find((t) => t.id === id)
    if (!task) return
    if (task.nativeId) await PulqueNative.removeDownload({ id: task.nativeId }).catch(() => undefined)
    if (deleteFile) {
      await PulqueNative.deleteFile({ path: task.filePath, uri: task.localUri }).catch(() => undefined)
    }
    tasks = tasks.filter((t) => t.id !== id)
    emit()
    schedulePersist()
    stopPollingIfIdle()
  },

  async clearCompleted(): Promise<void> {
    await loadTasks()
    tasks = tasks.filter((t) => t.status !== 'completed')
    emit()
    schedulePersist()
  },

  async openFolder(id: string): Promise<void> {
    await loadTasks()
    const task = tasks.find((t) => t.id === id)
    if (task && (task.localUri || task.filePath)) {
      await PulqueNative.openDownloadedFile({ uri: task.localUri, path: task.filePath, mime: mimeFromName(task.fileName || '') }).catch(() => undefined)
    } else {
      await PulqueNative.openFolder({ path: 'Music/谱雀音乐' }).catch(() => undefined)
    }
  },

  async openFile(id: string): Promise<void> {
    await loadTasks()
    const task = tasks.find((t) => t.id === id)
    if (task && (task.localUri || task.filePath)) {
      await PulqueNative.openDownloadedFile({ uri: task.localUri, path: task.filePath, mime: mimeFromName(task.fileName || '') }).catch(() => undefined)
    }
  },

  onChanged(cb: (tasks: DownloadTask[]) => void): () => void {
    changeListeners.add(cb)
    return () => changeListeners.delete(cb)
  },

  onCompleted(cb: (task: DownloadTask) => void): () => void {
    completeListeners.add(cb)
    return () => completeListeners.delete(cb)
  }
}
