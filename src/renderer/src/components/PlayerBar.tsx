import {
  Heart,
  ListMusic,
  ListOrdered,
  Loader2,
  Maximize2,
  MicVocal,
  MonitorPlay,
  Music2,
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
import { toast } from '@/store/toast'
import { openTrackMenu } from '@/lib/menus'
import { cn, formatTime, sourceLabel } from '@/lib/utils'
import { Cover } from './Cover'
import { isFavoriteTrack } from '@/lib/localSync'

export function PlayerBar() {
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
  const mode = usePlayerStore((s) => s.mode)
  const rightPanelOpen = usePlayerStore((s) => s.rightPanelOpen)
  const rightTab = usePlayerStore((s) => s.rightTab)
  const desktopLyricVisible = usePlayerStore((s) => s.desktopLyricVisible)
  const togglePlay = usePlayerStore((s) => s.togglePlay)
  const next = usePlayerStore((s) => s.next)
  const prev = usePlayerStore((s) => s.prev)
  const seek = usePlayerStore((s) => s.seek)
  const setVolume = usePlayerStore((s) => s.setVolume)
  const toggleMute = usePlayerStore((s) => s.toggleMute)
  const cycleMode = usePlayerStore((s) => s.cycleMode)
  const setRightPanel = usePlayerStore((s) => s.setRightPanel)
  const setRightTab = usePlayerStore((s) => s.setRightTab)
  const setFullPlayerOpen = usePlayerStore((s) => s.setFullPlayerOpen)
  const setDesktopLyricVisible = usePlayerStore((s) => s.setDesktopLyricVisible)

  const favorites = useLibraryStore((s) => s.favorites)
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite)
  const isFav = currentTrack
    ? isFavoriteTrack(favorites, currentTrack)
    : false

  const ModeIcon = mode === 'shuffle' ? Shuffle : mode === 'repeat-one' ? Repeat1 : mode === 'repeat-all' ? Repeat : ListOrdered
  const VolumeIcon = muted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2
  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0
  const bufferedPct = Math.min(100, buffered * 100)
  const volPct = muted ? 0 : Math.round(volume * 100)
  const busy = isLoading || isBuffering

  const openRightTab = (tab: 'lyrics' | 'queue') => {
    if (rightPanelOpen && rightTab === tab) {
      setRightPanel(false)
    } else {
      setRightTab(tab)
      if (!rightPanelOpen) setRightPanel(true)
    }
  }

  const onTrackContext = (e: React.MouseEvent) => {
    if (!currentTrack) return
    e.preventDefault()
    openTrackMenu(currentTrack, { x: e.clientX, y: e.clientY, list: queue })
  }

  return (
    <footer className="player-bar">
      <div className="player-left">
        <button
          type="button"
          className="player-cover-btn"
          onClick={() => currentTrack && setFullPlayerOpen(true)}
          onContextMenu={onTrackContext}
          title={currentTrack ? '打开沉浸播放' : '暂无播放'}
        >
          <Cover src={currentTrack?.pic} seed={currentTrack?.name || 'pulque'} track={currentTrack} size={56} radius={12} />
          {currentTrack && (
            <span className="player-cover-hover">
              <Maximize2 size={16} />
            </span>
          )}
        </button>
        <div className="player-meta" onContextMenu={onTrackContext}>
          {currentTrack ? (
            <>
              <button type="button" className="player-title" onClick={() => setFullPlayerOpen(true)} title={currentTrack.name}>
                {currentTrack.name}
              </button>
              <div className="player-artist">
                <span>{currentTrack.artist.join(' / ') || '未知歌手'}</span>
                <span className="player-source-tag">{sourceLabel(currentTrack.source)}</span>
              </div>
            </>
          ) : (
            <>
              <div className="player-title placeholder">PQ音乐 · 让每一首歌都有归处</div>
              <div className="player-artist">
                <span>选择一首歌开始播放</span>
              </div>
            </>
          )}
        </div>
        {currentTrack && (
          <button
            type="button"
            className={cn('icon-btn player-fav', isFav && 'active')}
            onClick={() => {
              const added = toggleFavorite(currentTrack)
              toast.success(added ? '已添加到我喜欢' : '已取消喜欢', currentTrack.name)
            }}
            title={isFav ? '取消喜欢' : '喜欢'}
            aria-label={isFav ? '取消喜欢' : '喜欢'}
          >
            <Heart size={18} fill={isFav ? 'currentColor' : 'none'} />
          </button>
        )}
      </div>

      <div className="player-center">
        <div className="player-controls">
          <button
            type="button"
            className="icon-btn control-small"
            onClick={cycleMode}
            title={`播放模式：${MODE_LABELS[mode]}`}
            aria-label="切换播放模式"
          >
            <ModeIcon size={18} />
          </button>
          <button
            type="button"
            className="icon-btn control-small"
            onClick={() => prev().catch(() => undefined)}
            disabled={!currentTrack}
            title="上一首 (Ctrl + ←)"
            aria-label="上一首"
          >
            <SkipBack size={20} fill="currentColor" />
          </button>
          <button
            type="button"
            className="play-main-btn"
            onClick={() => togglePlay().catch(() => undefined)}
            title={isPlaying ? '暂停 (空格)' : '播放 (空格)'}
            aria-label={isPlaying ? '暂停' : '播放'}
          >
            {busy ? (
              <Loader2 size={22} className="spin" />
            ) : isPlaying ? (
              <Pause size={22} fill="currentColor" />
            ) : (
              <Play size={22} fill="currentColor" style={{ marginLeft: 2 }} />
            )}
          </button>
          <button
            type="button"
            className="icon-btn control-small"
            onClick={() => next().catch(() => undefined)}
            disabled={!currentTrack}
            title="下一首 (Ctrl + →)"
            aria-label="下一首"
          >
            <SkipForward size={20} fill="currentColor" />
          </button>
          <button
            type="button"
            className={cn('icon-btn control-small', rightPanelOpen && rightTab === 'lyrics' && 'active')}
            onClick={() => openRightTab('lyrics')}
            title="歌词面板"
            aria-label="歌词面板"
          >
            <MicVocal size={18} />
          </button>
        </div>
        <div className="player-progress">
          <span className="time-label">{formatTime(currentTime / 1000)}</span>
          <input
            type="range"
            className="range-slider progress-slider"
            min={0}
            max={Math.max(1, duration / 1000)}
            step={0.1}
            value={Math.min(duration / 1000 || 0, currentTime / 1000)}
            disabled={!currentTrack || duration <= 0}
            onChange={(e) => seek(Number(e.target.value))}
            style={{ '--progress': `${progressPct}%`, '--buffered': `${bufferedPct}%` } as React.CSSProperties}
            aria-label="播放进度"
          />
          <span className="time-label">{formatTime(duration / 1000)}</span>
        </div>
      </div>

      <div className="player-right">
        <button
          type="button"
          className={cn('icon-btn', desktopLyricVisible && 'active')}
          onClick={() => setDesktopLyricVisible(!desktopLyricVisible)}
          title={desktopLyricVisible ? '关闭桌面歌词' : '显示桌面歌词'}
          aria-label="桌面歌词"
        >
          <MonitorPlay size={18} />
        </button>
        <div className="volume-control">
          <button
            type="button"
            className="icon-btn"
            onClick={toggleMute}
            title={muted ? '取消静音 (M)' : '静音 (M)'}
            aria-label={muted ? '取消静音' : '静音'}
          >
            <VolumeIcon size={18} />
          </button>
          <input
            type="range"
            className="range-slider volume-slider"
            min={0}
            max={1}
            step={0.01}
            value={muted ? 0 : volume}
            onChange={(e) => setVolume(Number(e.target.value))}
            style={{ '--progress': `${volPct}%` } as React.CSSProperties}
            aria-label="音量"
          />
        </div>
        <button
          type="button"
          className={cn('icon-btn', rightPanelOpen && rightTab === 'queue' && 'active')}
          onClick={() => openRightTab('queue')}
          title="播放队列"
          aria-label="播放队列"
        >
          <ListMusic size={18} />
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={() => setFullPlayerOpen(true)}
          disabled={!currentTrack}
          title="沉浸播放"
          aria-label="沉浸播放"
        >
          <Maximize2 size={18} />
        </button>
      </div>
    </footer>
  )
}
