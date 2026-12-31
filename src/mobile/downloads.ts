import { Preferences } from '@capacitor/preferences'
import type { DownloadQuality, DownloadTask, PlayUrlResult, Track } from '@shared/types'
import { INSTRUMENTAL_LYRICS_TEXT, isInstrumentalTrack } from '@shared/instrumental'
import { mobileApi } from './api'
import { PulqueNative, type NativeDownloadInfo } from './native'

interface MobileTask extends DownloadTask {
  nativeId?: number
  localUri?: string
  retriedFresh?: boolean
  notifiedComplete?: boolean
  tagging?: boolean
  tagged?: boolean
  nativeRetries?: number
  queuedSince?: number
}

const STORAGE_KEY = 'qiyin_downloads'
const ACTIVE = new Set(['queued', 'resolving', 'downloading', 'processing'])
let tasks: MobileTask[] = []
let loaded = false
let pollTimer: ReturnType<typeof setInterval> | null = null
let persistTimer: ReturnType<typeof setTimeout> | null = null
let queueRunning = false
let pumpAgain = false
const changeListeners = new Set<(tasks: DownloadTask[]) => void>()
const completeListeners = new Set<(task: DownloadTask) => void>()
const speedState = new Map<string, { bytes: number; time: number }>()

function cloneTask(task: MobileTask): DownloadTask {
  const { nativeId, localUri, retriedFresh, notifiedComplete, tagging, tagged, nativeRetries, queuedSince, ...rest } = task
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
  const serialized = tasks.map((t) => ({ ...t, tagging: undefined, tagged: undefined }))
  Preferences.set({ key: STORAGE_KEY, value: JSON.stringify(serialized) }).catch(() => undefined)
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
    t.tagging = false
    if (t.status === 'resolving' || t.status === 'processing') {
      t.status = 'paused'
      t.tagged = false
      t.error = '上次下载已中断，点击继续'
    }
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve(fallback)
    }, ms)
    promise
      .then((value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      })
      .catch(() => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(fallback)
      })
  })
}

async function readSettings(): Promise<any> {
  try {
    const api = (window as any).pulque
    if (!api?.store?.get) return null
    return await api.store.get('settings')
  } catch {
    return null
  }
}

function isSlotActive(task: MobileTask): boolean {
  if (task.status === 'resolving' || task.status === 'processing') return true
  if (task.status === 'downloading') return true
  if (task.status === 'queued' && task.nativeId) return true
  return false
}

async function pumpQueue(): Promise<void> {
  if (queueRunning) {
    pumpAgain = true
    return
  }
  queueRunning = true
  try {
    await loadTasks()
    const settings = await readSettings()
    const limit = Math.max(1, Math.min(4, Number(settings?.downloadConcurrency || 2)))
    let active = tasks.filter(isSlotActive).length
    const waiting = tasks
      .filter((t) => t.status === 'queued' && !t.nativeId)
      .sort((a, b) => a.createdAt - b.createdAt)
    let changed = false
    for (const task of waiting) {
      if (active >= limit) break
      task.status = 'resolving'
      task.error = undefined
      task.speed = 0
      active++
      changed = true
      runTask(task).catch(() => undefined)
    }
    if (changed) {
      emit()
      schedulePersist()
      startPolling()
    }
  } finally {
    queueRunning = false
    if (pumpAgain) {
      pumpAgain = false
      pumpQueue().catch(() => undefined)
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

async function completeWithTags(task: MobileTask): Promise<void> {
  if (task.tagging || task.tagged) return
  task.tagged = true
  const settings = await readSettings()
  const wantCover = settings?.embedCover !== false
  const wantLyric = settings?.embedLyrics !== false
  const finish = () => {
    task.tagging = false
    markCompleted(task)
    emit()
    schedulePersist()
    pumpQueue().catch(() => undefined)
  }
  if (!wantCover && !wantLyric) {
    // 即使关闭封面/歌词内嵌，也仍写入歌名/歌手/专辑标签，避免本地音乐显示下载源里错误的元数据
  }
  if (!task.filePath || !/\.mp3$/i.test(task.filePath)) {
    task.tagError = '当前音频格式暂不支持写入标签'
    finish()
    return
  }
  task.tagging = true
  task.status = 'processing'
  emit()
  schedulePersist()
  try {
    const track = task.resolvedTrack || task.track
    let coverUrl = ''
    if (wantCover) {
      // 默认直接使用音源自带图片；只有音源没有封面时才回退单源 pic 接口，不再自动多源换优
      coverUrl = track.pic || ''
      if (!coverUrl) {
        coverUrl = (await withTimeout(mobileApi.pic(track, 500).catch(() => null), 4500, null)) || ''
      }
    }
    let lyric = ''
    if (wantLyric) {
      const res = await withTimeout(
        mobileApi.lyricFast(track).catch(() => ({ lyric: '', tlyric: '' })),
        4500,
        { lyric: '', tlyric: '' }
      )
      lyric = res?.lyric || ''
      if (!lyric && isInstrumentalTrack(track)) lyric = INSTRUMENTAL_LYRICS_TEXT
    }
    // 始终写入标题/歌手/专辑，修复下载源内嵌标签乱码或错位的问题
    const res: any = await PulqueNative.embedTags({
      path: task.filePath,
      title: track.name,
      artist: (track.artist || []).join(' / '),
      album: track.album || '',
      coverUrl,
      lyric
    })
    task.coverEmbedded = Boolean(wantCover && res?.cover)
    task.lyricsEmbedded = Boolean(wantLyric && res?.lyric)
    if (res?.warning) task.tagError = String(res.warning)
  } catch (err: any) {
    task.tagError = String(err?.message || err || '写入标签失败')
  } finally {
    finish()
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
    if (task.status === 'completed') continue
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
      if (!task.queuedSince) task.queuedSince = now
      if (Date.now() - task.queuedSince > 20_000 && (task.nativeRetries || 0) < 2) {
        const oldNativeId = task.nativeId
        task.nativeId = undefined
        task.queuedSince = undefined
        task.nativeRetries = (task.nativeRetries || 0) + 1
        if (oldNativeId) PulqueNative.removeDownload({ id: oldNativeId }).catch(() => undefined)
        task.status = 'queued'
        task.error = undefined
        task.speed = 0
        task.eta = undefined
        changed = true
      } else if (prevStatus !== 'queued') changed = true
    } else if (info.status === 'paused') {
      const reason = info.reason || 0
      if (info.totalBytes > 0 && info.receivedBytes >= info.totalBytes) {
        task.receivedBytes = info.totalBytes
        task.totalBytes = info.totalBytes
        if (!task.tagged && !task.tagging) completeWithTags(task).catch(() => undefined)
        else if (!task.tagging) markCompleted(task)
        changed = true
      } else if ((task.nativeRetries || 0) < 2) {
        const oldNativeId = task.nativeId
        task.nativeId = undefined
        task.queuedSince = undefined
        task.nativeRetries = (task.nativeRetries || 0) + 1
        if (oldNativeId) PulqueNative.removeDownload({ id: oldNativeId }).catch(() => undefined)
        task.status = 'queued'
        task.error = undefined
        task.progress = 0
        task.receivedBytes = 0
        task.totalBytes = 0
        task.speed = 0
        task.eta = undefined
        changed = true
      } else {
        task.status = 'error'
        task.error = `系统下载暂停（原因码 ${reason || '未知'}），请重试`
        task.speed = 0
        task.eta = undefined
        changed = true
      }
    } else if (info.status === 'successful') {
      task.receivedBytes = info.totalBytes || task.receivedBytes
      task.totalBytes = info.totalBytes || task.totalBytes
      if (!task.tagged && !task.tagging) {
        completeWithTags(task).catch(() => undefined)
      } else if (!task.tagging) {
        markCompleted(task)
      }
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
        pumpQueue().catch(() => undefined)
      }
    }
  }
  if (changed) {
    emit()
    schedulePersist()
    pumpQueue().catch(() => undefined)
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
      ...(resolved.headers || {}),
      Referer:
        resolved.headers?.Referer ||
        (task.track.source === 'joox'
          ? 'https://www.joox.com/'
          : task.track.source === 'flac' || task.track.source === 'musicfree'
            ? 'https://www.kuwo.cn/'
            : 'https://music.163.com/')
    }
    const enqueued = await PulqueNative.enqueueDownload({ url: resolved.url, fileName: `${base}${ext}`, headers })
    if (task.status !== 'resolving') {
      PulqueNative.removeDownload({ id: enqueued.id }).catch(() => undefined)
      pumpQueue().catch(() => undefined)
      return
    }
    task.nativeId = enqueued.id
    task.fileName = enqueued.fileName
    task.actualBr = resolved.br
    task.fallback = resolved.fallback
    task.status = 'downloading'
    task.queuedSince = Date.now()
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
    pumpQueue().catch(() => undefined)
  }
}

export const mobileDownloads = {
  async list(): Promise<DownloadTask[]> {
    await loadTasks()
    await reconcile().catch(() => undefined)
    pumpQueue().catch(() => undefined)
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
      status: 'queued',
      progress: 0,
      receivedBytes: 0,
      totalBytes: 0,
      speed: 0,
      createdAt: Date.now()
    }
    tasks.unshift(task)
    emit()
    schedulePersist()
    pumpQueue().catch(() => undefined)
    return cloneTask(task)
  },

  async addMany(tracks: Track[], quality: DownloadQuality): Promise<number> {
    await loadTasks()
    let count = 0
    for (const track of tracks) {
      try {
        if (track.source === 'local') continue
        const existing = tasks.find(
          (t) => t.track.id === track.id && t.quality === quality && t.status !== 'error' && t.status !== 'paused'
        )
        if (existing) continue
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
    pumpQueue().catch(() => undefined)
  },

  async resume(id: string): Promise<void> {
    await loadTasks()
    const task = tasks.find((t) => t.id === id)
    if (!task) return
    const resumable = task.status === 'paused' || task.status === 'error' || (task.status === 'queued' && !task.nativeId) || task.status === 'queued'
    if (!resumable) return
    if (task.nativeId) {
      const oldNativeId = task.nativeId
      task.nativeId = undefined
      await PulqueNative.removeDownload({ id: oldNativeId }).catch(() => undefined)
    }
    task.queuedSince = undefined
    task.nativeRetries = 0
    task.status = 'queued'
    task.error = undefined
    task.progress = 0
    task.receivedBytes = 0
    task.totalBytes = 0
    task.speed = 0
    task.eta = undefined
    task.nativeId = undefined
    task.retriedFresh = false
    task.notifiedComplete = false
    task.tagged = false
    task.tagging = false
    emit()
    schedulePersist()
    pumpQueue().catch(() => undefined)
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
    pumpQueue().catch(() => undefined)
  },

  async remove(id: string, deleteFile = false): Promise<void> {
    await loadTasks()
    const task = tasks.find((t) => t.id === id)
    if (!task) return
    if (task.nativeId) await PulqueNative.removeDownload({ id: task.nativeId }).catch(() => undefined)
    const shouldDelete = deleteFile || task.status !== 'completed'
    if (shouldDelete) {
      await PulqueNative.deleteFile({ path: task.filePath, uri: task.localUri }).catch(() => undefined)
    }
    tasks = tasks.filter((t) => t.id !== id)
    emit()
    schedulePersist()
    stopPollingIfIdle()
    pumpQueue().catch(() => undefined)
  },

  async clearCompleted(): Promise<void> {
    await loadTasks()
    tasks = tasks.filter((t) => t.status !== 'completed')
    emit()
    schedulePersist()
    pumpQueue().catch(() => undefined)
  },

  async openFolder(id: string): Promise<void> {
    await loadTasks()
    const task = tasks.find((t) => t.id === id)
    if (task && (task.localUri || task.filePath)) {
      await PulqueNative.openDownloadedFile({ uri: task.localUri, path: task.filePath, mime: mimeFromName(task.fileName || '') }).catch(() => undefined)
    } else {
      await PulqueNative.openFolder({ path: 'Music/PQ音乐' }).catch(() => undefined)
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
