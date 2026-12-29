import { ListMusic, Loader2, Pause, Play, SkipForward } from 'lucide-react'
import { usePlayerStore } from '@/store/player'
import { Cover } from './Cover'

export function MobileMiniPlayer() {
  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const isPlaying = usePlayerStore((s) => s.isPlaying)
  const isLoading = usePlayerStore((s) => s.isLoading)
  const currentTime = usePlayerStore((s) => s.currentTime)
  const duration = usePlayerStore((s) => s.duration)
  const setFullPlayerOpen = usePlayerStore((s) => s.setFullPlayerOpen)
  const togglePlay = usePlayerStore((s) => s.togglePlay)
  const next = usePlayerStore((s) => s.next)

  if (!currentTrack) return null
  const pct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0

  return (
    <div className="mobile-mini-player" onClick={() => setFullPlayerOpen(true)}>
      <div className="mobile-mini-cover">
        <Cover src={currentTrack.pic} seed={currentTrack.name} size={44} radius={12} />
      </div>
      <div className="mobile-mini-meta">
        <div className="mobile-mini-title">{currentTrack.name}</div>
        <div className="mobile-mini-artist">{currentTrack.artist.join(' / ') || '未知歌手'}</div>
      </div>
      <div className="mobile-mini-actions">
        <button
          type="button"
          className="mobile-mini-btn"
          onClick={(e) => {
            e.stopPropagation()
            togglePlay().catch(() => undefined)
          }}
          aria-label={isPlaying ? '暂停' : '播放'}
        >
          {isLoading ? <Loader2 size={20} className="spin" /> : isPlaying ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
        </button>
        <button
          type="button"
          className="mobile-mini-btn"
          onClick={(e) => {
            e.stopPropagation()
            next().catch(() => undefined)
          }}
          aria-label="下一首"
        >
          <SkipForward size={19} fill="currentColor" />
        </button>
        <button
          type="button"
          className="mobile-mini-btn"
          onClick={(e) => {
            e.stopPropagation()
            setFullPlayerOpen(true)
            window.setTimeout(() => window.dispatchEvent(new CustomEvent('pulque:open-queue')), 80)
          }}
          aria-label="播放队列"
        >
          <ListMusic size={19} />
        </button>
      </div>
      <div className="mobile-mini-progress">
        <span style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}
