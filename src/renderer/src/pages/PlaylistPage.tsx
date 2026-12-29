import { useEffect, useMemo, useState } from 'react'
import {
  Download,
  FolderPlus,
  Headphones,
  ListMusic,
  Loader2,
  Music2,
  Play,
  RefreshCw,
  Search,
  Shuffle,
  TrendingUp
} from 'lucide-react'
import type { OnlinePlaylist } from '@shared/types'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { toast } from '@/store/toast'
import { cn, formatCount, safeError } from '@/lib/utils'
import { Cover } from '@/components/Cover'
import { TrackList } from '@/components/TrackList'
import { TrackRowsSkeleton, Skeleton } from '@/components/Skeleton'
import { EmptyState } from '@/components/EmptyState'

interface PlaylistPageProps {
  id: string
  kind: 'online' | 'chart'
  title?: string
  cover?: string | null
}

export function PlaylistPage({ id, kind, title, cover }: PlaylistPageProps) {
  const [data, setData] = useState<OnlinePlaylist | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('')
  const [descExpanded, setDescExpanded] = useState(false)
  const [importing, setImporting] = useState(false)

  const navigate = useAppStore((s) => s.navigate)
  const openDownloadDialog = useAppStore((s) => s.openDownloadDialog)
  const playAll = usePlayerStore((s) => s.playAll)
  const shufflePlay = usePlayerStore((s) => s.shufflePlay)
  const importPlaylist = useLibraryStore((s) => s.importPlaylist)

  const load = async () => {
    setLoading(true)
    setError('')
    try {
      const pl = await window.pulque.api.playlist(id)
      setData(pl)
    } catch (err) {
      setError(safeError(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    setData(null)
    setFilter('')
    setDescExpanded(false)
    load().catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  const tracks = data?.tracks || []
  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return tracks
    return tracks.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.artist.join(' ').toLowerCase().includes(q) ||
        t.album.toLowerCase().includes(q)
    )
  }, [tracks, filter])

  const handleImport = () => {
    if (!data || importing) return
    setImporting(true)
    try {
      const newId = importPlaylist(data)
      toast.success('已收藏到我的歌单', `${data.name} · ${tracks.length} 首歌曲`)
      navigate({ name: 'user-playlist', id: newId })
    } finally {
      setImporting(false)
    }
  }

  if (loading) {
    return (
      <div className="page playlist-page">
        <div className="playlist-hero">
          <Skeleton width={208} height={208} radius={22} />
          <div className="playlist-hero-info">
            <Skeleton width={90} height={22} radius={11} />
            <Skeleton width="62%" height={34} style={{ marginTop: 16 }} />
            <Skeleton width="38%" height={14} style={{ marginTop: 14 }} />
            <Skeleton width="84%" height={13} style={{ marginTop: 18 }} />
            <Skeleton width="70%" height={13} style={{ marginTop: 8 }} />
            <div style={{ display: 'flex', gap: 12, marginTop: 24 }}>
              <Skeleton width={128} height={42} radius={21} />
              <Skeleton width={128} height={42} radius={21} />
              <Skeleton width={128} height={42} radius={21} />
            </div>
          </div>
        </div>
        <TrackRowsSkeleton rows={10} />
      </div>
    )
  }

  if (error || !data) {
    return (
      <div className="page playlist-page">
        <EmptyState
          icon={<Music2 size={30} />}
          title="歌单加载失败"
          description={error || '歌单不存在或已被删除'}
          action={
            <div style={{ display: 'flex', gap: 10 }}>
              <button type="button" className="btn btn-primary" onClick={() => load().catch(() => undefined)}>
                <RefreshCw size={16} />
                重试
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => navigate({ name: 'home' })}>
                返回首页
              </button>
            </div>
          }
        />
      </div>
    )
  }

  const isChart = kind === 'chart' || Boolean(data.isChart)
  const description = data.description || ''

  return (
    <div className="page playlist-page">
      <div className="playlist-hero">
        <div className="playlist-hero-cover">
          <Cover src={data.cover || cover} seed={data.name || title} size={208} radius={22} />
          {isChart && (
            <span className="playlist-hero-ribbon">
              <TrendingUp size={14} />
              官方榜单
            </span>
          )}
        </div>
        <div className="playlist-hero-info">
          <div className="playlist-hero-badge">
            {isChart ? '排行榜' : '精选歌单'}
            {data.updateFrequency ? ` · ${data.updateFrequency}` : ''}
          </div>
          <h1>{data.name || title}</h1>
          <div className="playlist-hero-meta">
            {data.creator && (
              <span className="playlist-creator">
                {data.creatorAvatar && <img src={data.creatorAvatar} alt="" referrerPolicy="no-referrer" />}
                {data.creator}
              </span>
            )}
            <span>
              <Headphones size={14} />
              {formatCount(data.playCount)} 次播放
            </span>
            <span>
              <ListMusic size={14} />
              {tracks.length || data.trackCount || 0} 首歌曲
            </span>
          </div>
          {description && (
            <div className="playlist-desc-wrap">
              <p className={cn('playlist-desc', descExpanded && 'expanded')}>{description}</p>
              {description.length > 110 && (
                <button type="button" className="text-btn" onClick={() => setDescExpanded((v) => !v)}>
                  {descExpanded ? '收起' : '展开全部'}
                </button>
              )}
            </div>
          )}
          {data.tags && data.tags.length > 0 && (
            <div className="playlist-tags">
              {data.tags.slice(0, 6).map((tag) => (
                <span key={tag} className="tag">
                  {tag}
                </span>
              ))}
            </div>
          )}
          <div className="playlist-actions">
            <button
              type="button"
              className="btn btn-primary btn-lg"
              disabled={!tracks.length}
              onClick={() => playAll(tracks, 0).catch(() => undefined)}
            >
              <Play size={18} fill="currentColor" />
              播放全部
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-lg"
              disabled={!tracks.length}
              onClick={() => shufflePlay(tracks).catch(() => undefined)}
            >
              <Shuffle size={17} />
              随机播放
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-lg"
              disabled={!tracks.length}
              onClick={() => openDownloadDialog(tracks, data.name)}
            >
              <Download size={17} />
              下载全部
            </button>
            <button type="button" className="btn btn-secondary btn-lg" onClick={handleImport} disabled={importing}>
              {importing ? <Loader2 size={17} className="spin" /> : <FolderPlus size={17} />}
              收藏到我的歌单
            </button>
          </div>
        </div>
      </div>

      <div className="list-toolbar">
        <div className="list-toolbar-title">
          <h2>歌曲列表</h2>
          <span>
            {filter.trim() ? `筛选出 ${filtered.length} 首` : `共 ${tracks.length} 首`}
          </span>
        </div>
        <div className="list-filter">
          <Search size={15} />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="在歌单中筛选歌曲、歌手或专辑"
            aria-label="筛选歌曲"
          />
          {filter && (
            <button type="button" className="list-filter-clear" onClick={() => setFilter('')} aria-label="清空筛选">
              ×
            </button>
          )}
        </div>
      </div>

      <TrackList
        tracks={filtered}
        list={filtered}
        showAlbum
        showSource
        emptyText={filter.trim() ? '没有匹配的歌曲' : '这个歌单还没有歌曲'}
        emptyHint={filter.trim() ? '换个关键词试试' : undefined}
      />
    </div>
  )
}
