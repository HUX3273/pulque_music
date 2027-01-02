import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import {
  ChevronDown,
  Download,
  Heart,
  ListMusic,
  ListOrdered,
  Loader2,
  MessageCircle,
  MonitorPlay,
  MoreVertical,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume1,
  Volume2,
  VolumeX
} from 'lucide-react'
import { usePlayerStore, MODE_LABELS } from '@/store/player'
import { useLibraryStore } from '@/store/library'
import { useSettingsStore } from '@/store/settings'
import { useAppStore } from '@/store/app'
import { isLyricLoadingState, lyricKey, useLyricsStore } from '@/store/lyrics'
import { toast } from '@/store/toast'
import { extractPalette, fallbackPalette, type Palette } from '@/lib/color'
import { openTrackMenu } from '@/lib/menus'
import { cn, formatTime, sourceLabel } from '@/lib/utils'
import { Cover } from './Cover'
import { LyricsView } from './LyricsView'
import { Visualizer } from './Visualizer'
import { isFavoriteTrack } from '@/lib/localSync'
import { effectiveCoverOverrideForTrack } from '@shared/songOverrides'
import { useResolvedCoverUrl } from '@/lib/useCoverPlan'

const RATES = [0.75, 1, 1.25, 1.5]

export function FullPlayer() {
  const open = usePlayerStore((s) => s.fullPlayerOpen)
  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const queue = usePlayerStore((s) => s.queue)
  const isPlaying = usePlayerStore((s) => s.isPlaying)
  const isLoading = usePlayerStore((s) => s.isLoading)
  const isBuffering = usePlayerStore((s) => s.isBuffering)
  const currentTime = usePlayerStore((s) => s.currentTime)
  const duration = usePlayerStore((s) => s.duration)
  const buffered = usePlayerStore((s) => s.buffered)
  const volume = usePlayerStore((s) => s.volume)
  const muted = usePlayerStore((s) => s.muted)
  const rate = usePlayerStore((s) => s.rate)
  const mode = usePlayerStore((s) => s.mode)
  const playSource = usePlayerStore((s) => s.playSource)
  const desktopLyricVisible = usePlayerStore((s) => s.desktopLyricVisible)
  const setFullPlayerOpen = usePlayerStore((s) => s.setFullPlayerOpen)
  const togglePlay = usePlayerStore((s) => s.togglePlay)
  const next = usePlayerStore((s) => s.next)
  const prev = usePlayerStore((s) => s.prev)
  const seek = usePlayerStore((s) => s.seek)
  const setVolume = usePlayerStore((s) => s.setVolume)
  const toggleMute = usePlayerStore((s) => s.toggleMute)
  const setRate = usePlayerStore((s) => s.setRate)
  const cycleMode = usePlayerStore((s) => s.cycleMode)
  const setDesktopLyricVisible = usePlayerStore((s) => s.setDesktopLyricVisible)
  const setRightPanel = usePlayerStore((s) => s.setRightPanel)
  const setRightTab = usePlayerStore((s) => s.setRightTab)

  const favorites = useLibraryStore((s) => s.favorites)
  const coverOverrides = useLibraryStore((s) => s.coverOverrides)
  const sourceOverrides = useLibraryStore((s) => s.sourceOverrides)
  const manualCover = currentTrack ? effectiveCoverOverrideForTrack(currentTrack, coverOverrides, sourceOverrides)?.url || '' : ''
  const resolvedCover = useResolvedCoverUrl(currentTrack, currentTrack?.pic || '')
  const effectiveCover = resolvedCover || manualCover || currentTrack?.pic || ''
  const showLyricTranslation = useSettingsStore((s) => s.settings.desktopLyricShowTranslation !== false)
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite)
  const openDownloadDialog = useAppStore((s) => s.openDownloadDialog)
  const openAddToPlaylist = useAppStore((s) => s.openAddToPlaylist)
  const openComments = useAppStore((s) => s.openComments)
  const openLyricMatch = useAppStore((s) => s.openLyricMatch)

  const [palette, setPalette] = useState<Palette>(() => fallbackPalette(currentTrack?.name || 'pulque'))

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFullPlayerOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, setFullPlayerOpen])

  useEffect(() => {
    if (!open) return
    let alive = true
    extractPalette(effectiveCover, currentTrack?.name || 'pulque').then((p) => {
      if (alive) setPalette(p)
    })
    return () => {
      alive = false
    }
  }, [open, effectiveCover, currentTrack?.name])

  useEffect(() => {
    if (open && currentTrack) useLyricsStore.getState().fetch(currentTrack).catch(() => undefined)
  }, [open, currentTrack?.id, currentTrack?.source])

  const parsed = useLyricsStore((s) => (currentTrack ? s.cache[lyricKey(currentTrack)] || null : null))
  const lyricLoading = useLyricsStore((s) => isLyricLoadingState(s, currentTrack))
  const lyricError = useLyricsStore((s) => (currentTrack ? s.errors[lyricKey(currentTrack)] || '' : ''))

  const style = useMemo(
    () =>
      ({
        '--np-primary': palette.primary,
        '--np-secondary': palette.secondary,
        '--np-accent': palette.accent
      }) as CSSProperties,
    [palette]
  )

  if (!open) return null

  const isFav = currentTrack
    ? isFavoriteTrack(favorites, currentTrack)
    : false
  const ModeIcon = mode === 'shuffle' ? Shuffle : mode === 'repeat-one' ? Repeat1 : mode === 'repeat-all' ? Repeat : ListOrdered
  const VolumeIcon = muted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2
  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0
  const bufferedPct = Math.min(100, buffered * 100)
  const volPct = muted ? 0 : Math.round(volume * 100)
  const busy = isLoading || isBuffering

  const onMore = (e: React.MouseEvent) => {
    if (!currentTrack) return
    e.preventDefault()
    openTrackMenu(currentTrack, { x: e.clientX, y: e.clientY, list: queue })
  }

  const cycleRate = () => {
    const idx = RATES.indexOf(rate)
    const nextRate = RATES[(idx + 1) % RATES.length]
    setRate(nextRate)
    toast.info(`播放速度 ${nextRate}x`, undefined, 1400)
  }

  const openQueue = () => {
    setFullPlayerOpen(false)
    setRightTab('queue')
    setRightPanel(true)
  }

  return createPortal(
    <div className="full-player" style={style}>
      <div className="full-bg">
        {effectiveCover && <img src={effectiveCover} alt="" draggable={false} />}
      </div>
      <div className="full-overlay" />
      <div className="full-top">
        <button type="button" className="full-close" onClick={() => setFullPlayerOpen(false)}>
          <ChevronDown size={20} />
          收起
        </button>
        <div className="full-top-title">
          正在播放
          {currentTrack && <span> · {currentTrack.cloudSource ? '云端' : sourceLabel(currentTrack.source)}</span>}
        </div>
        <div className="full-top-actions">
          <button
            type="button"
            className={cn('full-top-btn', desktopLyricVisible && 'active')}
            onClick={() => setDesktopLyricVisible(!desktopLyricVisible)}
            title="桌面歌词"
          >
            <MonitorPlay size={18} />
          </button>
          <button type="button" className="full-top-btn" onClick={onMore} title="更多操作" disabled={!currentTrack}>
            <MoreVertical size={18} />
          </button>
        </div>
      </div>

      {!currentTrack ? (
        <div className="full-empty">
          <h2>还没有正在播放的歌曲</h2>
          <p>收起沉浸播放，去发现一首好歌吧。</p>
          <button type="button" className="btn btn-primary" onClick={() => setFullPlayerOpen(false)}>
            返回音乐库
          </button>
        </div>
      ) : (
        <>
          <div className="full-body">
            <div className="full-left">
              <div className="full-cover-wrap">
                <div className="full-cover-glow" />
                <Cover
                  src={currentTrack.pic}
                  track={currentTrack}
                  seed={currentTrack.name}
                  size={380}
                  radius={28}
                  className="full-cover"
                />
              </div>
              <Visualizer playing={isPlaying} height={56} className="full-viz" />
              <div className="full-meta">
                <h1 title={currentTrack.name}>{currentTrack.name}</h1>
                <p>{currentTrack.artist.join(' / ') || '未知歌手'}</p>
                <span>
                  {currentTrack.album || '未知专辑'}
                  {playSource ? ` · ${currentTrack?.cloudSource && playSource.quality === '本地' ? '云端' : playSource.quality}` : ''}
                </span>
              </div>
              <div className="full-actions">
                <button
                  type="button"
                  className={cn('full-action-btn', isFav && 'active')}
                  onClick={() => {
                    const added = toggleFavorite(currentTrack)
                    toast.success(added ? '已添加到我喜欢' : '已取消喜欢', currentTrack.name)
                  }}
                  title={isFav ? '取消喜欢' : '喜欢'}
                >
                  <Heart size={19} fill={isFav ? 'currentColor' : 'none'} />
                </button>
                <button
                  type="button"
                  className="full-action-btn"
                  onClick={() => openAddToPlaylist([currentTrack])}
                  title="添加到歌单"
                >
                  <ListMusic size={19} />
                </button>
                {currentTrack.source !== 'local' && (
                  <button
                    type="button"
                    className="full-action-btn"
                    onClick={() => openDownloadDialog([currentTrack])}
                    title="下载"
                  >
                    <Download size={19} />
                  </button>
                )}
                {currentTrack.source === 'netease' && (
                  <button
                    type="button"
                    className="full-action-btn"
                    onClick={() => openComments(currentTrack)}
                    title="查看评论"
                  >
                    <MessageCircle size={19} />
                  </button>
                )}
                <button type="button" className="full-action-btn" onClick={onMore} title="更多操作">
                  <MoreVertical size={19} />
                </button>
              </div>
            </div>

            <div className="full-right">
              <div className="full-lyrics-head">
                <span>歌词</span>
                {parsed?.hasTranslation && <em>双语翻译</em>}
                {currentTrack && (
                  <button type="button" className="text-btn" onClick={() => openLyricMatch(currentTrack)}>
                    匹配歌词
                  </button>
                )}
              </div>
              <LyricsView
                parsed={parsed}
                currentTime={currentTime}
                onSeek={seek}
                variant="full"
                loading={lyricLoading}
                emptyText={lyricError ? '歌词加载失败' : '暂无歌词'}
                errorDetail={lyricError || undefined}
                emptyAction={
                  lyricError && currentTrack ? (
                    <button type="button" className="text-btn" onClick={() => useLyricsStore.getState().reload(currentTrack).catch(() => undefined)}>
                      重试加载
                    </button>
                  ) : undefined
                }
                showTranslation={showLyricTranslation}
              />
            </div>
          </div>

          <div className="full-bottom">
            <div className="full-progress">
              <span>{formatTime(currentTime / 1000)}</span>
              <input
                type="range"
                className="range-slider progress-slider"
                min={0}
                max={Math.max(1, duration / 1000)}
                step={0.1}
                value={Math.min(duration / 1000 || 0, currentTime / 1000)}
                disabled={duration <= 0}
                onChange={(e) => seek(Number(e.target.value))}
                style={{ '--progress': `${progressPct}%`, '--buffered': `${bufferedPct}%` } as CSSProperties}
                aria-label="播放进度"
              />
              <span>{formatTime(duration / 1000)}</span>
            </div>
            <div className="full-controls-row">
              <div className="full-controls-side">
                <button type="button" className="full-ctrl-btn" onClick={cycleMode} title={`播放模式：${MODE_LABELS[mode]}`}>
                  <ModeIcon size={20} />
                  <span>{MODE_LABELS[mode]}</span>
                </button>
                <button type="button" className="full-ctrl-btn" onClick={cycleRate} title="切换播放速度">
                  <span className="rate-text">{rate}x</span>
                  <span>倍速</span>
                </button>
              </div>
              <div className="full-controls-main">
                <button
                  type="button"
                  className="full-skip-btn"
                  onClick={() => prev().catch(() => undefined)}
                  title="上一首"
                >
                  <SkipBack size={28} fill="currentColor" />
                </button>
                <button
                  type="button"
                  className="full-play-btn"
                  onClick={() => togglePlay().catch(() => undefined)}
                  title={isPlaying ? '暂停' : '播放'}
                >
                  {busy ? (
                    <Loader2 size={30} className="spin" />
                  ) : isPlaying ? (
                    <Pause size={30} fill="currentColor" />
                  ) : (
                    <Play size={30} fill="currentColor" style={{ marginLeft: 3 }} />
                  )}
                </button>
                <button
                  type="button"
                  className="full-skip-btn"
                  onClick={() => next().catch(() => undefined)}
                  title="下一首"
                >
                  <SkipForward size={28} fill="currentColor" />
                </button>
              </div>
              <div className="full-controls-side right">
                <button
                  type="button"
                  className={cn('full-ctrl-btn', desktopLyricVisible && 'active')}
                  onClick={() => setDesktopLyricVisible(!desktopLyricVisible)}
                  title="桌面歌词"
                >
                  <MonitorPlay size={20} />
                  <span>桌面歌词</span>
                </button>
                <div className="full-volume">
                  <button type="button" className="full-ctrl-icon" onClick={toggleMute} title={muted ? '取消静音' : '静音'}>
                    <VolumeIcon size={20} />
                  </button>
                  <input
                    type="range"
                    className="range-slider volume-slider"
                    min={0}
                    max={1}
                    step={0.01}
                    value={muted ? 0 : volume}
                    onChange={(e) => setVolume(Number(e.target.value))}
                    style={{ '--progress': `${volPct}%` } as CSSProperties}
                    aria-label="音量"
                  />
                </div>
                <button type="button" className="full-ctrl-icon" onClick={openQueue} title="播放队列">
                  <ListMusic size={20} />
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>,
    document.body
  )
}
