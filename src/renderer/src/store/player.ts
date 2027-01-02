import { create } from 'zustand'
import type { CloudMusicEntry, PlayMode, PlayUrlResult, PlayerPersist, Settings, Track, SourceOverride } from '@shared/types'
import { audioEngine, isPlaybackBackgrounded } from '@/lib/audio'
import { clamp, safeError } from '@/lib/utils'
import { shuffleTrackKey, smartShuffle, smartShuffleRemaining } from '@/lib/smartShuffle'
import { useSettingsStore } from './settings'
import { useLibraryStore } from './library'
import { useCloudMusicStore, buildCloudPlayableTrack } from './cloudMusic'
import { ensureCloudFreshBeforePlayback } from './sync'
import { findPreferredLocalTrack, inheritMissingSourceMeta, matchOnlineTrack, matchOnlineTrackDetailed, onlineRefFromTrack } from '@/lib/localSync'
import { ensureLocalCoverResource, hasLocalCoverResource } from '@/lib/localResources'
import { isLocalCoverUrl, songIdentityKey } from '@shared/cover'
import { applySourceOverride, logicalSongKey, resolveLocalPlaceholderTrack } from '@shared/songOverrides'
import { normalizePlaybackTrack, planPlayAll, planPlayTrackSelection } from '@shared/playbackPlan'
import { TRACKS_REMOVED_EVENT } from '@/lib/trackRemoval'
import { toast } from './toast'

export type RightTab = 'lyrics' | 'queue' | 'info'

// 锁屏/切后台不再用 JS 强行续播：音频焦点与恢复统一交给 Chromium WebView 的 AudioFocusDelegate 管理
// 用户主动退出应用（返回键退出/任务被移除）：停止一切播放与自动切歌，并将当前歌曲与进度定格落盘
let appExiting = false
let exitPrepared: Promise<void> | null = null
// audio 元素的 timeupdate 只有约 4Hz；记录最近一次采样时刻，供桌面歌词做平滑时间外推
let lastTimeUpdatePerf = 0
/** 同一播放/seek 修订内平滑时间必须单调不回退，避免 timeupdate 校准抖动造成歌词扫色左右卡闪 */
let smoothRevision = -1
let smoothMonotonicMs = 0
let smoothFramePerf = 0
/** 手动拖动/点击歌词跳转后的保护窗口，过滤 seek 过程中排队到达的旧 timeupdate，避免进度与歌词扫色回跳 */
let pendingSeekGuard: { targetMs: number; at: number; expiresAt: number } | null = null
/** 跳转修订号：桌面歌词行内仅当该值变化才允许进度回退（用于区分用户 seek 与跨桥节拍抖动） */
let playbackSeekRevision = 0
/** 音频焦点打断状态：短暂丢失时记录是否应在焦点恢复后自动续播 */
let focusInterrupted = false
let focusAutoResume = false

interface PlayerState {
  hydrated: boolean
  queue: Track[]
  currentIndex: number
  currentTrack: Track | null
  isPlaying: boolean
  isLoading: boolean
  isBuffering: boolean
  currentTime: number
  duration: number
  buffered: number
  volume: number
  muted: boolean
  rate: number
  mode: PlayMode
  error: string | null
  playSource: PlayUrlResult | null
  rightPanelOpen: boolean
  rightTab: RightTab
  fullPlayerOpen: boolean
  fullPlayerClosing: boolean
  fullPlayerSheet: 'sleep' | 'queue' | 'cover' | 'effect' | null
  desktopLyricVisible: boolean
  desktopLyricLocked: boolean
  hydrate: (data: Partial<PlayerPersist> | null, settings?: Partial<Settings>) => void
  playTrack: (track: Track, list?: Track[], options?: { startAt?: number }) => Promise<void>
  playAll: (list: Track[], startIndex?: number, mode?: PlayMode) => Promise<void>
  shufflePlay: (list?: Track[]) => Promise<void>
  togglePlay: () => Promise<void>
  /** 被其他应用/系统音频焦点打断：自动暂停并记录是否短暂打断（结束后可自动恢复） */
  interruptPlayback: (autoResume: boolean) => void
  /** 音频焦点恢复：仅当此前是短暂丢失且原处于播放状态时自动续播 */
  resumeFromInterruption: () => void
  /** 音频焦点允许闪避（duck）时的临时音量压低/恢复 */
  setFocusDucked: (ducked: boolean) => void
  next: (auto?: boolean) => Promise<void>
  prev: (force?: boolean) => Promise<void>
  handleEnded: () => void
  seek: (seconds: number, resumeIfPaused?: boolean) => void
  setVolume: (v: number) => void
  toggleMute: () => void
  setRate: (r: number) => void
  cycleMode: () => void
  setMode: (mode: PlayMode) => void
  addToQueue: (track: Track) => void
  playNext: (track: Track) => void
  removeFromQueue: (index: number) => void
  /** 歌曲资源被删除（本地文件、下载资源等）：从队列剔除；若为当前曲目自动跳下一首继续播放 */
  handleTracksRemoved: (removed: Track[]) => void
  clearQueue: () => void
  jumpTo: (index: number) => Promise<void>
  switchTrackSource: (index: number, track: Track) => Promise<void>
  stop: () => void
  toggleRightPanel: () => void
  setRightPanel: (open: boolean) => void
  setRightTab: (tab: RightTab) => void
  setFullPlayerOpen: (open: boolean) => void
  closeFullPlayer: () => void
  setFullPlayerSheet: (sheet: 'sleep' | 'queue' | 'cover' | 'effect' | null) => void
  setDesktopLyricVisible: (visible: boolean) => void
  setDesktopLyricLocked: (locked: boolean) => void
  sleepTimerEndAt: number | null
  sleepTimerAfterTrack: boolean
  setSleepTimer: (minutes: number | null, afterTrack?: boolean) => void
}

let pendingPosition = 0
let persistTimer: ReturnType<typeof setTimeout> | null = null
let volumeTimer: ReturnType<typeof setTimeout> | null = null
let lastPersistAt = 0
let lastBackgroundTimeSync = 0
let lastMarkerAt = 0
/** 轻量播放进度记忆：同步写入 localStorage，防止进程被系统立即回收时异步 store 写入来不及落盘 */
const PROGRESS_MARKER_KEY = 'pulque_player_progress_v1'
interface ProgressMarker {
  key: string
  position: number
  duration: number
  savedAt: number
}
let shuffleHistory: number[] = []
let playRequestId = 0
let directRetryUsed = false

/** 安卓 WebView 页面是 https://localhost，http 音源可能被混合内容策略拦截；加载失败时优先尝试同址 HTTPS。 */
function httpsFallbackUrl(url: string): string | null {
  return /^http:\/\//i.test(url) ? url.replace(/^http:\/\//i, 'https://') : null
}
let lastForceRefresh = false
let autoNextTimer: ReturnType<typeof setTimeout> | null = null
let sleepTimer: ReturnType<typeof setTimeout> | null = null
let fullPlayerCloseTimer: ReturnType<typeof setTimeout> | null = null

export const MODE_LABELS: Record<PlayMode, string> = {
  order: '顺序播放',
  'repeat-all': '列表循环',
  'repeat-one': '单曲循环',
  shuffle: '随机播放'
}

/** 最近播放列表（最近在前），供智能随机播放的新鲜度评分使用 */
function recentForShuffle(extra: Track[] = []): Track[] {
  const out: Track[] = []
  const seen = new Set<string>()
  const history = useLibraryStore.getState().history || []
  const source = [...extra, ...history.map((entry) => entry.track).filter(Boolean)]
  for (const track of source) {
    if (!track) continue
    const key = shuffleTrackKey(track)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(track)
    if (out.length >= 120) break
  }
  return out
}

/** 生成一轮完整且不重复的智能随机队列；避免刚播完的歌排在新一轮首位 */
function buildShuffleCycle(queue: Track[], current?: Track | null): Track[] {
  const recent = recentForShuffle(current ? [current] : [])
  const shuffled = smartShuffle(queue, { recent })
  if (current && shuffled.length > 1) {
    const currentKey = shuffleTrackKey(current)
    if (shuffleTrackKey(shuffled[0]) === currentKey) {
      const swapAt = shuffled.findIndex((track) => shuffleTrackKey(track) !== currentKey)
      if (swapAt > 0) {
        const tmp = shuffled[0]
        shuffled[0] = shuffled[swapAt]
        shuffled[swapAt] = tmp
      }
    }
  }
  return shuffled
}

/** 将当前正在播放的歌固定在队列首位，其余歌曲重新智能随机（不打断当前播放） */
function shuffleQueueKeepingCurrent(track: Track | null | undefined, queue: Track[]): Track[] {
  if (!track || queue.length <= 1) return queue.slice()
  return smartShuffleRemaining(track, queue, { recent: recentForShuffle([track]) })
}

function trackIdentity(track: Track | null | undefined): string {
  return track ? `${track.source}:${track.id}` : ''
}

function saveProgressMarker(force = false): void {
  try {
    const s = usePlayerStore.getState()
    if (!s.hydrated || !s.currentTrack) return
    const now = Date.now()
    // 息屏后台时不要再每秒同步写 localStorage（阻塞 WebView 渲染线程，是 1Hz 卡顿的来源之一）；
    // 后台 15s 落一次盘即可，暂停/退出/切歌时仍会 force 立即写入。
    const minInterval = isPlaybackBackgrounded() ? 15_000 : 1000
    if (!force && now - lastMarkerAt < minInterval) return
    lastMarkerAt = now
    const live = s.isLoading ? null : audioEngine.getPlaybackTime()
    const posSec = Math.max(0, live != null ? live : s.currentTime / 1000)
    const marker: ProgressMarker = {
      key: trackIdentity(s.currentTrack),
      position: posSec,
      duration: Math.max(0, s.duration / 1000),
      savedAt: now
    }
    localStorage.setItem(PROGRESS_MARKER_KEY, JSON.stringify(marker))
  } catch {
    // localStorage 不可用时静默降级，完整快照仍会写入 store
  }
}

function readProgressMarker(): ProgressMarker | null {
  try {
    const raw = localStorage.getItem(PROGRESS_MARKER_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<ProgressMarker>
    if (!parsed || typeof parsed.key !== 'string' || typeof parsed.position !== 'number' || !Number.isFinite(parsed.position)) return null
    return {
      key: parsed.key,
      position: Math.max(0, parsed.position),
      duration: typeof parsed.duration === 'number' && Number.isFinite(parsed.duration) ? Math.max(0, parsed.duration) : 0,
      savedAt: typeof parsed.savedAt === 'number' && Number.isFinite(parsed.savedAt) ? parsed.savedAt : 0
    }
  } catch {
    return null
  }
}

function persistProgressNow(): void {
  const s = usePlayerStore.getState()
  if (!s.hydrated) return
  saveProgressMarker(true)
  persistPlayer(true)
}

function snapshot(): PlayerPersist {
  const s = usePlayerStore.getState()
  const live = s.isLoading ? null : audioEngine.getPlaybackTime()
  const posSec = Math.max(0, live != null ? live : s.currentTime / 1000)
  return {
    queue: s.queue,
    index: s.currentIndex,
    mode: s.mode,
    volume: s.volume,
    muted: s.muted,
    rate: s.rate,
    position: posSec,
    duration: s.duration / 1000,
    savedAt: Date.now(),
    currentTrack: s.currentTrack
  }
}

/**
 * 退出应用前调用：先读取并定格当前歌曲与真实播放进度，立刻停止音频和自动切歌，
 * 同步写入 localStorage 镜像并等待原生持久化/通知服务停止完成，最后才交给原生结束 Activity。
 * 这样退出瞬间即使系统马上回收进程，下次启动也能恢复“正在听的这首歌 + 当时的进度”，且保持暂停。
 */
export function prepareForAppExit(): Promise<void> {
  if (exitPrepared) return exitPrepared
  exitPrepared = (async () => {
    appExiting = true
    clearAutoNext()
    if (persistTimer) {
      clearTimeout(persistTimer)
      persistTimer = null
    }
    if (volumeTimer) {
      clearTimeout(volumeTimer)
      volumeTimer = null
    }
    if (sleepTimer) {
      clearTimeout(sleepTimer)
      sleepTimer = null
    }
    if (fullPlayerCloseTimer) {
      clearTimeout(fullPlayerCloseTimer)
      fullPlayerCloseTimer = null
    }
    // 使所有进行中的 playUrl / 音源装载请求失效，避免退出过程中异步完成后再触发播放或切歌
    playRequestId++

    const s = usePlayerStore.getState()
    if (!s.hydrated) return
    const live = s.isLoading ? null : audioEngine.getPlaybackTime()
    let posSec = Math.max(0, live != null ? live : s.currentTime / 1000)
    if (s.duration > 0) posSec = clamp(posSec, 0, Math.max(0, s.duration / 1000 - 0.05))
    // 先同步更新播放状态和进度，再停掉音频元素（stop 会清空音源并让进行中的 load 失效）
    usePlayerStore.setState({
      isPlaying: false,
      isLoading: false,
      isBuffering: false,
      error: null,
      currentTime: posSec * 1000
    })
    audioEngine.stop()
    saveProgressMarker(true)
    const snap = snapshot()
    snap.position = posSec
    snap.savedAt = Date.now()
    try {
      // 同步镜像：Chromium localStorage 在 Activity 结束后仍会落盘，避免异步 Preferences 来不及写完
      localStorage.setItem('qiyin_cache_player', JSON.stringify(snap))
    } catch {
      // ignore
    }
    try {
      await Promise.allSettled([
        window.pulque.store.set('player', snap),
        (window.pulque as any).playback?.stop?.()
      ])
    } catch {
      // ignore
    }
  })()
  return exitPrepared
}

function persistPlayer(immediate = false): void {
  if (immediate) {
    if (persistTimer) {
      clearTimeout(persistTimer)
      persistTimer = null
    }
    window.pulque.store.set('player', snapshot()).catch(() => undefined)
    return
  }
  if (persistTimer) return
  persistTimer = setTimeout(() => {
    persistTimer = null
    window.pulque.store.set('player', snapshot()).catch(() => undefined)
  }, 500)
}

function persistVolumeSoon(): void {
  if (volumeTimer) clearTimeout(volumeTimer)
  volumeTimer = setTimeout(() => {
    volumeTimer = null
    window.pulque.store.set('player', snapshot()).catch(() => undefined)
  }, 120)
}

function clearAutoNext(): void {
  if (autoNextTimer) {
    clearTimeout(autoNextTimer)
    autoNextTimer = null
  }
}

function scheduleAutoNext(): void {
  clearAutoNext()
  const s = usePlayerStore.getState()
  if (!useSettingsStore.getState().settings.autoPlayNext) return
  if (s.queue.length <= 1) return
  autoNextTimer = setTimeout(() => {
    autoNextTimer = null
    const cur = usePlayerStore.getState()
    if (cur.error && !cur.isPlaying) {
      cur.next(true).catch(() => undefined)
    }
  }, 2800)
}

function failPlayback(message: string): void {
  clearAutoNext()
  usePlayerStore.setState({
    isPlaying: false,
    isLoading: false,
    isBuffering: false,
    error: message
  })
  toast.error('播放失败', message)
  scheduleAutoNext()
}

function nextIndexFor(auto: boolean): number {
  const s = usePlayerStore.getState()
  const len = s.queue.length
  if (!len) return -1
  if (s.mode === 'repeat-one') return auto ? s.currentIndex : (s.currentIndex + 1) % len
  if (s.mode === 'shuffle') {
    if (len === 1) return 0
    // 随机队列本身已经是打乱后的完整排列：按队列顺序播完一轮，不提前重复
    const cur = s.currentIndex >= 0 ? s.currentIndex : 0
    return (cur + 1) % len
  }
  if (s.mode === 'order') {
    if (s.currentIndex < len - 1) return s.currentIndex + 1
    return auto ? -1 : 0
  }
  return (s.currentIndex + 1) % len
}

function normalizeLocalFilePath(path?: string): string {
  return String(path || '').replace(/\\/g, '/').trim().toLowerCase()
}

function isSameLocalTrack(a: Track | null | undefined, b: Track | null | undefined): boolean {
  if (!a || !b || a.source !== 'local' || b.source !== 'local') return false
  if (a.id && b.id && a.id === b.id) return true
  const af = normalizeLocalFilePath(a.filePath)
  const bf = normalizeLocalFilePath(b.filePath)
  if (af && bf && af === bf) return true
  return false
}

function localCoverOf(track: Track | null | undefined): string {
  return track && track.source === 'local' && track.pic && isLocalCoverUrl(track.pic) ? track.pic : ''
}

/** 用曲库里的最新本地曲目刷新播放队列/持久化队列中的本地条目（保留本地封面优先级）。 */
function refreshLocalTrackFromLibrary(track: Track): Track {
  if (track.source !== 'local' || !track.filePath) return track
  const locals = useLibraryStore.getState().localTracks || []
  const match = locals.find(
    (t) =>
      t.source === 'local' &&
      (t.id === track.id || (Boolean(t.filePath) && normalizeLocalFilePath(t.filePath) === normalizeLocalFilePath(track.filePath)))
  )
  if (!match) return track
  const pic = localCoverOf(match) || localCoverOf(track) || match.pic || track.pic || null
  const isCloudTrack = Boolean(track.cloud?.entryId && track.cloud?.contentHash)
  const merged: Track = isCloudTrack
    ? {
        // 自建云端曲目：音频缓存路径、云端清单元数据与 cloud 引用优先级最高，
        // 本机曲库里同曲旧文件/旧元数据绝不能把缓存路径覆盖回已失效的原设备路径。
        ...track,
        filePath: track.filePath || match.filePath || track.filePath,
        fileName: track.fileName || match.fileName || track.fileName,
        downloadSource: track.downloadSource || match.downloadSource,
        cloud: track.cloud,
        pic: track.pic || pic
      }
    : {
        ...track,
        ...match,
        filePath: match.filePath || track.filePath,
        fileName: match.fileName || track.fileName,
        pic
      }
  const same =
    merged.name === track.name &&
    (merged.artist || []).join('/') === (track.artist || []).join('/') &&
    (merged.album || '') === (track.album || '') &&
    merged.duration === track.duration &&
    merged.pic === track.pic &&
    merged.filePath === track.filePath &&
    merged.fileName === track.fileName &&
    merged.metaVerified === track.metaVerified &&
    JSON.stringify(merged.online || null) === JSON.stringify(track.online || null)
  return same ? track : merged
}

/**
 * 本地歌曲的封面懒加载：只读取本地内嵌/同目录封面（不发网络请求），
 * 拿到后同步更新曲库与播放队列，避免旧线上封面缓存压过本地自带封面。
 */
export async function ensureLocalTrackCover(track: Track | null | undefined): Promise<string> {
  if (!track || track.source !== 'local' || !track.filePath) return ''
  const libraryTrack = refreshLocalTrackFromLibrary(track)
  if (hasLocalCoverResource(libraryTrack)) return String(libraryTrack.pic || '')
  const cover = await ensureLocalCoverResource(libraryTrack)
  if (!cover) return ''
  try {
    useLibraryStore.getState().enrichLocalTrack(libraryTrack, { pic: cover })
  } catch {
    // ignore library update failure
  }
  const cur = usePlayerStore.getState()
  let changed = false
  const matches = (t: Track) => isSameLocalTrack(t, libraryTrack)
  const queue = cur.queue.map((t) => {
    if (!matches(t) || t.pic === cover) return t
    changed = true
    return { ...t, pic: cover }
  })
  let currentTrack = cur.currentTrack
  if (currentTrack && matches(currentTrack) && currentTrack.pic !== cover) {
    currentTrack = { ...currentTrack, pic: cover }
    changed = true
  }
  if (changed) {
    usePlayerStore.setState({ queue, currentTrack })
    persistPlayer()
  }
  return cover
}

function hasNewerManualSourceOverride(
  track: Track,
  cloudUploadedAt: number,
  overrides: Record<string, SourceOverride> | undefined
): boolean {
  if (!track || !overrides) return false
  const keys = new Set<string>()
  if (track.overrideKey) keys.add(track.overrideKey)
  const logical = logicalSongKey(track, overrides)
  if (logical) keys.add(logical)
  const identity = songIdentityKey(track)
  if (identity) keys.add(identity)
  for (const key of keys) {
    const ov = overrides[key]
    if (ov?.track && Number(ov.updatedAt || 0) > Number(cloudUploadedAt || 0)) return true
  }
  return false
}

function patchCloudTrackCover(entryId: string, dataUrl: string): void {
  if (!dataUrl) return
  const cur = usePlayerStore.getState()
  const matches = (t: Track) => t.cloud?.entryId === entryId
  let changed = false
  const queue = cur.queue.map((t) => {
    if (!matches(t) || t.pic === dataUrl) return t
    changed = true
    return { ...t, pic: dataUrl }
  })
  const currentTrack = cur.currentTrack && matches(cur.currentTrack) && cur.currentTrack.pic !== dataUrl
    ? { ...cur.currentTrack, pic: dataUrl }
    : cur.currentTrack
  if (currentTrack !== cur.currentTrack) changed = true
  if (changed) {
    usePlayerStore.setState({ queue, currentTrack })
    persistPlayer()
  }
  if (currentTrack) {
    try {
      useLibraryStore.getState().enrichLocalTrack(currentTrack, { pic: dataUrl })
    } catch {
      // ignore
    }
  }
}

async function startTrack(index: number, startAt = 0, forceRefresh = false, skipLocal = false): Promise<void> {
  if (appExiting) return
  const s = usePlayerStore.getState()
  const sourceOverrides = useLibraryStore.getState().sourceOverrides || {}
  const requestedTrack = s.queue[index]
  if (!requestedTrack) return
  clearAutoNext()
  // 用户切歌视为一次新的播放意图：清除上一次音频焦点/seek 保护状态
  focusInterrupted = false
  focusAutoResume = false
  pendingSeekGuard = null
  playbackSeekRevision++
  audioEngine.setDuckFactor(1)
  audioEngine.pause()
  pendingPosition = Math.max(0, startAt)
  const requestId = ++playRequestId
  directRetryUsed = false
  lastForceRefresh = forceRefresh
  usePlayerStore.setState({
    currentIndex: index,
    currentTrack: requestedTrack,
    isLoading: true,
    isPlaying: false,
    isBuffering: false,
    error: null,
    currentTime: Math.max(0, startAt * 1000),
    duration: requestedTrack.duration || 0,
    buffered: 0,
    playSource: null
  })
  persistPlayer()

  let track: Track = requestedTrack
  let cloudResolved = false
  let cloudWarning = ''
  let localFirstResolved = false
  // 本地歌曲最高优先级：只要本机存在该本地文件（含收藏/歌单/同步占位在本机解析出的文件），
  // 就直接使用本地资源，绝不先走自建云端或线上音源；仅当本机确实没有文件时才回退云端/线上。
  if (requestedTrack.source === 'local' && !skipLocal) {
    if (requestedTrack.filePath) {
      localFirstResolved = true
    } else {
      const latestLib = useLibraryStore.getState()
      const localMatch = findPreferredLocalTrack(requestedTrack, latestLib.localTracks || [])
      if (localMatch?.filePath) {
        // 曲库收藏/歌单/历史里对应的占位条目同步替换为真实本地文件；即使当前队列条目不在曲库集合里也照常播放本地文件
        latestLib.resolveLocalPlaceholder(requestedTrack, localMatch)
        const resolvedLocal = inheritMissingSourceMeta(localMatch, requestedTrack)
        track = resolvedLocal
        localFirstResolved = true
        const resolvedQueue = [...usePlayerStore.getState().queue]
        resolvedQueue[index] = resolvedLocal
        usePlayerStore.setState({
          queue: resolvedQueue,
          currentTrack: resolvedLocal,
          duration: resolvedLocal.duration || 0,
          isLoading: true,
          isPlaying: false,
          error: null,
          playSource: null
        })
        persistPlayer()
      }
    }
  }
  // 在线收藏/歌单曲目只要本机有完整本地文件，也必须先播放本地资源，不能先走自建云端音源。
  if (!localFirstResolved && requestedTrack.source !== 'local' && !skipLocal && !forceRefresh) {
    const preferLocal = useSettingsStore.getState().settings.preferLocal !== false
    const earlyLocalMatch = preferLocal
      ? findPreferredLocalTrack(requestedTrack, useLibraryStore.getState().localTracks || [])
      : null
    if (earlyLocalMatch?.filePath) {
      const resolvedLocal = refreshLocalTrackFromLibrary(earlyLocalMatch)
      track = resolvedLocal
      localFirstResolved = true
      const cur = usePlayerStore.getState()
      const queue = [...cur.queue]
      queue[index] = resolvedLocal
      usePlayerStore.setState({
        queue,
        currentTrack: resolvedLocal,
        duration: resolvedLocal.duration || cur.duration || 0,
        isLoading: true,
        isPlaying: false,
        error: null,
        playSource: null
      })
      persistPlayer()
    }
  }
  // 云端兜底：仅在线曲目或本机确实没有本地文件的本地占位曲目才走自建云端曲库；
  // 命中云端条目时默认直接走云端音源（手动换源且晚于上传的显式覆盖除外），
  // 在旧的 sourceOverrides/downloadSource/在线匹配之前解析，彻底避免跨端漂移到低质音源或误报仅原设备可用。
  if (!localFirstResolved && (requestedTrack.source === 'local' || !skipLocal)) {
    const cloudStore = useCloudMusicStore.getState()
    const cloudEntry: CloudMusicEntry | null = cloudStore.entryForTrack(requestedTrack)
    if (cloudEntry && !hasNewerManualSourceOverride(requestedTrack, cloudEntry.uploadedAt, sourceOverrides)) {
      try {
        const filePath = await cloudStore.ensureAudio(cloudEntry.id)
        if (requestId !== playRequestId) return
        const cloudTrack = buildCloudPlayableTrack(cloudEntry, requestedTrack, { filePath })
        const latestQueue = [...usePlayerStore.getState().queue]
        latestQueue[index] = cloudTrack
        track = cloudTrack
        cloudResolved = true
        usePlayerStore.setState({
          queue: latestQueue,
          currentTrack: cloudTrack,
          duration: cloudTrack.duration || 0,
          isLoading: true,
          isPlaying: false,
          error: null,
          playSource: null
        })
        if (requestedTrack.source === 'local') {
          try {
            useLibraryStore.getState().bindCloudTrack(requestedTrack, cloudEntry)
          } catch {
            // ignore library binding failure
          }
        }
        persistPlayer()
        if (!cloudTrack.pic || !isLocalCoverUrl(cloudTrack.pic)) {
          void useCloudMusicStore
            .getState()
            .ensureCover(cloudEntry.id)
            .then((dataUrl) => {
              if (dataUrl) patchCloudTrackCover(cloudEntry.id, dataUrl)
            })
            .catch(() => undefined)
        }
      } catch (err: any) {
        if (requestId !== playRequestId) return
        cloudWarning = String(err?.message || err || '自建云端音源获取失败')
      }
    }
  }
  if (skipLocal && requestedTrack.source === 'local' && !cloudResolved) {
    failPlayback(cloudWarning ? `自建云端音源获取失败：${cloudWarning}` : '本地音频文件不可用，且没有可用的云端音源')
    return
  }
  if (!cloudResolved) {
    // 每次起播都从云同步后的最新音源覆盖解析一次：历史列表/持久化队列/搜索缓存里的曲目快照可能早于云端数据。
    track = applySourceOverride(track, sourceOverrides)
    if (!track.overrideKey) {
      const logical = logicalSongKey(track, sourceOverrides)
      if (logical && logical !== songIdentityKey(track)) track = { ...track, overrideKey: logical }
    }
    if (track !== requestedTrack) {
      const queue = [...usePlayerStore.getState().queue]
      queue[index] = track
      usePlayerStore.setState({ queue, currentTrack: track, duration: track.duration || 0 })
      persistPlayer()
    }
  }

  if (track.source === 'local' && !track.filePath) {
    const latestLib = useLibraryStore.getState()
    const overrides = latestLib.sourceOverrides
    const logical = logicalSongKey(track, overrides) || songIdentityKey(track)
    // 本机没有对应文件：再按实际下载来源 downloadSource → 云端选定音源 sourceOverrides → 旧 online 引用解析线上
    let matched: Track | null = resolveLocalPlaceholderTrack(track, overrides)
    if (!matched) {
      // 显式播放必须绕过历史失败缓存/自动补全冷却，重新做多音源在线匹配（含非网易云曲目与跨时长版本）
      matched = await matchOnlineTrack(track, { force: true })
      if (requestId !== playRequestId) return
      if (matched) {
        const ref = onlineRefFromTrack(matched)
        matched = {
          ...matched,
          ...(matched.downloadSource ? {} : { downloadSource: ref }),
          ...(matched.online ? {} : { online: ref })
        }
        const hasExplicitOverride = Boolean(
          (logical && overrides?.[logical]?.track) || (track.overrideKey && overrides?.[track.overrideKey]?.track)
        )
        if (hasExplicitOverride || track.overrideKey) {
          matched = { ...matched, overrideKey: track.overrideKey || logical }
        }
      }
    }
    if (requestId !== playRequestId) return
    if (!matched) {
      failPlayback(cloudWarning ? `自建云端音源获取失败：${cloudWarning}` : '未找到可用的在线音源，请检查网络后重试')
      return
    }
    useLibraryStore.getState().replaceLocalTrack(track, matched)
    const queue = [...usePlayerStore.getState().queue]
    queue[index] = matched
    track = matched
    usePlayerStore.setState({ queue, currentTrack: matched, duration: matched.duration || 0 })
    persistPlayer()
  }

  // 播放前优先使用本机同曲本地文件：即使曲目带 overrideKey / 云端选定音源，只要本机有完整本地音频
  // （同版本同歌手；本地文件不能明显更短）就优先本地，避免线上会员 30 秒试听或短版/错版。
  // 用户在「换源」当前曲目时传入 skipLocal=true，仍然尊重手动试听线上新音源的意图。
  if (track.source !== 'local') {
    const preferLocal = useSettingsStore.getState().settings.preferLocal !== false
    const localMatch =
      preferLocal && !forceRefresh && !skipLocal
        ? findPreferredLocalTrack(track, useLibraryStore.getState().localTracks || [])
        : null
    if (localMatch?.filePath) {
      track = refreshLocalTrackFromLibrary(localMatch)
      const cur = usePlayerStore.getState()
      const queue = [...cur.queue]
      queue[index] = track
      usePlayerStore.setState({
        queue,
        currentTrack: track,
        duration: track.duration || cur.duration,
        playSource: null
      })
      persistPlayer()
    }
  }

  if (track.source === 'local' && track.filePath) {
    const refreshed = track.cloud?.entryId ? track : refreshLocalTrackFromLibrary(track)
    if (refreshed !== track) {
      track = refreshed
      const cur = usePlayerStore.getState()
      const queue = [...cur.queue]
      queue[index] = track
      usePlayerStore.setState({ queue, currentTrack: track, duration: track.duration || cur.duration })
      persistPlayer()
    }
    const target = track
    if (!hasLocalCoverResource(target)) {
      ensureLocalTrackCover(target)
        .then((cover) => {
          // 本地内嵌/同目录封面存在时已由 ensureLocalTrackCover 更新并结束，绝不发起线上匹配请求；
          // 自建云端曲目的元数据以云端清单为准，只从云端封面 blob 补图，不拿在线搜索结果覆盖标题/歌手。
          if (cover) return undefined
          if (target.cloud) {
            if (!target.pic) {
              void useCloudMusicStore
                .getState()
                .ensureCover(target.cloud.entryId)
                .then((dataUrl) => {
                  if (dataUrl) patchCloudTrackCover(target.cloud!.entryId, dataUrl)
                })
                .catch(() => undefined)
            }
            return undefined
          }
          if (target.pic && target.online && target.metaVerified) return undefined
          // 只有本地确实没有任何封面时，才保留线上匹配兜底。
          return matchOnlineTrackDetailed(target)
            .then((result) => {
              if (!result) return undefined
              const matched = result.match
              const patch: Partial<Track> = {
                pic: target.pic || matched.pic || null,
                // 保留下载时的来源引用（手动换源后的好音源），不被自动补封面/匹配到的通用来源覆盖
                online: target.online || onlineRefFromTrack(matched),
                metaVerified: true
              }
              if (result.corrected) {
                patch.name = result.corrected.name
                patch.artist = result.corrected.artist
                if (result.corrected.album) patch.album = result.corrected.album
              }
              useLibraryStore.getState().enrichLocalTrack(target, patch)
              const cur = usePlayerStore.getState()
              const sameTrack = (t: Track) => isSameLocalTrack(t, target)
              const queue = cur.queue.map((t) => (sameTrack(t) ? { ...t, ...patch } : t))
              const currentTrack =
                cur.currentTrack && sameTrack(cur.currentTrack)
                  ? { ...cur.currentTrack, ...patch }
                  : cur.currentTrack
              usePlayerStore.setState({ queue, currentTrack })
              persistPlayer()
              return undefined
            })
            .catch(() => undefined)
        })
        .catch(() => undefined)
    }
  }

  const quality = useSettingsStore.getState().settings.playQuality || 320
  const sourceTrack = track
  let res: PlayUrlResult
  try {
    res = await window.pulque.api.playUrl(sourceTrack, quality, forceRefresh)
  } catch (err) {
    if (requestId !== playRequestId) return
    try {
      res = await window.pulque.api.playUrl(sourceTrack, quality, true)
    } catch (err2) {
      if (requestId !== playRequestId) return
      failPlayback(safeError(err2))
      return
    }
  }
  if (requestId !== playRequestId) return
  if (res.trial) {
    const preferLocalOnTrial = useSettingsStore.getState().settings.preferLocal !== false
    const localFallback = preferLocalOnTrial
      ? findPreferredLocalTrack(track, useLibraryStore.getState().localTracks || [])
      : null
    if (localFallback?.filePath) {
      const fallbackTrack = refreshLocalTrackFromLibrary(localFallback)
      const cur = usePlayerStore.getState()
      const queue = [...cur.queue]
      queue[index] = fallbackTrack
      usePlayerStore.setState({ queue, currentTrack: fallbackTrack, duration: fallbackTrack.duration || cur.duration })
      persistPlayer()
      await startTrack(index, startAt)
      return
    }
  }
  if (res.resolvedTrack && (res.resolvedTrack.source !== track.source || res.resolvedTrack.id !== track.id)) {
    const logicalKey = logicalSongKey(track, useLibraryStore.getState().sourceOverrides) || songIdentityKey(track)
    const resolvedTrack: Track = logicalKey ? { ...res.resolvedTrack, overrideKey: logicalKey } : res.resolvedTrack
    // 播放期自动回退只影响本次播放队列，不改写持久化收藏/歌单/历史与 sourceOverrides；
    // 避免一次临时回退把收藏来源钉到别的音源、下次同步又漂移回来。
    const prev = usePlayerStore.getState()
    const queue = prev.queue.map((t, i) =>
      i === index || (t.source === track.source && t.id === track.id) ? resolvedTrack : t
    )
    track = resolvedTrack
    usePlayerStore.setState({ queue, currentTrack: resolvedTrack, duration: resolvedTrack.duration || prev.duration })
    persistPlayer()
  }
  usePlayerStore.setState({ playSource: res })

  try {
    await audioEngine.load(res.streamUrl, true, startAt)
  } catch (err1) {
    if (requestId !== playRequestId) return
    let loadError: unknown = err1
    let recovered = false
    const secureUrl = httpsFallbackUrl(res.streamUrl)
    if (secureUrl) {
      try {
        await audioEngine.load(secureUrl, true, startAt)
        recovered = true
      } catch (errSecure) {
        if (requestId !== playRequestId) return
        loadError = errSecure
      }
    }
    if (!recovered && res.streamUrl !== res.url) {
      directRetryUsed = true
      try {
        await audioEngine.load(res.url, true, startAt)
        recovered = true
      } catch (err2) {
        if (requestId !== playRequestId) return
        failPlayback(safeError(err2))
        return
      }
    }
    if (!recovered) {
      if (!forceRefresh) {
        await startTrack(index, startAt, true)
        return
      }
      failPlayback(safeError(loadError))
      return
    }
  }
  if (requestId !== playRequestId) return

  const audioDur = audioEngine.audio.duration
  usePlayerStore.setState({
    isPlaying: true,
    isLoading: false,
    isBuffering: false,
    error: null,
    duration: Number.isFinite(audioDur) && audioDur > 0 ? audioDur * 1000 : track.duration || 0
  })
  pendingPosition = 0
  useLibraryStore.getState().addHistory(track)
  if (res.trial) {
    toast.warning('VIP 试听', '该歌曲当前仅提供试听片段，完整版可能需要登录或更换音源')
  }
  if (cloudWarning) {
    toast.warning('已回退其他音源', `自建云端音源不可用：${cloudWarning}`)
  }
  const nextIdx = nextIndexFor(false)
  if (nextIdx >= 0 && nextIdx !== index) {
    const nextTrack = usePlayerStore.getState().queue[nextIdx]
    if (nextTrack && nextTrack.source !== 'local') {
      // 下一首若本机已有本地文件，播放时会直接走本地资源，不提前联网解析/预取，避免无效流量。
      const localNext = findPreferredLocalTrack(nextTrack, useLibraryStore.getState().localTracks || [])
      const cloudNext = useCloudMusicStore.getState().entryForTrack(nextTrack)
      if (!localNext && !cloudNext) Promise.resolve(window.pulque.api.prefetch(nextTrack, quality)).catch(() => undefined)
    }
  }
  persistPlayer()
}

export const usePlayerStore = create<PlayerState>((set, get) => ({
  hydrated: false,
  sleepTimerEndAt: null,
  sleepTimerAfterTrack: false,
  queue: [],
  currentIndex: -1,
  currentTrack: null,
  isPlaying: false,
  isLoading: false,
  isBuffering: false,
  currentTime: 0,
  duration: 0,
  buffered: 0,
  volume: 0.8,
  muted: false,
  rate: 1,
  mode: 'repeat-all',
  error: null,
  playSource: null,
  rightPanelOpen: true,
  rightTab: 'lyrics',
  fullPlayerOpen: false,
  fullPlayerClosing: false,
  fullPlayerSheet: null,
  desktopLyricVisible: false,
  desktopLyricLocked: false,

  hydrate: (data, settings) => {
    const d = data || {}
    // 曲库先于播放器完成 hydrate：把持久化队列里的本地曲目按曲库最新本地封面/元数据重绑，
    // 避免启动恢复的当前曲目仍拿着旧线上封面缓存。
    let queue = (Array.isArray(d.queue) ? d.queue : []).map((t) => refreshLocalTrackFromLibrary(t))
    let index = typeof d.index === 'number' ? d.index : -1
    if (index < 0 || index >= queue.length) index = queue.length ? 0 : -1
    let currentTrack = queue[index] || (d.currentTrack ? refreshLocalTrackFromLibrary(d.currentTrack) : null)
    if (!queue.length && currentTrack) {
      queue = [currentTrack]
      index = 0
    }
    const volume = typeof d.volume === 'number' ? clamp(d.volume, 0, 1) : 0.8
    const muted = Boolean(d.muted)
    const rate = typeof d.rate === 'number' ? clamp(d.rate, 0.5, 2) : 1

    // 播放记忆：优先恢复最后退出时的精确进度；只加载歌曲与进度，绝不自动开始播放。
    let position = typeof d.position === 'number' && d.position > 0 ? d.position : 0
    let durationSec = typeof d.duration === 'number' && Number.isFinite(d.duration) && d.duration > 0
      ? d.duration
      : (currentTrack?.duration ? currentTrack.duration / 1000 : 0)
    const marker = readProgressMarker()
    if (marker && currentTrack && marker.key === trackIdentity(currentTrack) && marker.savedAt >= (d.savedAt || 0)) {
      position = marker.position
      if (marker.duration > 0) durationSec = marker.duration
    }
    if (durationSec > 0) {
      position = clamp(position, 0, Math.max(0, durationSec - 0.25))
    }

    appExiting = false
    exitPrepared = null
    audioEngine.stop()
    clearAutoNext()
    lastTimeUpdatePerf = 0
    pendingPosition = position
    audioEngine.setVolume(volume)
    audioEngine.setMuted(muted)
    audioEngine.setRate(rate)
    set({
      hydrated: true,
      queue,
      currentIndex: index,
      currentTrack,
      mode: d.mode || 'repeat-all',
      volume,
      muted,
      rate,
      currentTime: position * 1000,
      duration: durationSec * 1000,
      isPlaying: false,
      isLoading: false,
      isBuffering: false,
      error: null,
      playSource: null,
      buffered: 0,
      rightPanelOpen: settings?.showRightPanel ?? true,
      desktopLyricVisible: settings?.desktopLyricVisible ?? false,
      desktopLyricLocked: settings?.desktopLyricLocked ?? false
    })
  },

  playTrack: async (track, list, options) => {
    try {
      await ensureCloudFreshBeforePlayback()
    } catch {
      // 云端校准失败不阻塞播放
    }
    const state = get()
    const sourceOverrides = useLibraryStore.getState().sourceOverrides || {}
    const canonicalTrack = normalizePlaybackTrack(track, sourceOverrides)
    const selection = planPlayTrackSelection({
      track,
      list,
      queue: state.queue,
      sourceOverrides
    })
    if (list && list.length) {
      let queue = selection.queue
      let idx = selection.index
      if (state.mode === 'shuffle' && queue.length > 1) {
        queue = shuffleQueueKeepingCurrent(canonicalTrack, queue)
        idx = 0
        shuffleHistory = []
      }
      set({ queue, currentIndex: idx })
      await startTrack(idx, options?.startAt || 0)
      return
    }
    set({ queue: selection.queue, currentIndex: selection.index })
    await startTrack(selection.index, options?.startAt || 0)
  },

  playAll: async (list, startIndex = 0, mode) => {
    if (!list.length) return
    try {
      await ensureCloudFreshBeforePlayback()
    } catch {
      // 云端校准失败不阻塞播放
    }
    const sourceOverrides = useLibraryStore.getState().sourceOverrides || {}
    const selection = planPlayAll(list, startIndex, sourceOverrides)
    set({ queue: selection.queue, currentIndex: selection.index, ...(mode ? { mode } : {}) })
    await startTrack(selection.index)
  },

  shufflePlay: async (list) => {
    const source = list && list.length ? list : get().queue
    if (!source.length) return
    const shuffled = buildShuffleCycle(source)
    shuffleHistory = []
    set({ queue: shuffled, currentIndex: 0, mode: 'shuffle' })
    await startTrack(0)
  },

  togglePlay: async () => {
    if (appExiting) return
    // 用户手动播放/暂停优先于音频焦点状态
    focusInterrupted = false
    focusAutoResume = false
    audioEngine.setDuckFactor(1)
    const s = get()
    if (!s.currentTrack) {
      if (s.queue.length) {
        await startTrack(Math.max(0, s.currentIndex), pendingPosition)
      } else {
        toast.info('还没有歌曲', '去搜索一首喜欢的歌吧')
      }
      return
    }
    if (!audioEngine.hasSource()) {
      await startTrack(Math.max(0, s.currentIndex), pendingPosition)
      return
    }
    if (s.isPlaying) {
      audioEngine.pause()
      set({ isPlaying: false })
      persistPlayer()
      return
    }
    set({ isBuffering: true, error: null })
    try {
      // 重新起播时重置平滑时间锚点，避免暂停期间累计的 elapsed 让歌词进度瞬间前跳
      lastTimeUpdatePerf = performance.now()
      await audioEngine.play()
      set({ isPlaying: true, isBuffering: false, isLoading: false })
    } catch (err) {
      const msg = safeError(err)
      if (s.playSource) {
        await startTrack(Math.max(0, s.currentIndex), s.currentTime / 1000, true)
      } else {
        failPlayback(msg)
      }
    }
  },

  interruptPlayback: (autoResume) => {
    if (appExiting) return
    const s = get()
    if (!s.currentTrack) return
    const wasAudible = s.isPlaying || !audioEngine.audio.paused
    if (!wasAudible) {
      // 本来就没有在播：不抢占也不改变用户的暂停状态，焦点恢复后不应自动开始播放
      focusInterrupted = false
      focusAutoResume = false
      return
    }
    focusInterrupted = true
    focusAutoResume = Boolean(autoResume)
    audioEngine.pause()
    set({ isPlaying: false, isBuffering: false })
    saveProgressMarker(true)
    persistPlayer()
  },

  resumeFromInterruption: () => {
    if (appExiting || !focusInterrupted || !focusAutoResume) return
    focusInterrupted = false
    focusAutoResume = false
    const s = get()
    if (!s.currentTrack || s.isPlaying) return
    if (!audioEngine.hasSource()) return
    set({ isBuffering: true, error: null })
    audioEngine
      .play()
      .then(() => {
        set({ isPlaying: true, isBuffering: false, isLoading: false })
      })
      .catch(() => {
        set({ isBuffering: false })
      })
  },

  setFocusDucked: (ducked) => {
    audioEngine.setDuckFactor(ducked ? 0.25 : 1)
  },

  next: async (auto = false) => {
    const s = get()
    if (!s.queue.length) return
    if (auto && s.mode === 'repeat-one') {
      await startTrack(s.currentIndex, 0)
      return
    }
    if (s.mode === 'shuffle' && s.queue.length > 1) {
      // 一轮随机队列播完：重新生成“新鲜”的随机排列再开始下一轮（不重复上一轮顺序）
      if (s.currentIndex >= s.queue.length - 1) {
        const reshuffled = buildShuffleCycle(s.queue, s.currentTrack)
        shuffleHistory = []
        set({ queue: reshuffled, currentIndex: 0 })
        await startTrack(0)
        return
      }
      shuffleHistory.push(s.currentIndex)
      if (shuffleHistory.length > 100) shuffleHistory.shift()
    }
    const idx = nextIndexFor(auto)
    if (idx < 0) {
      audioEngine.pause()
      audioEngine.seek(0)
      set({ isPlaying: false, currentTime: 0, buffered: 0 })
      persistPlayer()
      return
    }
    await startTrack(idx)
  },

  prev: async (_force = false) => {
    const s = get()
    if (!s.queue.length) return
    // 单曲队列时无上一首可切，回到开头
    if (s.queue.length === 1) {
      get().seek(0, false)
      return
    }
    if (s.mode === 'shuffle' && shuffleHistory.length) {
      const idx = shuffleHistory.pop() as number
      if (idx >= 0 && idx < s.queue.length) {
        await startTrack(idx)
        return
      }
    }
    const idx = (s.currentIndex - 1 + s.queue.length) % s.queue.length
    await startTrack(idx)
  },

  handleEnded: () => {
    const s = get()
    if (s.sleepTimerAfterTrack) {
      audioEngine.pause()
      set({ isPlaying: false, sleepTimerAfterTrack: false, sleepTimerEndAt: null })
      toast.info('睡眠定时已结束', '播完当前歌曲后已暂停播放')
      persistPlayer()
      return
    }
    if (s.mode === 'repeat-one') {
      startTrack(s.currentIndex, 0).catch(() => undefined)
    } else {
      s.next(true).catch(() => undefined)
    }
  },

  seek: (seconds, resumeIfPaused = true) => {
    const s = get()
    if (!s.currentTrack) return
    const dur = s.duration > 0 ? s.duration / 1000 : seconds
    const target = clamp(seconds, 0, Math.max(0, dur))
    audioEngine.seek(target)
    lastTimeUpdatePerf = performance.now()
    playbackSeekRevision++
    resetPlaybackHealthWatchdog()
    pendingSeekGuard = {
      targetMs: target * 1000,
      at: performance.now(),
      expiresAt: performance.now() + 1600
    }
    if (!audioEngine.hasSource()) pendingPosition = target
    set({ currentTime: target * 1000 })
    syncNativePlaybackProgress(target * 1000)
    saveProgressMarker(true)
    persistPlayer()
    if (resumeIfPaused && !s.isPlaying && !s.isLoading) {
      void get()
        .togglePlay()
        .catch(() => undefined)
    }
  },

  setVolume: (v) => {
    const volume = clamp(v, 0, 1)
    audioEngine.setVolume(volume)
    const muted = volume > 0 ? false : get().muted
    audioEngine.setMuted(muted)
    set({ volume, muted })
    persistVolumeSoon()
    persistPlayer()
  },

  toggleMute: () => {
    const muted = !get().muted
    audioEngine.setMuted(muted)
    set({ muted })
    persistVolumeSoon()
    persistPlayer()
  },

  setRate: (r) => {
    const rate = clamp(r, 0.5, 2)
    audioEngine.setRate(rate)
    set({ rate })
    resetPlaybackHealthWatchdog()
    syncNativePlaybackProgress()
    persistPlayer()
  },

  cycleMode: () => {
    const order: PlayMode[] = ['order', 'repeat-all', 'repeat-one', 'shuffle']
    const next = order[(order.indexOf(get().mode) + 1) % order.length]
    if (next === 'shuffle') {
      get().setMode('shuffle')
    } else {
      set({ mode: next })
    }
    toast.info(MODE_LABELS[next], undefined, 1600)
    persistPlayer()
  },

  setMode: (mode) => {
    const s = get()
    if (mode === 'shuffle' && s.mode !== 'shuffle' && s.queue.length > 1) {
      // 中途切到随机播放：保留当前播放歌曲，重新随机其余歌曲的顺序
      const queue = shuffleQueueKeepingCurrent(s.currentTrack, s.queue)
      const currentIndex = s.currentTrack ? 0 : Math.max(0, Math.min(s.currentIndex, queue.length - 1))
      shuffleHistory = []
      set({ mode, queue, currentIndex })
      persistPlayer()
      return
    }
    set({ mode })
    persistPlayer()
  },

  addToQueue: (track) => {
    const s = get()
    if (s.queue.some((t) => t.id === track.id && t.source === track.source)) {
      toast.info('歌曲已在播放队列中')
      return
    }
    set({ queue: [...s.queue, track] })
    toast.success('已添加到播放队列', `${track.name} - ${track.artist.join(' / ')}`)
    persistPlayer()
  },

  playNext: (track) => {
    const s = get()
    const filtered = s.queue.filter((t) => !(t.id === track.id && t.source === track.source))
    let newCurrentIndex = -1
    if (s.currentTrack) {
      newCurrentIndex = filtered.findIndex((t) => t.id === s.currentTrack?.id && t.source === s.currentTrack?.source)
    }
    const insertAt = newCurrentIndex >= 0 ? newCurrentIndex + 1 : 0
    const queue = [...filtered.slice(0, insertAt), track, ...filtered.slice(insertAt)]
    set({ queue, currentIndex: newCurrentIndex })
    toast.success('已设为下一首播放', `${track.name} - ${track.artist.join(' / ')}`)
    persistPlayer()
  },

  removeFromQueue: (index) => {
    const s = get()
    if (index < 0 || index >= s.queue.length) return
    const wasCurrent = index === s.currentIndex
    const wasActive = s.isPlaying || s.isLoading || s.isBuffering
    const queue = s.queue.filter((_, i) => i !== index)
    if (!queue.length) {
      get().clearQueue()
      return
    }
    if (wasCurrent) {
      // 删除当前曲目后从原位置接续真正意义上的“下一首”；删的是队尾则回到队首继续播放，而不是倒回上一首
      const newIndex = index >= queue.length ? 0 : index
      clearAutoNext()
      playRequestId++
      audioEngine.stop()
      set({
        queue,
        currentIndex: newIndex,
        currentTrack: queue[newIndex],
        isPlaying: false,
        isLoading: false,
        isBuffering: false,
        currentTime: 0,
        duration: queue[newIndex].duration || 0,
        buffered: 0,
        playSource: null,
        error: null
      })
      if (wasActive) startTrack(newIndex).catch(() => undefined)
      persistPlayer()
      return
    }
    const newIndex = index < s.currentIndex ? s.currentIndex - 1 : s.currentIndex
    set({ queue, currentIndex: newIndex })
    persistPlayer()
  },

  handleTracksRemoved: (removed) => {
    if (!removed.length) return
    const s = get()
    const isRemoved = (t: Track) =>
      removed.some((r) => {
        if (r.filePath && t.filePath && r.filePath === t.filePath) return true
        if (t.source !== r.source || t.id !== r.id) return false
        if (t.source === 'musicfree') return (t.mfPlatform || '') === (r.mfPlatform || '')
        return true
      })
    const current = s.currentTrack
    const inQueueIndex = current
      ? s.queue.findIndex((t) => t.source === current.source && t.id === current.id)
      : -1
    const currentPos = inQueueIndex >= 0 ? inQueueIndex : s.currentIndex
    const queueItemAtCurrent = currentPos >= 0 && currentPos < s.queue.length ? s.queue[currentPos] : null
    const currentRemoved = Boolean(current && (isRemoved(current) || (queueItemAtCurrent && isRemoved(queueItemAtCurrent))))
    const remaining = s.queue.filter((t) => !isRemoved(t))
    if (remaining.length === s.queue.length && !currentRemoved) return
    if (!currentRemoved) {
      const nextCurrentIndex = current
        ? remaining.findIndex((t) => t.source === current.source && t.id === current.id)
        : Math.min(s.currentIndex, remaining.length - 1)
      set({ queue: remaining, currentIndex: nextCurrentIndex >= 0 ? nextCurrentIndex : 0 })
      persistPlayer()
      return
    }
    if (!remaining.length) {
      get().clearQueue()
      return
    }
    // 优先接续删除位置之后的下一首；已是队尾则回到队首循环
    let nextOldPos = -1
    for (let i = currentPos + 1; i < s.queue.length; i++) {
      if (!isRemoved(s.queue[i])) {
        nextOldPos = i
        break
      }
    }
    if (nextOldPos < 0) {
      for (let i = 0; i < Math.max(0, currentPos); i++) {
        if (!isRemoved(s.queue[i])) {
          nextOldPos = i
          break
        }
      }
    }
    if (nextOldPos < 0) nextOldPos = s.queue.findIndex((t) => !isRemoved(t))
    const newIndex = Math.max(
      0,
      Math.min(remaining.length - 1, s.queue.slice(0, Math.max(0, nextOldPos)).filter((t) => !isRemoved(t)).length)
    )
    const nextTrack = remaining[newIndex]
    const wasActive = s.isPlaying || s.isLoading || s.isBuffering
    clearAutoNext()
    playRequestId++
    audioEngine.stop()
    set({
      queue: remaining,
      currentIndex: newIndex,
      currentTrack: nextTrack,
      isPlaying: false,
      isLoading: false,
      isBuffering: false,
      currentTime: 0,
      duration: nextTrack.duration || 0,
      buffered: 0,
      playSource: null,
      error: null
    })
    if (wasActive) startTrack(newIndex).catch(() => undefined)
    persistPlayer()
  },

  clearQueue: () => {
    clearAutoNext()
    playRequestId++
    audioEngine.stop()
    shuffleHistory = []
    set({
      queue: [],
      currentIndex: -1,
      currentTrack: null,
      isPlaying: false,
      isLoading: false,
      isBuffering: false,
      currentTime: 0,
      duration: 0,
      buffered: 0,
      error: null,
      playSource: null
    })
    persistPlayer(true)
  },

  jumpTo: async (index) => {
    if (index < 0 || index >= get().queue.length) return
    await startTrack(index)
  },

  switchTrackSource: async (index, track) => {
    const s = get()
    const prev = s.queue[index]
    if (!prev || !track) return
    const sameTrack =
      prev.source === track.source &&
      prev.id === track.id &&
      (prev.source !== 'musicfree' || (prev.mfPlatform || '') === (track.mfPlatform || ''))
    if (sameTrack) return
    const queue = s.queue.map((t, i) =>
      i === index || (t.source === prev.source && t.id === prev.id) ? track : t
    )
    const lib = useLibraryStore.getState()
    lib.replaceTrack(prev, track)
    // 手动换源也作为云数据记录：其他端同步后同一首歌自动沿用用户选定的音源
    // 先记录音源覆盖并同步所有逻辑同曲的收藏/歌单/历史，再统一队列与当前曲目为带 overrideKey 的选定音源
    lib.setSourceOverride(prev, track)
    const canonical = applySourceOverride(track, useLibraryStore.getState().sourceOverrides)
    const canonicalQueue = queue.map((t) => (t === track ? canonical : t))
    const isCurrent = s.currentIndex === index
    usePlayerStore.setState({
      queue: canonicalQueue,
      ...(isCurrent ? { currentTrack: canonical, duration: canonical.duration || s.duration } : {})
    })
    persistPlayer()
    if (isCurrent) {
      const resumeAt = Math.max(0, s.currentTime / 1000)
      await startTrack(index, resumeAt, false, true)
    } else {
      toast.success('已切换音源', canonical.name)
    }
  },

  stop: () => {
    clearAutoNext()
    focusInterrupted = false
    focusAutoResume = false
    pendingSeekGuard = null
    playbackSeekRevision++
    audioEngine.setDuckFactor(1)
    if (sleepTimer) {
      clearTimeout(sleepTimer)
      sleepTimer = null
    }
    playRequestId++
    audioEngine.stop()
    set({
      isPlaying: false,
      isLoading: false,
      isBuffering: false,
      currentTime: 0,
      buffered: 0,
      playSource: null,
      sleepTimerEndAt: null,
      sleepTimerAfterTrack: false
    })
    persistPlayer()
  },

  setSleepTimer: (minutes, afterTrack = false) => {
    if (sleepTimer) {
      clearTimeout(sleepTimer)
      sleepTimer = null
    }
    if (afterTrack) {
      set({ sleepTimerEndAt: null, sleepTimerAfterTrack: true })
      toast.info('播完当前歌曲后暂停', '睡眠定时已开启')
      return
    }
    if (!minutes || minutes <= 0) {
      set({ sleepTimerEndAt: null, sleepTimerAfterTrack: false })
      toast.info('已关闭睡眠定时')
      return
    }
    const endAt = Date.now() + minutes * 60_000
    set({ sleepTimerEndAt: endAt, sleepTimerAfterTrack: false })
    sleepTimer = setTimeout(() => {
      sleepTimer = null
      const s = usePlayerStore.getState()
      if (s.isPlaying) {
        audioEngine.pause()
        usePlayerStore.setState({ isPlaying: false })
      }
      usePlayerStore.setState({ sleepTimerEndAt: null, sleepTimerAfterTrack: false })
      toast.info('睡眠定时已结束', '已暂停播放')
      persistPlayer()
    }, minutes * 60_000)
    toast.info(`睡眠定时 ${minutes} 分钟`, '时间到后自动暂停播放')
  },

  toggleRightPanel: () => {
    const open = !get().rightPanelOpen
    set({ rightPanelOpen: open })
    useSettingsStore.getState().update({ showRightPanel: open })
  },

  setRightPanel: (open) => {
    set({ rightPanelOpen: open })
    useSettingsStore.getState().update({ showRightPanel: open })
  },

  setRightTab: (tab) => set({ rightTab: tab }),

  setFullPlayerOpen: (open) => {
    if (fullPlayerCloseTimer) {
      clearTimeout(fullPlayerCloseTimer)
      fullPlayerCloseTimer = null
    }
    set({ fullPlayerOpen: open, fullPlayerClosing: false, fullPlayerSheet: open ? get().fullPlayerSheet : null })
  },

  closeFullPlayer: () => {
    const state = get()
    if (!state.fullPlayerOpen) return
    if (fullPlayerCloseTimer) return
    if (useSettingsStore.getState().settings.reduceMotion) {
      set({ fullPlayerOpen: false, fullPlayerClosing: false })
      return
    }
    set({ fullPlayerClosing: true })
    fullPlayerCloseTimer = setTimeout(() => {
      fullPlayerCloseTimer = null
      set({ fullPlayerOpen: false, fullPlayerClosing: false, fullPlayerSheet: null })
    }, 250)
  },

  setFullPlayerSheet: (sheet) => set({ fullPlayerSheet: sheet }),

  setDesktopLyricVisible: (visible) => {
    set({ desktopLyricVisible: visible })
    useSettingsStore.getState().update({ desktopLyricVisible: visible })
    Promise.resolve(window.pulque.lyrics.setVisible(visible))
      .then((res: any) => {
        if (visible && (res === false || (res && res.granted === false))) {
          toast.info('需要悬浮窗权限', '请在系统设置中允许「PQ音乐」显示在其他应用上层', 3200)
        }
      })
      .catch(() => undefined)
  },

  setDesktopLyricLocked: (locked) => {
    set({ desktopLyricLocked: locked })
    useSettingsStore.getState().update({ desktopLyricLocked: locked })
    window.pulque.lyrics.setLocked(locked).catch(() => undefined)
  }
}))

// ---------------------------------------------------------------------------
// Audio engine wiring
// ---------------------------------------------------------------------------

async function handleAudioError(message: string): Promise<void> {
  const s = usePlayerStore.getState()
  const src = s.playSource
  if (src && src.streamUrl !== src.url && !directRetryUsed) {
    directRetryUsed = true
    try {
      await audioEngine.load(src.url, true, s.currentTime / 1000)
      usePlayerStore.setState({ isPlaying: true, isLoading: false, isBuffering: false, error: null })
      return
    } catch (err) {
      if (!lastForceRefresh) {
        await startTrack(s.currentIndex, s.currentTime / 1000, true)
        return
      }
      failPlayback(safeError(err))
      return
    }
  }
  if (!lastForceRefresh && s.currentTrack) {
    // 本地文件可能已被移动/删除或暂时不可读：有自建云端音频时回退云端播放，避免本地文件失效就完全播不了
    if (s.currentTrack.source === 'local' && s.currentTrack.cloud?.entryId) {
      await startTrack(s.currentIndex, s.currentTime / 1000, true, true)
      return
    }
    await startTrack(s.currentIndex, s.currentTime / 1000, true)
    return
  }
  failPlayback(message)
}

audioEngine.onTime = (seconds) => {
  if (appExiting) return
  const nowPerf = performance.now()
  const ms = seconds * 1000
  if (pendingSeekGuard) {
    const guard = pendingSeekGuard
    if (nowPerf > guard.expiresAt) {
      pendingSeekGuard = null
    } else {
      // 拒绝明显早于 seek 目标的旧 timeupdate（只容忍 35ms 以内的取整误差）；
      // 同时拒绝远超合理推进量的时间戳，避免排队到达的旧事件让歌词行/扫色进度回跳闪烁
      const maxAhead = guard.targetMs + Math.max(0, nowPerf - guard.at) + 450
      if (ms < guard.targetMs - 35 || ms > maxAhead) return
      pendingSeekGuard = null
    }
  }
  lastTimeUpdatePerf = nowPerf
  // 息屏/后台时 WebView 定时器会被系统合并成约 1Hz 的集中唤醒：
  // 若每次 timeupdate 都同步写 localStorage、触发整棵 React 订阅链，会在音频主线程上
  // 形成每秒一次的工作尖峰，轻则掉帧、重则让音频管线欠载表现为“一秒一顿”。
  // 后台仅每 5s 校准一次 store，进度标记按 15s 节流（见 saveProgressMarker），
  // 桌面歌词等需要平滑时间的调用在后台直接读音频元素实时位置。
  if (isPlaybackBackgrounded()) {
    const nowMs = Date.now()
    if (nowMs - lastBackgroundTimeSync >= 5000) {
      lastBackgroundTimeSync = nowMs
      usePlayerStore.setState({ currentTime: ms })
    }
    saveProgressMarker()
    return
  }
  lastBackgroundTimeSync = 0
  usePlayerStore.setState({ currentTime: ms })
  saveProgressMarker()
  if (Date.now() - lastPersistAt > 10_000) {
    lastPersistAt = Date.now()
    persistPlayer()
  }
}
audioEngine.onDuration = (seconds) => {
  if (appExiting) return
  if (Number.isFinite(seconds) && seconds > 0) {
    usePlayerStore.setState({ duration: seconds * 1000 })
  }
}

// ===== 后台/锁屏播放健康看门狗 =====
// 长时间熄屏后，系统省电/Doze 可能让 Wi-Fi 射频降速、Chromium 媒体管线欠载，表现为连续卡顿或进度停滞；
// 原生前台服务在 JS 定时器被节流时会主动派发 pulque:native-keepalive，本看门狗据此（以及前台低频定时）
// 检查音频真实进度：一旦发现欠载/停滞，自动重新解析流地址并从当前进度续播，无需用户解锁或手动点重试。
let healthSampleAt = 0
let healthSamplePos = -1
let healthLastAdvanceAt = 0
let healthLastPos = -1
let healthLowRateStreak = 0
let healthRecovering = false
let healthLastRecoverAt = 0
let healthRecoverCount = 0
const HEALTH_LOW_RATE_WINDOW_MS = 3500
const HEALTH_STALL_MS = 10000
const HEALTH_RECOVER_COOLDOWN_MS = 12_000

/**
 * 清空播放健康采样（切歌/循环重播/seek/暂停后再播时必须调用）。
 * 否则后台 10s 心跳拿“上一次循环的旧位置”和“这一次循环的新位置”比较，
 * 可能把一次正常的循环/跳转误判成 10s 停滞，从而主动 reload 音频造成可听见的断音。
 */
function resetPlaybackHealthWatchdog(): void {
  healthSampleAt = 0
  healthSamplePos = -1
  healthLastAdvanceAt = 0
  healthLastPos = -1
  healthLowRateStreak = 0
}

async function recoverPlaybackHealth(reason: string, positionSec: number): Promise<void> {
  if (healthRecovering || appExiting) return
  const s = usePlayerStore.getState()
  if (!s.isPlaying || !s.currentTrack || s.isLoading) return
  const now = Date.now()
  // 连续恢复失败时逐步拉长重试间隔，避免弱网/无网环境下频繁重新解析
  const backoff = HEALTH_RECOVER_COOLDOWN_MS * Math.pow(2, Math.min(3, Math.max(0, healthRecoverCount - 1)))
  if (now - healthLastRecoverAt < Math.min(75_000, backoff)) return
  healthRecovering = true
  healthLastRecoverAt = now
  healthRecoverCount += 1
  resetPlaybackHealthWatchdog()
  try {
    let index = s.currentIndex
    if (index < 0 || !s.queue[index] || s.queue[index].source !== s.currentTrack.source || s.queue[index].id !== s.currentTrack.id) {
      index = s.queue.findIndex((t) => t.source === s.currentTrack!.source && t.id === s.currentTrack!.id)
    }
    const startAt = Math.max(0, Number.isFinite(positionSec) ? positionSec : s.currentTime / 1000)
    // 后台停滞/连续欠载：强制刷新播放地址并重新装载，从当前位置无缝续播
    await startTrack(index >= 0 ? index : 0, startAt, true)
  } catch {
    // 失败则由下一次原生心跳继续尝试，不打扰后台静默恢复流程
  } finally {
    healthRecovering = false
    healthLastAdvanceAt = Date.now()
  }
}

/**
 * 检查当前播放是否健康。可高频调用（每秒一次或原生心跳触发），只有每 4.5s 才做一次滑动窗口吞吐统计。
 * 返回 true 表示健康，false 表示已触发恢复或未在播放。
 */
export function checkPlaybackHealth(trigger = 'timer'): boolean {
  if (appExiting) return false
  const s = usePlayerStore.getState()
  if (!s.isPlaying || !s.currentTrack || s.isLoading || healthRecovering) {
    resetPlaybackHealthWatchdog()
    return false
  }
  const a = audioEngine.audio
  const now = Date.now()
  const actual = audioEngine.getPlaybackTime()
  // 无论后台定时器是否被节流，都先把真实进度校准回 store，避免进度记忆/歌词/通知停在旧位置
  if (actual != null) {
    if (Math.abs(actual * 1000 - s.currentTime) > 1200) {
      lastTimeUpdatePerf = performance.now()
      usePlayerStore.setState({ currentTime: actual * 1000 })
    }
  }
  if (a.error) {
    void recoverPlaybackHealth('error', actual ?? s.currentTime / 1000)
    return false
  }
  if (a.ended) {
    usePlayerStore.getState().handleEnded()
    return false
  }
  if (a.paused) {
    // 系统静默挂起媒体管线（非用户暂停、非音频焦点打断，因为 store 仍认为在播放）：先尝试原地续播
    audioEngine.play().catch(() => {
      void recoverPlaybackHealth('paused', actual ?? s.currentTime / 1000)
    })
    return false
  }
  if (actual == null) return false
  if (healthLastPos < 0 || Math.abs(actual - healthLastPos) > 0.35) {
    healthLastPos = actual
    healthLastAdvanceAt = now
  }
  if (healthSampleAt === 0 || healthSamplePos < 0) {
    healthSampleAt = now
    healthSamplePos = actual
    return true
  }
  const elapsed = now - healthSampleAt
  if (elapsed >= HEALTH_LOW_RATE_WINDOW_MS) {
    const advanced = actual - healthSamplePos
    const rate = Math.max(0.5, Number(s.rate) || 1)
    const expected = (elapsed / 1000) * rate
    // 正常播放窗口内进度应约等于经过时间；低于 55% 说明连续欠载/卡顿（而非一次 seek 或缓冲）
    if (advanced >= -0.25 && advanced < expected * 0.55) {
      healthLowRateStreak += 1
      if (healthLowRateStreak >= 2) {
        healthLowRateStreak = 0
        void recoverPlaybackHealth('stutter', actual)
        return false
      }
    } else {
      healthLowRateStreak = 0
      // 已经稳定流畅播放超过 30s，恢复正常重试节奏
      if (healthRecoverCount > 0 && now - healthLastRecoverAt > 30_000) healthRecoverCount = 0
    }
    healthSampleAt = now
    healthSamplePos = actual
  }
  const stalledFor = now - healthLastAdvanceAt
  const stalledThreshold = a.readyState < 3 || s.isBuffering ? 8000 : HEALTH_STALL_MS
  if (stalledFor >= stalledThreshold && healthLastAdvanceAt > 0) {
    void recoverPlaybackHealth('stalled', actual)
    return false
  }
  return true
}

/** 读取当前真实音频位置（秒），供原生心跳同步通知栏/锁屏进度。 */
export function getActualPlaybackPositionSec(): number {
  const s = usePlayerStore.getState()
  const live = audioEngine.getPlaybackTime()
  if (live != null) return live
  return Math.max(0, s.currentTime / 1000)
}

/**
 * 仅在状态真正变化（seek / 倍速变化 / 回前台 / 10s 保活心跳）时同步一次原生进度。
 * 原生 PlaybackService 用 PlaybackState 的 position + speed 自行外推，不再需要 JS 每秒回报。
 */
export function syncNativePlaybackProgress(overridePositionMs?: number): void {
  try {
    const playback = (window as any).pulque?.playback
    if (!playback?.updateProgress) return
    const s = usePlayerStore.getState()
    const live = audioEngine.getPlaybackTime()
    const posMs = overridePositionMs != null ? overridePositionMs : live != null ? live * 1000 : s.currentTime
    playback.updateProgress({
      position: Number.isFinite(posMs) ? posMs : s.currentTime,
      isPlaying: s.isPlaying,
      rate: s.rate
    })
  } catch {
    // ignore
  }
}

/**
 * 桌面歌词专用：在两次 timeupdate 之间按单调时钟外推当前播放位置，
 * 让悬浮歌词的逐字高亮与音频保持同步，避免最多约 250ms 的 timeupdate 采样延迟；
 * 后台 WebView 定时器被系统节流时允许外推到 2 秒，下次 timeupdate 会立即校准。
 */
export function getSmoothPlaybackTimeMs(): number {
  const s = usePlayerStore.getState()
  // 后台不再逐次 timeupdate 更新 store，这里直接读音频元素实时位置，保证悬浮歌词/通知同步不滞后
  if (isPlaybackBackgrounded()) {
    const live = audioEngine.getPlaybackTime()
    if (live != null) return Math.max(0, live * 1000)
  }
  const nowPerf = performance.now()
  if (!s.isPlaying) {
    smoothRevision = playbackSeekRevision
    smoothMonotonicMs = s.currentTime
    smoothFramePerf = nowPerf
    return s.currentTime
  }
  const elapsed = lastTimeUpdatePerf > 0
    ? Math.min(2000, Math.max(0, nowPerf - lastTimeUpdatePerf))
    : 0
  const max = s.duration > 0 ? Math.max(0, s.duration - 40) : Number.POSITIVE_INFINITY
  const predicted = Math.min(max, s.currentTime + elapsed)
  if (smoothRevision !== playbackSeekRevision) {
    smoothRevision = playbackSeekRevision
    smoothMonotonicMs = predicted
    smoothFramePerf = nowPerf
    return smoothMonotonicMs
  }
  const dt = smoothFramePerf > 0 ? Math.max(0, Math.min(120, nowPerf - smoothFramePerf)) : 0
  if (dt < 0.5) return smoothMonotonicMs
  smoothFramePerf = nowPerf
  let next = smoothMonotonicMs + dt
  const error = predicted - next
  if (Math.abs(error) > 900) {
    // 后台返回/长时间节流后直接贴合真实播放位置
    next = predicted
  } else if (error > 0) {
    // 音频采样偶尔领先：以最多约 1.35 倍速率平滑追赶，避免歌词扫色一帧跳出去
    next += Math.min(error, Math.min(14, dt * 0.35 + 0.4))
  } else if (error < 0) {
    // 音频 timeupdate 采样略落后于外推：轻踩刹车等待真实播放位置追上，绝不回退或卡死
    next = smoothMonotonicMs + dt * 0.58
  }
  next = Math.max(smoothMonotonicMs, Math.min(max, next))
  smoothMonotonicMs = next
  return next
}

/** 跳转修订号（seek / 切歌 / stop 时递增），供桌面歌词判定同一行内是否发生真实跳转 */
export function getPlaybackSeekRevision(): number {
  return playbackSeekRevision
}

/**
 * 云端同步落库后刷新播放器已有队列/当前曲目的音源覆盖：
 * - 队列内所有曲目立即对齐到最新 sourceOverrides；
 * - 未在播放/加载的当前曲目直接切换到云端选定音源；
 * - 正在播放的曲目不打断当前音频流，只补上逻辑身份 overrideKey 让封面/歌词/偏移立即对齐。
 */
export function applyCloudOverridesToPlayer(): void {
  const lib = useLibraryStore.getState()
  const overrides = lib.sourceOverrides || {}
  const s = usePlayerStore.getState()
  let changed = false
  const queue = s.queue.map((t) => {
    const next = applySourceOverride(t, overrides)
    if (next !== t) changed = true
    return next
  })
  let currentTrack = s.currentTrack
  let currentIndex = s.currentIndex
  let clearedPausedSource = false
  if (currentTrack && currentIndex >= 0 && currentIndex < queue.length) {
    const resolved = applySourceOverride(currentTrack, overrides)
    const sameSourceRef = resolved.source === currentTrack.source && resolved.id === currentTrack.id
    if (sameSourceRef) {
      if (resolved !== currentTrack) {
        currentTrack = resolved
        queue[currentIndex] = resolved
        changed = true
      }
    } else if (!s.isPlaying && !s.isLoading) {
      // 暂停状态切换到云端新音源：旧音源的 audio 元素已无意义，停止并保留当前进度，恢复播放时按新音源重新装载
      pendingPosition = Math.max(0, s.currentTime / 1000)
      audioEngine.stop()
      currentTrack = resolved
      queue[currentIndex] = resolved
      clearedPausedSource = true
      changed = true
    } else {
      const logical = logicalSongKey(currentTrack, overrides)
      if (logical && currentTrack.overrideKey !== logical) {
        currentTrack = { ...currentTrack, overrideKey: logical }
        queue[currentIndex] = currentTrack
        changed = true
      }
    }
  }
  if (changed) {
    usePlayerStore.setState({
      queue,
      currentTrack,
      currentIndex,
      ...(clearedPausedSource ? { playSource: null, isBuffering: false, buffered: 0 } : {})
    })
    persistPlayer()
  }
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pulque:sync-data-applied', () => {
    try {
      applyCloudOverridesToPlayer()
    } catch {
      // ignore listener errors during early boot
    }
  })
}

audioEngine.onProgress = (buffered, duration) => {
  if (appExiting) return
  usePlayerStore.setState({ buffered: duration > 0 ? clamp(buffered / duration, 0, 1) : 0 })
}
audioEngine.onEnded = () => {
  // 退出应用后绝不能因为音频结束事件跳到下一首
  if (appExiting) return
  usePlayerStore.getState().handleEnded()
}
audioEngine.onWaiting = () => {
  if (appExiting) return
  if (usePlayerStore.getState().isPlaying) usePlayerStore.setState({ isBuffering: true })
}
audioEngine.onPlaying = () => {
  if (appExiting) return
  lastTimeUpdatePerf = performance.now()
  resetPlaybackHealthWatchdog()
  usePlayerStore.setState({ isPlaying: true, isLoading: false, isBuffering: false, error: null })
}
audioEngine.onPause = (unexpected) => {
  if (appExiting) return
  resetPlaybackHealthWatchdog()
  const s = usePlayerStore.getState()
  if (s.isLoading) return
  // 音频焦点（其他应用播放/来电/导航打断）与切后台挂起统一由 Chromium WebView 原生处理：
  // 这里只同步真实播放状态，不再在切后台时保留假的“播放中”，也不在回前台时强行抢焦点续播。
  if (s.isPlaying || !unexpected) {
    const live = audioEngine.getPlaybackTime()
    usePlayerStore.setState(live != null ? { isPlaying: false, currentTime: live * 1000 } : { isPlaying: false })
    syncNativePlaybackProgress()
  }
  saveProgressMarker(true)
  persistPlayer()
}
audioEngine.onCanPlay = () => {
  if (appExiting) return
  usePlayerStore.setState({ isBuffering: false })
}
audioEngine.onError = (message) => {
  if (appExiting) return
  handleAudioError(message).catch(() => undefined)
}

if (typeof window !== 'undefined') {
  window.addEventListener(TRACKS_REMOVED_EVENT, (event) => {
    const tracks = (event as CustomEvent<{ tracks?: Track[] }>).detail?.tracks
    if (Array.isArray(tracks) && tracks.length) {
      usePlayerStore.getState().handleTracksRemoved(tracks)
    }
  })
  window.addEventListener('beforeunload', () => {
    persistProgressNow()
  })
  window.addEventListener('pagehide', () => {
    persistProgressNow()
  })
  if (typeof document !== 'undefined') {
    // 安卓 WebView 按 Home/锁屏/杀进程前不一定触发 beforeunload，页面隐藏时立即落盘完整播放记忆
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') persistProgressNow()
    })
  }
}

// 切后台/回前台仅负责持久化播放进度；播放与暂停状态完全跟随 audio 元素真实事件（Chromium 音频焦点）。

