import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { CheckCircle2, Image as ImageIcon, Loader2, Sparkles, Trash2 } from 'lucide-react'
import { MODE_LABELS, usePlayerStore } from '@/store/player'
import { useLibraryStore } from '@/store/library'
import { useSettingsStore } from '@/store/settings'
import { useAppStore } from '@/store/app'
import { lyricKey, useLyricsStore } from '@/store/lyrics'
import { toast } from '@/store/toast'
import { getLyricWindow } from '@/lib/lrc'
import { findLocalTrackForOnline } from '@/lib/localSync'
import { takeCoverTransitionFrom } from '@/lib/coverTransition'
import { openTrackMenu } from '@/lib/menus'
import { cn, formatTime, sourceLabel } from '@/lib/utils'
import { Cover } from './Cover'
import { LyricsView } from './LyricsView'
import { MarqueeText } from './MarqueeText'
import { shareText } from '@/lib/share'
import {
  QqChevronDown,
  QqClose,
  QqComment,
  QqDownload,
  QqGauge,
  QqHeart,
  QqLyrics,
  QqMoon,
  QqMore,
  QqNext,
  QqPause,
  QqPlay,
  QqPrev,
  QqQueue,
  QqRepeat,
  QqShare,
  QqShuffle
} from './QqIcons'

const RATES = [0.75, 1, 1.25, 1.5]
const SLEEP_OPTIONS = [
  { minutes: 15, label: '15 分钟' },
  { minutes: 30, label: '30 分钟' },
  { minutes: 60, label: '60 分钟' },
  { minutes: 120, label: '120 分钟' }
]

export function MobileFullPlayer() {
  const open = usePlayerStore((s) => s.fullPlayerOpen)
  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const queue = usePlayerStore((s) => s.queue)
  const currentIndex = usePlayerStore((s) => s.currentIndex)
  const isPlaying = usePlayerStore((s) => s.isPlaying)
  const isLoading = usePlayerStore((s) => s.isLoading)
  const isBuffering = usePlayerStore((s) => s.isBuffering)
  const currentTime = usePlayerStore((s) => s.currentTime)
  const duration = usePlayerStore((s) => s.duration)
  const buffered = usePlayerStore((s) => s.buffered)
  const rate = usePlayerStore((s) => s.rate)
  const mode = usePlayerStore((s) => s.mode)
  const playSource = usePlayerStore((s) => s.playSource)
  const sleepTimerEndAt = usePlayerStore((s) => s.sleepTimerEndAt)
  const sleepTimerAfterTrack = usePlayerStore((s) => s.sleepTimerAfterTrack)
  const closeFullPlayer = usePlayerStore((s) => s.closeFullPlayer)
  const fullPlayerClosing = usePlayerStore((s) => s.fullPlayerClosing)
  const sheet = usePlayerStore((s) => s.fullPlayerSheet)
  const setSheet = usePlayerStore((s) => s.setFullPlayerSheet)
  const togglePlay = usePlayerStore((s) => s.togglePlay)
  const next = usePlayerStore((s) => s.next)
  const prev = usePlayerStore((s) => s.prev)
  const seek = usePlayerStore((s) => s.seek)
  const setRate = usePlayerStore((s) => s.setRate)
  const cycleMode = usePlayerStore((s) => s.cycleMode)
  const jumpTo = usePlayerStore((s) => s.jumpTo)
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue)
  const clearQueue = usePlayerStore((s) => s.clearQueue)
  const setSleepTimer = usePlayerStore((s) => s.setSleepTimer)

  const favorites = useLibraryStore((s) => s.favorites)
  const showLyricTranslation = useSettingsStore((s) => s.settings.desktopLyricShowTranslation !== false)
  const lyricsFontSize = useSettingsStore((s) => s.settings.lyricsFontSize || 21)
  const lyricsAutoScroll = useSettingsStore((s) => s.settings.lyricsAutoScroll !== false)
  const localTracks = useLibraryStore((s) => s.localTracks)
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite)
  const openDownloadDialog = useAppStore((s) => s.openDownloadDialog)
  const openComments = useAppStore((s) => s.openComments)

  const [view, setView] = useState<'cover' | 'lyrics'>('cover')
  const [now, setNow] = useState(Date.now())
  const touchStart = useRef<{ x: number; y: number } | null>(null)
  const backdropTouch = useRef<{ x: number; y: number } | null>(null)
  const coverWrapRef = useRef<HTMLDivElement | null>(null)
  const sheetRef = useRef<HTMLDivElement | null>(null)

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
    let raf = 0
    const scrollToActive = () => {
      const container = sheetRef.current
      if (!container) return
      const active = container.querySelector('.mobile-queue-item.active') as HTMLElement | null
      if (!active) return
      const cRect = container.getBoundingClientRect()
      const aRect = active.getBoundingClientRect()
      const maxTop = Math.max(0, container.scrollHeight - container.clientHeight)
      const target = Math.min(
        maxTop,
        Math.max(0, container.scrollTop + (aRect.top - cRect.top) - container.clientHeight / 2 + active.clientHeight / 2)
      )
      if (Math.abs(container.scrollTop - target) > 1) container.scrollTop = target
    }
    scrollToActive()
    raf = window.requestAnimationFrame(scrollToActive)
    return () => {
      if (raf) window.cancelAnimationFrame(raf)
    }
  }, [sheet, currentIndex, currentTrack?.id, queue.length])

  useEffect(() => {
    if (!sleepTimerEndAt) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [sleepTimerEndAt])

  const parsed = useLyricsStore((s) => (currentTrack ? s.cache[lyricKey(currentTrack)] || null : null))
  const lyricLoading = useLyricsStore((s) => (currentTrack ? Boolean(s.loading[lyricKey(currentTrack)]) : false))
  const lyricError = useLyricsStore((s) => (currentTrack ? s.errors[lyricKey(currentTrack)] || '' : ''))
  const reloadLyrics = useLyricsStore((s) => s.reload)
  const lyricWindow = useMemo(() => getLyricWindow(parsed, currentTime), [parsed, currentTime])

  const isFav = currentTrack ? favorites.some((t) => t.id === currentTrack.id && t.source === currentTrack.source) : false
  const localMatch = currentTrack && currentTrack.source !== 'local' ? findLocalTrackForOnline(currentTrack, localTracks) : null
  const ModeIcon = mode === 'shuffle' ? QqShuffle : mode === 'repeat-one' ? (props: any) => <QqRepeat {...props} one /> : mode === 'repeat-all' ? QqRepeat : QqQueue
  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0
  const bufferedPct = Math.min(100, buffered * 100)
  const busy = isLoading || isBuffering
  const sleepRemaining = sleepTimerEndAt ? Math.max(0, sleepTimerEndAt - now) : 0

  const style = useMemo(
    () =>
      ({
        '--progress': `${progressPct}%`,
        '--buffered': `${bufferedPct}%`
      }) as CSSProperties,
    [progressPct, bufferedPct]
  )

  if (!open) return null

  const cycleRate = () => {
    const idx = RATES.indexOf(rate)
    const nextRate = RATES[(idx + 1) % RATES.length]
    setRate(nextRate)
    toast.info(`播放速度 ${nextRate}x`, undefined, 1400)
  }

  const onMore = (e: React.MouseEvent) => {
    if (!currentTrack) return
    e.preventDefault()
    openTrackMenu(currentTrack, { x: window.innerWidth - 18, y: 72, list: queue })
  }

  const sleepLabel = sleepTimerAfterTrack
    ? '播完暂停'
    : sleepTimerEndAt
      ? `定时 ${formatTime(Math.ceil(sleepRemaining / 1000))}`
      : '定时'

  const toggleFav = () => {
    if (!currentTrack) return
    const added = toggleFavorite(currentTrack)
    toast.success(added ? '已添加到我喜欢' : '已取消喜欢', currentTrack.name)
  }

  const shareTrack = async () => {
    if (!currentTrack) return
    const text = `${currentTrack.name} - ${currentTrack.artist.join(' / ') || '未知歌手'}`
    const result = await shareText(currentTrack.name, text)
    if (result === 'shared') toast.success('已分享', text)
    else if (result === 'copied') toast.success('已复制歌曲信息', text)
    else toast.info('分享歌曲', text)
  }

  const onTouchStart = (e: React.TouchEvent) => {
    const target = e.target as HTMLElement
    if (target.closest('.mobile-sheet, input, .range-slider')) return
    const t = e.touches[0]
    touchStart.current = { x: t.clientX, y: t.clientY }
  }

  const onTouchEnd = (e: React.TouchEvent) => {
    const start = touchStart.current
    touchStart.current = null
    if (!start) return
    const t = e.changedTouches[0]
    const dx = t.clientX - start.x
    const dy = t.clientY - start.y
    if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return
    if (dx < 0) {
      setView('lyrics')
      return
    }
    if (view === 'lyrics') {
      setView('cover')
      return
    }
    if (dx > 80 && start.x <= 48) closeFullPlayer()
  }

  const qualityLabel = playSource?.quality || (currentTrack?.lossless ? '无损' : '')
  const sourceText = currentTrack ? sourceLabel(currentTrack.source) : ''
  const tagList = Array.from(new Set([sourceText, qualityLabel, currentTrack?.lossless ? '无损' : ''].filter(Boolean)))
  const sleepActive = Boolean(sleepTimerEndAt || sleepTimerAfterTrack)

  return createPortal(
    <div
      className={cn('mobile-full-player', fullPlayerClosing && 'closing')}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
      onTouchCancel={() => {
        touchStart.current = null
      }}
    >
      <div className="mobile-full-bg">
        {currentTrack?.pic && <img src={currentTrack.pic} alt="" draggable={false} />}
      </div>
      <div className="mobile-full-shade" />

      <div className="mobile-full-top">
        <button type="button" className="mobile-full-top-btn" onClick={() => closeFullPlayer()} aria-label="收起">
          <QqChevronDown size={28} />
        </button>
        <button type="button" className="mobile-full-dots" onClick={() => setView((v) => (v === 'cover' ? 'lyrics' : 'cover'))} aria-label="切换封面/歌词">
          <span className={cn(view === 'cover' && 'active')} />
          <span className={cn(view === 'lyrics' && 'active')} />
        </button>
        <div className="mobile-full-top-actions">
          <button type="button" className="mobile-full-top-btn" onClick={shareTrack} aria-label="分享" disabled={!currentTrack}>
            <QqShare size={22} />
          </button>
          <button type="button" className="mobile-full-top-btn" onClick={onMore} aria-label="更多操作" disabled={!currentTrack}>
            <QqMore size={24} />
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
        <div key={view} className={cn('mobile-full-view', view === 'cover' ? 'view-cover' : 'view-lyrics')}>
          {view === 'cover' ? (
            <>
              <div className="mobile-full-main mobile-full-cover-mode">
                <div className="mobile-full-cover-wrap" ref={coverWrapRef}>
                  <Cover src={currentTrack.pic} seed={currentTrack.name} className="mobile-full-cover" radius={20} />
                </div>
                <div className="mobile-full-title-row">
                  <div className="mobile-full-title-text">
                    <h1><MarqueeText text={currentTrack.name} /></h1>
                  </div>
                  <button type="button" className={cn('mobile-full-heart', isFav && 'active')} onClick={toggleFav} aria-label={isFav ? '取消喜欢' : '喜欢'}>
                    <QqHeart size={28} filled={isFav} />
                  </button>
                </div>
                <div className="mobile-full-artist-row">
                  <div className="mobile-full-artist-name">
                    <MarqueeText text={currentTrack.artist.join(' / ') || '未知歌手'} speed={26} hold={1600} holdStart={800} />
                  </div>
                  {tagList.map((tag) => (
                    <span key={tag} className="mobile-full-pill">{tag}</span>
                  ))}
                </div>
                <button type="button" className="mobile-full-lyric-preview" onClick={() => setView('lyrics')}>
                  <span>{lyricWindow.current || (lyricLoading ? '歌词加载中…' : '暂无歌词')}</span>
                </button>
              </div>

              <div className="mobile-full-bottom">
                <div className="mobile-full-actions">
                  {localMatch ? (
                    <button
                      type="button"
                      className="mobile-full-action downloaded"
                      onClick={() => toast.info('已下载到本地', localMatch.fileName || localMatch.name)}
                      aria-label="已下载到本地"
                      title="已下载到本地"
                    >
                      <CheckCircle2 size={24} strokeWidth={1.8} />
                    </button>
                  ) : (
                    <button type="button" className="mobile-full-action" onClick={() => openDownloadDialog([currentTrack])} aria-label="下载" title="下载">
                      <QqDownload size={24} />
                    </button>
                  )}
                  <button type="button" className="mobile-full-action" onClick={() => openComments(currentTrack)} aria-label="评论" title="评论">
                    <QqComment size={24} />
                  </button>
                  <button type="button" className={cn('mobile-full-action', sleepActive && 'active')} onClick={() => setSheet('sleep')} aria-label="睡眠定时" title={sleepLabel}>
                    <QqMoon size={24} />
                    {sleepActive && <i className="mobile-full-action-dot" />}
                  </button>
                  <button type="button" className="mobile-full-action" onClick={cycleRate} aria-label="倍速" title={`倍速 ${rate}x`}>
                    <QqGauge size={24} />
                    <span className="mobile-full-action-badge">{rate}x</span>
                  </button>
                  <button type="button" className="mobile-full-action" onClick={() => setView('lyrics')} aria-label="歌词" title="歌词">
                    <QqLyrics size={24} />
                  </button>
                </div>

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
                <div className="mobile-full-footnote">
                  <Sparkles size={13} />
                  <span>{playSource?.source === 'local' ? '本地文件优先播放' : `正在播放 · ${sourceText}${qualityLabel ? ` · ${qualityLabel}` : ''}`}</span>
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="mobile-full-main mobile-full-lyrics-mode">
                <div className="mobile-full-lyrics-head">
                  <div className="mobile-full-title-text">
                    <h1><MarqueeText text={currentTrack.name} /></h1>
                    <div className="mobile-full-lyrics-artist">
                      <MarqueeText text={currentTrack.artist.join(' / ') || '未知歌手'} speed={26} hold={1600} holdStart={800} />
                    </div>
                  </div>
                  <button type="button" className={cn('mobile-full-heart', isFav && 'active')} onClick={toggleFav} aria-label={isFav ? '取消喜欢' : '喜欢'}>
                    <QqHeart size={28} filled={isFav} />
                  </button>
                </div>
                <div className="mobile-full-lyrics-body">
                  <LyricsView
                    parsed={parsed}
                    currentTime={currentTime}
                    onSeek={seek}
                    variant="full"
                    loading={lyricLoading}
                    emptyText={lyricError ? '歌词加载失败' : '暂无歌词'}
                    scrollRatio={0.17}
                    showTranslation={showLyricTranslation}
                    fontSize={lyricsFontSize}
                    autoScroll={lyricsAutoScroll}
                  />
                  {lyricError && (
                    <button type="button" className="mobile-full-lyric-retry" onClick={() => reloadLyrics(currentTrack).catch(() => undefined)}>
                      重新加载歌词
                    </button>
                  )}
                </div>
              </div>

              <div className="mobile-full-bottom mobile-full-bottom-lyrics">
                <div className="mobile-full-lyrics-actions">
                  <button type="button" className={cn('mobile-full-action', sleepActive && 'active')} onClick={() => setSheet('sleep')} aria-label="睡眠定时" title={sleepLabel}>
                    <QqMoon size={24} />
                    {sleepActive && <i className="mobile-full-action-dot" />}
                  </button>
                  <button type="button" className="mobile-full-action" onClick={cycleRate} aria-label="倍速" title={`倍速 ${rate}x`}>
                    <QqGauge size={24} />
                    <span className="mobile-full-action-badge">{rate}x</span>
                  </button>
                  <button type="button" className="mobile-full-action" onClick={() => setSheet('queue')} aria-label="播放队列" title="播放队列">
                    <QqQueue size={24} />
                  </button>
                  <button type="button" className="mobile-full-action" onClick={() => openComments(currentTrack)} aria-label="评论" title="评论">
                    <QqComment size={24} />
                  </button>
                  <button type="button" className="mobile-full-action" onClick={() => setView('cover')} aria-label="封面" title="封面">
                    <ImageIcon size={24} strokeWidth={1.8} />
                  </button>
                  <button type="button" className="mobile-full-play mobile-full-play-lyrics" onClick={() => togglePlay().catch(() => undefined)} aria-label={isPlaying ? '暂停' : '播放'}>
                    {busy ? <Loader2 size={30} className="spin" /> : isPlaying ? <QqPause size={30} /> : <QqPlay size={30} />}
                  </button>
                </div>
              </div>
            </>
          )}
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
          <div className="mobile-sheet" ref={sheetRef} onClick={(e) => e.stopPropagation()}>
            <div className="mobile-sheet-head">
              <strong>{sheet === 'sleep' ? '睡眠定时' : '播放队列'}</strong>
              <button type="button" onClick={() => setSheet(null)} aria-label="关闭"><QqClose size={18} /></button>
            </div>
            {sheet === 'sleep' ? (
              <div className="mobile-sleep-options">
                {(sleepTimerEndAt || sleepTimerAfterTrack) && (
                  <div className="mobile-sleep-current">
                    {sleepTimerAfterTrack ? '播完当前歌曲后暂停' : `剩余 ${formatTime(Math.ceil(sleepRemaining / 1000))}`}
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
            ) : (
              <div className="mobile-queue-list">
                <div className="mobile-queue-head">
                  <span>共 {queue.length} 首</span>
                  {queue.length > 0 && (
                    <button type="button" onClick={() => { clearQueue(); setSheet(null) }}>
                      <Trash2 size={14} />清空
                    </button>
                  )}
                </div>
                {queue.map((t, i) => {
                  const active = i === currentIndex || Boolean(currentTrack && t.id === currentTrack.id && t.source === currentTrack.source)
                  return (
                    <div key={`${t.source}:${t.id}:${i}`} className={cn('mobile-queue-item', active && 'active')} onClick={() => { jumpTo(i).catch(() => undefined); setSheet(null) }}>
                      <Cover src={t.pic} seed={t.name} size={40} radius={10} />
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
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>,
    document.body
  )
}
