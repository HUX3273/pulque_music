import { Play, Headphones } from 'lucide-react'
import type { OnlinePlaylist } from '@shared/types'
import { formatCount } from '@/lib/utils'
import { Cover } from './Cover'

interface PlaylistCardProps {
  playlist: OnlinePlaylist
  onOpen: () => void
  onPlay?: () => void
}

export function PlaylistCard({ playlist, onOpen, onPlay }: PlaylistCardProps) {
  return (
    <div
      className="playlist-card"
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onOpen()
      }}
    >
      <div className="playlist-card-cover">
        <Cover src={playlist.cover} seed={playlist.name} className="playlist-cover" />
        <div className="playlist-card-shade" />
        {playlist.playCount ? (
          <span className="playlist-playcount">
            <Headphones size={12} />
            {formatCount(playlist.playCount)}
          </span>
        ) : null}
        {onPlay && (
          <button
            type="button"
            className="card-play-btn"
            onClick={(e) => {
              e.stopPropagation()
              onPlay()
            }}
            title="播放歌单"
            aria-label="播放歌单"
          >
            <Play size={18} fill="currentColor" style={{ marginLeft: 2 }} />
          </button>
        )}
      </div>
      <div className="playlist-card-title" title={playlist.name}>
        {playlist.name}
      </div>
      <div className="playlist-card-meta">
        {playlist.trackCount ? `${playlist.trackCount} 首` : '精选歌单'}
        {playlist.creator ? ` · ${playlist.creator}` : ''}
      </div>
    </div>
  )
}
