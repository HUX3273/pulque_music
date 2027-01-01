import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { CoverCandidate, SearchArtist, Track } from '@shared/types'
import { describeCoverResolution } from '@shared/cover'
import { effectiveCoverOverrideForTrack, lyricOffsetForTrack } from '@shared/songOverrides'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Disc3,
  FolderPlus,
  Gauge,
  Headphones,
  Image as ImageIcon,
  Languages,
  ListPlus,
  Loader2,
  Mic2,
  MicVocal,
  Minus,
  MonitorPlay,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  Type,
  Share2,
  Sparkles,
  Timer,
  Trash2,
  Volume2
} from 'lucide-react'
import { MODE_LABELS, getSmoothPlaybackTimeMs, usePlayerStore } from '@/store/player'
import { useLibraryStore } from '@/store/library'
import { useDownloadsStore } from '@/store/downloads'
import { useSettingsStore } from '@/store/settings'
import { useAppStore } from '@/store/app'
import { isLyricLoadingState, lyricKey, useLyricsStore } from '@/store/lyrics'
import { toast } from '@/store/toast'
import { getLyricWindow, type ParsedLyrics } from '@/lib/lrc'
import { safeError } from '@/lib/utils'
import { isFavoriteTrack } from '@/lib/localSync'
import { getDownloadedTrackInfo, getDownloadedLocalFile } from '@/lib/downloadStatus'
import { takeCoverTransitionFrom } from '@/lib/coverTransition'
import { useHorizontalSwipe } from '@/lib/useHorizontalSwipe'
import { useBackLayer } from '@/lib/backLayers'
import { cn, formatCount, formatTime, sourceLabel } from '@/lib/utils'
import { useTrackCommentCount } from '@/lib/commentCount'
import { dampFullPageDrag, getFullPageDragVisual, swipeCommitDirection, type FullPlayerPage } from '@/lib/motion'
import { useCoverTint } from '@/lib/coverTint'
import {
  PLAYER_BG_EFFECT_OPTIONS,
  normalizePlayerBgEffect,
  playerBgEffectLabel,
  type PlayerBgEffectId
} from '@/lib/playerBgEffects'
import { useLongPressCopy } from '@/lib/longPressCopy'
import { useDelayedFlag } from '@/lib/useDelayedLoading'
import { usePerfTier } from '@/lib/usePerfTier'
import { useResolvedCoverUrl } from '@/lib/useCoverPlan'
import { AUDIO_EFFECT_PRESETS, applyAudioEffect, getAudioEffectPreset } from '@/lib/audioEffects'
import { saveImageToDevice } from '@/lib/saveImage'
import { notifyTracksRemoved } from '@/lib/trackRemoval'
import { Cover } from './Cover'
import { CoverPickerSheet } from './CoverPickerSheet'
import { ImageViewerModal } from './ImageViewerModal'
import { QqLoading } from './QqLoading'
import { VirtualList, type VirtualListHandle } from './VirtualList'
import { MobileSongDetailPage, useSongDetailPrefetch } from './MobileSongDetailPage'
import { LyricsView } from './LyricsView'
import { MarqueeText } from './MarqueeText'
import { CommentActionButton, FavoriteActionButton, trackFavoriteCount } from './mobile'
import { shareText } from '@/lib/share'
import {
  QqCamera,
  QqChevronDown,
  QqClose,
  QqCommentBubble,
  QqCommentDan,
  QqDownload,
  QqDownloadDone,
  QqMoon,
  QqMore2,
  QqNext,
  QqPause,
  QqPlay,
  QqPrev,
  QqQueue,
  QqQueueBoxSparkle,
  QqRepeat,
  QqSearch,
  QqShareOut,
  QqShuffle,
  QqSoundWave
} from './QqIcons'

const RATES = [0.75, 1, 1.25, 1.5]
const LYRIC_FONT_OPTIONS = [
  { value: 14, label: '很小', desc: '一屏容纳更多歌词' },
  { value: 16, label: '小', desc: '显示更多歌词行' },
  { value: 18, label: '偏小', desc: '紧凑但不局促' },
  { value: 21, label: '标准', desc: '默认字号，清晰易读' },
  { value: 24, label: '偏大', desc: '舒展耐看，层次更清晰' },
  { value: 27, label: '大', desc: '更醒目的歌词显示' },
  { value: 30, label: '特大', desc: '适合大屏或视力辅助' },
  { value: 34, label: '超大', desc: '远看也能轻松读清歌词' }
] as const
const LYRIC_COLOR_PRESETS = [
  { value: '#ffffff', label: '月白', desc: '经典纯白' },
  { value: '#9af2c8', label: '薄荷', desc: '清透浅绿' },
  { value: '#f5d58c', label: '蜜金', desc: '温暖金色' },
  { value: '#f7a9c4', label: '樱粉', desc: '柔和粉色' },
  { value: '#9bd2ff', label: '天青', desc: '通透浅蓝' }
] as const
const BG_EFFECT_OPTIONS = PLAYER_BG_EFFECT_OPTIONS
type BgEffectId = PlayerBgEffectId
const normalizeBgEffect = normalizePlayerBgEffect
const bgEffectLabel = playerBgEffectLabel

/**
 * 播放页背景动效：全部由封面色板驱动的预烘焙渐变层组成，
 * 仅动画 transform / opacity；旋转类动效采用 360deg 闭合循环，
 * 呼吸/漂移类动效 0% 与 100% 同态，无跳帧且可无缝循环。
 */
const PlayerBgFx = memo(function PlayerBgFx({ effect }: { effect: BgEffectId }) {
  if (effect === 'off') return null
  return (
    <div className={`pqq-bgfx pqq-bgfx-${effect}`} aria-hidden="true">
      {effect === 'aurora' && (
        <>
          <span className="pqq-orb pqq-orb-1"><i /></span>
          <span className="pqq-orb pqq-orb-2"><i /></span>
          <span className="pqq-orb pqq-orb-3"><i /></span>
          <span className="pqq-sheen" />
        </>
      )}
      {effect === 'nebula' && (
        <>
          <span className="pqq-neb-swirl" />
          <span className="pqq-neb-blob pqq-neb-b1" />
          <span className="pqq-neb-blob pqq-neb-b2" />
          <span className="pqq-neb-blob pqq-neb-b3" />
          <span className="pqq-neb-core" />
        </>
      )}
      {effect === 'tide' && (
        <>
          <span className="pqq-tide pqq-tide-1" />
          <span className="pqq-tide pqq-tide-2" />
          <span className="pqq-tide pqq-tide-3" />
          <span className="pqq-tide-foam" />
        </>
      )}
      {effect === 'prism' && (
        <>
          <span className="pqq-prism-halo" />
          <span className="pqq-prism-beam pqq-beam-1" />
          <span className="pqq-prism-beam pqq-beam-2" />
          <span className="pqq-prism-beam pqq-beam-3" />
          <span className="pqq-prism-flare" />
        </>
      )}
      {effect === 'pulse' && (
        <>
          <span className="pqq-pulse-core" />
          <span className="pqq-pulse-ring pqq-ring-1" />
          <span className="pqq-pulse-ring pqq-ring-2" />
          <span className="pqq-pulse-ring pqq-ring-3" />
          <span className="pqq-pulse-ring pqq-ring-4" />
          <span className="pqq-pulse-wing pqq-wing-1" />
          <span className="pqq-pulse-wing pqq-wing-2" />
        </>
      )}
    </div>
  )
})
function normalizeLyricColor(input?: string): string {
  const v = String(input || '').trim()
  return /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : '#ffffff'
}
function lyricFontLabel(size: number): string {
  return LYRIC_FONT_OPTIONS.find((o) => o.value === size)?.label || '标准'
}
function lyricColorLabel(color: string): string {
  return LYRIC_COLOR_PRESETS.find((c) => c.value === color)?.label || '自定义'
}
/** 把 #rrggbb 歌词颜色转成带透明度的 rgba（WebView 83 不支持 color-mix，必须由 JS 计算副色）。 */
function colorWithAlpha(hex: string, alpha: number): string {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex)
  if (!m) return `rgba(255, 255, 255, ${alpha})`
  const n = parseInt(m[1], 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`
}
function formatLyricOffset(ms: number): string {
  if (!ms) return '同步正常'
  const sec = Math.abs(ms / 1000).toFixed(1)
  return ms > 0 ? `提前 ${sec}s` : `延后 ${sec}s`
}
const SLEEP_OPTIONS = [
  { minutes: 15, label: '15 分钟' },
  { minutes: 30, label: '30 分钟' },
  { minutes: 60, label: '60 分钟' },
  { minutes: 120, label: '120 分钟' }
]

/** 播放队列单独 memo：父级随 currentTime 高频重渲染时，几百首歌的队列列表不跟着全量重建。 */
const MobileQueueList = memo(function MobileQueueList({
  queue,
  currentIndex,
  currentTrackId,
  currentTrackSource
}: {
  queue: Track[]
  currentIndex: number
  currentTrackId?: string
  currentTrackSource?: string
}) {
  const jumpTo = usePlayerStore((s) => s.jumpTo)
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue)
  const clearQueue = usePlayerStore((s) => s.clearQueue)
  const setSheet = usePlayerStore((s) => s.setFullPlayerSheet)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const listRef = useRef<VirtualListHandle | null>(null)
  // 播放队列打开时自动定位到当前播放歌曲：等弹层入场布局稳定后定位，并在动画结束再校准一次。
  useEffect(() => {
    if (!queue.length) return
    const targetIndex = currentIndex >= 0 ? currentIndex : currentTrackId
      ? queue.findIndex((t) => t.id === currentTrackId && t.source === currentTrackSource)
      : -1
    if (targetIndex < 0) return
    let cancelled = false
    let raf = 0
    const timers: number[] = []
    const locate = () => {
      if (cancelled) return
      listRef.current?.scrollToIndex(targetIndex, { align: 'center', behavior: 'auto' })
    }
    raf = window.requestAnimationFrame(() => {
      locate()
      timers.push(window.setTimeout(locate, 70))
      timers.push(window.setTimeout(locate, 220))
      timers.push(window.setTimeout(locate, 480))
    })
    return () => {
      cancelled = true
      window.cancelAnimationFrame(raf)
      timers.forEach((t) => window.clearTimeout(t))
    }
  }, [queue, currentIndex, currentTrackId, currentTrackSource])
  return (
    <div className="mobile-queue-list" ref={scrollRef}>
      {queue.length > 0 && (
        <div className="mobile-queue-head" style={{ justifyContent: 'flex-end' }}>
          <button type="button" onClick={() => { clearQueue(); setSheet(null) }}>
            <Trash2 size={14} />清空
          </button>
        </div>
      )}
      <VirtualList
        ref={listRef}
        items={queue}
        estimateRowHeight={58}
        keyOf={(t, i) => `${t.source}:${t.id}:${i}`}
        scroller={() => scrollRef.current}
        renderItem={(t, i) => {
          const active = i === currentIndex || Boolean(currentTrackId && t.id === currentTrackId && t.source === currentTrackSource)
          return (
            <div key={`${t.source}:${t.id}:${i}`} className={cn('mobile-queue-item', active && 'active')} onClick={() => { jumpTo(i).catch(() => undefined); setSheet(null) }}>
              <Cover src={t.pic} seed={t.name} track={t} size={40} radius={10} />
              <div className="mobile-queue-meta">
                <div>{t.name}</div>
                <span>{t.artist.join(' / ') || '未知歌手'}</span>
              </div>
              {active && <em>正在播放</em>}
              <button
                type="button"
                className="mobile-queue-remove"
                onClick={(e) => {
                  e.stopPropagation()
                  removeFromQueue(i)
                }}
                aria-label="移除"
              >
                <QqClose size={15} />
              </button>
            </div>
          )
        }}
      />
    </div>
  )
})

/** 进度条单独订阅 4Hz 的播放进度，父级大组件不随 timeupdate 重渲染 */
function MobileProgressBar() {
  const currentTime = usePlayerStore((s) => s.currentTime)
  const duration = usePlayerStore((s) => s.duration)
  const buffered = usePlayerStore((s) => s.buffered)
  const seek = usePlayerStore((s) => s.seek)
  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0
  const bufferedPct = Math.min(100, buffered * 100)
  const style = useMemo(
    () =>
      ({
        '--progress': `${progressPct}%`,
        '--buffered': `${bufferedPct}%`
      }) as CSSProperties,
    [progressPct, bufferedPct]
  )
  return (
    <div className="mobile-full-progress">
      <input
        type="range"
        className="range-slider progress-slider"
        min={0}
        max={Math.max(1, duration / 1000)}
        step={0.1}
        value={Math.min(duration / 1000 || 0, currentTime / 1000)}
        disabled={duration <= 0}
        onChange={(e) => seek(Number(e.target.value))}
        style={style}
        aria-label="播放进度"
      />
      <div className="mobile-full-times">
        <span>{formatTime(currentTime / 1000)}</span>
        <span>{formatTime(duration / 1000)}</span>
      </div>
    </div>
  )
}

/** 封面页歌词预览行单独订阅进度，只重渲染这一行文本 */
function MobileLyricPreview({
  parsed,
  loading,
  error,
  showTranslation,
  offsetMs = 0,
  active = true,
  onClick
}: {
  parsed: ParsedLyrics | null
  loading: boolean
  error?: string
  showTranslation: boolean
  offsetMs?: number
  active?: boolean
  onClick: () => void
}) {
  const showLoading = useDelayedFlag(loading, 140)
  const [lyricWindow, setLyricWindow] = useState(() => getLyricWindow(parsed, usePlayerStore.getState().currentTime + offsetMs))
  const textRef = useRef<HTMLSpanElement | null>(null)
  const transRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const update = (time: number) => {
      const next = getLyricWindow(parsed, time + offsetMs)
      setLyricWindow((prev) =>
        prev.index === next.index && prev.current === next.current && prev.translation === next.translation ? prev : next
      )
    }
    update(usePlayerStore.getState().currentTime)
    return usePlayerStore.subscribe((state, prev) => {
      if (state.currentTime !== prev.currentTime) update(state.currentTime)
    })
  }, [parsed, offsetMs])
  // 封面页当前歌词预览同样按行内时间从左到右扫色（仅封面页可见时运行）
  useEffect(() => {
    if (!active) return
    const line = textRef.current
    const trans = transRef.current
    // 只在切行/尺寸变化时测量一次滚动范围，rAF 内只写 transform，不做逐帧布局读取
    type ScrollMeta = { el: HTMLElement; max: number; width: number; view: number } | null
    const measure = (el: HTMLElement | null): ScrollMeta => {
      if (!el) return null
      const clip = el.parentElement
      if (!clip) return null
      const width = el.offsetWidth
      const view = clip.clientWidth
      return { el, max: Math.max(0, width - view), width, view }
    }
    let meta: ScrollMeta = measure(line)
    let tmeta: ScrollMeta = measure(trans)
    let lastMain = -1
    let lastTrans = -1
    let pendingResetMain = false
    let pendingResetTrans = false
    const applyScroll = (m: ScrollMeta, ratio: number, isTrans: boolean) => {
      if (!m) return
      const r = Math.max(0, Math.min(1, ratio))
      const target = m.max > 1 ? Math.max(0, Math.min(m.max, r * m.width - m.view * 0.4)) : 0
      const last = isTrans ? lastTrans : lastMain
      if (target <= 0.4) {
        const pending = isTrans ? pendingResetTrans : pendingResetMain
        if (!pending && last !== 0) {
          m.el.style.transform = ''
          if (isTrans) { lastTrans = 0; pendingResetTrans = true } else { lastMain = 0; pendingResetMain = true }
        }
        return
      }
      if (isTrans) { pendingResetTrans = false; if (Math.abs(target - last) < 0.45) return; lastTrans = target }
      else { pendingResetMain = false; if (Math.abs(target - last) < 0.45) return; lastMain = target }
      m.el.style.transform = `translate3d(${(-target).toFixed(2)}px, 0, 0)`
    }
    if (!parsed?.synced || lyricWindow.index < 0) {
      if (line) line.style.removeProperty('--lyric-progress')
      return
    }
    const lines = parsed.lines
    const start = lines[lyricWindow.index]?.time ?? 0
    const end = lyricWindow.index + 1 < lines.length ? lines[lyricWindow.index + 1].time : start + 6000
    const span = Math.max(300, end - start)
    let raf = 0
    let last = -1
    let hostEl: HTMLElement | null = null
    let ro: ResizeObserver | null = null
    let stopped = false
    const isBackground = () => document.documentElement.classList.contains('app-background')
    const schedule = () => {
      if (stopped || isBackground()) {
        raf = 0
        return
      }
      raf = window.requestAnimationFrame(tick)
    }
    if (typeof ResizeObserver !== 'undefined' && line?.parentElement) {
      ro = new ResizeObserver(() => {
        meta = measure(textRef.current)
        tmeta = measure(transRef.current)
        lastMain = -1
        lastTrans = -1
        pendingResetMain = false
        pendingResetTrans = false
      })
      ro.observe(line.parentElement)
    }
    const tick = () => {
      if (stopped) return
      // 息屏/切后台时彻底停掉封面页歌词扫色 rAF，避免后台按 1Hz 节流唤醒时仍改写样式、与音频解码争抢主线程
      if (isBackground()) {
        raf = 0
        last = -1
        return
      }
      const el = textRef.current
      if (el) {
        if (!hostEl) hostEl = el.closest('.mobile-full-player') as HTMLElement | null
        // 横滑三页手势及落页吸附期间暂停封面歌词预览扫色，避免和切页动画争抢主线程
        if (hostEl?.classList.contains('dragging') || hostEl?.classList.contains('settling')) {
          schedule()
          return
        }
        const nowMs = getSmoothPlaybackTimeMs() + offsetMs
        const ratio = (nowMs - start) / span
        const pct = Math.max(0, Math.min(100, ratio * 100))
        if (Math.abs(pct - last) >= 0.25) {
          el.style.setProperty('--lyric-progress', `${pct.toFixed(2)}%`)
          last = pct
        }
        applyScroll(meta, ratio, false)
        applyScroll(tmeta, ratio, true)
      }
      schedule()
    }
    const resume = () => {
      if (stopped || raf || isBackground()) return
      last = -1
      tick()
    }
    window.addEventListener('pulque:native-foreground', resume)
    document.addEventListener('visibilitychange', resume)
    tick()
    return () => {
      stopped = true
      window.cancelAnimationFrame(raf)
      window.removeEventListener('pulque:native-foreground', resume)
      document.removeEventListener('visibilitychange', resume)
      ro?.disconnect()
      textRef.current?.style.removeProperty('--lyric-progress')
      if (textRef.current) textRef.current.style.transform = ''
      if (transRef.current) transRef.current.style.transform = ''
    }
  }, [active, parsed, lyricWindow.index, lyricWindow.current, lyricWindow.translation, offsetMs])
  return (
    <button type="button" className={`mobile-full-lyric-preview${showTranslation && lyricWindow.translation ? ' has-trans' : ''}`} onClick={onClick}>
      {lyricWindow.current ? (
        <span className="mobile-full-lyric-preview-clip">
          <span className="mobile-full-lyric-preview-line" ref={textRef}>
            {lyricWindow.current}
          </span>
        </span>
      ) : loading ? (
        showLoading ? (
          <span className="mobile-full-lyric-preview-loading" role="status" aria-live="polite">
            <QqLoading compact label="歌词加载中…" />
          </span>
        ) : (
          <span className="mobile-full-lyric-preview-hold" aria-hidden="true">&nbsp;</span>
        )
      ) : (
        <span className="mobile-full-lyric-preview-clip">
          <span className={`mobile-full-lyric-preview-line ${error ? 'is-error' : 'is-empty'}`}>{error ? '歌词加载失败' : '暂无歌词'}</span>
        </span>
      )}
      {showTranslation && lyricWindow.translation && (
        <span className="mobile-full-lyric-preview-clip is-trans">
          <em className="mobile-full-lyric-preview-trans" ref={transRef}>{lyricWindow.translation}</em>
        </span>
      )}
    </button>
  )
}

/** 歌词页主体订阅 store 中「当前行索引」而非每个 timeupdate 都触发 React 重渲染 */
const MobileLyricsLive = memo(function MobileLyricsLive({
  parsed,
  track,
  loading,
  error,
  showTranslation,
  fontSize,
  autoScroll,
  timeOffsetMs = 0,
  active = true,
  header,
  onRematch
}: {
  parsed: ParsedLyrics | null
  track: Track
  loading: boolean
  error: string
  showTranslation: boolean
  fontSize: number
  autoScroll: boolean
  timeOffsetMs?: number
  active?: boolean
  header?: ReactNode
  onRematch: (track: Track) => void
}) {
  const seek = usePlayerStore((s) => s.seek)
  return (
    <div className="mobile-full-lyrics-body">
      <LyricsView
        parsed={parsed}
        followStoreTime
        onSeek={seek}
        variant="full"
        loading={loading}
        emptyText={error ? '歌词加载失败' : '暂无歌词'}
        errorDetail={error || undefined}
        emptyAction={
          !loading ? (
            <button
              type="button"
              className="mobile-full-lyric-rematch"
              onClick={() => {
                if (error) useLyricsStore.getState().reload(track).catch(() => undefined)
                else onRematch(track)
              }}
            >
              <RefreshCw size={14} />
              {error ? '重试加载' : '重新匹配歌词'}
            </button>
          ) : undefined
        }
        header={header}
        scrollRatio={0.45}
        showTranslation={showTranslation}
        fontSize={fontSize}
        autoScroll={autoScroll}
        timeOffsetMs={timeOffsetMs}
        active={active}
      />
    </div>
  )
})

function formatSleepRemaining(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000))
  const h = Math.floor(totalSec / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const s = totalSec % 60
  const mm = String(m).padStart(2, '0')
  const ss = String(s).padStart(2, '0')
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

function useSleepCountdown(endAt: number | null): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!endAt) {
      setNow(Date.now())
      return
    }
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [endAt])
  return now
}

export function MobileFullPlayer() {
  const open = usePlayerStore((s) => s.fullPlayerOpen)
  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const queue = usePlayerStore((s) => s.queue)
  const currentIndex = usePlayerStore((s) => s.currentIndex)
  const isPlaying = usePlayerStore((s) => s.isPlaying)
  const isLoading = usePlayerStore((s) => s.isLoading)
  const isBuffering = usePlayerStore((s) => s.isBuffering)
  const rate = usePlayerStore((s) => s.rate)
  const mode = usePlayerStore((s) => s.mode)
  const playSource = usePlayerStore((s) => s.playSource)
  const sleepTimerEndAt = usePlayerStore((s) => s.sleepTimerEndAt)
  const sleepTimerAfterTrack = usePlayerStore((s) => s.sleepTimerAfterTrack)
  const desktopLyricVisible = usePlayerStore((s) => s.desktopLyricVisible)
  const setDesktopLyricVisible = usePlayerStore((s) => s.setDesktopLyricVisible)
  const volume = usePlayerStore((s) => s.volume)
  const setVolume = usePlayerStore((s) => s.setVolume)
  const closeFullPlayer = usePlayerStore((s) => s.closeFullPlayer)
  const fullPlayerClosing = usePlayerStore((s) => s.fullPlayerClosing)
  const sheet = usePlayerStore((s) => s.fullPlayerSheet)
  const setSheet = usePlayerStore((s) => s.setFullPlayerSheet)
  const togglePlay = usePlayerStore((s) => s.togglePlay)
  const next = usePlayerStore((s) => s.next)
  const prev = usePlayerStore((s) => s.prev)
  const setRate = usePlayerStore((s) => s.setRate)
  const cycleMode = usePlayerStore((s) => s.cycleMode)
  const switchTrackSource = usePlayerStore((s) => s.switchTrackSource)
  const setSleepTimer = usePlayerStore((s) => s.setSleepTimer)

  const favorites = useLibraryStore((s) => s.favorites)
  const showLyricTranslation = useSettingsStore((s) => s.settings.desktopLyricShowTranslation !== false)
  const audioEffectId = useSettingsStore((s) => s.settings.audioEffect || 'off')
  const updateSettings = useSettingsStore((s) => s.update)
  const lyricsFontSize = useSettingsStore((s) => s.settings.lyricsFontSize || 21)
  const lyricsAutoScroll = useSettingsStore((s) => s.settings.lyricsAutoScroll !== false)
  const lyricColor = normalizeLyricColor(useSettingsStore((s) => s.settings.lyricColor))
  const bgEffect = normalizeBgEffect(useSettingsStore((s) => s.settings.playerBgEffect))
  const lyricAccentDim = useMemo(() => colorWithAlpha(lyricColor, 0.42), [lyricColor])
  const lyricOffsets = useLibraryStore((s) => s.lyricOffsets)
  const setLyricOffset = useLibraryStore((s) => s.setLyricOffset)
  const localTracks = useLibraryStore((s) => s.localTracks)
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite)
  const openDownloadDialog = useAppStore((s) => s.openDownloadDialog)
  const openComments = useAppStore((s) => s.openComments)
  const openLyricMatch = useAppStore((s) => s.openLyricMatch)
  const openAddToPlaylist = useAppStore((s) => s.openAddToPlaylist)
  const navigate = useAppStore((s) => s.navigate)
  const coverOverrides = useLibraryStore((s) => s.coverOverrides)
  const sourceOverrides = useLibraryStore((s) => s.sourceOverrides)

  const [view, setView] = useState<FullPlayerPage>('cover')
  const [moreSub, setMoreSub] = useState<'main' | 'settings' | 'speed' | 'volume' | 'lyric' | 'lyricFont' | 'lyricColor' | 'lyricSpeed' | 'bgEffect'>('main')
  const [artistNavigating, setArtistNavigating] = useState(false)
  const [sourcePickerOpen, setSourcePickerOpen] = useState(false)
  const [sourceLoading, setSourceLoading] = useState(false)
  const [sourceError, setSourceError] = useState('')
  const [sourceMatches, setSourceMatches] = useState<Track[]>([])
  const [switchingKey, setSwitchingKey] = useState('')
  const sourceQueryRef = useRef(0)
  const [coverPickerOpen, setCoverPickerOpen] = useState(false)
  const [coverViewerOpen, setCoverViewerOpen] = useState(false)
  const [coverLoading, setCoverLoading] = useState(false)
  const [coverError, setCoverError] = useState('')
  const [coverCandidates, setCoverCandidates] = useState<CoverCandidate[]>([])
  const [moreOpen, setMoreOpen] = useState(false)
  const [moreClosing, setMoreClosing] = useState(false)
  const morePanelRef = useRef<HTMLDivElement | null>(null)
  const moreLayerRef = useRef<HTMLDivElement | null>(null)
  const moreCloseTimer = useRef(0)
  const coverQueryRef = useRef(0)
  const coverOverride = currentTrack
    ? effectiveCoverOverrideForTrack(currentTrack, coverOverrides, sourceOverrides)
    : undefined
  const lyricOffsetMs = currentTrack
    ? Math.max(-5000, Math.min(5000, Number(lyricOffsetForTrack(currentTrack, lyricOffsets, sourceOverrides)?.offsetMs) || 0))
    : 0
  const resolvedCoverUrl = useResolvedCoverUrl(currentTrack, currentTrack?.pic || '')
  const bgTint = useCoverTint(resolvedCoverUrl, currentTrack?.name || 'pulque')
  const bgCanvasRef = useRef<HTMLCanvasElement | null>(null)
  // 背景模糊改为一次性绘制到 64×128 小画布再放大：把 CSS blur(26px) 的逐帧全屏滤镜开销
  // 降为一次极小离屏采样，呼吸动效只做合成层缩放，旧 WebView 上也能满帧
  useEffect(() => {
    const canvas = bgCanvasRef.current
    if (!canvas || !resolvedCoverUrl) return
    let cancelled = false
    const img = new Image()
    img.decoding = 'async'
    img.onload = () => {
      if (cancelled) return
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      const W = canvas.width
      const H = canvas.height
      const iw = img.naturalWidth || 1
      const ih = img.naturalHeight || 1
      const scale = Math.max(W / iw, H / ih)
      const dw = iw * scale
      const dh = ih * scale
      const dx = (W - dw) / 2
      const dy = (H - dh) / 2
      ctx.clearRect(0, 0, W, H)
      try {
        ctx.filter = 'blur(4px)'
      } catch {
        // 老内核不支持 ctx.filter 时靠低分辨率放大天然柔化
      }
      // 轻微外扩避免模糊后四周出现透明边
      const grow = 1.3
      ctx.drawImage(img, dx - (dw * (grow - 1)) / 2, dy - (dh * (grow - 1)) / 2, dw * grow, dh * grow)
      try {
        ctx.filter = 'none'
      } catch {
        // ignore
      }
    }
    img.onerror = () => undefined
    img.src = resolvedCoverUrl
    return () => {
      cancelled = true
      img.onload = null
      img.onerror = null
    }
  }, [resolvedCoverUrl])
  const dragXRef = useRef(0)
  const dragRafRef = useRef(0)
  const suppressClickRef = useRef(false)
  const clickResetTimerRef = useRef<number | null>(null)
  const suspendClickAfterSwipe = () => {
    suppressClickRef.current = true
    if (clickResetTimerRef.current) {
      window.clearTimeout(clickResetTimerRef.current)
      clickResetTimerRef.current = null
    }
  }
  const releaseClickAfterSwipe = () => {
    if (clickResetTimerRef.current) window.clearTimeout(clickResetTimerRef.current)
    // 给 touchend 之后同步派发的 click 留一帧拦截窗口，随后自动恢复点击
    clickResetTimerRef.current = window.setTimeout(() => {
      clickResetTimerRef.current = null
      suppressClickRef.current = false
    }, 120)
  }
  const playerRef = useRef<HTMLDivElement | null>(null)
  const pagerRef = useRef<HTMLDivElement | null>(null)
  const detailPageRef = useRef<HTMLDivElement | null>(null)
  const coverPageRef = useRef<HTMLDivElement | null>(null)
  const lyricsPageRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<FullPlayerPage>(view)
  viewRef.current = view
  const coverPressTimer = useRef<number | null>(null)
  const coverPressStart = useRef<{ x: number; y: number } | null>(null)
  const coverPressMoved = useRef(false)
  const backdropTouch = useRef<{ x: number; y: number } | null>(null)
  const coverWrapRef = useRef<HTMLDivElement | null>(null)
  const sheetRef = useRef<HTMLDivElement | null>(null)
  const pagerSettleTimerRef = useRef(0)

  useEffect(() => {
    if (!open) return
    const from = takeCoverTransitionFrom()
    if (!from) return
    const el = coverWrapRef.current
    if (!el) return
    const to = el.getBoundingClientRect()
    if (!to.width || !to.height) return
    const dx = from.left - to.left
    const dy = from.top - to.top
    const sx = from.width / to.width
    const sy = from.height / to.height
    el.style.transition = 'none'
    el.style.transformOrigin = 'top left'
    el.style.transform = `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`
    el.style.opacity = '0.82'
    let raf2 = 0
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        el.style.transition = 'transform 0.36s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.28s ease'
        el.style.transform = 'translate(0, 0) scale(1, 1)'
        el.style.opacity = '1'
      })
    })
    const timer = window.setTimeout(() => {
      el.style.transition = ''
      el.style.transform = ''
      el.style.opacity = ''
      el.style.transformOrigin = ''
    }, 460)
    return () => {
      window.cancelAnimationFrame(raf1)
      window.cancelAnimationFrame(raf2)
      window.clearTimeout(timer)
    }
  }, [open])

  useEffect(() => {
    if (!open) {
      setSheet(null)
      setMoreOpen(false)
      setMoreClosing(false)
      if (moreCloseTimer.current) {
        window.clearTimeout(moreCloseTimer.current)
        moreCloseTimer.current = 0
      }
      return
    }
    if (currentTrack) useLyricsStore.getState().fetch(currentTrack).catch(() => undefined)
  }, [open, currentTrack?.id, currentTrack?.source])

  useEffect(() => {
    const onOpenQueue = () => setSheet('queue')
    window.addEventListener('pulque:open-queue', onOpenQueue)
    return () => window.removeEventListener('pulque:open-queue', onOpenQueue)
  }, [])

  useLayoutEffect(() => {
    if (sheet !== 'queue') return
    let raf1 = 0
    let raf2 = 0
    let timer = 0
    let located = false
    const scrollToActive = () => {
      const sheetEl = sheetRef.current
      if (!sheetEl || sheetEl.clientHeight <= 1) return false
      // 标题栏固定、真正滚动的是里面的 .mobile-queue-list
      const container = (sheetEl.querySelector('.mobile-queue-list') as HTMLElement | null) || sheetEl
      if (container.clientHeight <= 1) return false
      const active = container.querySelector('.mobile-queue-item.active') as HTMLElement | null
      if (!active) return true
      const cRect = container.getBoundingClientRect()
      const aRect = active.getBoundingClientRect()
      // 队列 DOM 尚未完成布局时 rect 为 0，等下一帧再定位
      if (aRect.height <= 0 || aRect.width <= 0) return false
      const maxTop = Math.max(0, container.scrollHeight - container.clientHeight)
      const target = Math.min(
        maxTop,
        Math.max(0, container.scrollTop + (aRect.top - cRect.top) - container.clientHeight / 2 + active.clientHeight / 2)
      )
      if (Math.abs(container.scrollTop - target) > 1) container.scrollTop = target
      located = true
      return true
    }
    const run = () => {
      if (scrollToActive()) return
      raf2 = window.requestAnimationFrame(() => {
        if (!scrollToActive()) window.setTimeout(scrollToActive, 80)
      })
    }
    scrollToActive()
    if (!located) raf1 = window.requestAnimationFrame(run)
    // 面板入场首帧布局未就绪时补一次定位
    if (!located) timer = window.setTimeout(() => { if (!located) scrollToActive() }, 160)
    return () => {
      if (raf1) window.cancelAnimationFrame(raf1)
      if (raf2) window.cancelAnimationFrame(raf2)
      window.clearTimeout(timer)
    }
  }, [sheet, currentIndex, currentTrack?.id, queue.length])

  useEffect(() => {
    const el = playerRef.current
    if (!el) return
    let start: { x: number; y: number; t: number; locked: 'h' | 'v' | null } | null = null
    let raf = 0
    // 直接切 class，避免横滑刚起手就 setState 触发整页 React 重渲染造成首帧小卡顿
    const setDraggingClass = (on: boolean) => {
      if (on) {
        if (pagerSettleTimerRef.current) {
          window.clearTimeout(pagerSettleTimerRef.current)
          pagerSettleTimerRef.current = 0
        }
        el.classList.remove('settling')
      }
      el.classList.toggle('dragging', on)
      if (pagerRef.current) pagerRef.current.classList.toggle('dragging', on)
    }
    const writeVisual = (visual: ReturnType<typeof getFullPageDragVisual>) => {
      if (pagerRef.current) pagerRef.current.style.transform = visual.pager
      if (detailPageRef.current) {
        detailPageRef.current.style.opacity = String(visual.detail.opacity)
        detailPageRef.current.style.transform = String(visual.detail.transform)
      }
      if (coverPageRef.current) {
        coverPageRef.current.style.opacity = String(visual.cover.opacity)
        coverPageRef.current.style.transform = String(visual.cover.transform)
      }
      if (lyricsPageRef.current) {
        lyricsPageRef.current.style.opacity = String(visual.lyrics.opacity)
        lyricsPageRef.current.style.transform = String(visual.lyrics.transform)
      }
    }
    const applyDrag = (x: number) => {
      writeVisual(getFullPageDragVisual(viewRef.current, x, window.innerWidth || 400))
    }
    /**
     * 松手后在同一帧内先恢复过渡、写入目标页的终态样式，再同步 React 视图状态。
     * 这样浏览器只会从当前拖拽位置平滑过渡到目标页一次，不会先弹回旧页再切新页造成频闪。
     */
    const settleTo = (next: FullPlayerPage | null) => {
      const currentView = viewRef.current
      const targetView = next || currentView
      const visual = getFullPageDragVisual(targetView, 0, window.innerWidth || 400)
      if (pagerRef.current) pagerRef.current.classList.remove('dragging')
      el.classList.remove('dragging')
      // 吸附过渡 400~420ms：期间继续保持背景动效暂停 + 三页合成层提升，并让歌词滚动/扫色/封面预览扫色让路；
      // 避免松手瞬间大量动画与扫色同时恢复，和切页过渡抢主线程导致偶发卡顿
      el.classList.add('settling')
      if (pagerSettleTimerRef.current) window.clearTimeout(pagerSettleTimerRef.current)
      pagerSettleTimerRef.current = window.setTimeout(() => {
        pagerSettleTimerRef.current = 0
        el.classList.remove('settling')
      }, 460)
      writeVisual(visual)
      if (next && next !== currentView) setView(next)
    }
    const scheduleDrag = () => {
      if (raf) return
      raf = window.requestAnimationFrame(() => {
        raf = 0
        applyDrag(dragXRef.current)
      })
    }
    const onStart = (e: TouchEvent) => {
      const target = e.target as HTMLElement | null
      if (!target || !target.closest) return
      if (
        target.closest(
          '.mobile-sheet, .mobile-more-layer, input, .range-slider, .mobile-full-top, .mobile-full-bottom, .mobile-full-controls, .mobile-full-actions, .mobile-full-lyrics-actions, .mobile-full-artist-links'
        )
      ) {
        return
      }
      if (e.touches.length !== 1) return
      const t = e.touches[0]
      start = { x: t.clientX, y: t.clientY, t: Date.now(), locked: null }
    }
    const onMove = (e: TouchEvent) => {
      if (!start) return
      const t = e.touches[0]
      if (!t) return
      const dx = t.clientX - start.x
      const dy = t.clientY - start.y
      if (!start.locked) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
        start.locked = Math.abs(dx) >= Math.abs(dy) * 1.15 ? 'h' : 'v'
        if (start.locked === 'h') {
          suspendClickAfterSwipe()
          setDraggingClass(true)
        }
      }
      if (start.locked !== 'h') return
      if (e.cancelable) e.preventDefault()
      const width = window.innerWidth || 400
      const nextX = dampFullPageDrag(viewRef.current, dx, width)
      if (nextX === dragXRef.current) return
      dragXRef.current = nextX
      scheduleDrag()
    }
    const onEnd = (e: TouchEvent) => {
      if (!start) return
      const st = start
      start = null
      if (raf) {
        window.cancelAnimationFrame(raf)
        raf = 0
      }
      const t = e.changedTouches[0]
      const dx = t ? t.clientX - st.x : 0
      const dy = t ? t.clientY - st.y : 0
      const dt = Date.now() - st.t
      dragXRef.current = 0
      if (st.locked !== 'h') {
        setDraggingClass(false)
        return
      }
      // 松手后的 click 不应穿透到歌词行（避免横滑后误触发歌词跳转/按钮点击）
      releaseClickAfterSwipe()
      const width = window.innerWidth || 400
      const direction = swipeCommitDirection(dx, dt, {
        farDistance: Math.max(64, width * 0.18),
        fastVelocity: 0.45,
        fastMinDistance: 36
      })
      const currentView = viewRef.current
      // 封面页左边缘右滑：收起全屏播放器（保留原有快捷返回手势）
      if (currentView === 'cover' && st.x <= 48 && dx > 70 && Math.abs(dx) > Math.abs(dy) * 1.4 && direction !== 1) {
        setDraggingClass(false)
        closeFullPlayer()
        return
      }
      let nextView: FullPlayerPage | null = null
      if (direction === 1) {
        // 手指向左：下一页（detail → cover → lyrics）
        if (currentView === 'detail') nextView = 'cover'
        else if (currentView === 'cover') nextView = 'lyrics'
      } else if (direction === -1) {
        // 手指向右：上一页（lyrics → cover → detail）
        if (currentView === 'lyrics') nextView = 'cover'
        else if (currentView === 'cover') nextView = 'detail'
      }
      settleTo(nextView)
    }
    const onCancel = () => {
      start = null
      if (raf) {
        window.cancelAnimationFrame(raf)
        raf = 0
      }
      dragXRef.current = 0
      settleTo(null)
      releaseClickAfterSwipe()
    }
    el.addEventListener('touchstart', onStart, { passive: true })
    el.addEventListener('touchmove', onMove, { passive: false })
    el.addEventListener('touchend', onEnd, { passive: true })
    el.addEventListener('touchcancel', onCancel, { passive: true })
    return () => {
      if (raf) window.cancelAnimationFrame(raf)
      if (pagerSettleTimerRef.current) {
        window.clearTimeout(pagerSettleTimerRef.current)
        pagerSettleTimerRef.current = 0
      }
      el.classList.remove('dragging', 'settling')
      if (pagerRef.current) pagerRef.current.classList.remove('dragging')
      if (clickResetTimerRef.current) {
        window.clearTimeout(clickResetTimerRef.current)
        clickResetTimerRef.current = null
      }
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', onMove)
      el.removeEventListener('touchend', onEnd)
      el.removeEventListener('touchcancel', onCancel)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const parsed = useLyricsStore((s) => (currentTrack ? s.cache[lyricKey(currentTrack)] || null : null))
  const lyricLoading = useLyricsStore((s) => isLyricLoadingState(s, currentTrack))
  const lyricError = useLyricsStore((s) => (currentTrack ? s.errors[lyricKey(currentTrack)] || '' : ''))
  const commentCount = useTrackCommentCount(currentTrack)

  const isFav = currentTrack ? isFavoriteTrack(favorites, currentTrack) : false
  const favoriteCount = trackFavoriteCount(currentTrack)
  const downloadTasks = useDownloadsStore((s) => s.tasks)
  const downloadedInfo = getDownloadedTrackInfo(currentTrack, downloadTasks, localTracks)
  const downloadedLocalFile = getDownloadedLocalFile(currentTrack, downloadTasks, localTracks)
  // 已下载本地资源的歌曲手动换源到在线音源后，下载按钮不再只是提示“已下载”，
  // 而是弹出选择：保留旧本地文件，或下载当前新音源并替换旧本地文件。
  const canReplaceLocal = Boolean(
    downloadedInfo && downloadedLocalFile && currentTrack && currentTrack.source !== 'local'
  )
  const ModeIcon = mode === 'shuffle' ? QqShuffle : mode === 'repeat-one' ? (props: any) => <QqRepeat {...props} one /> : mode === 'repeat-all' ? QqRepeat : QqQueue
  const busy = isLoading || isBuffering
  const sleepActive = Boolean(sleepTimerEndAt || sleepTimerAfterTrack)
  const sleepNow = useSleepCountdown(sleepTimerEndAt)
  const sleepCountdownText = sleepTimerEndAt
    ? formatSleepRemaining(Math.max(0, sleepTimerEndAt - sleepNow))
    : ''

  const closeMoreSheet = () => {
    if (moreClosing) return
    setMoreClosing(true)
    if (moreCloseTimer.current) window.clearTimeout(moreCloseTimer.current)
    moreCloseTimer.current = window.setTimeout(() => {
      moreCloseTimer.current = 0
      setMoreOpen(false)
      setMoreClosing(false)
    }, 250)
  }

  // 系统返回键/边缘返回手势优先关闭播放页内浮层，而不是把整个播放页收起
  useBackLayer(Boolean(sheet), () => setSheet(null))
  useBackLayer(moreOpen, () => {
    if (moreClosing) return
    if (moreSub !== 'main') {
      setMoreSub('main')
      return
    }
    closeMoreSheet()
  })
  useBackLayer(sourcePickerOpen, () => setSourcePickerOpen(false))
  useBackLayer(coverViewerOpen, () => setCoverViewerOpen(false))
  useBackLayer(coverPickerOpen, () => closeCoverPicker())

  // 更多菜单子页：支持屏幕左右边缘/面板内左右滑退出（跟手位移 + 松手滑出，复用子页横滑手势）
  useHorizontalSwipe(morePanelRef, {    enabled: moreOpen && !moreClosing,
    canNext: true,
    canPrev: true,
    surfaceRef: moreLayerRef,
    ignoreSelector: 'input, textarea, select, .range-slider',
    onNext: () => {
      if (moreSub === 'lyric' || moreSub === 'lyricFont' || moreSub === 'lyricColor' || moreSub === 'lyricSpeed') {
        setMoreClosing(false)
        setMoreOpen(false)
        setMoreSub('main')
        return
      }
      if (moreSub !== 'main') {
        setMoreSub('main')
        return
      }
      setMoreClosing(false)
      setMoreOpen(false)
    },
    onPrev: () => {
      if (moreSub === 'lyric' || moreSub === 'lyricFont' || moreSub === 'lyricColor' || moreSub === 'lyricSpeed') {
        setMoreClosing(false)
        setMoreOpen(false)
        setMoreSub('main')
        return
      }
      if (moreSub !== 'main') {
        setMoreSub('main')
        return
      }
      setMoreClosing(false)
      setMoreOpen(false)
    }
  })

  // 详情页数据预取：封面/详情页停留期间延迟加载，向左滑入时立即出内容
  useSongDetailPrefetch(currentTrack, open)

  if (!open) return null

  const cycleRate = () => {
    const idx = RATES.indexOf(rate)
    const nextRate = RATES[(idx + 1) % RATES.length]
    setRate(nextRate)
    toast.info(`播放速度 ${nextRate}x`, undefined, 1400)
  }

  const hasTranslation = Boolean(parsed?.hasTranslation)
  const toggleLyricTranslation = () => {
    const next = !showLyricTranslation
    useSettingsStore.getState().update({ desktopLyricShowTranslation: next })
    toast.info(next ? '已显示歌词翻译' : '已隐藏歌词翻译', hasTranslation ? undefined : '当前歌词暂无翻译', 1500)
  }

  // 歌词页「词」按钮：直接打开歌词相关操作子窗口（复用更多菜单的面板与动画）
  const openLyricOps = () => {
    if (!currentTrack) return
    setSheet(null)
    setMoreClosing(false)
    setMoreSub('lyric')
    setMoreOpen(true)
  }

  const applyLyricOffset = (next: number) => {
    if (!currentTrack) return
    setLyricOffset(currentTrack, next)
  }

  const onMore = (e?: React.MouseEvent) => {
    if (!currentTrack) return
    e?.preventDefault()
    setSheet(null)
    setMoreClosing(false)
    setMoreSub('main')
    setMoreOpen(true)
  }

  const audioEffectPreset = getAudioEffectPreset(audioEffectId)
  const chooseAudioEffect = async (id: string) => {
    const preset = getAudioEffectPreset(id)
    updateSettings({ audioEffect: id })
    try {
      const res = await applyAudioEffect(id)
      if (!res.ok) {
        toast.error('音效切换失败', res.message || '当前设备不支持系统音效')
      } else {
        toast.success(`音质音效已切换：${preset.name}`, preset.desc, 1700)
      }
    } catch (err) {
      toast.error('音效切换失败', safeError(err))
    }
  }

  const toggleLandscape = async () => {
    try {
      const orientation: any = (screen as any).orientation
      const isLandscape = Boolean(orientation?.type?.startsWith?.('landscape'))
      if (orientation?.lock) {
        await orientation.lock(isLandscape ? 'portrait' : 'landscape')
        toast.info(isLandscape ? '已退出横屏模式' : '已进入横屏模式', undefined, 1400)
        return
      }
      if (typeof document.documentElement.requestFullscreen === 'function') {
        if (!document.fullscreenElement) {
          await document.documentElement.requestFullscreen()
          try {
            await orientation?.lock?.('landscape')
          } catch {
            // 某些 WebView 不支持锁定方向，交给系统自动旋转
          }
          toast.info('已进入全屏横屏模式', '如未旋转请开启系统自动旋转', 1600)
        } else if (document.fullscreenElement) {
          await document.exitFullscreen()
          toast.info('已退出横屏模式', undefined, 1200)
        }
        return
      }
      toast.info('横屏模式', '当前设备不支持自动旋转锁定，可开启系统自动旋转')
    } catch {
      toast.info('横屏模式', '请在系统快捷开关中开启自动旋转')
    }
  }

  const cyclePlayerStyle = () => {
    const order: FullPlayerPage[] = ['cover', 'lyrics', 'detail']
    const next = order[(order.indexOf(view) + 1) % order.length]
    setView(next)
    toast.info(`播放器样式：${next === 'cover' ? '封面' : next === 'lyrics' ? '歌词' : '歌曲详情'}`, undefined, 1200)
  }

  const closeMoreNow = () => {
    setMoreOpen(false)
    setMoreClosing(false)
    setMoreSub('main')
  }

  const toggleFav = () => {
    if (!currentTrack) return
    const added = toggleFavorite(currentTrack)
    toast.success(added ? '已添加到我喜欢' : '已取消喜欢', currentTrack.name)
  }

  const openSimilarSearch = () => {
    if (!currentTrack) return
    const query = [currentTrack.name, currentTrack.artist?.[0]].filter(Boolean).join(' ')
    closeFullPlayer()
    navigate({ name: 'search', query })
  }

  const openArtistHome = async (artistIndex = 0) => {
    const track = currentTrack
    if (!track || artistNavigating) return
    const artistNames = (track.artist || []).map((name) => String(name || '').trim()).filter(Boolean)
    const artistName = artistNames[artistIndex] || artistNames[0] || ''
    if (!artistName || artistName === '未知歌手') {
      toast.info('暂无歌手信息')
      return
    }
    // 多歌手时按点击位置取对应歌手；只有 artistIds 与歌手列表一一对应时才复用，避免错位
    let artistId = ''
    if (track.artistIds && track.artistIds.length === (track.artist || []).length) {
      const candidate = track.artistIds[artistIndex]
      if (candidate && /^\d+$/.test(String(candidate))) artistId = String(candidate)
    }
    // 页面切换不等待任何网络请求：缺少歌手 ID 时直接带歌手名进入歌手页，
    // 由歌手页先渲染骨架/英雄区，再异步解析 ID 与拉取详情
    closeFullPlayer()
    navigate({ name: 'artist', id: artistId, title: artistName, artistName })
  }

  const artistNames = (currentTrack?.artist || []).map((name) => String(name || '').trim()).filter(Boolean)
  const longPressCopy = useLongPressCopy()

  const renderArtistLinks = (extraClass = '') => {
    if (!artistNames.length) {
      return <span className={cn(extraClass, 'mobile-full-copyable')}>未知歌手</span>
    }
    return (
      <div className={cn('mobile-full-artist-links', extraClass)}>
        {artistNames.map((name, index) => (
          <span key={`${name}-${index}`} className="mobile-artist-link-item">
            {index > 0 && <span className="mobile-artist-sep" aria-hidden="true">/</span>}
            <button
              type="button"
              className="mobile-artist-link-btn mobile-full-copyable"
              {...longPressCopy.bind(name, '歌手名')}
              onClick={(e) => {
                if (longPressCopy.consumeLongPress()) return
                e.stopPropagation()
                openArtistHome(index).catch(() => undefined)
              }}
              disabled={artistNavigating}
              aria-label={`查看歌手 ${name} 的主页，长按复制`}
              title="点击查看歌手主页，长按复制歌手名"
            >
              {name}
            </button>
          </span>
        ))}
      </div>
    )
  }

  const shareTrack = async () => {
    if (!currentTrack) return
    const text = `${currentTrack.name} - ${currentTrack.artist.join(' / ') || '未知歌手'}`
    const result = await shareText(currentTrack.name, text)
    if (result === 'shared') toast.success('已分享', text)
    else if (result === 'copied') toast.success('已复制歌曲信息', text)
    else toast.info('分享歌曲', text)
  }

  const clearCoverPress = () => {
    if (coverPressTimer.current) {
      window.clearTimeout(coverPressTimer.current)
      coverPressTimer.current = null
    }
  }

  const onCoverTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0]
    coverPressMoved.current = false
    coverPressStart.current = { x: t.clientX, y: t.clientY }
    clearCoverPress()
    coverPressTimer.current = window.setTimeout(() => {
      if (coverPressMoved.current) return
      dragXRef.current = 0
      playerRef.current?.classList.remove('dragging')
      pagerRef.current?.classList.remove('dragging')
      openCoverViewer()
    }, 480)
  }

  const onCoverTouchMove = (e: React.TouchEvent) => {
    const start = coverPressStart.current
    if (!start) return
    const t = e.touches[0]
    if (Math.hypot(t.clientX - start.x, t.clientY - start.y) > 10) {
      coverPressMoved.current = true
      clearCoverPress()
    }
  }

  const onCoverTouchEnd = () => {
    clearCoverPress()
    coverPressStart.current = null
  }

  const saveCover = async () => {
    if (!currentTrack) return
    const overrideUrl = effectiveCoverOverrideForTrack(
      currentTrack,
      useLibraryStore.getState().coverOverrides,
      useLibraryStore.getState().sourceOverrides
    )?.url
    const pic = resolvedCoverUrl || overrideUrl || currentTrack.pic
    if (!pic) {
      toast.error('暂无封面', '当前歌曲没有可保存的封面图片')
      return
    }
    const fileName = `${currentTrack.name} - ${currentTrack.artist[0] || '未知歌手'}`
      .replace(/[\\/:*?"<>|]/g, '_')
      .slice(0, 60)
    try {
      const path = await saveImageToDevice(pic, fileName)
      toast.success('封面已保存到相册', path || 'Pictures/PQ音乐')
    } catch (err) {
      toast.error('保存封面失败', safeError(err))
    }
  }

  useEffect(() => {
    if (open) return
    sourceQueryRef.current += 1
    setSourcePickerOpen(false)
    setSourceLoading(false)
    setSourceError('')
    setSourceMatches([])
    setSwitchingKey('')
    coverQueryRef.current += 1
    setCoverPickerOpen(false)
    setCoverViewerOpen(false)
    setCoverLoading(false)
    setCoverError('')
    setCoverCandidates([])
  }, [open])

  const closeSourcePicker = () => {
    sourceQueryRef.current += 1
    setSourcePickerOpen(false)
    setSourceLoading(false)
    setSourceError('')
  }

  const closeCoverPicker = () => {
    coverQueryRef.current += 1
    setCoverPickerOpen(false)
    setCoverLoading(false)
    setCoverError('')
    // 换封面是从大图封面子窗口进入的，取消/关闭后回到大图封面查看而不是直接退出到播放页
    if (usePlayerStore.getState().currentTrack) setCoverViewerOpen(true)
  }

  const openCoverViewer = () => {
    if (!usePlayerStore.getState().currentTrack) return
    setSheet(null)
    setSourcePickerOpen(false)
    setCoverPickerOpen(false)
    setCoverViewerOpen(true)
  }

  const loadCoverCandidates = async () => {
    const track = usePlayerStore.getState().currentTrack
    if (!track) return
    const req = ++coverQueryRef.current
    setCoverLoading(true)
    setCoverError('')
    setCoverCandidates([])
    try {
      const api = window.pulque.api as any
      const list: CoverCandidate[] =
        typeof api.coverCandidates === 'function' ? await api.coverCandidates(track, 1000) : []
      if (req !== coverQueryRef.current) return
      const own = track.pic || ''
      setCoverCandidates(
        (Array.isArray(list) ? list : []).filter(
          (c) => c && c.url && c.source !== 'current' && c.url !== own
        )
      )
    } catch (err) {
      if (req !== coverQueryRef.current) return
      setCoverError(safeError(err))
    } finally {
      if (req === coverQueryRef.current) setCoverLoading(false)
    }
  }

  const openCoverPicker = () => {
    setSourcePickerOpen(false)
    setSheet(null)
    setCoverViewerOpen(false)
    setCoverPickerOpen(true)
    loadCoverCandidates().catch(() => undefined)
  }

  const selectCover = (candidate: CoverCandidate | null) => {
    const track = usePlayerStore.getState().currentTrack
    if (!track) return
    if (!candidate) {
      useLibraryStore.getState().setCoverOverride(track, null)
      toast.success('已恢复音源封面', track.name)
    } else {
      useLibraryStore.getState().setCoverOverride(track, {
        url: candidate.url,
        sourceLabel: candidate.sourceLabel,
        manual: true
      })
      toast.success('封面已更换', `${candidate.sourceLabel} · ${track.name}`)
    }
    coverQueryRef.current += 1
    setCoverPickerOpen(false)
    setCoverLoading(false)
    setCoverError('')
    // 更换/恢复封面后直接回到播放主界面，不再停留在全屏封面查看器
    setCoverViewerOpen(false)
  }

  const sourceTagOf = (t: Track) => (t.source === 'musicfree' ? t.mfPlatform || 'MusicFree' : sourceLabel(t.source))

  const isSameTrackSource = (a: Track | null, b: Track) =>
    Boolean(
      a &&
        a.source === b.source &&
        a.id === b.id &&
        (a.source !== 'musicfree' || (a.mfPlatform || '') === (b.mfPlatform || ''))
    )

  const loadSourceMatches = async () => {
    const track = usePlayerStore.getState().currentTrack
    if (!track) return
    const req = ++sourceQueryRef.current
    setSourceLoading(true)
    setSourceError('')
    setSourceMatches([])
    try {
      const keyword = `${track.name} ${track.artist?.[0] || ''}`.trim()
      const res = await window.pulque.api.search(keyword, 'all', 1, 30)
      if (req !== sourceQueryRef.current) return
      const norm = (v: unknown) =>
        String(v || '')
          .toLowerCase()
          .replace(/[\s\-_/·.,()（）【】\[\]《》'"!?！？，。]/g, '')
      const tName = norm(track.name)
      const tArtists = (track.artist || []).map(norm).filter(Boolean)
      const ranked = ((res.items || []) as Track[])
        .map((c: Track): { c: Track; score: number } => {
          const cName = norm(c.name)
          let score = -1
          if (cName === tName) score = 100
          else if (cName && tName && (cName.includes(tName) || tName.includes(cName))) score = 60
          if (score < 0) return { c, score }
          const cArtists = (c.artist || []).map(norm)
          const artistHit = tArtists.some((a) => cArtists.some((b) => a === b || a.includes(b) || b.includes(a)))
          if (artistHit) score += 50
          if (isSameTrackSource(track, c)) score -= 200
          return { c, score }
        })
        .filter((x: { c: Track; score: number }) => x.score >= 40)
        .sort((a: { score: number }, b: { score: number }) => b.score - a.score)
      const seen = new Set<string>()
      const list: Track[] = []
      for (const { c } of ranked) {
        const key = `${c.source}:${c.mfPlatform || ''}:${c.id}`
        if (seen.has(key)) continue
        seen.add(key)
        list.push(c)
        if (list.length >= 24) break
      }
      setSourceMatches(list)
    } catch (err) {
      if (req !== sourceQueryRef.current) return
      setSourceError(safeError(err))
    } finally {
      if (req === sourceQueryRef.current) setSourceLoading(false)
    }
  }

  const openSourcePicker = () => {
    setSheet(null)
    setCoverPickerOpen(false)
    setSourcePickerOpen(true)
    loadSourceMatches().catch(() => undefined)
  }

  const handleSwitchSource = async (candidate: Track) => {
    const s = usePlayerStore.getState()
    if (!s.currentTrack || isSameTrackSource(s.currentTrack, candidate)) return
    const idx = s.currentIndex >= 0 && s.queue[s.currentIndex] ? s.currentIndex : -1
    if (idx < 0) {
      toast.error('换源失败', '当前歌曲不在播放队列中')
      return
    }
    setSwitchingKey(`${candidate.source}:${candidate.mfPlatform || ''}:${candidate.id}`)
    setSourcePickerOpen(false)
    try {
      await s.switchTrackSource(idx, candidate)
      const after = usePlayerStore.getState()
      if (after.error) {
        toast.error('换源失败', after.error)
      } else {
        const finalTrack = after.currentTrack || candidate
        toast.success('已切换音源', `${sourceTagOf(finalTrack)} · ${candidate.name}`)
      }
    } catch (err) {
      toast.error('换源失败', safeError(err))
    } finally {
      setSwitchingKey('')
    }
  }

  const handleDeleteCurrentLocalFile = async () => {
    const target = downloadedLocalFile
    if (!target?.filePath) {
      toast.info('当前歌曲没有本地文件')
      return
    }
    const displayName = target.fileName || target.filePath.split('/').pop() || currentTrack?.name || '本地文件'
    const ok = window.confirm(`确定永久删除本地文件「${displayName}」吗？\n文件将从磁盘删除，无法恢复；同时会从歌单、喜欢与历史中移除。`)
    if (!ok) return
    closeMoreNow()
    try {
      // 优先走 MediaStore/文件直删：下载资源由本应用创建，无需「所有文件访问权限」即可删除。
      // 仅当智能删除失败时，再回退到旧的 deleteFiles（必要时提示授权）。
      let deleted = false
      try {
        const smart = await window.pulque.local.deleteDownloadedFile({ path: target.filePath })
        deleted = Boolean(smart?.deleted)
      } catch {
        deleted = false
      }
      if (!deleted) {
        const res = await window.pulque.local.deleteFiles([target.filePath])
        if (res.deleted > 0) deleted = true
        else if (res.needPermission) {
          toast.warning('需要授予「所有文件访问权限」', '请在系统设置中开启后重试删除')
          return
        } else if (res.failed?.includes(target.filePath)) {
          toast.error('删除文件失败', '文件可能已被移动或占用')
          return
        }
      }
      const lib = useLibraryStore.getState()
      const localTrack =
        target.localTrack ||
        lib.localTracks.find((t) => t.source === 'local' && t.filePath === target.filePath)
      const localId = localTrack?.id
      if (localId) {
        lib.removeLocalTrack(localId, true)
      } else if (currentTrack?.source === 'local') {
        notifyTracksRemoved([{ ...currentTrack, filePath: target.filePath }])
      }
      const taskIds = useDownloadsStore
        .getState()
        .tasks.filter((task) => task.filePath === target.filePath)
        .map((task) => task.id)
      if (taskIds.length) {
        await useDownloadsStore.getState().removeMany(taskIds, false).catch(() => undefined)
      }
      toast.success('已删除本地文件', displayName)
    } catch (err) {
      toast.error('删除本地文件失败', safeError(err))
    }
  }

  const viewportWidth = typeof window !== 'undefined' ? window.innerWidth || 400 : 400
  // 仅在 view 切换时重新生成三页内联样式；纯拖动期间走 rAF 直接写 DOM，避免触发 React 重渲染
  const visual = useMemo(() => getFullPageDragVisual(view, 0, viewportWidth), [view, viewportWidth])
  const bgTintStyle = useMemo(
    () =>
      ({
        '--bg-tint-a': bgTint.a,
        '--bg-tint-b': bgTint.b,
        '--bg-tint-c': bgTint.c,
        '--bg-flow-a': bgTint.flowA,
        '--bg-flow-b': bgTint.flowB,
        '--bg-flow-c': bgTint.flowC,
        '--bg-cover-a': bgTint.a,
        '--bg-cover-b': bgTint.b,
        '--bg-cover-c': bgTint.c,
        '--bg-lyric-a': bgTint.lyricA,
        '--bg-lyric-b': bgTint.lyricB,
        '--bg-lyric-c': bgTint.lyricC,
        '--player-fg': bgTint.fg,
        '--player-fg-rgb': bgTint.fgRgb,
        '--player-bg-deep': bgTint.deep
      }) as CSSProperties,
    [bgTint]
  )
  const detailPageStyle = visual.detail
  const coverPageStyle = visual.cover
  const lyricsPageStyle = visual.lyrics
  const openArtistRef = useRef(openArtistHome)
  openArtistRef.current = openArtistHome
  // 稳定回调：避免切换页面时让已 memo 的歌曲信息页因新函数引用而整页重渲染
  const handleOpenArtist = useMemo(() => () => {
    openArtistRef.current(0).catch(() => undefined)
  }, [])

  const qualityLabel = playSource?.quality || (currentTrack?.lossless ? '无损' : '')
  const sourceText = currentTrack ? sourceLabel(currentTrack.source) : ''
  const listenCount = Math.max(favoriteCount || 0, currentTrack?.popularity || 0)
  const tagList = Array.from(
    new Set(
      [
        listenCount > 0 ? `${formatCount(listenCount)}人在听` : '',
        qualityLabel,
        currentTrack?.lossless ? '无损' : '',
        currentTrack?.fee && currentTrack.fee !== 0 ? 'VIP' : '',
        sourceText
      ].filter(Boolean)
    )
  )
  const rawGenre = currentTrack?.mfRaw && typeof currentTrack.mfRaw === 'object'
    ? currentTrack.mfRaw.genre || currentTrack.mfRaw.tag || (Array.isArray(currentTrack.mfRaw.tags) ? currentTrack.mfRaw.tags[0] : '')
    : ''
  const genreTag = typeof rawGenre === 'string' && rawGenre ? rawGenre.replace(/^#/, '').trim().slice(0, 12) : ''
  const coverBadgeCount = Math.max(1, listenCount || 1)
  const perfTier = usePerfTier(true)

  return (
    <>
      {createPortal(
    <div
      ref={playerRef}
      className={cn(
        'mobile-full-player',
        fullPlayerClosing && 'closing',
        perfTier === 'low' && 'perf-low',
        `view-${view}`,
        view === 'lyrics' && 'lyrics-active',
        view === 'detail' && 'detail-active',
        `bg-fx-${bgEffect}`
      )}
      data-perf-tier={perfTier}
      style={{ '--lyric-accent': lyricColor, '--lyric-accent-dim': lyricAccentDim } as CSSProperties}
      onClickCapture={(e) => {
        if (!suppressClickRef.current) return
        e.preventDefault()
        e.stopPropagation()
        suppressClickRef.current = false
      }}
    >
      <div className="mobile-full-bg" style={bgTintStyle}>
        {resolvedCoverUrl && (
          <div className="mobile-full-bg-cover" aria-hidden="true">
            <canvas ref={bgCanvasRef} width={64} height={128} className="mobile-full-bg-canvas" />
          </div>
        )}
        <PlayerBgFx effect={bgEffect} />
        <span className="mobile-full-bg-vignette" aria-hidden="true" />
      </div>
      <div className="mobile-full-shade" />

      <div className="mobile-full-top">
        <button type="button" className="mobile-full-top-btn mobile-full-top-back" onClick={() => closeFullPlayer()} aria-label="收起">
          <QqChevronDown size={32} />
        </button>
        <div className="mobile-full-dots" role="tablist" aria-label="播放器页面切换">
          {(['detail', 'cover', 'lyrics'] as FullPlayerPage[]).map((page) => (
            <button
              key={page}
              type="button"
              role="tab"
              aria-selected={view === page}
              aria-label={page === 'detail' ? '歌曲详情' : page === 'cover' ? '封面' : '歌词'}
              className={cn('mobile-full-dot', view === page && 'active')}
              onClick={() => setView(page)}
            />
          ))}
        </div>
        <div className="mobile-full-top-actions">
          <button
            type="button"
            className={cn('mobile-full-top-btn mobile-full-sleep-btn', sleepActive && 'is-active')}
            onClick={() => setSheet('sleep')}
            aria-label={sleepActive ? '睡眠定时（已开启）' : '睡眠定时'}
            aria-pressed={sleepActive}
            title="睡眠定时"
          >
            <QqMoon size={26} />
            {sleepActive && (
              <span className="mobile-sleep-top-count">
                {sleepTimerAfterTrack ? '本曲后' : sleepCountdownText}
              </span>
            )}
          </button>
          <button type="button" className="mobile-full-top-btn" onClick={shareTrack} aria-label="分享" disabled={!currentTrack}>
            <QqShareOut size={26} />
          </button>
        </div>
      </div>

      {!currentTrack ? (
        <div className="mobile-full-empty">
          <h2>还没有正在播放的歌曲</h2>
          <p>去发现一首好歌吧</p>
          <button type="button" className="btn btn-primary" onClick={() => closeFullPlayer()}>返回</button>
        </div>
      ) : (
        <div
          ref={pagerRef}
          className="mobile-full-pager"
          style={{ transform: visual.pager }}
        >
          <div ref={detailPageRef} className="mobile-full-page mobile-full-page-detail" style={detailPageStyle}>
            <MobileSongDetailPage
              track={currentTrack}
              coverUrl={resolvedCoverUrl || currentTrack.pic || ''}
              genreTag={genreTag}
              listenCount={listenCount}
              favoriteCount={favoriteCount}
              shouldLoad={open}
              onOpenArtist={handleOpenArtist}
            />
          </div>
          <div ref={coverPageRef} className="mobile-full-page mobile-full-page-cover" style={coverPageStyle}>
            <div className="mobile-full-main mobile-full-cover-mode">
              <div
                className="mobile-full-cover-wrap"
                ref={coverWrapRef}
                onTouchStart={onCoverTouchStart}
                onTouchMove={onCoverTouchMove}
                onTouchEnd={onCoverTouchEnd}
                onTouchCancel={onCoverTouchEnd}
                onContextMenu={(e) => e.preventDefault()}
              >
                <Cover src={currentTrack.pic} seed={currentTrack.name} track={currentTrack} className="mobile-full-cover" radius={11} />
                {(genreTag || listenCount > 0) && (
                  <div className="mobile-full-cover-badges" aria-hidden="true">
                    {genreTag ? <span>#{genreTag}</span> : null}
                    {listenCount > 0 ? (
                      <span><Headphones size={12} strokeWidth={2.1} />{formatCount(coverBadgeCount)}</span>
                    ) : null}
                  </div>
                )}
              </div>
              <div className="mobile-full-title-row">
                <div className="mobile-full-title-text">
                  <h1 className="mobile-full-copyable" {...longPressCopy.bind(currentTrack.name, '歌名')} title="长按复制歌名"><MarqueeText text={currentTrack.name} /></h1>
                </div>
                <div className="mobile-full-heart-group">
                  <FavoriteActionButton
                    className={cn('mobile-full-heart', isFav && 'active')}
                    filled={isFav}
                    size={28}
                    strokeWidth={1.75}
                    count={favoriteCount}
                    badgeClassName="mobile-full-heart-count"
                    onClick={toggleFav}
                    label={isFav ? '取消喜欢' : '喜欢'}
                  />
                </div>
              </div>
              <div className="mobile-full-artist-row">
                {renderArtistLinks('mobile-full-artist-name')}
                {tagList.length > 0 && (
                  <div className="mobile-full-pill-row">
                    {tagList.map((tag) => (
                      <span key={tag} className="mobile-full-pill">{tag}</span>
                    ))}
                  </div>
                )}
              </div>
              <MobileLyricPreview
                parsed={parsed}
                loading={lyricLoading}
                error={lyricError}
                showTranslation={showLyricTranslation}
                offsetMs={lyricOffsetMs}
                active={view === 'cover'}
                onClick={() => setView('lyrics')}
              />
            </div>

            <div className="mobile-full-bottom">
              <div className="mobile-full-actions">
                <button
                  type="button"
                  className="mobile-full-action mobile-full-search-btn"
                  onClick={openSimilarSearch}
                  aria-label="搜索相似歌曲"
                  title="搜索相似歌曲"
                >
                  <QqSearch size={25} />
                  {listenCount > 0 && <em className="mobile-full-action-sup">{formatCount(listenCount)}</em>}
                </button>
                <button
                  type="button"
                  className={cn('mobile-full-action mobile-full-dl-btn mobile-full-effect-btn', audioEffectId !== 'off' && 'active')}
                  onClick={() => setSheet('effect')}
                  aria-label={audioEffectId !== 'off' ? `音质音效：${audioEffectPreset.name}` : '选择音质音效'}
                  aria-pressed={audioEffectId !== 'off'}
                  title="音质音效"
                >
                  <QqSoundWave size={27} />
                  <em className="mobile-full-action-sup">{audioEffectId === 'off' ? '音效' : audioEffectPreset.short}</em>
                </button>
                {downloadedInfo ? (
                  <button
                    type="button"
                    className={cn('mobile-full-action downloaded', canReplaceLocal && 'replaceable')}
                    onClick={() => {
                      if (canReplaceLocal && currentTrack && downloadedLocalFile) {
                        openDownloadDialog([currentTrack], currentTrack.name, {
                          replaceLocalPath: downloadedLocalFile.filePath,
                          replaceLocalName: downloadedLocalFile.fileName,
                          replaceLocalTrackId: downloadedLocalFile.localTrack?.id
                        })
                        return
                      }
                      toast.info('已下载到本地', downloadedInfo.fileName)
                    }}
                    aria-label={canReplaceLocal ? '已下载 · 可下载新音源替换本地文件' : '已下载到本地'}
                    title={canReplaceLocal ? '已下载 · 点击可选择下载新音源替换本地文件' : '已下载到本地'}
                  >
                    <QqDownloadDone size={25} />
                    {canReplaceLocal && <em className="mobile-full-action-sup">换源</em>}
                  </button>
                ) : (
                  <button type="button" className="mobile-full-action" onClick={() => openDownloadDialog([currentTrack])} aria-label="下载" title="下载">
                    <QqDownload size={25} />
                  </button>
                )}
                <CommentActionButton
                  className="mobile-full-action mobile-full-comment-btn"
                  count={commentCount}
                  icon={<QqCommentBubble size={32} />}
                  size={25}
                  strokeWidth={1.8}
                  badgeClassName="mobile-full-comment-badge"
                  onClick={() => openComments(currentTrack)}
                  label="评论"
                />
                <button type="button" className="mobile-full-action" onClick={onMore} aria-label="更多操作" title="更多操作">
                  <QqMore2 size={25} />
                </button>
              </div>

              <MobileProgressBar />

              <div className="mobile-full-controls">
                <button type="button" className="mobile-full-side-btn" onClick={cycleMode} aria-label={`播放模式：${MODE_LABELS[mode]}`}>
                  <ModeIcon size={24} />
                </button>
                <button type="button" className="mobile-full-skip" onClick={() => prev().catch(() => undefined)} aria-label="上一首">
                  <QqPrev size={32} />
                </button>
                <button type="button" className="mobile-full-play" onClick={() => togglePlay().catch(() => undefined)} aria-label={isPlaying ? '暂停' : '播放'}>
                  {busy ? <Loader2 size={34} className="spin" /> : isPlaying ? <QqPause size={34} /> : <QqPlay size={34} />}
                </button>
                <button type="button" className="mobile-full-skip" onClick={() => next().catch(() => undefined)} aria-label="下一首">
                  <QqNext size={32} />
                </button>
                <button type="button" className="mobile-full-side-btn" onClick={() => setSheet('queue')} aria-label="播放队列">
                  <QqQueue size={24} />
                </button>
              </div>
            </div>
          </div>

          <div ref={lyricsPageRef} className="mobile-full-page mobile-full-page-lyrics" style={lyricsPageStyle}>
            <div className="mobile-full-main mobile-full-lyrics-mode">
              <div className="mobile-full-lyrics-head">
                <div className="mobile-full-title-text">
                  <h1 className="mobile-full-copyable" {...longPressCopy.bind(currentTrack.name, '歌名')} title="长按复制歌名"><MarqueeText text={currentTrack.name} /></h1>
                  {renderArtistLinks('mobile-full-lyrics-artist')}
                </div>
                <div className="mobile-full-heart-group mobile-full-heart-group-lyrics">
                  <FavoriteActionButton
                    className={cn('mobile-full-heart', isFav && 'active')}
                    filled={isFav}
                    size={28}
                    strokeWidth={1.75}
                    count={favoriteCount}
                    badgeClassName="mobile-full-heart-count"
                    onClick={toggleFav}
                    label={isFav ? '取消喜欢' : '喜欢'}
                  />
                </div>
              </div>
              <MobileLyricsLive
                parsed={parsed}
                track={currentTrack}
                loading={lyricLoading}
                error={lyricError}
                showTranslation={showLyricTranslation}
                fontSize={lyricsFontSize}
                autoScroll={lyricsAutoScroll && view === 'lyrics'}
                timeOffsetMs={lyricOffsetMs}
                active={view === 'lyrics'}
                onRematch={openLyricMatch}
              />
            </div>

            <div className="mobile-full-bottom mobile-full-bottom-lyrics">
              <div className="qq-lyrics-dock">
                <CommentActionButton
                  className="qq-dock-btn qq-dock-comment"
                  count={commentCount}
                  icon={<QqCommentBubble size={32} />}
                  size={32}
                  strokeWidth={1.7}
                  badgeClassName="qq-dock-count"
                  onClick={() => openComments(currentTrack)}
                  label="评论"
                />
                <button
                  type="button"
                  className={cn('qq-dock-btn qq-dock-effect', audioEffectId !== 'off' && 'active')}
                  onClick={() => setSheet('effect')}
                  aria-label={audioEffectId !== 'off' ? `音质音效：${audioEffectPreset.name}` : '选择音质音效'}
                  aria-pressed={audioEffectId !== 'off'}
                  title="音质音效"
                >
                  <QqSoundWave size={31} />
                  <em className="qq-dock-sup">{audioEffectId === 'off' ? 'off' : audioEffectPreset.short}</em>
                </button>
                <button
                  type="button"
                  className="qq-dock-btn qq-dock-square qq-dock-lyric-ops"
                  onClick={openLyricOps}
                  aria-label="歌词设置"
                  title="歌词设置"
                >
                  <span className="qq-dock-glyph">词</span>
                </button>
                <button
                  type="button"
                  className={cn('qq-dock-btn qq-dock-square qq-dock-translate', showLyricTranslation && 'active')}
                  onClick={toggleLyricTranslation}
                  aria-label={showLyricTranslation ? '关闭歌词翻译' : '开启歌词翻译'}
                  aria-pressed={showLyricTranslation}
                  title={showLyricTranslation ? '歌词翻译：开' : '歌词翻译：关'}
                >
                  <span className="qq-dock-glyph">译</span>
                  <em className={cn('qq-dock-onoff', showLyricTranslation && 'on')} aria-hidden="true">
                    {showLyricTranslation ? 'on' : 'off'}
                  </em>
                </button>
                <button type="button" className="qq-dock-btn qq-dock-queue" onClick={() => setSheet('queue')} aria-label="播放列表" title="播放列表">
                  <QqQueue size={31} />
                </button>
                <button type="button" className="mobile-full-play mobile-full-play-lyrics" onClick={() => togglePlay().catch(() => undefined)} aria-label={isPlaying ? '暂停' : '播放'}>
                  {busy ? <Loader2 size={26} className="spin" /> : isPlaying ? <QqPause size={26} /> : <QqPlay size={26} />}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {moreOpen && currentTrack && (
        <div ref={moreLayerRef} className={cn('mobile-more-layer mm-layer', moreClosing && 'closing')}>
          <div className="mobile-more-backdrop mm-backdrop" onClick={closeMoreSheet} />
          <div ref={morePanelRef} className={cn('mobile-more-sheet mm-sheet', moreClosing && 'closing')} role="dialog" aria-label="更多操作">
            {moreSub === 'main' ? (
              <>
                <div className="mm-head">
                  <Cover src={currentTrack.pic} seed={currentTrack.name} track={currentTrack} className="mm-head-cover" radius={10} />
                  <div className="mm-head-main">
                    <strong>{currentTrack.name}</strong>
                    <div className="mm-head-meta">
                      <em className={cn('mm-pay-tag', Boolean(currentTrack.fee || downloadedInfo) && 'is-highlight')}>
                        {currentTrack.fee && currentTrack.fee !== 0 ? '付费' : downloadedInfo ? '已下载' : currentTrack.lossless ? '无损' : '原声'}
                      </em>
                      <span>
                        {downloadedInfo
                          ? '歌曲已下载，随时随地想听就听'
                          : `${sourceTagOf(currentTrack)}音源 · 可下载后离线收听`}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="mm-grid">
                  <button
                    type="button"
                    className={cn('mm-grid-item', sleepActive && 'is-active')}
                    onClick={() => {
                      closeMoreNow()
                      setSheet('sleep')
                    }}
                  >
                    <span className="mm-grid-icon"><Timer size={25} strokeWidth={1.65} /></span>
                    <span>{sleepActive ? (sleepTimerAfterTrack ? '本曲后关闭' : `定时 ${sleepCountdownText}`) : '定时关闭'}</span>
                  </button>
                  <button
                    type="button"
                    className="mm-grid-item"
                    onClick={() => {
                      closeMoreNow()
                      openAddToPlaylist([currentTrack])
                    }}
                  >
                    <span className="mm-grid-icon"><ListPlus size={25} strokeWidth={1.65} /></span>
                    <span>加到歌单</span>
                  </button>
                  <button
                    type="button"
                    className="mm-grid-item"
                    onClick={() => {
                      closeMoreNow()
                      shareTrack().catch(() => undefined)
                    }}
                  >
                    <span className="mm-grid-icon"><Share2 size={24} strokeWidth={1.65} /></span>
                    <span>分享</span>
                  </button>
                  <button
                    type="button"
                    className="mm-grid-item"
                    onClick={() => {
                      closeMoreNow()
                      cyclePlayerStyle()
                    }}
                  >
                    <span className="mm-grid-icon"><MonitorPlay size={25} strokeWidth={1.65} /></span>
                    <span>播放器样式</span>
                  </button>
                </div>

                <div className="mm-list">
                  <button
                    type="button"
                    className="mm-row"
                    onClick={() => {
                      toast.info('专辑', currentTrack.album || '未知专辑')
                    }}
                  >
                    <Disc3 size={21} strokeWidth={1.6} />
                    <span className="mm-row-label">专辑：</span>
                    <em className="mm-row-value">{currentTrack.album || '未知专辑'}</em>
                  </button>
                  <button
                    type="button"
                    className="mm-row"
                    onClick={() => {
                      closeMoreNow()
                      openArtistHome(0).catch(() => undefined)
                    }}
                  >
                    <Mic2 size={21} strokeWidth={1.6} />
                    <span className="mm-row-label">歌手：</span>
                    <em className="mm-row-value">{currentTrack.artist.join(' / ') || '未知歌手'}</em>
                  </button>
                  <button
                    type="button"
                    className="mm-row"
                    onClick={() => {
                      closeMoreNow()
                      toggleLandscape().catch(() => undefined)
                    }}
                  >
                    <MonitorPlay size={21} strokeWidth={1.6} />
                    <span className="mm-row-label">横屏模式</span>
                  </button>
                  <button
                    type="button"
                    className="mm-row"
                    onClick={() => setMoreSub('bgEffect')}
                  >
                    <Sparkles size={21} strokeWidth={1.6} />
                    <span className="mm-row-label">播放背景动效</span>
                    <span className="mm-row-hint">{bgEffectLabel(bgEffect)}</span>
                    <ChevronRight size={18} className="mm-row-arrow" />
                  </button>
                  <button
                    type="button"
                    className="mm-row"
                    onClick={() => setMoreSub('speed')}
                  >
                    <Gauge size={21} strokeWidth={1.6} />
                    <span className="mm-row-label">倍速：</span>
                    <em className="mm-row-value">{rate}x</em>
                  </button>
                  <button
                    type="button"
                    className="mm-row"
                    onClick={() => setMoreSub('settings')}
                  >
                    <Settings2 size={21} strokeWidth={1.6} />
                    <span className="mm-row-label">播放设置</span>
                  </button>
                  <button
                    type="button"
                    className="mm-row"
                    onClick={() => setMoreSub('volume')}
                  >
                    <Volume2 size={21} strokeWidth={1.6} />
                    <span className="mm-row-label">调节音量</span>
                    <em className="mm-row-value mm-row-volume">{Math.round(volume * 100)}%</em>
                  </button>
                  {downloadedLocalFile?.filePath && (
                    <button
                      type="button"
                      className="mm-row mm-row-danger"
                      onClick={() => {
                        handleDeleteCurrentLocalFile().catch(() => undefined)
                      }}
                    >
                      <Trash2 size={21} strokeWidth={1.6} />
                      <span className="mm-row-label">删除本地文件</span>
                      <span className="mm-row-hint">{downloadedLocalFile.fileName || '永久删除'}</span>
                      <ChevronRight size={18} className="mm-row-arrow" />
                    </button>
                  )}
                </div>
              </>
            ) : moreSub === 'settings' ? (
              <div className="mm-sub">
                <div className="mm-sub-head">
                  <button type="button" className="mm-sub-back" onClick={() => setMoreSub('main')} aria-label="返回更多菜单">
                    <ChevronLeft size={24} />
                  </button>
                  <strong>播放设置</strong>
                  <span className="mm-sub-placeholder" />
                </div>
                <div className="mm-list mm-sub-list">
                  <button type="button" className="mm-row mm-setting-row" onClick={() => setDesktopLyricVisible(!desktopLyricVisible)}>
                    <MonitorPlay size={21} strokeWidth={1.6} />
                    <span className="mm-row-label">桌面歌词</span>
                    <span className="mm-row-hint">{desktopLyricVisible ? '已开启' : '已关闭'}</span>
                    <span className={cn('mm-switch', desktopLyricVisible && 'on')}><i /></span>
                  </button>
                  <button type="button" className="mm-row mm-setting-row" onClick={toggleLyricTranslation}>
                    <Languages size={21} strokeWidth={1.6} />
                    <span className="mm-row-label">歌词翻译</span>
                    <span className="mm-row-hint">{showLyricTranslation ? '已开启' : '已关闭'}</span>
                    <span className={cn('mm-switch', showLyricTranslation && 'on')}><i /></span>
                  </button>
                  <button
                    type="button"
                    className="mm-row"
                    onClick={() => {
                      closeMoreNow()
                      openCoverPicker()
                    }}
                  >
                    <ImageIcon size={21} strokeWidth={1.6} />
                    <span className="mm-row-label">更换歌曲封面</span>
                    <span className="mm-row-hint">{coverOverride?.url ? '已自定义' : '默认封面'}</span>
                  </button>
                  <button
                    type="button"
                    className="mm-row"
                    onClick={() => {
                      closeMoreNow()
                      openSourcePicker()
                    }}
                  >
                    <RefreshCw size={21} strokeWidth={1.6} />
                    <span className="mm-row-label">手动换源</span>
                    <span className="mm-row-hint">{sourceTagOf(currentTrack)}</span>
                  </button>
                  <button
                    type="button"
                    className="mm-row"
                    onClick={() => {
                      closeMoreNow()
                      openLyricMatch(currentTrack)
                    }}
                  >
                    <MicVocal size={21} strokeWidth={1.6} />
                    <span className="mm-row-label">匹配歌词</span>
                    <ChevronRight size={18} className="mm-row-arrow" />
                  </button>
                  <button
                    type="button"
                    className="mm-row"
                    onClick={() => {
                      closeMoreNow()
                      saveCover().catch(() => undefined)
                    }}
                  >
                    <ImageIcon size={21} strokeWidth={1.6} />
                    <span className="mm-row-label">保存当前封面到相册</span>
                    <ChevronRight size={18} className="mm-row-arrow" />
                  </button>
                </div>
              </div>
            ) : moreSub === 'bgEffect' ? (
              <div className="mm-sub mm-bgfx-sub">
                <div className="mm-sub-head">
                  <button
                    type="button"
                    className="mm-sub-back"
                    onClick={() => setMoreSub('main')}
                    aria-label="返回更多菜单"
                  >
                    <ChevronLeft size={24} />
                  </button>
                  <strong>播放背景动效</strong>
                  <span className="mm-sub-placeholder" />
                </div>
                <div className="mm-bgfx-grid" role="radiogroup" aria-label="播放背景动效">
                  {BG_EFFECT_OPTIONS.map((opt) => {
                    const active = bgEffect === opt.id
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        aria-pressed={active}
                        className={cn('mm-bgfx-card', active && 'active')}
                        onClick={() => {
                          if (active) return
                          updateSettings({ playerBgEffect: opt.id })
                          toast.info(`背景动效：${opt.label}`, undefined, 1200)
                        }}
                      >
                        <span className={`mm-bgfx-thumb is-${opt.id}`} aria-hidden="true">
                          <i />
                          <b />
                          <u />
                        </span>
                        <span className="mm-bgfx-meta">
                          <strong>{opt.label}</strong>
                          {active && <Check size={16} className="mm-bgfx-check" />}
                        </span>
                        <em className="mm-bgfx-desc">{opt.desc}</em>
                      </button>
                    )
                  })}
                </div>
                <p className="mm-bgfx-note">动效随封面主色实时变化，全部采用无缝闭合循环与合成层动画；拖动页面、切后台或开启省电模式时自动暂停，选择会随账号设置云同步。</p>
              </div>
            ) : moreSub === 'speed' ? (
              <div className="mm-sub">
                <div className="mm-sub-head">
                  <button
                    type="button"
                    className="mm-sub-back"
                    onClick={() => setMoreSub('main')}
                    aria-label="返回更多菜单"
                  >
                    <ChevronLeft size={24} />
                  </button>
                  <strong>倍速：{rate}x</strong>
                  <span className="mm-sub-placeholder" />
                </div>
                <div className="mm-list mm-sub-list">
                  {RATES.map((r) => (
                    <button
                      key={r}
                      type="button"
                      className={cn('mm-row mm-choice-row', rate === r && 'active')}
                      onClick={() => {
                        setRate(r)
                        toast.info(`播放速度 ${r}x`, undefined, 1200)
                      }}
                    >
                      <Gauge size={21} strokeWidth={1.6} />
                      <span className="mm-row-label">{r === 1 ? '1.0x（原速）' : `${r}x`}</span>
                      {rate === r && <Check size={19} className="mm-choice-check" />}
                    </button>
                  ))}
                </div>
              </div>
            ) : moreSub === 'lyric' ? (
              <div className="mm-sub mm-lyric-ops">
                <div className="mm-sub-head">
                  <button type="button" className="mm-sub-back" onClick={closeMoreNow} aria-label="关闭歌词设置">
                    <ChevronLeft size={24} />
                  </button>
                  <strong>歌词</strong>
                  <span className="mm-sub-placeholder" />
                </div>
                <div className="mm-lyric-preview" style={{ '--preview-accent': lyricColor } as CSSProperties} aria-hidden="true">
                  <span className="mm-lyric-preview-line" style={{ fontSize: `${Math.min(26, Math.max(17, lyricsFontSize))}px` }}>风吹过山丘 把故事慢慢唱</span>
                  {showLyricTranslation ? <em>Wind blows over the hills, singing slow</em> : null}
                </div>
                <div className="mm-list mm-sub-list">
                  <button type="button" className="mm-row" onClick={() => setMoreSub('lyricFont')}>
                    <Type size={21} strokeWidth={1.6} />
                    <span className="mm-row-label">歌词字号</span>
                    <span className="mm-row-hint">{lyricFontLabel(lyricsFontSize)}</span>
                    <ChevronRight size={18} className="mm-row-arrow" />
                  </button>
                  <button type="button" className="mm-row" onClick={() => setMoreSub('lyricColor')}>
                    <Palette size={21} strokeWidth={1.6} />
                    <span className="mm-row-label">歌词颜色</span>
                    <span className="mm-row-color-dot" style={{ background: lyricColor }} aria-hidden="true" />
                    <span className="mm-row-hint mm-row-color-name">{lyricColorLabel(lyricColor)}</span>
                    <ChevronRight size={18} className="mm-row-arrow" />
                  </button>
                  <button type="button" className="mm-row mm-setting-row" onClick={() => setDesktopLyricVisible(!desktopLyricVisible)}>
                    <MonitorPlay size={21} strokeWidth={1.6} />
                    <span className="mm-row-label">桌面歌词</span>
                    <span className="mm-row-hint">{desktopLyricVisible ? '已开启' : '已关闭'}</span>
                    <span className={cn('mm-switch', desktopLyricVisible && 'on')}><i /></span>
                  </button>
                  <button type="button" className="mm-row" onClick={() => setMoreSub('lyricSpeed')}>
                    <Gauge size={21} strokeWidth={1.6} />
                    <span className="mm-row-label">调整快慢</span>
                    <span className="mm-row-hint">{formatLyricOffset(lyricOffsetMs)}</span>
                    <ChevronRight size={18} className="mm-row-arrow" />
                  </button>
                  <button
                    type="button"
                    className="mm-row"
                    onClick={() => {
                      closeMoreNow()
                      openLyricMatch(currentTrack)
                    }}
                  >
                    <Search size={21} strokeWidth={1.6} />
                    <span className="mm-row-label">重新搜词</span>
                    <span className="mm-row-hint">匹配更准确的歌词</span>
                    <ChevronRight size={18} className="mm-row-arrow" />
                  </button>
                </div>
              </div>
            ) : moreSub === 'lyricFont' ? (
              <div className="mm-sub">
                <div className="mm-sub-head">
                  <button type="button" className="mm-sub-back" onClick={() => setMoreSub('lyric')} aria-label="返回歌词设置">
                    <ChevronLeft size={24} />
                  </button>
                  <strong>歌词字号</strong>
                  <span className="mm-sub-placeholder" />
                </div>
                <div className="mm-font-preview" style={{ '--preview-accent': lyricColor } as CSSProperties} aria-hidden="true">
                  <span style={{ fontSize: `${Math.max(16, Math.min(34, lyricsFontSize))}px` }}>风吹过山丘 把故事慢慢唱</span>
                </div>
                <div className="mm-list mm-sub-list">
                  {LYRIC_FONT_OPTIONS.map((opt) => {
                    const active = lyricsFontSize === opt.value
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        className={cn('mm-row mm-choice-row mm-font-row', active && 'active')}
                        onClick={() => updateSettings({ lyricsFontSize: opt.value })}
                      >
                        <Type size={21} strokeWidth={1.6} />
                        <span className="mm-row-label">{opt.label}</span>
                        <span className="mm-choice-desc">{opt.desc}</span>
                        {active && <Check size={19} className="mm-choice-check" />}
                      </button>
                    )
                  })}
                </div>
              </div>
            ) : moreSub === 'lyricColor' ? (
              <div className="mm-sub">
                <div className="mm-sub-head">
                  <button type="button" className="mm-sub-back" onClick={() => setMoreSub('lyric')} aria-label="返回歌词设置">
                    <ChevronLeft size={24} />
                  </button>
                  <strong>歌词颜色</strong>
                  <span className="mm-sub-placeholder" />
                </div>
                <div className="mm-color-preview" style={{ '--preview-accent': lyricColor } as CSSProperties} aria-hidden="true">
                  <span className="mm-color-preview-sung">风吹过山丘</span>
                  <span className="mm-color-preview-unsung"> 把故事慢慢唱</span>
                </div>
                <div className="mm-list mm-sub-list">
                  {LYRIC_COLOR_PRESETS.map((c) => {
                    const active = lyricColor === c.value
                    return (
                      <button
                        key={c.value}
                        type="button"
                        className={cn('mm-row mm-choice-row mm-color-row', active && 'active')}
                        onClick={() => updateSettings({ lyricColor: c.value })}
                      >
                        <span className="mm-color-dot" style={{ background: c.value }} aria-hidden="true" />
                        <span className="mm-row-label">{c.label}</span>
                        <span className="mm-choice-desc">{c.desc}</span>
                        {active && <Check size={19} className="mm-choice-check" />}
                      </button>
                    )
                  })}
                </div>
              </div>
            ) : moreSub === 'lyricSpeed' ? (
              <div className="mm-sub">
                <div className="mm-sub-head">
                  <button type="button" className="mm-sub-back" onClick={() => setMoreSub('lyric')} aria-label="返回歌词设置">
                    <ChevronLeft size={24} />
                  </button>
                  <strong>调整快慢</strong>
                  <span className="mm-sub-placeholder" />
                </div>
                <div className="mm-speed-panel">
                  <div className="mm-speed-readout">
                    <strong>
                      {lyricOffsetMs > 0 ? '+' : ''}
                      {(lyricOffsetMs / 1000).toFixed(1)}
                      <small>s</small>
                    </strong>
                    <span>{formatLyricOffset(lyricOffsetMs)}</span>
                  </div>
                  <input
                    type="range"
                    className="range-slider mm-speed-slider"
                    min={-5000}
                    max={5000}
                    step={100}
                    value={lyricOffsetMs}
                    onChange={(e) => applyLyricOffset(Number(e.target.value))}
                    aria-label="歌词快慢"
                    style={{ '--progress': `${((lyricOffsetMs + 5000) / 10000) * 100}%` } as CSSProperties}
                  />
                  <div className="mm-speed-scale">
                    <span>延后 5s</span>
                    <span>同步</span>
                    <span>提前 5s</span>
                  </div>
                  <div className="mm-speed-controls">
                    <button type="button" className="mm-speed-step" onClick={() => applyLyricOffset(lyricOffsetMs - 500)}>
                      <Minus size={17} />
                      <span>延后 0.5s</span>
                    </button>
                    <button type="button" className="mm-speed-reset" onClick={() => applyLyricOffset(0)} disabled={lyricOffsetMs === 0}>
                      <RotateCcw size={16} />
                      <span>复位</span>
                    </button>
                    <button type="button" className="mm-speed-step mm-speed-plus" onClick={() => applyLyricOffset(lyricOffsetMs + 500)}>
                      <Plus size={17} />
                      <span>提前 0.5s</span>
                    </button>
                  </div>
                  <p className="mm-speed-note">歌词比音乐快时选择「提前」，比音乐慢时选择「延后」。调整仅作用于当前歌曲，并随账号云端同步到其他设备。</p>
                </div>
              </div>
            ) : (
              <div className="mm-sub">
                <div className="mm-sub-head">
                  <button
                    type="button"
                    className="mm-sub-back"
                    onClick={() => setMoreSub('main')}
                    aria-label="返回更多菜单"
                  >
                    <ChevronLeft size={24} />
                  </button>
                  <strong>调节音量</strong>
                  <span className="mm-sub-placeholder" />
                </div>
                <div className="mm-volume-panel">
                  <div className="mm-volume-value">
                    <Volume2 size={26} />
                    <strong>{Math.round(volume * 100)}%</strong>
                  </div>
                  <input
                    type="range"
                    className="range-slider mm-volume-slider"
                    min={0}
                    max={1}
                    step={0.01}
                    value={volume}
                    onChange={(e) => setVolume(Number(e.target.value))}
                    aria-label="音量"
                    style={{ '--progress': `${Math.round(volume * 100)}%` } as CSSProperties}
                  />
                  <div className="mm-volume-presets">
                    {[0.2, 0.5, 0.8, 1].map((v) => (
                      <button
                        key={v}
                        type="button"
                        className={cn('mm-volume-chip', Math.abs(volume - v) < 0.02 && 'active')}
                        onClick={() => setVolume(v)}
                      >
                        {v === 0.2 ? '轻音' : v === 0.5 ? '适中' : v === 0.8 ? '舒适' : '最大'} {Math.round(v * 100)}%
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {sheet && (
        <div
          className="mobile-sheet-backdrop"
          onClick={() => setSheet(null)}
          onTouchStart={(e) => {
            if (e.target !== e.currentTarget) return
            const t = e.touches[0]
            backdropTouch.current = { x: t.clientX, y: t.clientY }
          }}
          onTouchEnd={(e) => {
            const start = backdropTouch.current
            backdropTouch.current = null
            if (!start) return
            const t = e.changedTouches[0]
            const dx = t.clientX - start.x
            const dy = t.clientY - start.y
            if (dx > 50 || dy > 60) setSheet(null)
          }}
        >
          <div className={cn('mobile-sheet', sheet === 'queue' && 'mobile-sheet-queue')} ref={sheetRef} onClick={(e) => e.stopPropagation()}>
            <div className="mobile-sheet-head">
              {sheet === 'queue' ? (
                <strong className="mobile-sheet-title-with-count">
                  播放队列
                  <em className="mobile-sheet-count">共 {queue.length} 首</em>
                </strong>
              ) : sheet === 'effect' ? (
                <strong>音质音效</strong>
              ) : (
                <strong>睡眠定时</strong>
              )}
              <button type="button" onClick={() => setSheet(null)} aria-label="关闭"><QqClose size={18} /></button>
            </div>
            {sheet === 'sleep' ? (
              <div className="mobile-sleep-options">
                {(sleepTimerEndAt || sleepTimerAfterTrack) && (
                  <div className="mobile-sleep-current">
                    {sleepTimerAfterTrack ? (
                      <span>播完当前歌曲后暂停</span>
                    ) : (
                      <>
                        <span>到点自动暂停播放</span>
                        <strong>{sleepCountdownText}</strong>
                      </>
                    )}
                  </div>
                )}
                <button
                  type="button"
                  className="mobile-sleep-item"
                  onClick={() => {
                    setSleepTimer(null)
                    setSheet(null)
                  }}
                >
                  <span>关闭定时</span>
                  {!sleepTimerEndAt && !sleepTimerAfterTrack && <em>当前未开启</em>}
                </button>
                {SLEEP_OPTIONS.map((opt) => (
                  <button
                    key={opt.minutes}
                    type="button"
                    className="mobile-sleep-item"
                    onClick={() => {
                      setSleepTimer(opt.minutes)
                      setSheet(null)
                    }}
                  >
                    <span>{opt.label}</span>
                  </button>
                ))}
                <button
                  type="button"
                  className="mobile-sleep-item"
                  onClick={() => {
                    setSleepTimer(null, true)
                    setSheet(null)
                  }}
                >
                  <span>播完当前歌曲</span>
                </button>
              </div>
            ) : sheet === 'effect' ? (
              <div className="mobile-effect-sheet">
                <p className="mobile-effect-tip">
                  选择听感音效，实时作用于当前播放
                  <em>{/android/i.test(typeof navigator !== 'undefined' ? navigator.userAgent : '') ? 'Android 系统 AudioFx' : 'WebAudio 均衡器'}</em>
                </p>
                <div className="mobile-effect-list">
                  {AUDIO_EFFECT_PRESETS.map((preset) => {
                    const active = audioEffectId === preset.id
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        className={cn('mobile-effect-item', active && 'active')}
                        onClick={() => {
                          chooseAudioEffect(preset.id).catch(() => undefined)
                        }}
                      >
                        <span className="mobile-effect-item-main">
                          <strong>{preset.name}</strong>
                          <em>{preset.desc}</em>
                        </span>
                        {active ? (
                          <span className="mobile-effect-check"><Check size={17} /></span>
                        ) : (
                          <span className="mobile-effect-radio" aria-hidden="true" />
                        )}
                      </button>
                    )
                  })}
                </div>
              </div>
            ) : (
              <MobileQueueList
                queue={queue}
                currentIndex={currentIndex}
                currentTrackId={currentTrack?.id}
                currentTrackSource={currentTrack?.source}
              />
            )}
          </div>
        </div>
      )}
    {coverPickerOpen && (
        <CoverPickerSheet
          track={currentTrack}
          currentCover={resolvedCoverUrl || currentTrack?.pic || ''}
          overrideUrl={coverOverride?.url}
          overrideLabel={coverOverride?.sourceLabel}
          candidates={coverCandidates}
          loading={coverLoading}
          error={coverError}
          onClose={closeCoverPicker}
          onReload={() => { loadCoverCandidates().catch(() => undefined) }}
          onReset={() => selectCover(null)}
          onSelect={selectCover}
        />
      )}
    {sourcePickerOpen && (
        <div className="mobile-sheet-backdrop" onClick={closeSourcePicker}>
          <div className="mobile-sheet mobile-source-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="mobile-sheet-head">
              <strong>手动换源</strong>
              <button type="button" onClick={closeSourcePicker} aria-label="关闭"><QqClose size={18} /></button>
            </div>
            <div className="mobile-source-current">
              <span>{currentTrack?.name}</span>
              <em>
                {currentTrack
                  ? `${currentTrack.artist.join(' / ') || '未知歌手'} · 当前 ${sourceTagOf(currentTrack)}`
                  : ''}
              </em>
            </div>
            {sourceLoading ? (
              <div className="mobile-source-state">
                <QqLoading compact label="正在检索多平台音源…" />
              </div>
            ) : sourceError ? (
              <div className="mobile-source-state">
                <span>检索失败：{sourceError}</span>
                <button type="button" onClick={() => { loadSourceMatches().catch(() => undefined) }}>重试</button>
              </div>
            ) : sourceMatches.length === 0 ? (
              <div className="mobile-source-state">
                <span>没有找到可替换的音源</span>
                <button type="button" onClick={() => { loadSourceMatches().catch(() => undefined) }}>重新搜索</button>
              </div>
            ) : (
              <>
                <div className="mobile-source-tip">共找到 {sourceMatches.length} 个候选，点击即可切换并保留播放进度</div>
                <div className="mobile-source-list">
                  {sourceMatches.map((t) => {
                    const k = `${t.source}:${t.mfPlatform || ''}:${t.id}`
                    const busy = switchingKey === k
                    const same = isSameTrackSource(currentTrack, t)
                    return (
                      <button
                        key={k}
                        type="button"
                        className={cn('mobile-source-item', same && 'active')}
                        disabled={Boolean(switchingKey)}
                        onClick={() => { handleSwitchSource(t).catch(() => undefined) }}
                      >
                        <Cover src={t.pic} seed={t.name} track={t} size={42} radius={10} />
                        <div className="mobile-source-meta">
                          <div>{t.name}</div>
                          <span>
                            {t.artist.join(' / ') || '未知歌手'}
                            {t.album ? ` · ${t.album}` : ''}
                          </span>
                        </div>
                        <em className="mobile-source-tag">{busy ? '切换中…' : sourceTagOf(t)}</em>
                      </button>
                    )
                  })}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>,
    document.body
  )}
      <ImageViewerModal
        open={coverViewerOpen && Boolean(currentTrack)}
        onClose={() => setCoverViewerOpen(false)}
        src={resolvedCoverUrl || currentTrack?.pic || ''}
        alt={currentTrack?.name || '歌曲封面'}
        title={currentTrack?.name || ''}
        subtitle={
          currentTrack
            ? `${currentTrack.artist.join(' / ') || '未知歌手'} · ${
                coverOverride?.url ? coverOverride.sourceLabel || '自定义封面' : sourceTagOf(currentTrack)
              }`
            : ''
        }
        shape="square"
        variant="cover"
        fallbackText={currentTrack?.name?.slice(0, 1) || '♪'}
        actions={[
          {
            key: 'change',
            label: '更换封面',
            icon: <QqCamera size={20} />,
            onClick: () => {
              openCoverPicker()
            }
          },
          {
            key: 'save',
            label: '保存封面',
            icon: <QqDownload size={20} />,
            onClick: () => saveCover()
          }
        ]}
      />
    </>
  )
}
