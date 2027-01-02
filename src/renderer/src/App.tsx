import { lazy, memo, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { DesktopLyricPayload, LocalChangeEvent, Track } from '@shared/types'
import { useAppStore } from '@/store/app'
import { useSettingsStore } from '@/store/settings'
import { useLibraryStore, flushLibraryPersistence } from '@/store/library'
import { checkPlaybackHealth, getActualPlaybackPositionSec, getPlaybackSeekRevision, getSmoothPlaybackTimeMs, prepareForAppExit, usePlayerStore, ensureLocalTrackCover, syncNativePlaybackProgress } from '@/store/player'
import { hasLocalCoverResource, isLocalCoverProbeDone } from '@/lib/localResources'
import { useDownloadsStore } from '@/store/downloads'
import { useSyncStore, refreshCloudFromRemote } from '@/store/sync'
import { useCloudMusicStore } from '@/store/cloudMusic'
import { CloudUploadDock } from '@/components/CloudUploadDock'
import { lyricKey, flushPersistedLyrics, useLyricsStore } from '@/store/lyrics'
import { toast } from '@/store/toast'
import { applyAppearance } from '@/lib/appearance'
import { getLyricWindow } from '@/lib/lrc'
import { safeError } from '@/lib/utils'
import { effectiveCoverOverrideForTrack, lyricOffsetForTrack } from '@shared/songOverrides'
import { isMobileApp } from '@/lib/platform'
import { runAutoCleanupIfNeeded } from '@/lib/autoClean'
import { applyAudioEffect } from '@/lib/audioEffects'
import { localTrackFromCompletedTask } from '@/lib/localTrackFromDownload'

function fallbackCoverUrl(track: { source?: string; filePath?: string; pic?: string | null } | null | undefined): string {
  if (!track) return ''
  if (track.source === 'local' && track.filePath && !hasLocalCoverResource(track as any) && !isLocalCoverProbeDone(track as any)) {
    return ''
  }
  return track.pic || ''
}
const TitleBar = lazy(() => import('@/components/TitleBar').then((m) => ({ default: m.TitleBar })))
const Sidebar = lazy(() => import('@/components/Sidebar').then((m) => ({ default: m.Sidebar })))
const PlayerBar = lazy(() => import('@/components/PlayerBar').then((m) => ({ default: m.PlayerBar })))
const NowPlayingPanel = lazy(() => import('@/components/NowPlayingPanel').then((m) => ({ default: m.NowPlayingPanel })))
const FullPlayer = lazy(() => import('@/components/FullPlayer').then((m) => ({ default: m.FullPlayer })))
import { ContextMenu } from '@/components/ContextMenu'
import { QqLoading } from '@/components/QqLoading'
import { DownloadQualityModal } from '@/components/DownloadQualityModal'
import { AddToPlaylistModal } from '@/components/AddToPlaylistModal'
import { CommentsDrawer } from '@/components/CommentsDrawer'
import { LoginModal } from '@/components/LoginModal'
import { Toasts } from '@/components/Toasts'
import { MobileNav } from '@/components/MobileNav'
import { MobileHeader } from '@/components/MobileHeader'
import { MobileMiniPlayer } from '@/components/MobileMiniPlayer'
import { MobileUpdateModal } from '@/components/MobileUpdateModal'
import { LyricMatchSheet } from '@/components/LyricMatchSheet'
const MobileFullPlayer = lazy(() => import('@/components/MobileFullPlayer').then((m) => ({ default: m.MobileFullPlayer })))
const MobileLikedPage = lazy(() => import('@/pages/MobileLikedPage').then((m) => ({ default: m.MobileLikedPage })))
const MobileLocalPage = lazy(() => import('@/pages/MobileLocalPage').then((m) => ({ default: m.MobileLocalPage })))
const MobileCloudLibraryPage = lazy(() => import('@/pages/MobileCloudLibraryPage').then((m) => ({ default: m.MobileCloudLibraryPage })))
const CloudLibraryPage = lazy(() => import('@/pages/CloudLibraryPage').then((m) => ({ default: m.CloudLibraryPage })))
const MobilePlaylistsPage = lazy(() => import('@/pages/MobilePlaylistsPage').then((m) => ({ default: m.MobilePlaylistsPage })))
const MobileDownloadsPage = lazy(() => import('@/pages/MobileDownloadsPage').then((m) => ({ default: m.MobileDownloadsPage })))
const MobileSettingsPage = lazy(() => import('@/pages/MobileSettingsPage').then((m) => ({ default: m.MobileSettingsPage })))
const MobileHistoryPage = lazy(() => import('@/pages/MobileHistoryPage').then((m) => ({ default: m.MobileHistoryPage })))
const MobileSquarePage = lazy(() => import('@/pages/MobileSquarePage').then((m) => ({ default: m.MobileSquarePage })))
const MobilePlaylistPage = lazy(() => import('@/pages/MobilePlaylistPage').then((m) => ({ default: m.MobilePlaylistPage })))
const MobileArtistPage = lazy(() => import('@/pages/MobileArtistPage').then((m) => ({ default: m.MobileArtistPage })))
const HomePage = lazy(() => import('@/pages/HomePage').then((m) => ({ default: m.HomePage })))
const SearchPage = lazy(() => import('@/pages/SearchPage').then((m) => ({ default: m.SearchPage })))
const PlaylistPage = lazy(() => import('@/pages/PlaylistPage').then((m) => ({ default: m.PlaylistPage })))
const ChartsPage = lazy(() => import('@/pages/ChartsPage').then((m) => ({ default: m.ChartsPage })))
const PlaylistSquarePage = lazy(() => import('@/pages/PlaylistSquarePage').then((m) => ({ default: m.PlaylistSquarePage })))
const PlaylistsPage = lazy(() => import('@/pages/PlaylistsPage').then((m) => ({ default: m.PlaylistsPage })))
const UserPlaylistPage = lazy(() => import('@/pages/UserPlaylistPage').then((m) => ({ default: m.UserPlaylistPage })))
const LikedPage = lazy(() => import('@/pages/LikedPage').then((m) => ({ default: m.LikedPage })))
const HistoryPage = lazy(() => import('@/pages/HistoryPage').then((m) => ({ default: m.HistoryPage })))
const LocalPage = lazy(() => import('@/pages/LocalPage').then((m) => ({ default: m.LocalPage })))
const DownloadsPage = lazy(() => import('@/pages/DownloadsPage').then((m) => ({ default: m.DownloadsPage })))
const SettingsPage = lazy(() => import('@/pages/SettingsPage').then((m) => ({ default: m.SettingsPage })))
const ArtistPage = lazy(() => import('@/pages/ArtistPage').then((m) => ({ default: m.ArtistPage })))
const AlbumPage = lazy(() => import('@/pages/AlbumPage').then((m) => ({ default: m.AlbumPage })))
import { MobileHomePage } from '@/pages/MobileHomePage'
import { MobileLibraryPage } from '@/pages/MobileLibraryPage'
const MobileSearchPage = lazy(() => import('@/pages/MobileSearchPage').then((m) => ({ default: m.MobileSearchPage })))
const MobileAiLabPage = lazy(() => import('@/pages/MobileAiLabPage').then((m) => ({ default: m.MobileAiLabPage })))
import { isFavoriteTrack } from '@/lib/localSync'
import { installSearchPersonalization } from '@/lib/searchPersonalization'
import { closeTopBackLayer } from '@/lib/backLayers'
import { coverCacheKey, reconcileCoverOverrides, resolveCoverPlan, subscribeCoverKey } from '@/lib/coverCache'

installSearchPersonalization()

/**
 * 推送桌面歌词完整状态到原生悬浮窗。
 * 使用外推后的平滑播放时间计算当前行与逐字进度，并由定时器按 80ms 频率驱动，
 * 这样原生端始终有新的进度基准可插值，不会因为 2 秒节拍或 timeupdate 延迟而慢半拍。
 */
function pushDesktopLyricState() {
  const p = usePlayerStore.getState()
  const track = p.currentTrack
  const lyricsState = useLyricsStore.getState()
  const parsed = track ? lyricsState.cache[lyricKey(track)] || null : null
  const smoothTimeMs = getSmoothPlaybackTimeMs()
  const lyricOffsets = useLibraryStore.getState().lyricOffsets
  const lyricOffsetMs = track
    ? Math.max(-5000, Math.min(5000, Number(lyricOffsetForTrack(track, lyricOffsets, useLibraryStore.getState().sourceOverrides)?.offsetMs) || 0))
    : 0
  const lyricTimeMs = smoothTimeMs + lyricOffsetMs
  const win = getLyricWindow(parsed, lyricTimeMs)
  const lines = parsed?.lines || []
  let lyricProgress = 0
  let lyricLineDurationMs = 0
  let hasKaraoke = false
  let progressKey = ''
  if (track && parsed?.synced && win.index >= 0 && lines[win.index]) {
    // 注意：歌词时间戳与 smoothTimeMs 单位都是毫秒，此前按“秒 - 毫秒”混用并把时长再乘 1000，
    // 导致原生端 progress 永远被钳到 0、lineDurationMs 放大 1000 倍，桌面歌词不会从左到右扫色。
    const start = lines[win.index].time
    const end = win.index + 1 < lines.length ? lines[win.index + 1].time : start + 8000
    const span = Math.max(600, end - start)
    lyricLineDurationMs = Math.round(span)
    lyricProgress = Math.max(0, Math.min(1, (lyricTimeMs - start) / span))
    hasKaraoke = true
    progressKey = `${track.source}:${track.id}|${win.index}|${getPlaybackSeekRevision()}`
  }
  const st = useSettingsStore.getState().settings
  const payload: DesktopLyricPayload = {
    visible: p.desktopLyricVisible,
    locked: p.desktopLyricLocked,
    playing: p.isPlaying,
    current: track ? win.current || track.name : 'PQ音乐 · 让每一首歌都有归处',
    next: track ? win.next || '' : '在搜索页找到喜欢的歌，点击播放',
    translation: win.translation || '',
    fontSize: st.desktopLyricFontSize,
    color: st.desktopLyricColor,
    opacity: st.desktopLyricOpacity,
    showTranslation: st.desktopLyricShowTranslation,
    progress: lyricProgress,
    lineDurationMs: lyricLineDurationMs,
    hasKaraoke,
    progressKey
  }
  return window.pulque.lyrics.update(payload).catch(() => undefined)
}

/**
 * 桌面歌词保活 + 回前台首帧握手。
 * 单独拆成惰性组件，避免 visibilitychange 时 setState 触发 App 整棵页面树重绘：
 * 播放页/歌词页/歌曲信息页在后台恢复时，WebView 一旦整树重绘就会出现一帧旧图层/透明残影（闪屏）。
 * 本组件只负责：隐藏时推送桌面歌词状态；重新可见后等双 rAF 提交完首帧，再通知原生揭开快照遮罩。
 */
function DesktopLyricRuntime() {
  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const isPlaying = usePlayerStore((s) => s.isPlaying)
  const desktopLyricVisible = usePlayerStore((s) => s.desktopLyricVisible)
  const desktopLyricLocked = usePlayerStore((s) => s.desktopLyricLocked)
  const parsedLyrics = useLyricsStore((s) => (currentTrack ? s.cache[lyricKey(currentTrack)] || null : null))
  const settings = useSettingsStore((s) => s.settings)
  const [pageHidden, setPageHidden] = useState(
    () => typeof document !== 'undefined' && document.visibilityState === 'hidden'
  )

  // 冷启动/从后台恢复的本地当前曲目若还没有本地封面（如超过扫描时内嵌封面提取上限），
  // 走本地懒提取补齐；不发起任何线上请求。
  useEffect(() => {
    if (currentTrack?.source === 'local' && currentTrack.filePath && !hasLocalCoverResource(currentTrack)) {
      ensureLocalTrackCover(currentTrack).catch(() => undefined)
    }
  }, [currentTrack?.source, currentTrack?.id, currentTrack?.filePath, currentTrack?.pic])

  // 只有桌面歌词实际开启时才加载歌词；冷启动恢复上次歌曲但桌面歌词关闭时不发任何歌词请求。
  useEffect(() => {
    if (!desktopLyricVisible || !currentTrack) return
    useLyricsStore.getState().fetch(currentTrack).catch(() => undefined)
  }, [desktopLyricVisible, currentTrack?.id, currentTrack?.source])

  useEffect(() => {
    pushDesktopLyricState()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    desktopLyricVisible,
    desktopLyricLocked,
    isPlaying,
    currentTrack?.id,
    currentTrack?.source,
    parsedLyrics,
    settings.desktopLyricFontSize,
    settings.desktopLyricColor,
    settings.desktopLyricOpacity,
    settings.desktopLyricShowTranslation
  ])

  useEffect(() => {
    let raf1 = 0
    let raf2 = 0
    let settleTimer = 0
    let readyFallbackTimer = 0
    // Android 端为保持后台音频与桌面歌词计时器，原生在 onStop 后仍会让 WebView 处于“可运行”状态，
    // 这会把 document.visibilityState 误置回 visible。这里以原生生命周期事件为准确认前后台：
    // onPause 发 pulque:native-background，onResume 发 pulque:native-foreground。
    let nativeBackground = false
    let readyNotified = true
    const cancelHandshake = () => {
      readyNotified = true
      if (raf1) window.cancelAnimationFrame(raf1)
      if (raf2) window.cancelAnimationFrame(raf2)
      if (settleTimer) window.clearTimeout(settleTimer)
      if (readyFallbackTimer) window.clearTimeout(readyFallbackTimer)
      raf1 = raf2 = settleTimer = readyFallbackTimer = 0
    }
    const notifyNativeReady = () => {
      if (readyNotified) return
      readyNotified = true
      if (raf1) window.cancelAnimationFrame(raf1)
      if (settleTimer) window.clearTimeout(settleTimer)
      if (readyFallbackTimer) window.clearTimeout(readyFallbackTimer)
      raf1 = 0
      settleTimer = 0
      readyFallbackTimer = 0
      try {
        const fn = (window.pulque?.app as any)?.notifyForegroundReady
        if (typeof fn === 'function') Promise.resolve(fn()).catch(() => undefined)
      } catch {
        // ignore
      }
    }
    const runForegroundHandshake = () => {
      // 回前台：原生仍会等 WebView 真正 onDraw 后再揭开快照，这里不再额外叠加 50ms 等待，
      // 首个 rAF 提交完所需状态后立刻握手，缩短从后台返回时的遮罩停留时间；定时器仅作低帧率兜底。
      cancelHandshake()
      readyNotified = false
      raf1 = window.requestAnimationFrame(() => {
        raf1 = 0
        notifyNativeReady()
      })
      readyFallbackTimer = window.setTimeout(notifyNativeReady, 90)
    }
    const enterBackground = () => {
      cancelHandshake()
      try {
        document.documentElement.classList.add('app-background')
      } catch {
        // ignore
      }
      // 安卓原生 onPause 可能不触发 visibilitychange：切后台前主动把曲库/歌词缓存落盘，
      // 避免本地歌曲刚匹配好的封面/歌词在应用升级/被回收后丢失，重启又发起重复线上请求。
      flushLibraryPersistence()
      flushPersistedLyrics()
      setPageHidden(true)
      pushDesktopLyricState()
    }
    const onVisibility = () => {
      const hidden = document.visibilityState === 'hidden' || nativeBackground
      if (!hidden) {
        try {
          document.documentElement.classList.remove('app-background')
        } catch {
          // ignore
        }
      }
      setPageHidden(hidden)
      if (hidden) {
        enterBackground()
        return
      }
      runForegroundHandshake()
    }
    const onNativeBackground = () => {
      nativeBackground = true
      enterBackground()
    }
    const onNativeForeground = () => {
      nativeBackground = false
      try {
        document.documentElement.classList.remove('app-background')
      } catch {
        // ignore
      }
      setPageHidden(false)
      runForegroundHandshake()
    }
    try {
      if (document.visibilityState === 'hidden') document.documentElement.classList.add('app-background')
    } catch {
      // ignore
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pulque:native-background', onNativeBackground)
    window.addEventListener('pulque:native-foreground', onNativeForeground)
    return () => {
      cancelHandshake()
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pulque:native-background', onNativeBackground)
      window.removeEventListener('pulque:native-foreground', onNativeForeground)
    }
  }, [])

  // 桌面歌词处于后台显示阶段时，以 220ms 提供换行/校准基准，逐字渐变交由原生 60fps 插值；
  // 前台只有 1.5s 低频保活，避免 80ms 跨桥调用持续占用 JS/WebView 主线程造成卡顿。
  useEffect(() => {
    if (!desktopLyricVisible) return
    if (pageHidden) pushDesktopLyricState()
    const delay = pageHidden ? (isPlaying ? 220 : 400) : 1500
    const id = window.setInterval(pushDesktopLyricState, delay)
    return () => window.clearInterval(id)
  }, [desktopLyricVisible, isPlaying, pageHidden])

  return null
}

export default function App() {
  const page = useAppStore((s) => s.page)
  const homeTab = useAppStore((s) => s.homeTab)
  const mainRef = useRef<HTMLDivElement | null>(null)
  const playbackEngagedRef = useRef(false)
  const quitInFlightRef = useRef(false)
  const bootAtRef = useRef(Date.now())
  const dragDepth = useRef(0)
  const [dragging, setDragging] = useState(false)
  const [updateOpen, setUpdateOpen] = useState(false)
  const [updateInfo, setUpdateInfo] = useState<any | null>(null)
  // 首页 / 我的 两个常驻根页面保持挂载：切 tab 只切换显隐并重播入场动画，避免每次重建整页造成掉帧与状态丢失
  const rootKind = page.name === 'home' || page.name === 'library' ? page.name : null
  const [rootCache, setRootCache] = useState<string[]>(() => (rootKind ? [rootKind] : []))
  const rootCacheRef = useRef(rootCache)
  const rootRefs = useRef<Record<string, HTMLDivElement | null>>({})
  const rootVeilRef = useRef<HTMLSpanElement | null>(null)
  const rootScrollRef = useRef<Record<string, number>>({})
  const prevRootKindRef = useRef<string | null>(rootKind)
  const prevPageRef = useRef(page)
  // 根页面常驻后仍会用 memo 隔离父级重渲染，切 tab 时只切换显隐，不再执行两个整页的 render
  const RootHome = useMemo(
    () =>
      memo(function RootHome({ active }: { active: boolean }) {
        return <MobileHomePage active={active} />
      }),
    []
  )
  const RootLibrary = useMemo(
    () =>
      memo(function RootLibrary() {
        return <MobileLibraryPage />
      }),
    []
  )

  const theme = useSettingsStore((s) => s.settings.theme)
  const accent = useSettingsStore((s) => s.settings.accent)
  const reduceMotion = useSettingsStore((s) => s.settings.reduceMotion)
  const settings = useSettingsStore((s) => s.settings)
  const downloadDir = settings.downloadDir
  const localFolders = useLibraryStore((s) => s.localFolders)
  const localFiles = useLibraryStore((s) => s.localFiles)

  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const isPlaying = usePlayerStore((s) => s.isPlaying)
  const duration = usePlayerStore((s) => s.duration)
  const favorites = useLibraryStore((s) => s.favorites)
  const lyricOverrides = useLibraryStore((s) => s.lyricOverrides)
  const coverOverrides = useLibraryStore((s) => s.coverOverrides)
  const sourceOverrides = useLibraryStore((s) => s.sourceOverrides)
  const queueLength = usePlayerStore((s) => s.queue.length)
  const rate = usePlayerStore((s) => s.rate)
  const fullPlayerOpen = usePlayerStore((s) => s.fullPlayerOpen)
  // 后台/息屏时彻底停掉 JS 1s 定时器：原生前台服务负责保活与 MediaSession 进度外推，
  // 只在原生 10s 心跳里唤醒页面做一次健康检查，避免每秒唤醒 WebView/音频线程造成“一秒一顿”。
  const [appBackgrounded, setAppBackgrounded] = useState(() => {
    try {
      return document.documentElement.classList.contains('app-background') || document.visibilityState === 'hidden'
    } catch {
      return false
    }
  })

  useEffect(() => {
    const sync = () => {
      try {
        setAppBackgrounded(document.documentElement.classList.contains('app-background') || document.visibilityState === 'hidden')
      } catch {
        setAppBackgrounded(document.visibilityState === 'hidden')
      }
      if (document.visibilityState === 'visible') refreshCloudFromRemote({ force: true }).catch(() => undefined)
    }
    const onBackground = () => setAppBackgrounded(true)
    const onForeground = () => {
      setAppBackgrounded(false)
      refreshCloudFromRemote({ force: true }).catch(() => undefined)
    }
    window.addEventListener('pulque:native-background', onBackground)
    window.addEventListener('pulque:native-foreground', onForeground)
    document.addEventListener('visibilitychange', sync)
    return () => {
      window.removeEventListener('pulque:native-background', onBackground)
      window.removeEventListener('pulque:native-foreground', onForeground)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [])

  useEffect(() => {
    reconcileCoverOverrides(coverOverrides)
  }, [coverOverrides])

  useEffect(() => {
    if (!currentTrack) return
    useLyricsStore.getState().refreshOverride(currentTrack)
  }, [lyricOverrides, sourceOverrides, currentTrack?.source, currentTrack?.id, currentTrack?.overrideKey])

  useEffect(() => {
    applyAppearance({ theme, accent, reduceMotion })
    if (isMobileApp()) {
      const fn = (window.pulque.app as any)?.setStatusBarTheme
      if (typeof fn === 'function') fn(theme).catch(() => undefined)
    }
  }, [theme, accent, reduceMotion])

  // 恢复上次选择的听感音效（关闭时也会显式关闭处理，避免残留均衡）
  useEffect(() => {
    applyAudioEffect(settings.audioEffect || 'off').catch(() => undefined)
  }, [settings.audioEffect])

  // 自动清洗：启动后延迟执行、每 30 分钟一次、回到前台时补一次（内部 10 分钟节流）
  useEffect(() => {
    let disposed = false
    const run = () => {
      if (document.visibilityState === 'hidden') return
      runAutoCleanupIfNeeded()
        .then((res) => {
          if (disposed || !res) return
          window.dispatchEvent(new CustomEvent('pulque:auto-clean-done', { detail: res }))
        })
        .catch(() => undefined)
    }
    const first = window.setTimeout(run, 6000)
    const timer = window.setInterval(run, 30 * 60 * 1000)
    const onVisible = () => {
      if (document.visibilityState === 'visible') run()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      disposed = true
      window.clearTimeout(first)
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  useEffect(() => {
    const onOpenUpdate = () => {
      setUpdateInfo(null)
      setUpdateOpen(true)
    }
    window.addEventListener('pulque:open-update', onOpenUpdate)
    return () => window.removeEventListener('pulque:open-update', onOpenUpdate)
  }, [])

  // 更新检查只在用户主动打开设置里的“检查更新”时发起，不在冷启动后台偷偷联网。

  // 冷启动完成后逐个预取子页面代码块：一次只评估一个模块，避免十几个大 chunk 同时编译
  // 抢占主线程/软件光栅队列，导致刚启动的几秒内切页、滚动突然卡住数秒
  useEffect(() => {
    if (!isMobileApp()) return
    let cancelled = false
    const jobs: Array<() => Promise<unknown>> = [
      () => import('@/components/MobileFullPlayer'),
      () => import('@/pages/MobileLikedPage'),
      () => import('@/pages/MobileLocalPage'),
      () => import('@/pages/MobilePlaylistsPage'),
      () => import('@/pages/MobileSettingsPage'),
      () => import('@/pages/MobileHistoryPage'),
      () => import('@/pages/MobileSquarePage'),
      () => import('@/pages/MobileDownloadsPage'),
      () => import('@/pages/MobilePlaylistPage'),
      () => import('@/pages/MobileArtistPage'),
      () => import('@/pages/UserPlaylistPage'),
      () => import('@/pages/MobileSearchPage'),
      () => import('@/pages/MobileAiLabPage')
    ]
    const w = window as any
    let idleId: number | undefined
    let timerId: number | undefined
    let index = 0
    const scheduleNext = (delay: number) => {
      if (cancelled) return
      if (delay > 0) {
        timerId = window.setTimeout(() => {
          timerId = undefined
          scheduleNext(0)
        }, delay)
        return
      }
      if (typeof w.requestIdleCallback === 'function') {
        idleId = w.requestIdleCallback(runOne, { timeout: 5000 })
      } else {
        timerId = window.setTimeout(runOne, 260)
      }
    }
    const runOne = () => {
      if (cancelled || index >= jobs.length) return
      const job = jobs[index++]
      Promise.resolve()
        .then(job)
        .catch(() => undefined)
        .finally(() => {
          if (cancelled) return
          scheduleNext(360)
        })
    }
    // 启动后先让首页首屏动画与图片加载彻底安静下来，再按空闲帧逐个加载
    scheduleNext(3200)
    return () => {
      cancelled = true
      if (idleId !== undefined && typeof w.cancelIdleCallback === 'function') w.cancelIdleCallback(idleId)
      if (timerId !== undefined) window.clearTimeout(timerId)
    }
  }, [])

  useEffect(() => {
    const onBack = () => {
      const app = useAppStore.getState()
      const player = usePlayerStore.getState()
      if (app.contextMenu) {
        app.closeContextMenu()
        return
      }
      if (app.loginOpen) {
        app.closeLogin()
        return
      }
      if (app.commentsTarget) {
        app.closeComments()
        return
      }
      if (app.downloadDialog) {
        app.closeDownloadDialog()
        return
      }
      if (app.addToPlaylistTarget) {
        app.closeAddToPlaylist()
        return
      }
      // 浮层（播放页更多菜单、选封面/换源等）必须优先于全屏播放器关闭，
      // 否则系统边缘返回手势会把整个播放页收起。
      if (closeTopBackLayer()) return
      if (player.fullPlayerSheet) {
        player.setFullPlayerSheet(null)
        return
      }
      if (player.fullPlayerOpen) {
        player.closeFullPlayer()
        return
      }
      if (app.historyIndex > 0) {
        app.back()
        return
      }
      if (quitInFlightRef.current) return
      quitInFlightRef.current = true
      // 退出前先定格当前歌曲与进度、暂停播放并清掉通知服务，再让原生结束 Activity
      prepareForAppExit()
        .catch(() => undefined)
        .finally(() => {
          window.pulque.app.quit().catch(() => undefined)
        })
    }
    window.addEventListener('pulque:back', onBack)
    return () => window.removeEventListener('pulque:back', onBack)
  }, [])

  useLayoutEffect(() => {
    const main = mainRef.current
    const prev = prevPageRef.current
    // 根页各自保留滚动位置：滚动时被动记录，切 tab 时不做任何 scrollTop 读取/写入，
    // 避免刚提交 visibility 样式后同步强制样式重算与整页布局（614 个布局对象，主线程长任务）。
    if (main && !rootKind && prev !== page) main.scrollTop = 0
    if (rootKind) {
      if (!rootCacheRef.current.includes(rootKind)) {
        rootCacheRef.current = [...rootCacheRef.current, rootKind]
        setRootCache(rootCacheRef.current)
      }
      // 常驻页切换的入场过渡改为轻量幕布淡出：只动画一层纯色遮罩的 opacity（合成层零重排），
      // 避免给整页大 DOM 做 opacity 动画时触发整页栅格化长任务与掉帧。
      if (prevRootKindRef.current !== rootKind) {
        // 仅从子页面返回根页且确有历史滚动时才在下一帧恢复；tab 之间切换时两个根页一直保持挂载，
        // 浏览器会保留各自滚动位置，无需读写 scrollTop。
        if (prevRootKindRef.current === null) {
          const saved = rootScrollRef.current[rootKind] || 0
          const nextEl = rootRefs.current[rootKind]
          if (saved > 0 && nextEl) {
            window.requestAnimationFrame(() => {
              nextEl.scrollTop = saved
            })
          }
        }
        const veil = rootVeilRef.current
        if (veil && typeof veil.animate === 'function') {
          try {
            veil.animate([{ opacity: 0.3 }, { opacity: 0 }], {
              duration: 210,
              easing: 'cubic-bezier(0.22, 1, 0.36, 1)'
            })
          } catch {
            // ignore
          }
        }
      }
      prevRootKindRef.current = rootKind
    } else {
      prevRootKindRef.current = null
    }
    prevPageRef.current = page
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, rootKind])

  useEffect(() => {
    // 预热「我的」根页：首次进入时整页挂载（400+ 节点与一批入场动画）会与点击动画抢主线程。
    // 首屏稳定后在空闲时段把「我的」提前挂载进常驻根页缓存（离屏 transform 隐藏），
    // 这样用户点底部「我的」时只剩显隐切换与幕布过渡，不再触发整页 mount/layout/paint 长任务。
    if (!isMobileApp() || !rootKind) return
    if (rootCacheRef.current.includes('library')) return
    let cancelled = false
    let timer: number | undefined
    let idleId: number | undefined
    const warm = () => {
      if (cancelled || rootCacheRef.current.includes('library')) return
      rootCacheRef.current = [...rootCacheRef.current, 'library']
      setRootCache(rootCacheRef.current)
    }
    const schedule = () => {
      if (cancelled) return
      const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback
      if (typeof ric === 'function') {
        idleId = ric(warm, { timeout: 1400 })
      } else {
        timer = window.setTimeout(warm, 700)
      }
    }
    timer = window.setTimeout(schedule, 650)
    return () => {
      cancelled = true
      if (timer !== undefined) window.clearTimeout(timer)
      if (idleId !== undefined) {
        try {
          (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback?.(idleId)
        } catch { /* ignore */ }
      }
    }
  }, [rootKind])

  useEffect(() => {
    // 进入收藏/歌单/最近播放等任意页面时轻量校准云端（云端未变化时仅 HEAD/PROPFIND 零正文），
    // 避免用户停留在旧页面看到过时的收藏数量或清空前的旧列表。
    // 放在空闲回调里执行，避免云端校准的序列化/解密工作与切页点击动画抢同一帧主线程。
    if (useSyncStore.getState().syncing) return
    // 仅曲库/收藏/历史等对云端数据敏感的页面需要切页轻量校准；设置/搜索等页面不反复触发网络/序列化
    const syncSensitivePages = new Set([
      'home',
      'library',
      'liked',
      'local',
      'cloud-library',
      'playlists',
      'history',
      'playlist',
      'user-playlist'
    ])
    if (!syncSensitivePages.has(page.name)) return
    let cancelled = false
    let timeoutId: number | undefined
    let idleId: number | undefined
    const run = () => {
      if (cancelled) return
      if (useCloudMusicStore.getState().upload.active) return
      refreshCloudFromRemote().catch(() => undefined)
      useCloudMusicStore.getState().revalidate()
    }
    const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback
    if (typeof ric === 'function') {
      idleId = ric(run, { timeout: 1200 })
    } else {
      timeoutId = window.setTimeout(run, 600)
    }
    return () => {
      cancelled = true
      if (idleId !== undefined) {
        try {
          (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback?.(idleId)
        } catch { /* ignore */ }
      }
      if (timeoutId !== undefined) window.clearTimeout(timeoutId)
    }
  }, [page, rootKind])

  useEffect(() => {
    const stopAutoSync = useSyncStore.getState().startAutoSync()
    // 自建云端曲库：应用启动先读本地缓存清单，再后台按 ETag/元数据轻量校准（未登录/无权限自动降级）
    useCloudMusicStore.getState().init().catch(() => undefined)
    const unsubLibrary = useLibraryStore.subscribe((state, prev) => {
      if (!state.hydrated || !prev.hydrated) return
      // 云同步合并回写本地数据时不能再反向排一次自动同步，否则会陷入“拉取→apply→8 秒后再拉取”的流量死循环。
      // 同步期间的用户改动由 writeLibrary 触发的自动同步 + finalize 的未同步指纹检测兜底追平。
      if (useSyncStore.getState().syncing) return
      // 云端批量上传进行中：每首绑定都会改动收藏/歌单/历史，不能边传边触发云同步抢主线程
      if (useCloudMusicStore.getState().upload.active) return
      if (
        state.favorites !== prev.favorites ||
        state.playlists !== prev.playlists ||
        state.lyricOverrides !== prev.lyricOverrides ||
        state.lyricOffsets !== prev.lyricOffsets ||
        state.coverOverrides !== prev.coverOverrides ||
        state.sourceOverrides !== prev.sourceOverrides
      ) {
        // 收藏/歌单/手动云数据改动：短防抖后尽快上传，清空收藏等操作无需等 8 秒
        useSyncStore.getState().scheduleAutoSync(1200)
      } else if (
        state.history !== prev.history ||
        state.searchHistory !== prev.searchHistory ||
        state.syncMeta !== prev.syncMeta
      ) {
        useSyncStore.getState().scheduleAutoSync(6000)
      }
    })
    const unsubSettings = useSettingsStore.subscribe((state, prev) => {
      if (!state.hydrated || !prev.hydrated) return
      if (useSyncStore.getState().syncing) return
      if (state.settings !== prev.settings) useSyncStore.getState().scheduleAutoSync(1200)
    })
    return () => {
      stopAutoSync()
      unsubLibrary()
      unsubSettings()
    }
  }, [])

  useEffect(() => {
    // 订阅主进程/原生层推送的本地文件增量变化：增删改只更新受影响曲目，整体接近即时且开销极低。
    const local = window.pulque.local as any
    const onLocalChanged = (event: LocalChangeEvent) => {
      if (!event) return
      if (event.snapshot) {
        useLibraryStore.getState().setLocalTracks(event.snapshot, Date.now())
        return
      }
      if (event.upserted?.length || event.removedPaths?.length) {
        useLibraryStore.getState().applyLocalFileChanges(event.upserted || [], event.removedPaths || [])
      }
      if (event.full) {
        // 无法局部对账（首次基线建立/大批量变化/监听错误）时由 App 统一静默全量校准，
        // 即使本地页当前未挂载也不会漏掉外部文件变化。
        const lib = useLibraryStore.getState()
        const mobile = isMobileApp()
        const folders = mobile
          ? lib.localFolders
          : Array.from(new Set([useSettingsStore.getState().settings.downloadDir, ...lib.localFolders].filter(Boolean) as string[]))
        const files = mobile ? [] : lib.localFiles
        Promise.resolve(window.pulque.local.scan(folders, files))
          .then((res) => {
            if (!res || !Array.isArray(res.tracks)) return
            const latest = useLibraryStore.getState()
            const prevKeys = new Set(latest.localTracks.map((t) => `${t.filePath || ''}|${t.id}`))
            const sameSet =
              latest.localTracks.length === res.tracks.length &&
              res.tracks.every((t: Track) => prevKeys.has(`${t.filePath || ''}|${t.id}`))
            latest.setLocalTracks(res.tracks, sameSet ? latest.lastScanAt || Date.now() : Date.now())
          })
          .catch(() => undefined)
      }
    }
    const onChanged = local?.onChanged
    const off = typeof onChanged === 'function' ? onChanged(onLocalChanged) : () => undefined
    return () => {
      if (typeof off === 'function') off()
    }
  }, [])

  useEffect(() => {
    // 只监听当前下载目录/本地音乐文件夹与单文件父目录，由 fs.watch / MediaStore ContentObserver 驱动刷新。
    const local = window.pulque.local as any
    if (typeof local?.watch !== 'function') return
    // Android 端只传文件夹选择器返回的 document tree URI；downloadDir 是相对路径，不能当 URI 解析。
    const folders = isMobileApp()
      ? localFolders
      : Array.from(new Set([downloadDir, ...localFolders].filter(Boolean) as string[]))
    Promise.resolve(local.watch(folders, localFiles)).catch(() => undefined)
  }, [downloadDir, localFolders, localFiles])

  useEffect(() => {
    let localRefreshTimer: ReturnType<typeof setTimeout> | null = null
    const completedHandled = new Set<string>()
    const pendingLocalReplacements = new Map<string, string>() // oldPath -> newPath
    const refreshLocalLibrary = (
      paths: string[] = [],
      replacement?: { oldPath: string; newPath: string }
    ) => {
      if (replacement?.oldPath && replacement.newPath) {
        pendingLocalReplacements.set(replacement.oldPath, replacement.newPath)
      }
      if (localRefreshTimer) clearTimeout(localRefreshTimer)
      localRefreshTimer = setTimeout(() => {
        localRefreshTimer = null
        try {
          const scanMedia = (window.pulque.local as any).scanMediaFiles
          if (typeof scanMedia === 'function' && paths.length) {
            void Promise.resolve(scanMedia(paths)).catch(() => undefined)
          }
          // 本地条目已在完成回调里即时插入，文件监听会在落盘后按增量事件校准元数据；
          // 不再做整库全量扫描/查重，避免下载完成后的卡顿与资源消耗。
          pendingLocalReplacements.clear()
        } catch {
          // 下载完成后刷新本地曲库失败不打断播放
        }
      }, 800)
    }
    const handleCompletedTask = (task: any) => {
      if (task.status !== 'completed' || completedHandled.has(task.id)) return
      completedHandled.add(task.id)
      // 近即时更新本地列表：用下载任务已有的曲目元数据直接构造本地条目（与全量扫描同 id），
      // 不等 MediaStore 刷新和整库重扫；后台再静默校准。
      const immediateLocalTrack = localTrackFromCompletedTask(task)
      if (immediateLocalTrack) {
        const lib = useLibraryStore.getState()
        if (task.replacedLocalPath) {
          const oldTrack = lib.localTracks.find((t) => t.filePath === task.replacedLocalPath) || null
          lib.rebindLocalTrackFile(task.replacedLocalPath, oldTrack, immediateLocalTrack)
        } else {
          lib.upsertLocalTrack(immediateLocalTrack)
        }
      }
      if (task.replacedLocalPath && task.filePath) {
        refreshLocalLibrary([task.filePath], { oldPath: task.replacedLocalPath, newPath: task.filePath })
      } else {
        refreshLocalLibrary(task.filePath ? [task.filePath] : [])
      }
    }
    const offChanged = window.pulque.downloads.onChanged((tasks) => {
      useDownloadsStore.getState().setTasks(tasks)
      // 下载解析自动回退到其它来源时，不把收藏/歌单/历史里的原曲目改写成回退来源；
      // 实际下载到的来源会随本地文件的 downloadSource 绑定（跨端播放以实际文件来源为准）。
      for (const task of tasks) {
        handleCompletedTask(task)
      }
    })
    const offCompleted = window.pulque.downloads.onCompleted((task) => {
      if (task.replacedLocalPath) {
        toast.success('下载完成并已替换本地文件', `${task.track.name} - ${task.track.artist.join(' / ')}`)
      } else {
        toast.success('下载完成', `${task.track.name} - ${task.track.artist.join(' / ')}`)
      }
      handleCompletedTask(task)
    })
    return () => {
      if (localRefreshTimer) clearTimeout(localRefreshTimer)
      offChanged()
      offCompleted()
    }
  }, [])

  useEffect(() => {
    const off = window.pulque.player.onCommand((command) => {
      const p = usePlayerStore.getState()
      if (command === 'play-pause') p.togglePlay().catch(() => undefined)
      else if (command === 'next') p.next().catch(() => undefined)
      else if (command === 'prev') p.prev().catch(() => undefined)
      else if (command === 'stop') p.stop()
    })
    return off
  }, [])

  useEffect(() => {
    const offLock = window.pulque.lyrics.onLockChange((locked) => {
      usePlayerStore.setState({ desktopLyricLocked: locked })
      useSettingsStore.getState().update({ desktopLyricLocked: locked })
    })
    const offVisible = window.pulque.lyrics.onVisibleChange((visible) => {
      const prev = usePlayerStore.getState().desktopLyricVisible
      usePlayerStore.setState({ desktopLyricVisible: visible })
      useSettingsStore.getState().update({ desktopLyricVisible: visible })
      if (visible && !prev) toast.success('桌面歌词已开启', '离开 PQ 音乐后显示，水平居中，可上下拖动并记住位置', 2600)
    })
    const offSettings = (window.pulque.lyrics as any).onSettingsChange?.(
      (patch: { showTranslation?: boolean; fontSize?: number }) => {
        const cur = useSettingsStore.getState().settings
        const next: Partial<typeof cur> = {}
        if (typeof patch?.showTranslation === 'boolean' && patch.showTranslation !== cur.desktopLyricShowTranslation) {
          next.desktopLyricShowTranslation = patch.showTranslation
        }
        if (typeof patch?.fontSize === 'number') {
          const fs = Math.round(patch.fontSize)
          if (fs !== cur.desktopLyricFontSize) next.desktopLyricFontSize = fs
        }
        if (Object.keys(next).length) useSettingsStore.getState().update(next)
      }
    )
    return () => {
      offLock()
      offVisible()
      offSettings?.()
    }
  }, [])

  useEffect(() => {
    window.pulque.player
      .sync({
        isPlaying,
        trackName: currentTrack?.name,
        artist: currentTrack?.artist.join(' / '),
        canNext: queueLength > 0,
        canPrev: queueLength > 0
      })
      .catch(() => undefined)
    document.title = currentTrack
      ? `${currentTrack.name} - ${currentTrack.artist.join(' / ')} · PQ音乐`
      : 'PQ音乐'
    const applyMediaSession = () => {
      if (!('mediaSession' in navigator)) return
      const overrideCover = currentTrack
        ? effectiveCoverOverrideForTrack(currentTrack, useLibraryStore.getState().coverOverrides, useLibraryStore.getState().sourceOverrides)?.url || ''
        : ''
      const effectiveCover = currentTrack
        ? resolveCoverPlan(currentTrack, currentTrack.pic || '', overrideCover).items[0]?.url || overrideCover || fallbackCoverUrl(currentTrack)
        : ''
      try {
        if (currentTrack) {
          navigator.mediaSession.metadata = new MediaMetadata({
            title: currentTrack.name,
            artist: currentTrack.artist.join(' / '),
            album: currentTrack.album || '',
            artwork:
              effectiveCover && /^(https?:\/\/|data:image\/|pulque:\/\/cover\/|qiyin:\/\/cover\/|https?:\/\/localhost\/_capacitor_file_\/)/i.test(effectiveCover)
                ? [{ src: effectiveCover, sizes: '500x500', type: 'image/jpeg' }]
                : []
          })
        } else {
          navigator.mediaSession.metadata = null
        }
      } catch {
        // ignore
      }
    }
    applyMediaSession()
    // 封面缓存完成/切换时用订阅+rAF 更新系统媒体信息，避免整个 App 随缓存版本重渲染
    let raf = 0
    const key = currentTrack ? coverCacheKey(currentTrack) : ''
    const unsub = key
      ? subscribeCoverKey(key, () => {
          if (raf) return
          raf = window.requestAnimationFrame(() => {
            raf = 0
            applyMediaSession()
          })
        })
      : undefined
    return () => {
      unsub?.()
      if (raf) window.cancelAnimationFrame(raf)
    }
  }, [currentTrack, isPlaying, queueLength, coverOverrides, sourceOverrides])

  useEffect(() => {
    if (!isMobileApp() || quitInFlightRef.current) return
    const playback = (window.pulque as any).playback
    if (!playback) return
    if (!currentTrack) {
      if (playbackEngagedRef.current) playback.stop?.()
      return
    }
    if (isPlaying) playbackEngagedRef.current = true
    // 冷启动仅恢复了“上次的暂停曲目”时，不拉起前台播放服务：
    // 首帧渲染期间主线程繁忙，startForegroundService 极易 5 秒超时导致启动崩溃
    if (!playbackEngagedRef.current) return
    const isFavorite = isFavoriteTrack(favorites, currentTrack)
    const applyPlaybackState = () => {
      const overrideCover = currentTrack
        ? effectiveCoverOverrideForTrack(currentTrack, useLibraryStore.getState().coverOverrides, useLibraryStore.getState().sourceOverrides)?.url || ''
        : ''
      const effectiveCover =
        resolveCoverPlan(currentTrack, currentTrack.pic || '', overrideCover).items[0]?.url || overrideCover || fallbackCoverUrl(currentTrack)
      const livePos = getActualPlaybackPositionSec() * 1000
      playback.updateState?.({
        title: currentTrack.name,
        artist: currentTrack.artist.join(' / ') || '未知歌手',
        album: currentTrack.album || '',
        cover: effectiveCover,
        isPlaying,
        isFavorite,
        duration: duration || currentTrack.duration || 0,
        position: Number.isFinite(livePos) ? livePos : usePlayerStore.getState().currentTime || 0,
        rate: usePlayerStore.getState().rate || 1
      })
    }
    applyPlaybackState()
    let raf = 0
    const key = coverCacheKey(currentTrack)
    const unsub = key
      ? subscribeCoverKey(key, () => {
          if (raf) return
          raf = window.requestAnimationFrame(() => {
            raf = 0
            applyPlaybackState()
          })
        })
      : undefined
    return () => {
      unsub?.()
      if (raf) window.cancelAnimationFrame(raf)
    }
  }, [currentTrack?.id, currentTrack?.source, currentTrack?.name, currentTrack?.pic, currentTrack?.album, isPlaying, duration, favorites, coverOverrides, sourceOverrides, rate])

  // 前台：仅用纯 JS 1s 做健康检查；原生通知栏/锁屏进度由 PlaybackService 按 position + speed 自行外推，
  // 不再每秒跨桥 startService。后台/息屏直接停掉此定时器，由原生 10s 心跳统一唤醒。
  useEffect(() => {
    if (!isMobileApp() || !currentTrack || quitInFlightRef.current) return
    if (appBackgrounded) return
    syncNativePlaybackProgress()
    if (usePlayerStore.getState().isPlaying) checkPlaybackHealth('foreground')
    const timer = window.setInterval(() => {
      if (quitInFlightRef.current) return
      const p = usePlayerStore.getState()
      if (p.isPlaying) checkPlaybackHealth('timer')
    }, 1000)
    return () => window.clearInterval(timer)
  }, [currentTrack?.id, currentTrack?.source, appBackgrounded])

  // 锁屏/长时间后台时 Chromium 会把页面定时器节流；原生前台服务每 10s 派发一次心跳，
  // 用于做播放健康检查并按真实位置校准一次通知栏进度。
  useEffect(() => {
    if (!isMobileApp()) return
    const onNativeKeepAlive = () => {
      if (quitInFlightRef.current) return
      const p = usePlayerStore.getState()
      if (p.isPlaying) checkPlaybackHealth('keepalive')
      syncNativePlaybackProgress()
    }
    window.addEventListener('pulque:native-keepalive', onNativeKeepAlive)
    return () => window.removeEventListener('pulque:native-keepalive', onNativeKeepAlive)
  }, [])

  // 首次播放时如尚未加入「忽略电池优化」白名单，主动弹出一次系统确认框：
  // 未加白名单时长时间熄屏会进入 Doze，系统会限制后台网络与 CPU，造成在线音频持续卡顿。
  useEffect(() => {
    if (!isMobileApp() || !isPlaying) return
    const key = 'pulque_battery_whitelist_prompt_v1'
    try {
      if (localStorage.getItem(key)) return
    } catch {
      return
    }
    const app = (window.pulque?.app as any) || {}
    if (typeof app.isIgnoringBatteryOptimizations !== 'function') return
    Promise.resolve(app.isIgnoringBatteryOptimizations())
      .then((res: any) => {
        if (res?.ignoring) return
        window.setTimeout(() => {
          try {
            localStorage.setItem(key, '1')
          } catch {
            // ignore
          }
          Promise.resolve(app.requestIgnoreBatteryOptimizations?.()).catch(() => undefined)
        }, 1200)
      })
      .catch(() => undefined)
  }, [isPlaying])

  useEffect(() => {
    if (!isMobileApp()) return
    const playback = (window.pulque as any).playback
    if (!playback?.onAction) return
    const off = playback.onAction(async (action: string, data?: any) => {
      // 冷启动恢复后的短暂窗口内忽略上一次会话残留的通知栏/媒体按键指令，杜绝重启后自动续播
      if (!playbackEngagedRef.current && Date.now() - bootAtRef.current < 2600) return
      const p = usePlayerStore.getState()
      if (action === 'play') {
        // 冷启动仅恢复暂停曲目、播放服务尚未真正启用时，不接受任何“play”指令，
        // 否则恢复曲目会被误起播并立刻请求播放地址（冷启动流量/非法自动播放）。
        if (!playbackEngagedRef.current) return
        if (!p.isPlaying) await p.togglePlay()
      } else if (action === 'pause') {
        if (p.isPlaying) await p.togglePlay()
      } else if (action === 'next') {
        await p.next()
      } else if (action === 'prev') {
        await p.prev(true)
      } else if (action === 'stop') {
        p.stop()
      } else if (action === 'audio_focus_loss_transient') {
        // 来电/导航播报/其他应用短暂抢占音频焦点：暂停，但保留焦点恢复后自动续播的资格
        p.interruptPlayback(true)
      } else if (action === 'audio_focus_loss') {
        // 永久失去音频焦点：暂停且不再自动续播，直到用户重新点击播放
        p.interruptPlayback(false)
      } else if (action === 'audio_focus_gain') {
        p.resumeFromInterruption()
      } else if (action === 'audio_focus_duck') {
        p.setFocusDucked(true)
      } else if (action === 'audio_focus_unduck') {
        p.setFocusDucked(false)
      } else if (action === 'seek') {
        const pos = Number(data?.position)
        if (Number.isFinite(pos) && pos >= 0) p.seek(pos / 1000)
      } else if (action === 'like') {
        const t = p.currentTrack
        if (t) {
          const added = useLibraryStore.getState().toggleFavorite(t)
          toast.success(added ? '已添加到我喜欢' : '已取消喜欢', t.name)
        }
      } else if (action === 'queue') {
        p.setFullPlayerOpen(true)
        window.setTimeout(() => window.dispatchEvent(new CustomEvent('pulque:open-queue')), 80)
      }
    })
    return () => off?.()
  }, [])

  useEffect(() => {
    if (!('mediaSession' in navigator)) return
    const ms = navigator.mediaSession
    const set = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        ms.setActionHandler(action, handler)
      } catch {
        // ignore
      }
    }
    set('play', () => {
      if (isMobileApp() && !playbackEngagedRef.current) return
      const p = usePlayerStore.getState()
      if (!p.isPlaying) p.togglePlay().catch(() => undefined)
    })
    set('pause', () => {
      const p = usePlayerStore.getState()
      if (p.isPlaying) p.togglePlay().catch(() => undefined)
    })
    set('previoustrack', () => usePlayerStore.getState().prev().catch(() => undefined))
    set('nexttrack', () => usePlayerStore.getState().next().catch(() => undefined))
    set('seekto', (details) => {
      if (typeof details.seekTime === 'number') usePlayerStore.getState().seek(details.seekTime)
    })
    set('seekbackward', () => {
      const p = usePlayerStore.getState()
      p.seek(Math.max(0, p.currentTime / 1000 - 10))
    })
    set('seekforward', () => {
      const p = usePlayerStore.getState()
      p.seek(p.currentTime / 1000 + 10)
    })
    return () => {
      for (const action of ['play', 'pause', 'previoustrack', 'nexttrack', 'seekto', 'seekbackward', 'seekforward'] as MediaSessionAction[]) {
        set(action, null)
      }
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const tag = target?.tagName?.toLowerCase()
      const editing = tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(target?.isContentEditable)
      if (e.ctrlKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        if (useAppStore.getState().page.name !== 'search') useAppStore.getState().navigate({ name: 'search' })
        window.setTimeout(() => window.dispatchEvent(new CustomEvent('pulque:focus-search')), 60)
        return
      }
      if (editing) return
      const p = usePlayerStore.getState()
      if (e.code === 'Space') {
        e.preventDefault()
        p.togglePlay().catch(() => undefined)
      } else if (e.ctrlKey && e.key === 'ArrowLeft') {
        e.preventDefault()
        p.prev().catch(() => undefined)
      } else if (e.ctrlKey && e.key === 'ArrowRight') {
        e.preventDefault()
        p.next().catch(() => undefined)
      } else if (e.ctrlKey && e.key === 'ArrowUp') {
        e.preventDefault()
        p.setVolume(p.volume + 0.05)
      } else if (e.ctrlKey && e.key === 'ArrowDown') {
        e.preventDefault()
        p.setVolume(p.volume - 0.05)
      } else if (!e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'm') {
        p.toggleMute()
      } else if (!e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'l') {
        const t = p.currentTrack
        if (t) {
          const added = useLibraryStore.getState().toggleFavorite(t)
          toast.success(added ? '已添加到我喜欢' : '已取消喜欢', t.name)
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types || []).includes('Files')
    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      dragDepth.current += 1
      setDragging(true)
    }
    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    }
    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return
      dragDepth.current = Math.max(0, dragDepth.current - 1)
      if (dragDepth.current === 0) setDragging(false)
    }
    const onDrop = async (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      dragDepth.current = 0
      setDragging(false)
      const files = Array.from(e.dataTransfer?.files || [])
      const paths = files.map((f) => window.pulque.getPathForFile(f)).filter(Boolean)
      if (!paths.length) return
      try {
        const res = await window.pulque.local.classifyPaths(paths)
        if (!res.folders.length && !res.files.length) {
          toast.info('没有可导入的音乐文件', '请拖入音频文件或包含音乐的文件夹')
          return
        }
        res.folders.forEach((f) => useLibraryStore.getState().addLocalFolder(f))
        if (res.files.length) useLibraryStore.getState().addLocalFiles(res.files)
        useAppStore.getState().navigate({ name: 'local' })
        window.setTimeout(() => window.dispatchEvent(new CustomEvent('pulque:rescan-local')), 220)
        toast.success('已添加本地音乐', `文件夹 ${res.folders.length} 个 · 文件 ${res.files.length} 个，正在扫描…`)
      } catch (err) {
        toast.error('导入本地音乐失败', safeError(err))
      }
    }
    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [])

  const renderPage = () => {
    switch (page.name) {
      case 'home':
        return <HomePage />
      case 'search':
        return <SearchPage />
      case 'playlist':
        return <PlaylistPage key={`${page.kind}:${page.id}`} id={page.id} kind={page.kind} title={page.title} cover={page.cover} />
      case 'charts':
        return <ChartsPage />
      case 'square':
        return <PlaylistSquarePage />
      case 'playlists':
        return <PlaylistsPage />
      case 'user-playlist':
        return <UserPlaylistPage key={page.id} id={page.id} />
      case 'liked':
        return <LikedPage />
      case 'history':
        return <HistoryPage />
      case 'local':
        return <LocalPage />
      case 'cloud-library':
        return <CloudLibraryPage />
      case 'downloads':
        return <DownloadsPage />
      case 'settings':
        return <SettingsPage />
      case 'artist':
        return <ArtistPage key={page.id} id={page.id} title={page.title} />
      case 'album':
        return <AlbumPage key={page.id} id={page.id} title={page.title} />
      default:
        return <HomePage />
    }
  }

  const renderMobilePage = () => {
    switch (page.name) {
      case 'home':
        return <MobileHomePage />
      case 'search':
        return <MobileSearchPage />
      case 'library':
        return <MobileLibraryPage />
      case 'ai-lab':
        return <MobileAiLabPage />
      case 'liked':
        return <MobileLikedPage />
      case 'local':
        return <MobileLocalPage />
      case 'cloud-library':
        return <MobileCloudLibraryPage />
      case 'playlists':
        return <MobilePlaylistsPage />
      case 'downloads':
        return <MobileDownloadsPage />
      case 'settings':
        return <MobileSettingsPage initialSub={page.sub} />
      case 'history':
        return <MobileHistoryPage />
      case 'square':
        return <MobileSquarePage />
      case 'playlist':
        return <MobilePlaylistPage key={`${page.kind}:${page.id}`} id={page.id} kind={page.kind} title={page.title} cover={page.cover} />
      case 'artist':
        return <MobileArtistPage key={page.id || `name:${page.artistName || page.title || ''}`} id={page.id} artistName={page.artistName || page.title} />
      default:
        return renderPage()
    }
  }

  if (isMobileApp()) {
    const qqRoot = page.name === 'home' || page.name === 'library'
    const isSearchPage = page.name === 'search'
    const isAiLab = page.name === 'ai-lab'
    const isQqSubpage = ['liked', 'local', 'cloud-library', 'playlists', 'downloads', 'settings', 'history', 'user-playlist', 'square', 'playlist', 'artist'].includes(page.name)
    const isShuage = page.name === 'home' && homeTab === '刷歌'
    const hideMini = page.name === 'settings' || isShuage
    const hideHeader = isSearchPage || isAiLab || isQqSubpage
    return (
      <div className={`app-shell mobile-shell${qqRoot ? ' qq-root-shell' : ''}${isSearchPage ? ' qq-search-shell' : ''}${isAiLab ? ' qq-ailab-shell' : ''}${isQqSubpage ? ' qq-subpage-shell' : ''}${hideMini ? ' qq-no-mini-shell' : ''}${isShuage ? ' qq-shuage-shell' : ''}`}>{!hideHeader && <MobileHeader />}
        <DesktopLyricRuntime />
        <main className="mobile-main" ref={mainRef}>
          <div className="mobile-root-stage" style={rootKind ? undefined : { display: 'none' }} aria-hidden={!rootKind}>
            {(rootKind && !rootCache.includes(rootKind) ? [...rootCache, rootKind] : rootCache).map((kind) => {
              const active = rootKind === kind
              return (
                <div
                  key={`root:${kind}`}
                  ref={(el) => {
                    rootRefs.current[kind] = el
                  }}
                  onScroll={(e) => {
                    rootScrollRef.current[kind] = e.currentTarget.scrollTop
                  }}
                  className={`mobile-page-wrap pq-route-enter qq-wrap qq-root-page qq-root-${kind}`}
                  style={
                    active
                      ? undefined
                      : {
                          transform: 'translate3d(-100%, 0, 0)',
                          contentVisibility: 'hidden'
                        }
                  }
                  aria-hidden={!active}
                >
                  <Suspense fallback={<div className="pq-route-loading"><QqLoading compact label="正在载入…" /></div>}>
                    {kind === 'home' ? <RootHome active={active} /> : <RootLibrary />}
                  </Suspense>
                </div>
              )
            })}
            <span ref={rootVeilRef} className="mobile-root-switch-veil" aria-hidden="true" />
          </div>
          {!rootKind && (
            <div
              key={`rt:${page.name}:${'id' in page ? page.id : ''}:${'sub' in page ? page.sub || '' : ''}:${'query' in page ? page.query || '' : ''}`}
              className={`mobile-page-wrap pq-route-enter${isSearchPage ? ' qq-search-wrap' : ''}${isAiLab ? ' qq-ailab-wrap' : ''}${isQqSubpage ? ' qq-subpage-wrap' : ''}`}
            >
              <Suspense fallback={<div className="pq-route-loading"><QqLoading compact label="正在载入…" /></div>}>{renderMobilePage()}</Suspense>
            </div>
          )}
        </main>
        {!hideMini && <MobileMiniPlayer />}
        {!isQqSubpage && !isSearchPage && <MobileNav />}
        <CloudUploadDock />
        {fullPlayerOpen && (
          <Suspense fallback={null}>
            <MobileFullPlayer />
          </Suspense>
        )}
        <ContextMenu />
        <DownloadQualityModal />
        <AddToPlaylistModal />
        <CommentsDrawer />
        <LoginModal />
        <LyricMatchSheet />
        <Toasts />
        <MobileUpdateModal open={updateOpen} onClose={() => setUpdateOpen(false)} initialInfo={updateInfo} />
      </div>
    )
  }

  return (
    <Suspense fallback={<div className="app-shell" />}>
      <div className="app-shell">
        <DesktopLyricRuntime />
        <TitleBar />
        <div className="app-body">
          <Sidebar />
          <main className="main-area" ref={mainRef}>
            <div className="page-wrap"><Suspense fallback={null}>{renderPage()}</Suspense></div>
          </main>
          <NowPlayingPanel />
        </div>
        <PlayerBar />
        <MobileNav />
        <CloudUploadDock />
        <FullPlayer />
      <ContextMenu />
      <DownloadQualityModal />
      <AddToPlaylistModal />
      <CommentsDrawer />
      <LoginModal />
      <LyricMatchSheet />
      <Toasts />
      <MobileUpdateModal open={updateOpen} onClose={() => setUpdateOpen(false)} initialInfo={updateInfo} />
      {dragging && (
        <div className="drop-overlay">
          <div className="drop-card">
            <div className="drop-icon">
              <svg width="46" height="46" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                <path d="M12 16V4m0 0L7 9m5-5 5 5" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" strokeLinecap="round" />
              </svg>
            </div>
            <h3>松开鼠标，导入本地音乐</h3>
            <p>支持拖入音频文件或包含音乐的文件夹</p>
          </div>
        </div>
      )}
      </div>
    </Suspense>
  )
}
