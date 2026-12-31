import { Check, CheckCircle2, Download, FolderOpen, Heart, Minus, MoreVertical, Music2 } from 'lucide-react'
import type { Track } from '@shared/types'
import { usePlayerStore } from '@/store/player'
import { useLibraryStore } from '@/store/library'
import { useAppStore } from '@/store/app'
import { toast } from '@/store/toast'
import { openTrackMenu } from '@/lib/menus'
import { trackSelectKey } from '@/lib/selection'
import { findLocalTrackForOnline, isLocalPlaceholder, isFavoriteTrack } from '@/lib/localSync'
import { cn, formatDuration, sourceLabel } from '@/lib/utils'
import { Cover } from './Cover'

interface TrackListProps {
  tracks: Track[]
  list?: Track[]
  onPlay?: (track: Track, index: number) => void
  onRemove?: (track: Track, index: number) => void
  removeLabel?: string
  showAlbum?: boolean
  showSource?: boolean
  showHeader?: boolean
  emptyText?: string
  emptyHint?: string
  className?: string
  selectionMode?: boolean
  selectedKeys?: Set<string>
  onToggleSelect?: (key: string, selected: boolean) => void
  onToggleAll?: (selected: boolean) => void
}

export function TrackList({
  tracks,
  list,
  onPlay,
  onRemove,
  removeLabel,
  showAlbum = true,
  showSource = true,
  showHeader = true,
  emptyText = '这里还没有歌曲',
  emptyHint,
  className,
  selectionMode = false,
  selectedKeys,
  onToggleSelect,
  onToggleAll
}: TrackListProps) {
  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const isPlaying = usePlayerStore((s) => s.isPlaying)
  const playTrack = usePlayerStore((s) => s.playTrack)
  const favorites = useLibraryStore((s) => s.favorites)
  const localTracks = useLibraryStore((s) => s.localTracks)
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite)
  const navigate = useAppStore((s) => s.navigate)
  const openDownloadDialog = useAppStore((s) => s.openDownloadDialog)
  const queueContext = list || tracks
  const allSelected = selectionMode && tracks.length > 0 && tracks.every((t) => selectedKeys?.has(trackSelectKey(t)))
  const someSelected = selectionMode && tracks.some((t) => selectedKeys?.has(trackSelectKey(t)))
  const handlePlay = (track: Track, index: number) => {
    if (onPlay) onPlay(track, index)
    else playTrack(track, queueContext).catch(() => undefined)
  }

  return (
    <div className={cn('track-list', !showAlbum && 'no-album', selectionMode && 'selectable', className)}>
      {showHeader && (
        <div className="track-head">
          {selectionMode && (
            <div className="col-check">
              <button
                type="button"
                role="checkbox"
                aria-checked={allSelected ? true : someSelected ? 'mixed' : false}
                className={cn('select-check', allSelected && 'checked', someSelected && !allSelected && 'indeterminate')}
                onClick={() => onToggleAll?.(!allSelected)}
                title={allSelected ? '取消全选' : '全选'}
              >
                {allSelected ? <Check size={12} /> : someSelected ? <Minus size={12} /> : null}
              </button>
            </div>
          )}
          <div className="col-index">#</div>
          <div className="col-title">标题</div>
          {showAlbum && <div className="col-album">专辑</div>}
          <div className="col-duration">时长</div>
          <div className="col-actions" />
        </div>
      )}
      <div className="track-rows">
        {tracks.map((track, index) => {
          const isLocal = track.source === 'local'
          const placeholder = isLocalPlaceholder(track)
          const localMatch = !isLocal ? findLocalTrackForOnline(track, localTracks) : null
          const active = Boolean(
            currentTrack &&
              ((currentTrack.id === track.id && currentTrack.source === track.source) ||
                (localMatch &&
                  currentTrack.source === 'local' &&
                  (currentTrack.id === localMatch.id ||
                    (currentTrack.filePath && currentTrack.filePath === localMatch.filePath))))
          )
          const fav = isFavoriteTrack(favorites, track)
          const vip = track.fee === 1 || track.fee === 4
          const selectKey = trackSelectKey(track)
          const checked = Boolean(selectionMode && selectedKeys?.has(selectKey))
          const coverTrack = localMatch || track
          return (
            <div
              key={`${track.source}:${track.id}:${index}`}
              className={cn('track-row', active && 'active', checked && 'selected')}
              onClick={() => {
                if (selectionMode) onToggleSelect?.(selectKey, !checked)
                else handlePlay(track, index)
              }}
              onContextMenu={(e) => {
                e.preventDefault()
                openTrackMenu(track, {
                  x: e.clientX,
                  y: e.clientY,
                  list: queueContext,
                  onPlay: () => handlePlay(track, index),
                  onRemove: onRemove ? () => onRemove(track, index) : undefined,
                  removeLabel
                })
              }}
            >
              {selectionMode && (
                <div className="col-check">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={checked}
                    className={cn('select-check', checked && 'checked')}
                    onClick={(e) => {
                      e.stopPropagation()
                      onToggleSelect?.(selectKey, !checked)
                    }}
                    aria-label={checked ? '取消选择' : '选择歌曲'}
                  >
                    {checked ? <Check size={12} /> : null}
                  </button>
                </div>
              )}
              <div className="col-index">
                {active ? (
                  <span className={cn('eq-bars', isPlaying && 'playing')} aria-label="正在播放">
                    <i />
                    <i />
                    <i />
                  </span>
                ) : (
                  <span className="row-index-num">{String(index + 1).padStart(2, '0')}</span>
                )}
              </div>
              <div className="col-title">
                <Cover src={coverTrack.pic || track.pic} seed={track.name} size={40} radius={9} className="row-cover" track={coverTrack} />
                <div className="row-title-text">
                  <div className="row-title-line">
                    <span className="row-title">{track.name}</span>
                    {vip && <span className="badge badge-vip">VIP</span>}
                    {placeholder && <span className="badge badge-warning">未找到文件</span>}
                    {isLocal && !placeholder && track.lossless && <span className="badge badge-quality">无损</span>}
                    {showSource && <span className={`badge badge-source source-${track.source}`}>{sourceLabel(track.source)}</span>}
                  </div>
                  <div className="row-artist-line">
                    {track.artistIds?.[0] && !isLocal ? (
                      <button
                        type="button"
                        className="inline-link"
                        onClick={(e) => {
                          e.stopPropagation()
                          navigate({ name: 'artist', id: track.artistIds![0], title: track.artist[0] })
                        }}
                      >
                        {track.artist.join(' / ') || '未知歌手'}
                      </button>
                    ) : (
                      <span>{track.artist.join(' / ') || '未知歌手'}</span>
                    )}
                  </div>
                </div>
              </div>
              {showAlbum && (
                <div className="col-album">
                  {track.albumId && !isLocal ? (
                    <button
                      type="button"
                      className="inline-link album-link"
                      title={track.album}
                      onClick={(e) => {
                        e.stopPropagation()
                        navigate({ name: 'album', id: track.albumId!, title: track.album })
                      }}
                    >
                      {track.album || '未知专辑'}
                    </button>
                  ) : (
                    <span className="album-text" title={track.album}>
                      {track.album || '未知专辑'}
                    </span>
                  )}
                </div>
              )}
              <div className="col-duration">{formatDuration(track.duration)}</div>
              <div className="col-actions">
                <button
                  type="button"
                  className={cn('row-action', fav && 'active')}
                  onClick={(e) => {
                    e.stopPropagation()
                    const added = toggleFavorite(track)
                    toast.success(added ? '已添加到我喜欢' : '已取消喜欢', track.name)
                  }}
                  title={fav ? '取消喜欢' : '喜欢'}
                  aria-label={fav ? '取消喜欢' : '喜欢'}
                >
                  <Heart size={16} fill={fav ? 'currentColor' : 'none'} />
                </button>
                {isLocal ? (
                  !placeholder ? (
                    <button
                      type="button"
                      className="row-action"
                      onClick={(e) => {
                        e.stopPropagation()
                        if (track.filePath) window.pulque.local.reveal(track.filePath)
                      }}
                      title="在文件夹中显示"
                      aria-label="在文件夹中显示"
                    >
                      <FolderOpen size={16} />
                    </button>
                  ) : null
                ) : localMatch ? (
                  <button
                    type="button"
                    className="row-action downloaded"
                    onClick={(e) => {
                      e.stopPropagation()
                      toast.info('已下载到本地', localMatch.fileName || localMatch.name)
                    }}
                    title="已下载到本地"
                    aria-label="已下载到本地"
                  >
                    <CheckCircle2 size={16} />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="row-action"
                    onClick={(e) => {
                      e.stopPropagation()
                      openDownloadDialog([track])
                    }}
                    title="下载"
                    aria-label="下载"
                  >
                    <Download size={16} />
                  </button>
                )}
                <button
                  type="button"
                  className="row-action"
                  onClick={(e) => {
                    e.stopPropagation()
                    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
                    openTrackMenu(track, {
                      x: rect.right - 4,
                      y: rect.bottom + 4,
                      list: queueContext,
                      onPlay: () => handlePlay(track, index),
                      onRemove: onRemove ? () => onRemove(track, index) : undefined,
                      removeLabel
                    })
                  }}
                  title="更多操作"
                  aria-label="更多操作"
                >
                  <MoreVertical size={16} />
                </button>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
