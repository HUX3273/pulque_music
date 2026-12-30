import { Loader2 } from 'lucide-react'
import { QqHeart, QqLyrics, QqPause, QqPlay, QqQueue } from './QqIcons'
import { usePlayerStore } from '@/store/player'
import { useLibraryStore } from '@/store/library'
import { Cover } from './Cover'
import { MarqueeText } from './MarqueeText'
import { setCoverTransitionFrom } from '@/lib/coverTransition'
import { isFavoriteTrack } from '@/lib/localSync'

export function MobileMiniPlayer() {
  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const isPlaying = usePlayerStore((s) => s.isPlaying)
  const isLoading = usePlayerStore((s) => s.isLoading)
  const currentTime = usePlayerStore((s) => s.currentTime)
  const duration = usePlayerStore((s) => s.duration)
  const setFullPlayerOpen = usePlayerStore((s) => s.setFullPlayerOpen)
  const togglePlay = usePlayerStore((s) => s.togglePlay)
  const desktopLyricVisible = usePlayerStore((s) => s.desktopLyricVisible)
  const setDesktopLyricVisible = usePlayerStore((s) => s.setDesktopLyricVisible)
  const favorites = useLibraryStore((s) => s.favorites)
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite)

  if (!currentTrack) return null
  const pct = duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0
  const isFav = isFavoriteTrack(favorites, currentTrack)
  const vip = Number(currentTrack.fee || 0) === 1 || Number(currentTrack.fee || 0) === 4
  const artistText = currentTrack.artist.join(' / ') || '未知歌手'

  const openFull = (target: EventTarget | null) => {
    const host = (target as HTMLElement | null)?.closest('.qq-mini') as HTMLElement | null
    const cover = host?.querySelector('.qq-mini-cover') as HTMLElement | null
    if (cover) setCoverTransitionFrom(cover.getBoundingClientRect())
    else setCoverTransitionFrom(null)
    setFullPlayerOpen(true)
  }

  return (
    <div className="mobile-mini-player qq-mini" onClick={(e) => openFull(e.target)}>
      <div className="qq-mini-cover">
        <Cover src={currentTrack.pic} seed={currentTrack.name} className="qq-mini-cover-inner" />
        <svg className="qq-mini-ring" viewBox="0 0 100 100" aria-hidden="true">
          <path
            d="M50 3 H77 A20 20 0 0 1 97 23 V77 A20 20 0 0 1 77 97 H23 A20 20 0 0 1 3 77 V23 A20 20 0 0 1 23 3 H50"
            fill="none"
            stroke="rgba(255,255,255,0.18)"
            strokeWidth="5"
          />
          <path
            d="M50 3 H77 A20 20 0 0 1 97 23 V77 A20 20 0 0 1 77 97 H23 A20 20 0 0 1 3 77 V23 A20 20 0 0 1 23 3 H50"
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
        <div className="qq-mini-title"><MarqueeText text={`${currentTrack.name} - ${artistText}`} speed={32} hold={1800} /></div>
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
          <QqHeart size={21} filled={isFav} />
        </button>
        <button
          type="button"
          className={`qq-mini-btn dl${desktopLyricVisible ? ' dl-active' : ''}`}
          onClick={(e) => {
            e.stopPropagation()
            setDesktopLyricVisible(!desktopLyricVisible)
          }}
          aria-label={desktopLyricVisible ? '关闭桌面歌词' : '开启桌面歌词'}
          aria-pressed={desktopLyricVisible}
        >
          <QqLyrics size={19} />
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
          {isLoading ? <Loader2 size={22} className="spin" /> : isPlaying ? <QqPause size={22} /> : <QqPlay size={22} />}
        </button>
        <button
          type="button"
          className="qq-mini-btn"
          onClick={(e) => {
            e.stopPropagation()
            openFull(e.currentTarget)
            window.setTimeout(() => window.dispatchEvent(new CustomEvent('pulque:open-queue')), 80)
          }}
          aria-label="播放队列"
        >
          <QqQueue size={21} />
        </button>
      </div>
    </div>
  )
}
