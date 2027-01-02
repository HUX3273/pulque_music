import { Preferences } from '@capacitor/preferences'
import { Network } from '@capacitor/network'
import type { DownloadQuality, DownloadTask, PlayUrlResult, Track } from '@shared/types'
import { INSTRUMENTAL_LYRICS_TEXT, isInstrumentalTrack } from '@shared/instrumental'
import {
  autoRetryDelayMs,
  autoRetryStatusText,
  canAutoRetryDownload,
  exhaustedRetryError,
  isPermanentDownloadError
} from '@shared/downloadRetry'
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
  cancelled?: boolean
  /** 当前这轮下载已经自动重试过的次数（手动继续会清零） */
  autoRetries?: number
  /** 自动重试的下一次可执行时间戳，等待期间任务保持 queued，不占用并发槽 */
  nextRetryAt?: number
  /** 最近一次失败属于可恢复错误，网络恢复事件可自动重新唤醒 */
  retryableFailure?: boolean
  failedAt?: number
}

const STORAGE_KEY = 'qiyin_downloads'
const ACTIVE = new Set(['queued', 'resolving', 'downloading', 'processing'])
let tasks: MobileTask[] = []
let loaded = false
let pollTimer: ReturnType<typeof setInterval> | null = null
let persistTimer: ReturnType<typeof setTimeout> | null = null
let queueRunning = false
let pumpAgain = false
let watchdogTimer: ReturnType<typeof setInterval> | null = null
const changeListeners = new Set<(tasks: DownloadTask[]) => void>()
const completeListeners = new Set<(task: DownloadTask) => void>()
const speedState = new Map<string, { bytes: number; time: number }>()

function cloneTask(task: MobileTask): DownloadTask {
  const {
    nativeId,
    localUri,
    retriedFresh,
    notifiedComplete,
    tagging,
    tagged,
    nativeRetries,
    queuedSince,
    cancelled,
    autoRetries,
    nextRetryAt,
    retryableFailure,
    failedAt,
    ...rest
  } = task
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
  ensureQueueWatchdog()
  ensureRecoveryHooks()
  try {
    const { value } = await withTimeout(Preferences.get({ key: STORAGE_KEY }), 4000, { value: null })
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
    if (t.status === 'resolving') {
      // 解析直链阶段被打断没有文件状态损失：自动重新排队，不要求用户手动点继续
      t.status = 'queued'
      t.error = undefined
      t.nextRetryAt = undefined
      t.nativeId = undefined
      t.queuedSince = undefined
      t.progress = 0
      t.receivedBytes = 0
      t.totalBytes = 0
    } else if (t.status === 'processing') {
      t.status = 'paused'
      t.tagged = false
      t.error = '上次下载已中断，点击继续'
    }
    // 应用内直连下载任务只存在于当前进程内，重启后自动重新排队下载，不留下永远“排队中”的僵尸任务。
    if (t.nativeId !== undefined && t.nativeId < 0 && (t.status === 'downloading' || t.status === 'queued')) {
      t.nativeId = undefined
      t.status = 'queued'
      t.error = undefined
      t.progress = 0
      t.receivedBytes = 0
      t.totalBytes = 0
      t.queuedSince = undefined
      t.tagging = false
      t.tagged = false
    }
  }
  // 启动时如果还有系统下载任务在跑，立即启动轮询，避免停留在旧状态
  if (tasks.some((t) => t.nativeId && (ACTIVE.has(t.status) || t.status === 'paused'))) {
    startPolling()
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

function withTimeoutReject<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(new Error(message))
    }, ms)
    promise.then(
      (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      },
      (err) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(err)
      }
    )
  })
}

async function readSettings(): Promise<any> {
  try {
    const api = (window as any).pulque
    if (!api?.store?.get) return null
    return await withTimeout(api.store.get('settings'), 1500, null)
  } catch {
    return null
  }
}

function hasDueQueuedTask(now = Date.now()): boolean {
  return tasks.some(
    (t) => t.status === 'queued' && !t.nativeId && (!t.nextRetryAt || t.nextRetryAt <= now)
  )
}

/**
 * 下载失败/超时后自动退避重试，避免瞬时音源或网络波动把所有任务直接打成最终失败、必须手动重点。
 * 等待期间保持 queued 状态但不占并发槽，由 watchdog / 网络恢复事件重新唤醒。
 */
function scheduleAutoRetry(task: MobileTask, message: string): boolean {
  if (!isTaskCurrent(task)) return false
  const text = String(message || '下载失败')
  if (isPermanentDownloadError(text)) {
    task.status = 'error'
    task.error = text
    task.speed = 0
    task.eta = undefined
    task.nextRetryAt = undefined
    task.retryableFailure = false
    task.failedAt = Date.now()
    return false
  }
  const nextAttempt = (task.autoRetries || 0) + 1
  if (!canAutoRetryDownload(text, nextAttempt)) {
    task.status = 'error'
    task.error = exhaustedRetryError(text, task.autoRetries || 0)
    task.speed = 0
    task.eta = undefined
    task.nextRetryAt = undefined
    task.retryableFailure = true
    task.failedAt = Date.now()
    return false
  }
  const oldNativeId = task.nativeId
  task.nativeId = undefined
  if (oldNativeId) PulqueNative.removeDownload({ id: oldNativeId }).catch(() => undefined)
  task.autoRetries = nextAttempt
  // 每次自动重试都强制刷新直链，避免继续拿到已经过期或被源拒绝的旧地址
  task.retriedFresh = true
  task.nextRetryAt = Date.now() + autoRetryDelayMs(nextAttempt, Math.random() * 1500)
  task.status = 'queued'
  task.error = autoRetryStatusText(nextAttempt)
  task.progress = 0
  task.receivedBytes = 0
  task.totalBytes = 0
  task.speed = 0
  task.eta = undefined
  task.queuedSince = undefined
  task.retryableFailure = true
  task.failedAt = undefined
  return true
}

function handleTaskFailure(task: MobileTask, message: string): void {
  if (!isTaskCurrent(task)) return
  scheduleAutoRetry(task, message)
  emit()
  schedulePersist()
  pumpQueue().catch(() => undefined)
}

let recoveryHooksBound = false

function ensureRecoveryHooks(): void {
  if (recoveryHooksBound) return
  recoveryHooksBound = true
  try {
    Network.addListener('networkStatusChange', (status) => {
      if (!status?.connected) return
      autoResumeAfterReconnect()
    }).catch(() => undefined)
  } catch {
    // 非原生环境/旧版本无 Network 插件时忽略，仍由 watchdog 兜底
  }
  try {
    window.addEventListener('online', () => autoResumeAfterReconnect())
    window.addEventListener('focus', () => {
      pumpQueue().catch(() => undefined)
    })
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') pumpQueue().catch(() => undefined)
    })
  } catch {
    // ignore
  }
}

/** 网络恢复/回到前台时：正在等待退避重试的任务立即重试；刚因网络波动耗尽重试的任务给一次新的恢复机会 */
function autoResumeAfterReconnect(): void {
  if (!loaded) return
  const now = Date.now()
  const oldNativeIds: number[] = []
  let changed = false
  for (const task of tasks) {
    if (task.cancelled) continue
    if (task.status === 'queued' && !task.nativeId && task.nextRetryAt && task.nextRetryAt > now) {
      task.nextRetryAt = now
      changed = true
    } else if (
      task.status === 'error' &&
      task.retryableFailure &&
      task.failedAt &&
      now - task.failedAt <= 30 * 60_000
    ) {
      const oldId = resetTaskForQueue(task)
      if (oldId) oldNativeIds.push(oldId)
      task.error = undefined
      changed = true
    }
  }
  if (!changed) return
  emit()
  schedulePersist()
  pumpQueue().catch(() => undefined)
  for (const id of oldNativeIds) {
    PulqueNative.removeDownload({ id }).catch(() => undefined)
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
    const limit = Math.max(1, Math.min(5, Number(settings?.downloadConcurrency || 5)))
    let active = tasks.filter(isSlotActive).length
    const now = Date.now()
    const waiting = tasks
      .filter((t) => t.status === 'queued' && !t.nativeId && (!t.nextRetryAt || t.nextRetryAt <= now))
      .sort((a, b) => a.createdAt - b.createdAt)
    let changed = false
    for (const task of waiting) {
      if (active >= limit) break
      task.status = 'resolving'
      task.error = undefined
      task.nextRetryAt = undefined
      task.speed = 0
      active++
      changed = true
      runTask(task).catch(() => undefined)
    }
    if (changed) {
      emit()
      schedulePersist()
    }
    if (tasks.some((t) => t.nativeId && (ACTIVE.has(t.status) || t.status === 'paused'))) {
      startPolling()
    }
  } catch {
    // 队列调度失败不阻断后续 watchdog 重试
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
    if (loaded && !queueRunning && tasks.some((t) => t.status === 'queued' && !t.nativeId)) {
      pumpQueue().catch(() => undefined)
    }
  }, 900)
}

function ensureQueueWatchdog(): void {
  if (watchdogTimer) return
  // 兜底调度器：即使某次 pumpQueue 因异常/系统回调丢失没有继续排队，也能自动恢复推进
  watchdogTimer = setInterval(() => {
    if (!loaded || queueRunning) return
    if (!hasDueQueuedTask()) return
    pumpQueue().catch(() => undefined)
  }, 2500)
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
  // 同步占位并切到 processing，防止轮询 reconcile 在读取设置期间误判「未打标」而提前 markCompleted
  task.tagged = true
  task.tagging = true
  task.status = 'processing'
  emit()
  schedulePersist()
  const settings = await readSettings()
  const wantCover = settings?.embedCover !== false
  const wantLyric = settings?.embedLyrics !== false
  let publishedOk = false
  let publishError = ''
  try {
    if (task.filePath && /\.(mp3|m4a|mp4|aac)$/i.test(task.filePath)) {
      try {
        const track = task.resolvedTrack || task.track
        // 手动换封面优先级最高：即使解析/回退换了源，也不允许音源自带封面覆盖用户手动选定的封面
        const manualCover = task.track.manualCoverUrl || task.resolvedTrack?.manualCoverUrl || ''
        let coverUrl = ''
        if (wantCover) {
          // 默认直接使用音源自带图片；只有音源没有封面时才回退单源 pic 接口，不再自动多源换优
          coverUrl = manualCover || track.pic || ''
        }
        const coverPromise =
          wantCover && !coverUrl
            ? withTimeout(mobileApi.pic(track, 500).catch(() => null), 4500, null)
            : Promise.resolve<string | null>(null)
        const lyricPromise = wantLyric
          ? withTimeout(
              mobileApi
                .lyric(track)
                .catch(() =>
                  mobileApi.lyricFast(track).catch(() => ({ lyric: '', tlyric: '' }))
                ),
              9000,
              { lyric: '', tlyric: '' }
            )
          : Promise.resolve({ lyric: '', tlyric: '' })
        const [fallbackCover, lyricRes] = await Promise.all([coverPromise, lyricPromise])
        if (wantCover && !coverUrl && fallbackCover) coverUrl = String(fallbackCover)
        let lyric = lyricRes?.lyric || ''
        if (!lyric && isInstrumentalTrack(track)) lyric = INSTRUMENTAL_LYRICS_TEXT
        // 始终写入标题/歌手/专辑，修复下载源内嵌标签乱码或错位的问题。
        // 注意：不能给原生写标签加 JS 侧超时——超时后原生线程仍在改文件，而后续发布会并发复制/删除同一文件导致损坏。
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
      }
    } else if (task.filePath) {
      task.tagError = '当前音频格式暂不支持写入标签'
    }
    // 应用内下载先写应用私有目录（无需所有文件访问权限即可写标签），完成后发布到公共 Music 目录，
    // 旧版系统 DownloadManager 已落在公共目录的文件则直接返回原路径。
    if (task.filePath) {
      try {
        // 同样不加 JS 超时：原生发布完成后会删除应用私有目录的源文件，提前超时重试只会看到「文件不存在」。
        const published: any = await PulqueNative.publishDownloadedFile({ path: task.filePath, fileName: task.fileName })
        if (published?.path) {
          task.filePath = published.path
          if (published.uri) task.localUri = published.uri
          if (published.fileName) task.fileName = published.fileName
          publishedOk = true
        } else {
          publishError = '保存到音乐目录超时，请重试'
        }
      } catch (err: any) {
        publishError = String(err?.message || err || '保存到音乐目录失败，请重试')
      }
      if (!publishedOk && publishError) {
        task.tagError = task.tagError ? `${task.tagError}；${publishError}` : publishError
      }
    } else {
      publishError = '下载文件不存在，请重试'
    }
    // 手动换源后选择替换本地文件：等新文件成功打标并发布到音乐目录后再静默删除旧文件，
    // 旧文件删除失败时保留新旧两份，避免数据丢失。取消/删除任务或新文件发布失败时绝不动旧文件。
    if (publishedOk && task.filePath && task.replaceLocalPath && isTaskCurrent(task)) {
      const oldPath = task.replaceLocalPath
      const newPath = task.filePath
      if (newPath === oldPath) {
        task.replacedLocalPath = oldPath
        task.replaceLocalPath = undefined
      } else {
        let removed = false
        try {
          const del: any = await withTimeout(
            PulqueNative.deleteDownloadedFile({ path: oldPath }),
            10000,
            { deleted: false, exists: true }
          )
          removed = Boolean(del?.deleted) || del?.exists === false
        } catch (err: any) {
          // 删除接口异常时回退检查文件是否早已不存在
          try {
            const check: any = await withTimeout(PulqueNative.fileExists({ path: oldPath }), 3000, { exists: true })
            if (check && check.exists === false) removed = true
          } catch {
            // ignore
          }
        }
        if (removed) {
          task.replacedLocalPath = oldPath
          task.replaceLocalPath = undefined
          // 旧下载记录指向的文件已被替换，移除陈旧完成记录，仅保留本次新下载记录
          const staleIds = new Set(
            tasks
              .filter((t) => t !== task && t.status === 'completed' && t.filePath === oldPath)
              .map((t) => t.id)
          )
          if (staleIds.size) tasks = tasks.filter((t) => !staleIds.has(t.id))
        } else {
          task.replaceLocalPath = undefined
          const note = '新音源已下载，但旧本地文件删除失败，已在下载目录保留新文件'
          task.tagError = task.tagError ? `${task.tagError}；${note}` : note
        }
      }
    }
  } finally {
    task.tagging = false
    // 处理期间任务可能已被取消/删除：绝不能对已移除任务标记完成并触发“下载完成”回调
    if (isTaskCurrent(task)) {
      if (publishedOk) {
        markCompleted(task)
      } else {
        task.status = 'error'
        task.error = publishError || '保存到音乐目录失败，请重试'
        task.speed = 0
        task.eta = undefined
        task.nextRetryAt = undefined
        task.retryableFailure = false
        task.failedAt = Date.now()
      }
      emit()
      schedulePersist()
    }
    pumpQueue().catch(() => undefined)
  }
}

function markCompleted(task: MobileTask): void {
  task.status = 'completed'
  task.progress = 100
  task.completedAt = Date.now()
  task.speed = 0
  task.eta = 0
  task.error = undefined
  task.autoRetries = 0
  task.nextRetryAt = undefined
  task.retryableFailure = undefined
  task.failedAt = undefined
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
    // 已完成，或正在写入标签/发布公共目录/替换旧文件（processing）时，绝不能再被原生临时路径覆盖：
    // 否则轮询会把刚发布好的公共文件路径改回应用私有下载路径。
    if (task.status === 'completed' || task.status === 'processing' || task.tagging || task.status === 'error') continue
    const info = map.get(task.nativeId)
    if (!info) {
      if (ACTIVE.has(task.status)) {
        if (task.nativeId < 0) {
          // 进程重建后应用内直连任务不存在了，自动重新排队而不是卡死
          task.nativeId = undefined
          task.status = 'queued'
          task.error = undefined
          task.progress = 0
          task.receivedBytes = 0
          task.totalBytes = 0
          task.queuedSince = undefined
          changed = true
        } else {
          task.status = 'error'
          task.error = '系统下载任务已丢失，请重试'
          task.speed = 0
          changed = true
        }
      }
      continue
    }
    const prevStatus = task.status
    const prevProgress = task.progress || 0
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
      if (prevStatus !== 'downloading' || Math.abs(task.progress - prevProgress) >= 1) changed = true
    } else if (info.status === 'pending') {
      if (!task.queuedSince) task.queuedSince = now
      const pendingFor = now - task.queuedSince
      const stalledLegacyDm = task.nativeId > 0 && pendingFor > 3000 && task.receivedBytes <= 0
      const stalledDirect = task.nativeId < 0 && pendingFor > 10000 && task.receivedBytes <= 0
      if (stalledLegacyDm || stalledDirect) {
        // 系统 DownloadManager 在 VPN/网络未通过系统验证时会永远停在 STATUS_PENDING（表现为一直“排队中”）。
        // 迁移为应用内直连下载：撤掉旧系统任务并重新排队解析/下载。
        const oldId = task.nativeId
        task.nativeId = undefined
        task.queuedSince = undefined
        task.status = 'queued'
        task.error = undefined
        task.progress = 0
        task.receivedBytes = 0
        task.totalBytes = 0
        task.speed = 0
        task.eta = undefined
        changed = true
        PulqueNative.removeDownload({ id: oldId }).catch(() => undefined)
        continue
      }
      task.status = 'queued'
      task.error = undefined
      task.speed = 0
      task.eta = undefined
      if (prevStatus !== 'queued') changed = true
    } else if (info.status === 'paused') {
      if (info.totalBytes > 0 && info.receivedBytes >= info.totalBytes) {
        task.receivedBytes = info.totalBytes
        task.totalBytes = info.totalBytes
        if (!task.tagged && !task.tagging) completeWithTags(task).catch(() => undefined)
        else if (!task.tagging) markCompleted(task)
        changed = true
      } else if (task.nativeId > 0 && (!task.queuedSince || now - task.queuedSince > 1500)) {
        // 旧系统下载因网络等待被暂停：同样切到应用内直连下载
        const oldId = task.nativeId
        task.nativeId = undefined
        task.queuedSince = undefined
        task.status = 'queued'
        task.error = undefined
        task.progress = 0
        task.receivedBytes = 0
        task.totalBytes = 0
        task.speed = 0
        task.eta = undefined
        changed = true
        PulqueNative.removeDownload({ id: oldId }).catch(() => undefined)
        continue
      } else {
        // 网络波动/等待重试等系统级暂停由 DownloadManager 自动恢复；用户主动暂停会移除 nativeId 并置为 paused
        task.status = 'queued'
        if (!task.queuedSince) task.queuedSince = now
        task.error = undefined
        task.speed = 0
        task.eta = undefined
        if (prevStatus !== 'queued') changed = true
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
      const message = info.error ? `下载失败：${info.error}` : `系统下载失败（原因码 ${reason || '未知'}）`
      if (retryable) {
        // 与解析失败共用自动重试预算：退避后重新解析最新直链再下载，不再只重试一次就要求用户手动点
        scheduleAutoRetry(task, message)
        changed = true
      } else {
        task.status = 'error'
        task.error = message
        task.speed = 0
        task.eta = undefined
        task.nextRetryAt = undefined
        task.retryableFailure = false
        task.failedAt = Date.now()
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

function isTaskCurrent(task: MobileTask): boolean {
  return tasks.includes(task) && !task.cancelled
}

async function runTask(task: MobileTask): Promise<void> {
  try {
    // 下载解析优先复用正在播放/刚缓存的直链（不强制刷新），失败后内部会自动放宽匹配并降档重试；
    // 只有原生下载因地址过期失败后的自动重试（retriedFresh）才强制刷新所有音源。
    // 单个任务解析必须有上限，避免音源接口卡死时占满并发槽导致整个队列一直“排队中”。
    const resolved = await withTimeoutReject(
      mobileApi.resolveDownloadUrl(
        task.track,
        task.quality,
        Boolean(task.retriedFresh),
        () => !isTaskCurrent(task) || task.status !== 'resolving'
      ),
      75_000,
      '解析下载地址超时'
    )
    // 解析期间用户可能已删除/取消该任务：绝不能继续创建系统下载，避免延时后反复下载同一首歌
    if (!isTaskCurrent(task) || task.status !== 'resolving') return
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
    const enqueued = await withTimeoutReject(
      PulqueNative.enqueueDownload({ url: resolved.url, fileName: `${base}${ext}`, headers }),
      10000,
      '创建系统下载任务超时，请重试'
    )
    if (!isTaskCurrent(task) || task.status !== 'resolving') {
      // 创建系统任务期间被取消：立即撤掉刚创建的原生下载任务
      if (enqueued?.id) PulqueNative.removeDownload({ id: enqueued.id }).catch(() => undefined)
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
    task.nextRetryAt = undefined
    task.retryableFailure = undefined
    task.failedAt = undefined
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
    if (isTaskCurrent(task) && task.status === 'resolving') {
      handleTaskFailure(task, String(err?.message || err || '下载失败'))
    } else {
      pumpQueue().catch(() => undefined)
    }
  }
}

function taskKey(track: Track, quality: DownloadQuality): string {
  return `${track.source || ''}|${track.id || ''}|${quality}`
}

function newMobileTask(track: Track, quality: DownloadQuality, createdAt: number): MobileTask {
  return {
    id: `dl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    track: { ...track, artist: [...(track.artist || [])], url_id: track.url_id || track.id, lyric_id: track.lyric_id || track.id },
    quality,
    status: 'queued',
    progress: 0,
    receivedBytes: 0,
    totalBytes: 0,
    speed: 0,
    createdAt
  }
}

/** 重置任务为可重新解析状态，返回需要从系统下载管理器移除的旧 id */
function resetTaskForQueue(task: MobileTask): number | undefined {
  const oldNativeId = task.nativeId
  task.nativeId = undefined
  task.queuedSince = undefined
  task.nativeRetries = 0
  task.status = 'queued'
  task.error = undefined
  task.progress = 0
  task.receivedBytes = 0
  task.totalBytes = 0
  task.speed = 0
  task.eta = undefined
  task.retriedFresh = false
  task.notifiedComplete = false
  task.tagged = false
  task.tagging = false
  task.autoRetries = 0
  task.nextRetryAt = undefined
  task.retryableFailure = undefined
  task.failedAt = undefined
  return oldNativeId
}

export const mobileDownloads = {
  async list(): Promise<DownloadTask[]> {
    await loadTasks()
    await reconcile().catch(() => undefined)
    pumpQueue().catch(() => undefined)
    return tasks.map(cloneTask).sort((a, b) => b.createdAt - a.createdAt)
  },

  async add(
    track: Track,
    quality: DownloadQuality,
    options?: { replaceLocalPath?: string; replaceLocalTrackId?: string }
  ): Promise<DownloadTask> {
    await loadTasks()
    if (track.source === 'local') throw new Error('本地歌曲无需下载')
    const key = taskKey(track, quality)
    const replaceLocalPath = options?.replaceLocalPath ? String(options.replaceLocalPath).trim() : ''
    if (replaceLocalPath) {
      // 替换本地文件场景：即使该音源曾经下载过，也必须重新下载新资源；已有进行中的同曲任务则复用并更新替换目标
      const active = tasks.find(
        (t) => taskKey(t.track, t.quality) === key && (ACTIVE.has(t.status) || t.status === 'paused')
      )
      if (active) {
        if (active.replaceLocalPath !== replaceLocalPath || active.replaceLocalTrackId !== options?.replaceLocalTrackId) {
          active.replaceLocalPath = replaceLocalPath
          active.replaceLocalTrackId = options?.replaceLocalTrackId
          emit()
          schedulePersist()
          pumpQueue().catch(() => undefined)
        }
        return cloneTask(active)
      }
      const task = newMobileTask(track, quality, Date.now())
      task.replaceLocalPath = replaceLocalPath
      task.replaceLocalTrackId = options?.replaceLocalTrackId
      tasks.unshift(task)
      emit()
      schedulePersist()
      pumpQueue().catch(() => undefined)
      return cloneTask(task)
    }
    const existing = tasks.find((t) => taskKey(t.track, t.quality) === key)
    if (existing) {
      if (existing.status === 'completed') return cloneTask(existing)
      if (existing.status === 'paused' || existing.status === 'error') {
        await this.resume(existing.id)
        return cloneTask(existing)
      }
      if (existing.status === 'queued' && !existing.nativeId && existing.nextRetryAt) {
        // 用户再次主动点下载时不必继续等退避计时，立即恢复解析
        existing.nextRetryAt = Date.now()
        emit()
        schedulePersist()
        pumpQueue().catch(() => undefined)
      }
      return cloneTask(existing)
    }
    const task = newMobileTask(track, quality, Date.now())
    tasks.unshift(task)
    emit()
    schedulePersist()
    pumpQueue().catch(() => undefined)
    return cloneTask(task)
  },

  async addMany(tracks: Track[], quality: DownloadQuality): Promise<number> {
    await loadTasks()
    const now = Date.now()
    const existingByKey = new Map<string, MobileTask>()
    for (const t of tasks) existingByKey.set(taskKey(t.track, t.quality), t)
    const seen = new Set<string>()
    const created: MobileTask[] = []
    const oldNativeIds: number[] = []
    let count = 0
    for (const track of tracks || []) {
      if (!track || track.source === 'local') continue
      const key = taskKey(track, quality)
      if (seen.has(key)) continue
      seen.add(key)
      const existing = existingByKey.get(key)
      if (existing) {
        if (existing.status === 'paused' || existing.status === 'error') {
          const oldId = resetTaskForQueue(existing)
          if (oldId) oldNativeIds.push(oldId)
          count++
        }
        continue
      }
      const task = newMobileTask(track, quality, now)
      created.push(task)
      existingByKey.set(key, task)
      count++
    }
    if (created.length) tasks.unshift(...created)
    if (count > 0) {
      // 整批只通知一次、只落盘一次、只唤醒一次队列，避免大歌单逐首 emit 卡死主线程
      emit()
      schedulePersist()
      ensureQueueWatchdog()
      pumpQueue().catch(() => undefined)
    }
    if (oldNativeIds.length) {
      Promise.allSettled(oldNativeIds.map((id) => PulqueNative.removeDownload({ id }).catch(() => undefined))).catch(() => undefined)
    }
    return count
  },

  async pause(id: string): Promise<void> {
    await this.pauseMany([id])
  },

  async pauseMany(ids: string[]): Promise<void> {
    await loadTasks()
    const set = new Set(ids)
    const oldNativeIds: number[] = []
    let changed = false
    for (const task of tasks) {
      if (!set.has(task.id) || !ACTIVE.has(task.status)) continue
      // 正在打标/发布公共目录的任务已下载完成，跳过暂停让其正常收尾，避免发布后又被恢复流程重复下载
      if (task.status === 'processing') continue
      if (task.nativeId) {
        oldNativeIds.push(task.nativeId)
        task.nativeId = undefined
      }
      task.status = 'paused'
      task.speed = 0
      task.eta = undefined
      task.error = undefined
      task.nextRetryAt = undefined
      task.retryableFailure = undefined
      task.failedAt = undefined
      changed = true
    }
    if (!changed) return
    emit()
    schedulePersist()
    stopPollingIfIdle()
    pumpQueue().catch(() => undefined)
    if (oldNativeIds.length) {
      await Promise.allSettled(oldNativeIds.map((id) => PulqueNative.removeDownload({ id }).catch(() => undefined)))
    }
  },

  async resume(id: string): Promise<void> {
    await this.resumeMany([id])
  },

  async resumeMany(ids: string[]): Promise<void> {
    await loadTasks()
    const set = new Set(ids)
    const oldNativeIds: number[] = []
    let changed = false
    for (const task of tasks) {
      if (!set.has(task.id)) continue
      // 已在系统下载队列里的任务不重复重建；仅恢复用户暂停/失败/本地等待中的任务
      const resumable =
        task.status === 'paused' ||
        task.status === 'error' ||
        (task.status === 'queued' && !task.nativeId)
      if (!resumable) continue
      const oldId = resetTaskForQueue(task)
      if (oldId) oldNativeIds.push(oldId)
      changed = true
    }
    if (!changed) return
    emit()
    schedulePersist()
    ensureQueueWatchdog()
    pumpQueue().catch(() => undefined)
    if (oldNativeIds.length) {
      await Promise.allSettled(oldNativeIds.map((id) => PulqueNative.removeDownload({ id }).catch(() => undefined)))
    }
  },

  async cancel(id: string): Promise<void> {
    await loadTasks()
    const task = tasks.find((t) => t.id === id)
    if (!task) return
    const nativeId = task.nativeId
    task.cancelled = true
    task.status = 'cancelled' as any
    tasks = tasks.filter((t) => t.id !== id)
    emit()
    schedulePersist()
    stopPollingIfIdle()
    pumpQueue().catch(() => undefined)
    if (nativeId) await PulqueNative.removeDownload({ id: nativeId }).catch(() => undefined)
  },

  async remove(id: string, deleteFile = false): Promise<void> {
    await this.removeMany([id], deleteFile)
  },

  async removeMany(ids: string[], deleteFile = false): Promise<void> {
    await loadTasks()
    const set = new Set(ids)
    const targetIds = new Set<string>()
    const oldNativeIds: number[] = []
    const deletePaths: Array<{ path?: string; uri?: string }> = []
    for (const task of tasks) {
      if (!set.has(task.id)) continue
      targetIds.add(task.id)
      const wasCompleted = task.status === 'completed'
      const shouldDelete = deleteFile || !wasCompleted
      // 标记取消：正在异步解析/创建系统任务的流程检测到后立即中止，不再延时后偷偷下载
      task.cancelled = true
      task.status = 'cancelled' as any
      if (task.nativeId) oldNativeIds.push(task.nativeId)
      if (shouldDelete && (task.filePath || task.localUri)) {
        deletePaths.push({ path: task.filePath, uri: task.localUri })
      }
    }
    if (!targetIds.size) return
    tasks = tasks.filter((t) => !targetIds.has(t.id))
    emit()
    schedulePersist()
    stopPollingIfIdle()
    pumpQueue().catch(() => undefined)
    const cleanups: Promise<unknown>[] = []
    for (const id of oldNativeIds) cleanups.push(PulqueNative.removeDownload({ id }).catch(() => undefined))
    for (const p of deletePaths) {
      // 使用无需“所有文件访问权限”的智能删除（MediaStore/文件直删），避免删除下载资源时跳系统设置页；
      // 极少数无法删除的文件保留下来即可，不弹权限页打断批量操作。
      cleanups.push(
        (PulqueNative as any)
          .deleteDownloadedFile(p)
          .catch(() => undefined)
      )
    }
    if (cleanups.length) await Promise.allSettled(cleanups)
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
