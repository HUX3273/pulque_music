import { useEffect, useState } from 'react'
import { Disc3, Music2, Play, RefreshCw, Shuffle, User } from 'lucide-react'
import type { ArtistDetail } from '@shared/types'
import { useAppStore } from '@/store/app'
import { usePlayerStore } from '@/store/player'
import { cn, formatPublishDate, safeError } from '@/lib/utils'
import { Cover } from '@/components/Cover'
import { TrackList } from '@/components/TrackList'
import { TrackRowsSkeleton, Skeleton } from '@/components/Skeleton'
import { EmptyState } from '@/components/EmptyState'
import { SectionHeader } from '@/components/SectionHeader'

export function ArtistPage({ id, title }: { id: string; title?: string }) {
  const [data, setData] = useState<ArtistDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [descExpanded, setDescExpanded] = useState(false)
  const navigate = useAppStore((s) => s.navigate)
  const playAll = usePlayerStore((s) => s.playAll)
  const shufflePlay = usePlayerStore((s) => s.shufflePlay)

  const load = async () => {
    setLoading(true)
    setError('')
    try {
      const res = await window.pulque.api.artist(id)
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
      <div className="page artist-page">
        <div className="artist-hero">
          <Skeleton width={168} height={168} radius={84} />
          <div className="artist-hero-info">
            <Skeleton width={70} height={22} radius={11} />
            <Skeleton width={220} height={36} style={{ marginTop: 14 }} />
            <Skeleton width={160} height={14} style={{ marginTop: 12 }} />
            <Skeleton width="78%" height={13} style={{ marginTop: 18 }} />
            <Skeleton width="64%" height={13} style={{ marginTop: 8 }} />
          </div>
        </div>
        <TrackRowsSkeleton rows={8} />
      </div>
    )
  }

  if (error || !data) {
    return (
      <div className="page artist-page">
        <EmptyState
          icon={<User size={30} />}
          title="歌手信息加载失败"
          description={error || '请稍后重试'}
          action={
            <div style={{ display: 'flex', gap: 10 }}>
              <button type="button" className="btn btn-primary" onClick={() => load().catch(() => undefined)}>
                <RefreshCw size={16} />
                重试
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => navigate({ name: 'search', query: title || '' })}>
                搜索歌手
              </button>
            </div>
          }
        />
      </div>
    )
  }

  return (
    <div className="page artist-page">
      <div className="artist-hero">
        <div className="artist-avatar-wrap">
          <Cover src={data.pic} seed={data.name} size={168} radius="50%" className="artist-avatar" />
        </div>
        <div className="artist-hero-info">
          <div className="playlist-hero-badge">歌手</div>
          <h1>{data.name}</h1>
          {data.alias.length > 0 && <div className="artist-alias">{data.alias.join(' / ')}</div>}
          <div className="playlist-hero-meta">
            <span>
              <Music2 size={14} />
              {data.musicSize || data.hotSongs.length} 首歌曲
            </span>
            <span>
              <Disc3 size={14} />
              {data.albumSize || data.albums.length} 张专辑
            </span>
          </div>
          {data.briefDesc && (
            <div className="playlist-desc-wrap">
              <p className={cn('playlist-desc', descExpanded && 'expanded')}>{data.briefDesc}</p>
              {data.briefDesc.length > 120 && (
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
              disabled={!data.hotSongs.length}
              onClick={() => playAll(data.hotSongs, 0).catch(() => undefined)}
            >
              <Play size={18} fill="currentColor" />
              播放热门歌曲
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-lg"
              disabled={!data.hotSongs.length}
              onClick={() => shufflePlay(data.hotSongs).catch(() => undefined)}
            >
              <Shuffle size={17} />
              随机播放
            </button>
          </div>
        </div>
      </div>

      {data.hotSongs.length > 0 && (
        <section className="home-section">
          <SectionHeader title="热门歌曲" subtitle={`共 ${data.hotSongs.length} 首`} icon={<Music2 size={20} />} />
          <TrackList tracks={data.hotSongs} list={data.hotSongs} showAlbum showSource />
        </section>
      )}

      {data.albums.length > 0 && (
        <section className="home-section">
          <SectionHeader title="专辑" subtitle={`共 ${data.albums.length} 张`} icon={<Disc3 size={20} />} />
          <div className="album-grid">
            {data.albums.map((album) => (
              <div
                key={album.id}
                className="album-card"
                role="button"
                tabIndex={0}
                onClick={() => navigate({ name: 'album', id: album.id, title: album.name })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') navigate({ name: 'album', id: album.id, title: album.name })
                }}
              >
                <Cover src={album.cover} seed={album.name} className="album-cover" />
                <div className="album-name" title={album.name}>
                  {album.name}
                </div>
                <div className="album-meta">
                  {album.publishTime ? formatPublishDate(album.publishTime) : ''}
                  {album.trackCount ? ` · ${album.trackCount} 首` : ''}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
