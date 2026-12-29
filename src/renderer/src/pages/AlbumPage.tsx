import { useEffect, useState } from 'react'
import { Disc3, Download, Music2, Play, RefreshCw, Shuffle, User } from 'lucide-react'
import type { AlbumDetail } from '@shared/types'
import { useAppStore } from '@/store/app'
import { usePlayerStore } from '@/store/player'
import { cn, formatPublishDate, safeError } from '@/lib/utils'
import { Cover } from '@/components/Cover'
import { TrackList } from '@/components/TrackList'
import { TrackRowsSkeleton, Skeleton } from '@/components/Skeleton'
import { EmptyState } from '@/components/EmptyState'

export function AlbumPage({ id, title }: { id: string; title?: string }) {
  const [data, setData] = useState<AlbumDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [descExpanded, setDescExpanded] = useState(false)
  const navigate = useAppStore((s) => s.navigate)
  const openDownloadDialog = useAppStore((s) => s.openDownloadDialog)
  const playAll = usePlayerStore((s) => s.playAll)
  const shufflePlay = usePlayerStore((s) => s.shufflePlay)

  const load = async () => {
    setLoading(true)
    setError('')
    try {
      const res = await window.pulque.api.album(id)
      setData(res)
    } catch (err) {
      setError(safeError(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    setData(null)
    setDescExpanded(false)
    load().catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  if (loading) {
    return (
      <div className="page album-page">
        <div className="playlist-hero">
          <Skeleton width={208} height={208} radius={22} />
          <div className="playlist-hero-info">
            <Skeleton width={70} height={22} radius={11} />
            <Skeleton width="52%" height={34} style={{ marginTop: 14 }} />
            <Skeleton width="34%" height={14} style={{ marginTop: 12 }} />
            <Skeleton width="72%" height={13} style={{ marginTop: 18 }} />
            <div style={{ display: 'flex', gap: 12, marginTop: 24 }}>
              <Skeleton width={128} height={42} radius={21} />
              <Skeleton width={128} height={42} radius={21} />
            </div>
          </div>
        </div>
        <TrackRowsSkeleton rows={8} />
      </div>
    )
  }

  if (error || !data) {
    return (
      <div className="page album-page">
        <EmptyState
          icon={<Disc3 size={30} />}
          title="专辑加载失败"
          description={error || '专辑不存在或已被删除'}
          action={
            <div style={{ display: 'flex', gap: 10 }}>
              <button type="button" className="btn btn-primary" onClick={() => load().catch(() => undefined)}>
                <RefreshCw size={16} />
                重试
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => navigate({ name: 'search', query: title || '' })}>
                搜索专辑
              </button>
            </div>
          }
        />
      </div>
    )
  }

  return (
    <div className="page album-page">
      <div className="playlist-hero">
        <div className="playlist-hero-cover">
          <Cover src={data.pic} seed={data.name || title} size={208} radius={22} />
        </div>
        <div className="playlist-hero-info">
          <div className="playlist-hero-badge">专辑</div>
          <h1>{data.name || title}</h1>
          <div className="playlist-hero-meta">
            <button
              type="button"
              className="inline-link album-artist-link"
              onClick={() => data.artistId && navigate({ name: 'artist', id: data.artistId, title: data.artist })}
              disabled={!data.artistId}
            >
              <User size={14} />
              {data.artist}
            </button>
            {data.publishTime ? <span>发行于 {formatPublishDate(data.publishTime)}</span> : null}
            <span>
              <Music2 size={14} />
              {data.tracks.length} 首歌曲
            </span>
          </div>
          {data.description && (
            <div className="playlist-desc-wrap">
              <p className={cn('playlist-desc', descExpanded && 'expanded')}>{data.description}</p>
              {data.description.length > 120 && (
                <button type="button" className="text-btn" onClick={() => setDescExpanded((v) => !v)}>
                  {descExpanded ? '收起' : '展开全部'}
                </button>
              )}
            </div>
          )}
          <div className="playlist-actions">
            <button
              type="button"
              className="btn btn-primary btn-lg"
              disabled={!data.tracks.length}
              onClick={() => playAll(data.tracks, 0).catch(() => undefined)}
            >
              <Play size={18} fill="currentColor" />
              播放全部
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-lg"
              disabled={!data.tracks.length}
              onClick={() => shufflePlay(data.tracks).catch(() => undefined)}
            >
              <Shuffle size={17} />
              随机播放
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-lg"
              disabled={!data.tracks.length}
              onClick={() => openDownloadDialog(data.tracks, data.name)}
            >
              <Download size={17} />
              下载全部
            </button>
          </div>
        </div>
      </div>

      <div className="list-toolbar">
        <div className="list-toolbar-title">
          <h2>专辑曲目</h2>
          <span>共 {data.tracks.length} 首</span>
        </div>
      </div>
      <TrackList tracks={data.tracks} list={data.tracks} showAlbum={false} showSource />
    </div>
  )
}
