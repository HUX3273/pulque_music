import { useEffect, useMemo, useState } from 'react'
import { Loader2, Play, Shuffle, Download, FolderPlus, MoreVertical } from 'lucide-react'
import type { OnlinePlaylist, Track } from '@shared/types'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { toast } from '@/store/toast'
import { cn, formatCount, formatDuration, safeError } from '@/lib/utils'
import { Cover } from '@/components/Cover'
import { MobileQqHeader } from '@/components/MobileQqHeader'
import { InfiniteScrollTrigger } from '@/components/InfiniteScrollTrigger'
import { openTrackMenu } from '@/lib/menus'
import { recordRecentPlaylist } from '@/lib/recentPlaylists'

export function MobilePlaylistPage({ id, title, cover, kind }: { id: string; kind?: 'online' | 'chart'; title?: string; cover?: string | null }) {
  const navigate = useAppStore((s) => s.navigate)
  const back = useAppStore((s) => s.back)
  const historyIndex = useAppStore((s) => s.historyIndex)
  const openDownloadDialog = useAppStore((s) => s.openDownloadDialog)
  const importPlaylist = useLibraryStore((s) => s.importPlaylist)
  const playAll = usePlayerStore((s) => s.playAll)
  const playTrack = usePlayerStore((s) => s.playTrack)
  const shufflePlay = usePlayerStore((s) => s.shufflePlay)
  const [data, setData] = useState<OnlinePlaylist | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [descOpen, setDescOpen] = useState(false)
  const [visibleCount, setVisibleCount] = useState(60)

  const load = async () => {
    setLoading(true)
    setError('')
    try {
      const pl = await window.pulque.api.playlist(id)
      setData(pl)
      recordRecentPlaylist({
        kind: kind === 'chart' ? 'chart' : 'online',
        id,
        title: pl.name || title || '歌单',
        cover: pl.cover || cover || null,
        subtitle: `${pl.tracks?.length || 0} 首歌曲`
      })
    } catch (err) {
      setError(safeError(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    setData(null)
    setDescOpen(false)
    setVisibleCount(60)
    load().catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  const tracks = data?.tracks || []
  const visibleTracks = useMemo(() => tracks.slice(0, visibleCount), [tracks, visibleCount])

  const goBack = () => {
    if (historyIndex > 0) back()
    else navigate({ name: 'square' })
  }

  const savePlaylist = () => {
    if (!data) return
    const newId = importPlaylist(data)
    toast.success('已收藏到我的歌单', `${data.name} · ${tracks.length} 首歌曲`)
    navigate({ name: 'user-playlist', id: newId })
  }

  return (
    <div className="qq-subpage qq-mpl-page">
      <MobileQqHeader title={data?.name || title || '歌单详情'} />

      {loading ? (
        <div className="qq-mpl-loading">
          <Loader2 size={24} className="spin" />
          <span>正在加载歌单…</span>
        </div>
      ) : error || !data ? (
        <div className="qq-mpl-empty">
          <p>{error || '歌单加载失败'}</p>
          <div className="qq-mpl-empty-actions">
            <button type="button" className="qq-mpl-btn primary" onClick={() => load().catch(() => undefined)}>重试</button>
            <button type="button" className="qq-mpl-btn" onClick={goBack}>返回</button>
          </div>
        </div>
      ) : (
        <>
          <div className="qq-mpl-hero">
            <div className="qq-mpl-cover-wrap">
              <Cover src={data.cover || cover} seed={data.name} className="qq-mpl-cover" />
              <span className="qq-mpl-cover-play" onClick={() => playAll(tracks, 0).catch(() => undefined)} role="button" aria-label="播放全部">
                <Play size={20} fill="currentColor" />
              </span>
            </div>
            <div className="qq-mpl-info">
              <h1>{data.name}</h1>
              <div className="qq-mpl-meta">
                <span>{data.creator || 'PQ音乐精选'}</span>
                <span>{formatCount(data.playCount)} 次播放</span>
                <span>{tracks.length} 首</span>
              </div>
              {data.description && (
                <p className={cn('qq-mpl-desc', descOpen && 'expanded')} onClick={() => setDescOpen((v) => !v)}>
                  {data.description}
                </p>
              )}
            </div>
          </div>

          <div className="qq-mpl-actions">
            <button type="button" className="qq-mpl-btn primary" onClick={() => playAll(tracks, 0).catch(() => undefined)} disabled={!tracks.length}>
              <Play size={16} fill="currentColor" />播放全部
            </button>
            <button type="button" className="qq-mpl-btn" onClick={() => shufflePlay(tracks).catch(() => undefined)} disabled={!tracks.length}>
              <Shuffle size={16} />随机
            </button>
            <button type="button" className="qq-mpl-btn" onClick={() => openDownloadDialog(tracks, data.name)} disabled={!tracks.length}>
              <Download size={16} />下载
            </button>
            <button type="button" className="qq-mpl-btn" onClick={savePlaylist} disabled={!tracks.length}>
              <FolderPlus size={16} />收藏
            </button>
          </div>

          <div className="qq-mpl-list-head">
            <strong>歌曲列表</strong>
            <span>共 {tracks.length} 首</span>
          </div>

          {tracks.length === 0 ? (
            <div className="qq-mpl-empty"><p>歌单里还没有歌曲</p></div>
          ) : (
            <>
              <div className="qq-mpl-tracks">
                {visibleTracks.map((track: Track, idx) => (
                  <div
                    key={`${track.source}:${track.id}:${idx}`}
                    className="qq-mpl-row"
                    onClick={() => playTrack(track, tracks).catch(() => undefined)}
                  >
                    <span className="qq-mpl-index">{String(idx + 1).padStart(2, '0')}</span>
                    <Cover src={track.pic} seed={track.name} track={track} className="qq-mpl-track-cover" />
                    <div className="qq-mpl-track-info">
                      <strong>{track.name}</strong>
                      <span>{track.artist.join(' / ') || '未知歌手'}</span>
                    </div>
                    {track.duration ? <span className="qq-mpl-duration">{formatDuration(track.duration)}</span> : null}
                    <button
                      type="button"
                      className="qq-mpl-more"
                      onClick={(e) => {
                        e.stopPropagation()
                        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
                        openTrackMenu(track, {
                          x: rect.right - 4,
                          y: rect.bottom + 4,
                          list: tracks,
                          onPlay: () => playTrack(track, tracks).catch(() => undefined)
                        })
                      }}
                      aria-label="更多操作"
                    >
                      <MoreVertical size={16} />
                    </button>
                  </div>
                ))}
              </div>
              <InfiniteScrollTrigger
                hasMore={visibleCount < tracks.length}
                onLoadMore={() => setVisibleCount((c) => Math.min(tracks.length, c + 60))}
                endText={`已经到底啦 · 共 ${tracks.length} 首歌曲`}
              />
            </>
          )}
        </>
      )}
    </div>
  )
}
