import { Heart, ListMusic, Loader2, Pause, Play } from 'lucide-react'
import { usePlayerStore } from '@/store/player'
import { useLibraryStore } from '@/store/library'
import { Cover } from './Cover'

export function MobileMiniPlayer() {
  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const isPlaying = usePlayerStore((s) => s.isPlaying)
  const isLoading = usePlayerStore((s) => s.isLoading)
  const currentTime = usePlayerStore((s) => s.currentTime)
  const duration = usePlayerStore((s) => s.duration)
  const setFullPlayerOpen = usePlayerStore((s) => s.setFullPlayerOpen)
  const togglePlay = usePlayerStore((s) => s.togglePlay)
  const favorites = useLibraryStore((s) => s.favorites)
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite)

  if (!currentTrack) return null
  const pct = duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0
  const isFav = favorites.some((t) => t.id === currentTrack.id && t.source === currentTrack.source)
  const vip = Number(currentTrack.fee || 0) === 1 || Number(currentTrack.fee || 0) === 4
  const artistText = currentTrack.artist.join(' / ') || '未知歌手'

  return (
    <div className="mobile-mini-player qq-mini" onClick={() => setFullPlayerOpen(true)}>
      <div className="qq-mini-cover">
        <Cover src={currentTrack.pic} seed={currentTrack.name} className="qq-mini-cover-inner" />
        <svg className="qq-mini-ring" viewBox="0 0 100 100" aria-hidden="true">
          <rect x="3" y="3" width="94" height="94" rx="20" fill="none" stroke="rgba(255,255,255,0.18)" strokeWidth="5" />
          <rect
            x="3"
            y="3"
            width="94"
            height="94"
            rx="20"
            fill="none"
            stroke="#1ed760"
            strokeWidth="5"
            strokeLinecap="round"
            pathLength={100}
            strokeDasharray="100"
            strokeDashoffset={100 - Math.max(0.01, pct)}
            style={{ transition: 'stroke-dashoffset 0.25s linear' }}
          />
        </svg>
      </div>
      <div className="qq-mini-meta">
        <div className="qq-mini-title">{currentTrack.name} - {artistText}</div>
        {vip && <span className="qq-vip-badge">VIP</span>}
        {!vip && currentTrack.lossless && <span className="qq-vip-badge lossless">无损</span>}
      </div>
      <div className="qq-mini-actions">
        <button
          type="button"
          className={`qq-mini-btn${isFav ? ' active' : ''}`}
          onClick={(e) => {
            e.stopPropagation()
            toggleFavorite(currentTrack)
          }}
          aria-label={isFav ? '取消喜欢' : '喜欢'}
        >
          <Heart size={21} fill={isFav ? 'currentColor' : 'none'} />
        </button>
        <button
          type="button"
          className="qq-mini-btn play"
          onClick={(e) => {
            e.stopPropagation()
            togglePlay().catch(() => undefined)
          }}
          aria-label={isPlaying ? '暂停' : '播放'}
        >
          {isLoading ? <Loader2 size={22} className="spin" /> : isPlaying ? <Pause size={22} fill="currentColor" /> : <Play size={22} fill="currentColor" />}
        </button>
        <button
          type="button"
          className="qq-mini-btn"
          onClick={(e) => {
            e.stopPropagation()
            setFullPlayerOpen(true)
            window.setTimeout(() => window.dispatchEvent(new CustomEvent('pulque:open-queue')), 80)
          }}
          aria-label="播放队列"
        >
          <ListMusic size={21} />
        </button>
      </div>
    </div>
  )
}
