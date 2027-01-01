import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { Track } from '@shared/types'
import {
  CheckCircle2,
  FileText,
  ListPlus,
  MicVocal,
  Play,
  Search,
  Share2,
  SkipForward,
  Sparkles,
  Trash2,
  UserRound
} from 'lucide-react'
import { getSmoothPlaybackTimeMs, usePlayerStore } from '@/store/player'
import { useLibraryStore } from '@/store/library'
import { useDownloadsStore } from '@/store/downloads'
import { useAppStore } from '@/store/app'
import { useSettingsStore } from '@/store/settings'
import { lyricKey, useLyricsStore } from '@/store/lyrics'
import { toast } from '@/store/toast'
import { getLyricWindow, type ParsedLyrics } from '@/lib/lrc'
import { useDelayedFlag } from '@/lib/useDelayedLoading'
import { KaraokeTokens, tokenizeLyricText } from './KaraokeText'
import { QqLoading } from './QqLoading'
import { isFavoriteTrack } from '@/lib/localSync'
import { getDownloadedTrackInfo } from '@/lib/downloadStatus'
import { shareText } from '@/lib/share'
import { useTrackCommentCount } from '@/lib/commentCount'
import { effectiveCoverOverrideUrl } from '@shared/songOverrides'
import { resolveCoverPlan, runCoverCacheTask } from '@/lib/coverCache'
import { Cover } from './Cover'
import { QqDownload } from './QqIcons'
import { CommentActionButton, FavoriteActionButton, trackFavoriteCount } from './mobile'

interface ShuageFeedProps {
  tabs?: string[]
  activeTab?: string
  loading: boolean
  onTab?: (tab: string) => void
  onExit?: () => void
  onSwipe: (dir: 1 | -1) => Promise<void>
  onRefresh: () => void
  onSwipeTab?: (dir: 1 | -1) => void
  canSwipeNextTab?: boolean
  canSwipePrevTab?: boolean
  embedded?: boolean
  /** 嵌入首页分页器时，只有当前落在刷歌页才运行定时器/歌词拉取/预取 */
  active?: boolean
}

function feedTime(seconds?: number): string {
  const total = Math.max(0, Math.floor(Number(seconds) || 0))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function HomeGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="100%" height="100%" fill="currentColor" aria-hidden="true">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M11.25 3.15a1.1 1.1 0 0 1 1.5 0l8.25 7.55c.2.18.3.44.3.7V20a1 1 0 0 1-1 1h-4.55v-5.7c0-.5-.4-.9-.9-.9h-4.2c-.5 0-.9.4-.9.9V21H4.5a1 1 0 0 1-1-1v-8.6c0-.26.1-.52.3-.7l7.45-7.55zm-1.1 17.85v-5h4v5h-4z"
      />
    </svg>
  )
}

function UserGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="100%" height="100%" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="7.4" r="3.35" />
      <path d="M4.6 20c.35-4.1 3.25-6.4 7.4-6.4s7.05 2.3 7.4 6.4" />
    </svg>
  )
}

interface ShuageLyricView {
  status: 'content' | 'loading' | 'empty' | 'error'
  prev: string
  current: string
  translation: string
  next: string
  index: number
  synced: boolean
}

/**
 * 刷歌歌词区：上一句淡出、当前句大字逐字扫色 + 译文独占一行、下一句弱化预览。
 * 长句在当前行内单行横向滚动；外文歌的译文始终独立显示，不再和原文挤在同一行被截断。
 */
function ShuageLyrics({
  view,
  parsed,
  live,
  onRetry
}: {
  view: ShuageLyricView
  parsed: ParsedLyrics | null
  live: boolean
  onRetry?: () => void
}) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const showLoading = useDelayedFlag(view.status === 'loading', 140)
  const canSweep = live && view.status === 'content' && view.synced && view.index >= 0 && Boolean(parsed?.synced)
  const tokens = useMemo(
    () => (canSweep ? tokenizeLyricText(view.current) : null),
    [canSweep, view.current]
  )

  useEffect(() => {
    if (!canSweep || !parsed || view.index < 0) return
    const root = rootRef.current
    if (!root) return
    const clipEl = root.querySelector('.shuage-lyric-clip') as HTMLElement | null
    const trackEl = root.querySelector('.shuage-lyric-track') as HTMLElement | null
    if (!clipEl || !trackEl) return
    const lines = parsed.lines
    const start = lines[view.index]?.time ?? 0
    const end = view.index + 1 < lines.length ? lines[view.index + 1].time : start + 6000
    const span = Math.max(300, end - start)
    const tokenEls = Array.from(trackEl.querySelectorAll('.lyric-token')) as HTMLElement[]
    const widths = tokenEls.map((el) => el.offsetWidth)
    const totalWidth = widths.reduce((sum, width) => sum + width, 0)
    const viewWidth = clipEl.clientWidth
    const contentWidth = Math.max(totalWidth, trackEl.offsetWidth)
    const maxScroll = Math.max(0, contentWidth - viewWidth)
    let raf = 0
    let sweeping: HTMLElement | null = null
    let lastBoundary = -2
    let lastPct = -1
    let lastScroll = -1
    let lastRatio = -1

    const clearSweep = () => {
      if (sweeping) {
        sweeping.classList.remove('is-sweeping')
        sweeping.style.removeProperty('--lyric-char-progress')
        sweeping = null
      }
      tokenEls.forEach((el) => el.classList.remove('is-sung', 'is-sweeping'))
      tokenEls.forEach((el) => el.style.removeProperty('--lyric-char-progress'))
      lastBoundary = -2
      lastPct = -1
      trackEl.style.transform = ''
      lastScroll = -1
    }

    let stopped = false
    const isBackground = () => document.documentElement.classList.contains('app-background')
    const schedule = () => {
      if (stopped || isBackground()) {
        raf = 0
        return
      }
      raf = window.requestAnimationFrame(tick)
    }
    const tick = () => {
      if (stopped) return
      // 切后台/锁屏时完全停掉扫色 rAF，避免隐藏页面按 1Hz 节流唤醒时仍写样式和音频管线抢主线程
      if (isBackground()) {
        raf = 0
        return
      }
      const nowMs = getSmoothPlaybackTimeMs()
      let ratio = Math.max(0, Math.min(1, (nowMs - start) / span))
      // 同一句内单调推进：避免 timeupdate 校准造成左侧已唱字回闪
      if (lastRatio >= 0 && ratio < lastRatio) ratio = lastRatio
      lastRatio = ratio
      const target = ratio * totalWidth
      if (tokenEls.length && totalWidth > 0) {
        let acc = 0
        let boundary = tokenEls.length
        for (let i = 0; i < widths.length; i++) {
          const w = widths[i]
          if (w <= 0) continue
          if (target < acc + w) {
            boundary = i
            break
          }
          acc += w
        }
        if (boundary !== lastBoundary) {
          if (lastBoundary < 0) {
            for (let i = 0; i < Math.min(boundary, tokenEls.length); i++) tokenEls[i].classList.add('is-sung')
          } else if (boundary > lastBoundary) {
            for (let i = lastBoundary; i < Math.min(boundary, tokenEls.length); i++) {
              tokenEls[i].classList.add('is-sung')
              tokenEls[i].classList.remove('is-sweeping')
              tokenEls[i].style.removeProperty('--lyric-char-progress')
            }
          } else {
            for (let i = boundary; i < Math.min(lastBoundary, tokenEls.length); i++) {
              tokenEls[i].classList.remove('is-sung', 'is-sweeping')
              tokenEls[i].style.removeProperty('--lyric-char-progress')
            }
          }
          lastBoundary = boundary
          lastPct = -1
        }
        const cur = boundary < tokenEls.length ? tokenEls[boundary] : null
        if (sweeping && sweeping !== cur) {
          sweeping.classList.remove('is-sweeping')
          sweeping.style.removeProperty('--lyric-char-progress')
          sweeping = null
        }
        if (cur) {
          if (!cur.classList.contains('is-sweeping')) cur.classList.add('is-sweeping')
          sweeping = cur
          const w = widths[boundary] || 1
          const pct = Math.max(0, Math.min(100, ((target - acc) / w) * 100))
          if (Math.abs(pct - lastPct) >= 0.35) {
            cur.style.setProperty('--lyric-char-progress', `${pct.toFixed(2)}%`)
            lastPct = pct
          }
        } else {
          sweeping = null
        }
      }
      if (maxScroll > 1) {
        const next = Math.max(0, Math.min(maxScroll, target - viewWidth * 0.36))
        if (lastScroll < 0 || Math.abs(next - lastScroll) >= 0.45) {
          lastScroll = next
          trackEl.style.transform = `translate3d(${(-next).toFixed(2)}px, 0, 0)`
        }
      }
      schedule()
    }
    const resume = () => {
      if (stopped || raf || isBackground()) return
      lastRatio = -1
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
      clearSweep()
    }
  }, [canSweep, parsed, view.index, view.current, tokens])

  return (
    <div className={`shuage-lyrics${live ? ' is-live' : ' is-preview'}`} ref={rootRef}>
      {view.status === 'loading' && showLoading && (
        <div className="shuage-lyric-state shuage-lyric-loading">
          <QqLoading compact label="歌词加载中…" />
        </div>
      )}
      {view.status === 'loading' && !showLoading && (
        <p className="shuage-lyric-state shuage-lyric-loading-hold" aria-hidden="true">&nbsp;</p>
      )}
      {view.status === 'empty' && <p className="shuage-lyric-state">暂无歌词</p>}
      {view.status === 'error' && (
        <button type="button" className="shuage-lyric-state shuage-lyric-error" onClick={onRetry} disabled={!live || !onRetry}>
          歌词加载失败，点击重试
        </button>
      )}
      {view.status === 'content' && (
        <>
          {view.prev && <p className="shuage-lyric-prev">{view.prev}</p>}
          <div className="shuage-lyric-main" key={`${view.index}-${view.current}`}>
            <span className="shuage-lyric-clip">
              <span className="shuage-lyric-track">
                <span className="shuage-lyric-current">
                  {tokens ? <KaraokeTokens tokens={tokens} /> : view.current}
                </span>
              </span>
            </span>
          </div>
          {view.translation && <p className="shuage-lyric-trans">{view.translation}</p>}
          {view.next && !view.translation && <p className="shuage-lyric-next">{view.next}</p>}
        </>
      )}
    </div>
  )
}

interface FeedPageProps {
  track: Track
  role: 'prev' | 'current' | 'next'
  pageRef: (el: HTMLDivElement | null) => void
  lyricView: ShuageLyricView
  lyricParsed: ParsedLyrics | null
  fav: boolean
  downloaded: boolean
  commentCount: number | null
  progress: number
  timeLabel: string
  durationLabel: string
  interactive: boolean
  onArtClick?: () => void
  onHeart?: () => void
  onSearch?: () => void
  onLyricMatch?: () => void
  onRetryLyric?: () => void
  onDownload?: () => void
  onComments?: () => void
  onMore?: (e: React.MouseEvent) => void
  progressRef?: React.RefObject<HTMLDivElement | null>
  fillRef?: React.RefObject<HTMLSpanElement | null>
  thumbRef?: React.RefObject<HTMLSpanElement | null>
  timeCurRef?: React.RefObject<HTMLSpanElement | null>
}

function FeedPage({
  track,
  role,
  pageRef,
  lyricView,
  lyricParsed,
  fav,
  downloaded,
  commentCount,
  progress,
  timeLabel,
  durationLabel,
  interactive,
  onArtClick,
  onHeart,
  onSearch,
  onLyricMatch,
  onRetryLyric,
  onDownload,
  onComments,
  onMore,
  progressRef,
  fillRef,
  thumbRef,
  timeCurRef
}: FeedPageProps) {
  const bgPic = track.pic || ''
  const coverKey = `${track.source}:${track.id}:${bgPic}`
  const feeTag = Number(track.fee || 0) === 1 ? 'VIP' : Number(track.fee || 0) === 4 ? '付费' : Number(track.fee || 0) === 8 ? '限免' : ''
  const favoriteCount = trackFavoriteCount(track)
  return (
    <div className={`shuage-page ${role}`} ref={pageRef} aria-hidden={!interactive}>
      <div className="shuage-bg">
        <div className="shuage-bg-inner" key={`bg-${coverKey}`}>
          <Cover src={bgPic} seed={track.name || 'pulque'} track={track} />
        </div>
      </div>
      <div className="shuage-shade" />
      <div
        className="shuage-art"
        onClick={interactive ? onArtClick : undefined}
        role={interactive ? 'button' : undefined}
        aria-label={interactive ? '播放或暂停' : undefined}
      >
        <div className="shuage-art-inner" key={`art-${coverKey}`}>
          <Cover src={track.pic} seed={track.name} track={track} />
        </div>
      </div>

      <div className="shuage-info">
        <div className="shuage-title-row">
          <h1>{track.name}</h1>
          <FavoriteActionButton
            className={`shuage-heart${fav ? ' active' : ''}`}
            filled={fav}
            size={84}
            strokeWidth={1.9}
            iconClassName="shuage-heart-icon"
            count={favoriteCount}
            badgeClassName="shuage-heart-count"
            onClick={interactive ? onHeart : undefined}
            tabIndex={interactive ? 0 : -1}
            label={fav ? '取消喜欢' : '喜欢'}
          />
        </div>
        <div className="shuage-artist-row">
          <p className="shuage-artist">{(track.artist || []).join(' / ') || '未知歌手'}</p>
          {feeTag && <em className="shuage-fee">{feeTag}</em>}
          <button
            type="button"
            className="shuage-artist-more"
            onClick={interactive ? onMore : undefined}
            tabIndex={interactive ? 0 : -1}
            aria-label="更多操作"
          >
            <svg viewBox="0 0 24 24" width="100%" height="100%" fill="currentColor" aria-hidden="true">
              <circle cx="12" cy="4.5" r="2" />
              <circle cx="12" cy="12" r="2" />
              <circle cx="12" cy="19.5" r="2" />
            </svg>
          </button>
        </div>
        <ShuageLyrics view={lyricView} parsed={lyricParsed} live={interactive} onRetry={onRetryLyric} />
      </div>

      <div className="shuage-spacer" />

      <div className="shuage-actions">
        <button type="button" className="shuage-action" onClick={onSearch} tabIndex={interactive ? 0 : -1} aria-label="搜索相似歌曲">
          <Search size={56} strokeWidth={1.8} />
        </button>
        <button type="button" className="shuage-action" onClick={onLyricMatch} tabIndex={interactive ? 0 : -1} aria-label="匹配歌词" title="匹配歌词">
          <FileText size={56} strokeWidth={1.8} />
        </button>
        <button
          type="button"
          className={`shuage-action${downloaded ? ' downloaded' : ''}`}
          onClick={onDownload}
          tabIndex={interactive ? 0 : -1}
          aria-label={downloaded ? '已下载到本地' : '下载'}
          title={downloaded ? '已下载到本地' : '下载'}
        >
          {downloaded ? <CheckCircle2 size={56} strokeWidth={1.8} /> : <QqDownload size={56} />}
        </button>
        <CommentActionButton
          className="shuage-action"
          count={commentCount}
          size={54}
          strokeWidth={1.8}
          badgeClassName="shuage-badge"
          onClick={onComments}
          tabIndex={interactive ? 0 : -1}
          label="评论"
        />
        <button type="button" className="shuage-action more" onClick={onMore} tabIndex={interactive ? 0 : -1} aria-label="更多">
          <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <circle cx="12" cy="5" r="1.9" />
            <circle cx="12" cy="12" r="1.9" />
            <circle cx="12" cy="19" r="1.9" />
          </svg>
        </button>
      </div>

      <div className="shuage-progress-block">
        <div className="shuage-progress" ref={progressRef} role="slider" aria-label="播放进度">
          <span className="shuage-progress-fill" ref={fillRef} style={{ width: `${progress * 100}%` }} />
          <span className="shuage-progress-thumb" ref={thumbRef} style={{ left: `${progress * 100}%` }} />
        </div>
        <div className="shuage-times">
          <span ref={timeCurRef}>{timeLabel}</span>
          <span>{durationLabel}</span>
        </div>
      </div>
    </div>
  )
}

export function ShuageFeed({
  tabs,
  activeTab,
  loading,
  onTab,
  onExit,
  onSwipe,
  onRefresh,
  onSwipeTab,
  canSwipeNextTab = false,
  canSwipePrevTab = false,
  embedded = false,
  active: pageActive = true
}: ShuageFeedProps) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const pagerRef = useRef<HTMLDivElement | null>(null)
  const prevRef = useRef<HTMLDivElement | null>(null)
  const currentRef = useRef<HTMLDivElement | null>(null)
  const nextRef = useRef<HTMLDivElement | null>(null)
  const progressRef = useRef<HTMLDivElement | null>(null)
  const fillRef = useRef<HTMLSpanElement | null>(null)
  const thumbRef = useRef<HTMLSpanElement | null>(null)
  const timeCurRef = useRef<HTMLSpanElement | null>(null)

  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const queue = usePlayerStore((s) => s.queue)
  const currentIndex = usePlayerStore((s) => s.currentIndex)
  const isPlaying = usePlayerStore((s) => s.isPlaying)
  const duration = usePlayerStore((s) => s.duration)
  const togglePlay = usePlayerStore((s) => s.togglePlay)
  const seek = usePlayerStore((s) => s.seek)
  const setFullPlayerOpen = usePlayerStore((s) => s.setFullPlayerOpen)

  const favorites = useLibraryStore((s) => s.favorites)
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite)
  const localTracks = useLibraryStore((s) => s.localTracks)
  const tasks = useDownloadsStore((s) => s.tasks)

  const navigate = useAppStore((s) => s.navigate)
  const openComments = useAppStore((s) => s.openComments)
  const openDownloadDialog = useAppStore((s) => s.openDownloadDialog)
  const openAddToPlaylist = useAppStore((s) => s.openAddToPlaylist)
  const openContextMenu = useAppStore((s) => s.openContextMenu)
  const openLyricMatch = useAppStore((s) => s.openLyricMatch)

  const lyricCache = useLyricsStore((s) => s.cache)
  const lyricLoadingMap = useLyricsStore((s) => s.loading)

  const [, forceLyric] = useReducer((n: number) => n + 1, 0)
  const seekPreviewRef = useRef<number | null>(null)
  const lyricKeyRef = useRef('')
  const track = currentTrack
  const commentCount = useTrackCommentCount(track)
  const len = queue.length
  const prevTrack = len > 1 && currentIndex >= 0 ? queue[(currentIndex - 1 + len) % len] : null
  const nextTrack = len > 1 && currentIndex >= 0 ? queue[(currentIndex + 1) % len] : null
  const trackDuration = duration > 0 ? duration : track?.duration || 0
  const renderNow = usePlayerStore.getState().currentTime || 0
  const baseProgress = trackDuration > 0 ? Math.max(0, Math.min(1, renderNow / trackDuration)) : 0
  const seekPreview = seekPreviewRef.current
  const progress = seekPreview ?? baseProgress

  const prevIndexRef = useRef(currentIndex)
  const prevTrackIdRef = useRef(track ? `${track.source}:${track.id}` : '')
  const manualSwipeRef = useRef(false)
  const animTimerRef = useRef<number | null>(null)
  const mountedRef = useRef(false)
  const liveRef = useRef({
    onSwipe,
    onSwipeTab,
    canSwipeNextTab,
    canSwipePrevTab,
    embedded,
    hasNext: Boolean(nextTrack),
    hasPrev: Boolean(prevTrack),
    queueLen: queue.length
  })
  liveRef.current = {
    onSwipe,
    onSwipeTab,
    canSwipeNextTab,
    canSwipePrevTab,
    embedded,
    hasNext: Boolean(nextTrack),
    hasPrev: Boolean(prevTrack),
    queueLen: queue.length
  }

  const updateProgressDom = () => {
    const fill = fillRef.current
    const thumb = thumbRef.current
    const timeCur = timeCurRef.current
    if (!fill && !thumb && !timeCur) return
    const st = usePlayerStore.getState()
    const t = st.currentTrack
    const dur = st.duration > 0 ? st.duration : t?.duration || 0
    const preview = seekPreviewRef.current
    const ratio = preview != null ? preview : dur > 0 ? Math.max(0, Math.min(1, st.currentTime / dur)) : 0
    const pct = `${(ratio * 100).toFixed(2)}%`
    if (fill) fill.style.width = pct
    if (thumb) thumb.style.left = pct
    if (timeCur) timeCur.textContent = feedTime((preview != null ? ratio * dur : st.currentTime) / 1000)
  }

  const getLyricView = (t: Track | null, active: boolean, parsed: ParsedLyrics | null): ShuageLyricView => {
    const emptyView = (status: ShuageLyricView['status'], text = ''): ShuageLyricView => ({
      status,
      prev: '',
      current: text,
      translation: '',
      next: '',
      index: -1,
      synced: false
    })
    if (!t) return emptyView('empty')
    if (!parsed || !parsed.lines.length) {
      const key = lyricKey(t)
      const loading = Boolean(
        lyricLoadingMap[key] ||
          (!lyricCache[key] && !useLyricsStore.getState().errors[key])
      )
      if (loading) return emptyView('loading', '歌词加载中…')
      if (useLyricsStore.getState().errors[key]) return emptyView('error', '歌词加载失败')
      return emptyView('empty')
    }
    if (!parsed.synced) {
      return {
        status: 'content',
        prev: '',
        current: parsed.lines[0]?.text || '',
        translation: parsed.lines[0]?.translation || '',
        next: parsed.lines[1]?.text || '',
        index: -1,
        synced: false
      }
    }
    if (active) {
      const nowTime = usePlayerStore.getState().currentTime || 0
      const win = getLyricWindow(parsed, nowTime)
      if (win.index < 0) {
        return {
          status: 'content',
          prev: '',
          current: win.current || '♪ 前奏',
          translation: '',
          next: win.next,
          index: -1,
          synced: true
        }
      }
      const prevLine = win.index > 0 ? parsed.lines[win.index - 1]?.text || '' : ''
      return {
        status: 'content',
        prev: prevLine,
        current: win.current,
        translation: win.translation || parsed.lines[win.index]?.translation || '',
        next: win.next,
        index: win.index,
        synced: true
      }
    }
    // 相邻页预览：只展示开头两句，不参与实时扫色
    return {
      status: 'content',
      prev: '',
      current: parsed.lines[0]?.text || '',
      translation: parsed.lines[0]?.translation || '',
      next: parsed.lines[1]?.text || '',
      index: -1,
      synced: false
    }
  }

  // 轻量定时器：只更新进度条 DOM（不触发 React 重渲染），歌词行变化时才触发一次重渲染。
  // 这样刷歌页在播放过程中不会每 250ms 重渲染三页大图层，首页横向拖动停在中途也不会闪烁。
  useEffect(() => {
    if (!pageActive || !track) return
    const lyricDriftKey = () => {
      const t = usePlayerStore.getState().currentTrack
      if (!t) return ''
      const k = lyricKey(t)
      const parsed = useLyricsStore.getState().cache[k]
      if (!parsed || !parsed.lines.length) {
        const state = useLyricsStore.getState()
        const loading = Boolean(state.loading[k] || (!state.cache[k] && !state.errors[k]))
        return `${k}|${loading ? 'loading' : state.errors[k] ? 'error' : 'empty'}`
      }
      const win = getLyricWindow(parsed, usePlayerStore.getState().currentTime || 0)
      return `${k}|${win.index}|${win.current}|${win.translation || ''}`
    }
    const tick = () => {
      updateProgressDom()
      const nextKey = lyricDriftKey()
      if (nextKey !== lyricKeyRef.current) {
        lyricKeyRef.current = nextKey
        forceLyric()
      }
    }
    tick()
    const timer = window.setInterval(tick, 160)
    return () => window.clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageActive, track?.source, track?.id, lyricCache, lyricLoadingMap])

  
  useEffect(() => {
    if (!pageActive || !track) return
    useLyricsStore.getState().fetch(track).catch(() => undefined)
  }, [pageActive, track?.source, track?.id])

  // Prefetch next track: play url cache + lyric + cover image
  useEffect(() => {
    if (!pageActive || !nextTrack) return
    if (track && nextTrack.source === track.source && nextTrack.id === track.id) return
    try {
      const quality = useSettingsStore.getState().settings.playQuality || 320
      const prefetch = (window.pulque.api as any)?.prefetch
      if (typeof prefetch === 'function') {
        Promise.resolve(prefetch(nextTrack, quality)).catch(() => undefined)
      }
    } catch {
      // prefetch is best-effort
    }
    useLyricsStore.getState().fetch(nextTrack).catch(() => undefined)
    if (nextTrack.pic) {
      const lib = useLibraryStore.getState()
      const plan = resolveCoverPlan(nextTrack, nextTrack.pic, effectiveCoverOverrideUrl(nextTrack, lib.coverOverrides, lib.sourceOverrides))
      for (const task of plan.tasks) runCoverCacheTask(task).catch(() => undefined)
      const preloadUrl = plan.items[0]?.url
      if (preloadUrl) {
        const img = new Image()
        img.src = preloadUrl
      }
    }
  }, [pageActive, nextTrack?.source, nextTrack?.id])

  // 预热当前 / 上一首 / 下一首的封面（手动换源后的封面优先，否则音源自带图），
  // 上下滑入时背景与封面直接出图，不再出现「空图 / 占位闪一下 / 旧图延后」。
  useEffect(() => {
    if (!pageActive) return
    const list = [track, nextTrack, prevTrack].filter(Boolean) as Track[]
    const lib = useLibraryStore.getState()
    for (const t of list) {
      try {
        const plan = resolveCoverPlan(t, t.pic, effectiveCoverOverrideUrl(t, lib.coverOverrides, lib.sourceOverrides))
        for (const task of plan.tasks) runCoverCacheTask(task).catch(() => undefined)
        const u = plan.items[0]?.url
        if (!u) continue
        const img = new Image()
        img.decoding = 'async'
        img.src = u
      } catch {
        // best-effort
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageActive, track?.source, track?.id, nextTrack?.source, nextTrack?.id, prevTrack?.source, prevTrack?.id])

  const pageHeight = () => rootRef.current?.clientHeight || window.innerHeight || 700

  const setPagePos = (el: HTMLDivElement | null, y: number) => {
    if (!el) return
    el.style.transform = `translate3d(0, ${y}px, 0)`
  }

  const resetPages = (withTransition = false) => {
    const h = pageHeight()
    const els = [prevRef.current, currentRef.current, nextRef.current]
    const targets = [-h, 0, h]
    els.forEach((el, i) => {
      if (!el) return
      el.style.transition = withTransition ? 'transform 0.34s cubic-bezier(0.22, 1, 0.36, 1)' : 'none'
      el.style.transform = `translate3d(0, ${targets[i]}px, 0)`
    })
    if (withTransition) {
      if (animTimerRef.current) window.clearTimeout(animTimerRef.current)
      animTimerRef.current = window.setTimeout(() => {
        els.forEach((el) => {
          if (el) el.style.transition = ''
        })
      }, 360)
    }
  }

  // Initial page positions
  useLayoutEffect(() => {
    resetPages(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Track change: manual swipe already animated out; external changes (auto-next, notification next) animate in
  useLayoutEffect(() => {
    const trackId = track ? `${track.source}:${track.id}` : ''
    const prevIndex = prevIndexRef.current
    const prevId = prevTrackIdRef.current
    if (!mountedRef.current) {
      mountedRef.current = true
      prevIndexRef.current = currentIndex
      prevTrackIdRef.current = trackId
      resetPages(false)
      return
    }
    if (currentIndex === prevIndex && trackId === prevId) return
    if (currentIndex === prevIndex) {
      // 同一队列位置内的曲目源替换/封面与元数据补全（如 playUrl resolvedTrack、本地匹配刷新）：
      // 只替换文字与封面，绝不能再次播放整页入场动画，否则手动滑到下一首后会从下方弹回一次。
      prevTrackIdRef.current = trackId
      manualSwipeRef.current = false
      resetPages(false)
      return
    }
    prevIndexRef.current = currentIndex
    prevTrackIdRef.current = trackId
    if (manualSwipeRef.current) {
      manualSwipeRef.current = false
      resetPages(false)
      return
    }
    if (!track) {
      resetPages(false)
      return
    }
    const h = pageHeight()
    const total = queue.length
    let dir: 1 | -1 = 1
    if (total > 1) {
      const expectedNext = (prevIndex + 1) % total
      const expectedPrev = (prevIndex - 1 + total) % total
      if (currentIndex === expectedPrev && currentIndex !== expectedNext) dir = -1
    }
    const prv = prevRef.current
    const cur = currentRef.current
    const nxt = nextRef.current
    const setStart = (el: HTMLDivElement | null, y: number) => {
      if (!el) return
      el.style.transition = 'none'
      el.style.transform = `translate3d(0, ${y}px, 0)`
    }
    if (dir === 1) {
      setStart(prv, 0)
      setStart(cur, h)
      setStart(nxt, 2 * h)
    } else {
      setStart(nxt, 0)
      setStart(cur, -h)
      setStart(prv, -2 * h)
    }
    void rootRef.current?.offsetHeight
    const trans = 'transform 0.36s cubic-bezier(0.22, 1, 0.36, 1)'
    if (prv) prv.style.transition = trans
    if (cur) cur.style.transition = trans
    if (nxt) nxt.style.transition = trans
    setPagePos(prv, -h)
    setPagePos(cur, 0)
    setPagePos(nxt, h)
    if (animTimerRef.current) window.clearTimeout(animTimerRef.current)
    animTimerRef.current = window.setTimeout(() => {
      resetPages(false)
    }, 390)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentIndex, track?.source, track?.id, queue.length])

  // Vertical swipe, horizontal tab swipe, progress drag
  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    let start: { x: number; y: number; t: number; locked: 'v' | 'h' | null; mode: 'page' | 'seek' } | null = null
    let dragY = 0
    let dragX = 0
    let raf = 0
    let pendingSeek: number | null = null

    const clearTransitions = () => {
      ;[prevRef.current, currentRef.current, nextRef.current].forEach((node) => {
        if (node) node.style.transition = 'none'
      })
    }

    const schedule = (fn: () => void) => {
      if (raf) return
      raf = window.requestAnimationFrame(() => {
        raf = 0
        fn()
      })
    }

    const applyVertical = (y: number) => {
      const h = pageHeight()
      setPagePos(currentRef.current, y)
      setPagePos(nextRef.current, h + y)
      setPagePos(prevRef.current, -h + y)
    }

    const applyHorizontal = (x: number) => {
      const pager = pagerRef.current
      if (!pager) return
      pager.style.transform = `translate3d(${x}px, 0, 0)`
      pager.style.opacity = String(1 - Math.min(0.2, (Math.abs(x) / Math.max(1, el.clientWidth || 400)) * 0.2))
    }

    const snapPages = () => {
      const h = pageHeight()
      const els = [prevRef.current, currentRef.current, nextRef.current]
      const targets = [-h, 0, h]
      els.forEach((node, i) => {
        if (!node) return
        node.style.transition = 'transform 0.34s cubic-bezier(0.22, 1, 0.36, 1)'
        node.style.transform = `translate3d(0, ${targets[i]}px, 0)`
      })
      if (animTimerRef.current) window.clearTimeout(animTimerRef.current)
      animTimerRef.current = window.setTimeout(() => {
        els.forEach((node) => {
          if (node) node.style.transition = ''
        })
      }, 340)
    }

    const snapPager = () => {
      const pager = pagerRef.current
      if (!pager) return
      pager.style.transition = 'transform 0.26s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.2s ease'
      pager.style.transform = 'translate3d(0, 0, 0)'
      pager.style.opacity = '1'
      window.setTimeout(() => {
        if (pager) pager.style.transition = ''
      }, 280)
    }

    const seekFromClientX = (clientX: number) => {
      const bar = progressRef.current
      if (!bar) return
      const rect = bar.getBoundingClientRect()
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)))
      pendingSeek = ratio
      seekPreviewRef.current = ratio
      // 直接更新进度条 DOM（rAF 合并），拖动期间不触发整页 React 重渲染
      if (!raf) {
        raf = window.requestAnimationFrame(() => {
          raf = 0
          updateProgressDom()
          pendingSeek = null
        })
      }
    }

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return
      const t = e.touches[0]
      const target = e.target as HTMLElement | null
      // 进度条拖动永远优先响应，不被翻页动画状态阻塞（命中区域由 CSS ::before 扩大，视觉仍是细条）
      if (target && target.closest('.shuage-progress')) {
        start = { x: t.clientX, y: t.clientY, t: Date.now(), locked: null, mode: 'seek' }
        seekFromClientX(t.clientX)
        return
      }
      if (target && target.closest('.shuage-tabs, .shuage-nav')) return
      start = { x: t.clientX, y: t.clientY, t: Date.now(), locked: null, mode: 'page' }
      dragY = 0
      dragX = 0
    }

    const onMove = (e: TouchEvent) => {
      if (!start) return
      const t = e.touches[0]
      if (!t) return
      if (start.mode === 'seek') {
        if (e.cancelable) e.preventDefault()
        seekFromClientX(t.clientX)
        return
      }
      const dx = t.clientX - start.x
      const dy = t.clientY - start.y
      if (!start.locked) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
        start.locked = Math.abs(dy) >= Math.abs(dx) * 1.12 ? 'v' : 'h'
        if (start.locked === 'h' && liveRef.current.embedded) {
          // 嵌入首页分页器时，横向切页交给外层分页器处理，刷歌只负责纵向翻页
          start = null
          return
        }
        clearTransitions()
        if (start.locked === 'v') {
          // 若上一次吸附动画尚未结束，先归位到基准位置，保证本次拖动 1:1 跟手
          const h = pageHeight()
          setPagePos(prevRef.current, -h)
          setPagePos(currentRef.current, 0)
          setPagePos(nextRef.current, h)
        } else {
          const pager = pagerRef.current
          if (pager) {
            pager.style.transition = 'none'
            pager.style.willChange = 'transform, opacity'
          }
        }
      }
      if (start.locked === 'v') {
        if (e.cancelable) e.preventDefault()
        const h = pageHeight()
        const onePage = liveRef.current.queueLen > 1
        let next = dy
        if (!onePage) next *= 0.15
        dragY = Math.max(-h * 0.85, Math.min(h * 0.85, next))
        schedule(() => applyVertical(dragY))
        return
      }
      if (start.locked === 'h') {
        const { canSwipeNextTab: nextOk, canSwipePrevTab: prevOk } = liveRef.current
        const blocked = (dx > 0 && !nextOk) || (dx < 0 && !prevOk)
        dragX = dx * (blocked ? 0.18 : 0.4)
        schedule(() => applyHorizontal(dragX))
      }
    }

    const finish = (commit: boolean, endEvent?: TouchEvent) => {
      if (!start) return
      const st = start
      start = null
      if (raf) {
        window.cancelAnimationFrame(raf)
        raf = 0
      }
      if (st.mode === 'seek') {
        const ratio = seekPreviewRef.current
        pendingSeek = null
        if (commit && ratio != null) {
          const dur = usePlayerStore.getState().duration || usePlayerStore.getState().currentTrack?.duration || 0
          if (dur > 0) {
            seek((ratio * dur) / 1000)
          }
        }
        seekPreviewRef.current = null
        updateProgressDom()
        return
      }
      // 兜底：部分 WebView / 输入注入的滑动只有 touchstart + touchend（无 touchmove），用起止坐标判断上下翻页
      if (!st.locked && commit && endEvent?.changedTouches?.[0]) {
        const ct = endEvent.changedTouches[0]
        const h = pageHeight()
        const dy0 = ct.clientY - st.y
        const dx0 = ct.clientX - st.x
        const dt0 = Math.max(1, Date.now() - st.t)
        const onePage = liveRef.current.queueLen > 1
        if (onePage && dt0 < 1500 && Math.abs(dy0) >= Math.max(48, h * 0.12) && Math.abs(dy0) > Math.abs(dx0) * 1.2) {
          st.locked = 'v'
          dragY = dy0
        }
      }
      if (st.locked === 'v') {
        const h = pageHeight()
        const dy = dragY
        dragY = 0
        const dt = Date.now() - st.t
        const threshold = Math.max(64, h * 0.08)
        const fast = Math.abs(dy) / Math.max(1, dt) > 0.5 && Math.abs(dy) > 28
        const dir: 1 | -1 = dy < 0 ? 1 : -1
        const { queueLen, hasNext, hasPrev, onSwipe } = liveRef.current
        const allowed = queueLen > 1 && (dir === 1 ? hasNext : hasPrev)
        if (commit && allowed && (Math.abs(dy) > threshold || fast)) {
          const cur = currentRef.current
          const nxt = nextRef.current
          const prv = prevRef.current
          const trans = 'transform 0.24s cubic-bezier(0.22, 1, 0.36, 1)'
          ;[prv, cur, nxt].forEach((node) => {
            if (node) node.style.transition = trans
          })
          if (dir === 1) {
            setPagePos(cur, -h)
            setPagePos(nxt, 0)
            setPagePos(prv, -2 * h)
          } else {
            setPagePos(cur, h)
            setPagePos(prv, 0)
            setPagePos(nxt, 2 * h)
          }
          manualSwipeRef.current = true
          const beforeTrack = usePlayerStore.getState().currentTrack
          const beforeId = beforeTrack ? `${beforeTrack.source}:${beforeTrack.id}` : ''
          if (animTimerRef.current) window.clearTimeout(animTimerRef.current)
          animTimerRef.current = window.setTimeout(() => {
            animTimerRef.current = null
            // 只等翻页滑出动画结束（约 240ms），不等下一首加载完成：这样连续上下滑、拖进度条随时都能立即响应
            Promise.resolve()
              .then(() => onSwipe(dir))
              .then(() => {
                window.setTimeout(() => {
                  if (!manualSwipeRef.current) return
                  const nowTrack = usePlayerStore.getState().currentTrack
                  const nowId = nowTrack ? `${nowTrack.source}:${nowTrack.id}` : ''
                  if (nowId === beforeId) {
                    manualSwipeRef.current = false
                    resetPages(true)
                  }
                }, 700)
              })
              .catch(() => {
                manualSwipeRef.current = false
                resetPages(true)
              })
          }, 220)
        } else {
          snapPages()
        }
        return
      }
      if (st.locked === 'h') {
        const dx = dragX
        dragX = 0
        const dt = Date.now() - st.t
        const dir: 1 | -1 = dx > 0 ? 1 : -1
        const { canSwipeNextTab: nextOk, canSwipePrevTab: prevOk, onSwipeTab } = liveRef.current
        const allowed = dir > 0 ? nextOk : prevOk
        const width = el.clientWidth || window.innerWidth || 400
        const threshold = Math.max(64, width * 0.16)
        const fast = Math.abs(dx) / Math.max(1, dt) > 0.45 && Math.abs(dx) > 30
        if (commit && allowed && (Math.abs(dx) > threshold || fast) && onSwipeTab) {
          const pager = pagerRef.current
          if (pager) {
            pager.style.transition = 'transform 0.2s cubic-bezier(0.4, 0, 1, 1), opacity 0.18s ease'
            pager.style.transform = `translate3d(${dir > 0 ? width * 0.5 : -width * 0.5}px, 0, 0)`
            pager.style.opacity = '0.2'
          }
          window.setTimeout(() => {
            onSwipeTab(dir)
            const p = pagerRef.current
            if (p) {
              p.style.transition = 'none'
              p.style.transform = 'translate3d(0, 0, 0)'
              p.style.opacity = '1'
              window.setTimeout(() => {
                if (p) {
                  p.style.transition = ''
                  p.style.willChange = ''
                }
              }, 40)
            }
          }, 160)
        } else {
          snapPager()
          const pager = pagerRef.current
          if (pager) {
            window.setTimeout(() => {
              pager.style.willChange = ''
            }, 280)
          }
        }
      }
    }

    const onEnd = (e: TouchEvent) => finish(true, e)
    const onCancel = () => finish(false)

    el.addEventListener('touchstart', onStart, { passive: true })
    el.addEventListener('touchmove', onMove, { passive: false })
    el.addEventListener('touchend', onEnd, { passive: true })
    el.addEventListener('touchcancel', onCancel, { passive: true })
    return () => {
      if (raf) window.cancelAnimationFrame(raf)
      if (animTimerRef.current) window.clearTimeout(animTimerRef.current)
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', onMove)
      el.removeEventListener('touchend', onEnd)
      el.removeEventListener('touchcancel', onCancel)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const openMore = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (!track) return
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    openContextMenu({
      x: Math.max(12, rect.right - 220),
      y: Math.max(80, rect.top - 10),
      header: { title: track.name, subtitle: (track.artist || []).join(' / ') || '未知歌手', cover: track.pic },
      items: [
        {
          id: 'next',
          label: '下一首',
          icon: <SkipForward size={16} />,
          onClick: () => onSwipe(1).catch(() => undefined)
        },
        {
          id: 'playlist',
          label: '添加到歌单',
          icon: <ListPlus size={16} />,
          onClick: () => openAddToPlaylist([track])
        },
        {
          id: 'lyric',
          label: '换歌词 / 匹配歌词',
          icon: <MicVocal size={16} />,
          onClick: () => openLyricMatch(track)
        },
        {
          id: 'player',
          label: '打开播放页',
          icon: <Play size={16} />,
          onClick: () => setFullPlayerOpen(true)
        },
        {
          id: 'share',
          label: '分享歌曲',
          icon: <Share2 size={16} />,
          onClick: () => {
            const text = `${track.name} - ${(track.artist || []).join(' / ') || '未知歌手'}`
            shareText(track.name, text)
              .then((res) => {
                if (res === 'shared') toast.success('已分享', text)
                else if (res === 'copied') toast.success('已复制歌曲信息', text)
              })
              .catch(() => undefined)
          }
        },
        {
          id: 'refresh',
          label: '换一批',
          icon: <Sparkles size={16} />,
          onClick: () => onRefresh()
        }
      ]
    })
  }

  const handleTabClick = (tab: string) => {
    if (tab === activeTab) return
    onTab?.(tab)
  }

  const toggleHeart = (t: Track) => {
    const added = toggleFavorite(t)
    toast.success(added ? '已添加到我喜欢' : '已取消喜欢', t.name)
  }

  const renderPage = (t: Track | null, role: 'prev' | 'current' | 'next') => {
    if (!t) return null
    const active = role === 'current'
    const pageRef = (el: HTMLDivElement | null) => {
      if (role === 'current') currentRef.current = el
      else if (role === 'next') nextRef.current = el
      else prevRef.current = el
    }
    const tDuration = active ? trackDuration : t.duration || 0
    const tProgress = active ? progress : 0
    const fav = isFavoriteTrack(favorites, t)
    const downloadedInfo = getDownloadedTrackInfo(t, tasks, localTracks)
    const lKey = lyricKey(t)
    const lParsed = lyricCache[lKey] || null
    return (
      <FeedPage
        key={role}
        track={t}
        role={role}
        pageRef={pageRef}
        lyricView={getLyricView(t, active, lParsed)}
        lyricParsed={lParsed}
        fav={fav}
        downloaded={Boolean(downloadedInfo)}
        commentCount={active ? commentCount : null}
        progress={tProgress}
        timeLabel={active ? feedTime(seekPreview != null ? (seekPreview * trackDuration) / 1000 : renderNow / 1000) : '00:00'}
        durationLabel={feedTime(tDuration / 1000)}
        interactive={active}
        onArtClick={active ? () => togglePlay().catch(() => undefined) : undefined}
        onRetryLyric={active ? () => useLyricsStore.getState().reload(t).catch(() => undefined) : undefined}
        onHeart={active ? () => toggleHeart(t) : undefined}
        onSearch={active ? () => navigate({ name: 'search', query: t.name }) : undefined}
        onLyricMatch={active ? () => openLyricMatch(t) : undefined}
        onDownload={
          active
            ? () => {
                if (downloadedInfo) toast.info('已下载到本地', downloadedInfo.fileName)
                else openDownloadDialog([t], t.name)
              }
            : undefined
        }
        onComments={active ? () => openComments(t) : undefined}
        onMore={active ? openMore : undefined}
        progressRef={active ? progressRef : undefined}
        fillRef={active ? fillRef : undefined}
        thumbRef={active ? thumbRef : undefined}
        timeCurRef={active ? timeCurRef : undefined}
      />
    )
  }

  return (
    <div className={`shuage-feed${embedded ? ' embedded' : ''}`} ref={rootRef}>
      {!embedded && (
        <div className="shuage-tabs">
          {(tabs || []).map((tab) => (
            <button
              key={tab}
              type="button"
              className={`shuage-tab${tab === activeTab ? ' active' : ''}`}
              onClick={() => handleTabClick(tab)}
            >
              {tab}
              {tab === activeTab && <i className="shuage-tab-caret" />}
            </button>
          ))}
        </div>
      )}

      {loading && !track ? (
        <>
          <div className="shuage-bg shuage-bg-fallback" />
          <div className="shuage-state">
            <QqLoading compact label="正在准备刷歌队列…" />
          </div>
        </>
      ) : !track ? (
        <>
          <div className="shuage-bg shuage-bg-fallback" />
          <div className="shuage-state">
            <UserRound size={34} />
            <p>还没有可刷的歌曲</p>
            <button type="button" className="shuage-state-btn" onClick={onRefresh}>
              重新加载
            </button>
          </div>
        </>
      ) : (
        <div className="shuage-pager" ref={pagerRef}>
          {renderPage(prevTrack, 'prev')}
          {renderPage(track, 'current')}
          {renderPage(nextTrack, 'next')}
        </div>
      )}

      {!embedded && (
        <div className="shuage-nav">
          <button type="button" className="shuage-nav-item active" onClick={onExit}>
            <span className="shuage-nav-icon"><HomeGlyph /></span>
            <span>首页</span>
          </button>
          <button type="button" className="shuage-nav-item" onClick={() => navigate({ name: 'library' })}>
            <span className="shuage-nav-icon"><UserGlyph /></span>
            <span>我的</span>
          </button>
        </div>
      )}
    </div>
  )
}
