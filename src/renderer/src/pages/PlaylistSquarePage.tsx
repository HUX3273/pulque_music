import { useEffect, useRef, useState } from 'react'
import { LayoutGrid, Loader2, RefreshCw } from 'lucide-react'
import type { OnlinePlaylist } from '@shared/types'
import { useAppStore } from '@/store/app'
import { usePlayerStore } from '@/store/player'
import { toast } from '@/store/toast'
import { cn, safeError } from '@/lib/utils'
import { PlaylistCard } from '@/components/PlaylistCard'
import { CardGridSkeleton } from '@/components/Skeleton'
import { EmptyState } from '@/components/EmptyState'

const CATEGORIES = [
  '全部',
  '华语',
  '流行',
  '摇滚',
  '民谣',
  '电子',
  '说唱',
  '轻音乐',
  '爵士',
  '古典',
  '影视原声',
  '动漫',
  '游戏',
  '夜晚',
  '学习',
  '工作',
  '运动',
  '治愈'
]

const ORDERS = [
  { value: 'hot', label: '最热' },
  { value: 'new', label: '最新' }
]

export function PlaylistSquarePage() {
  const [cat, setCat] = useState('全部')
  const [order, setOrder] = useState('hot')
  const [playlists, setPlaylists] = useState<OnlinePlaylist[]>([])
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [error, setError] = useState('')
  const requestRef = useRef(0)
  const navigate = useAppStore((s) => s.navigate)
  const playAll = usePlayerStore((s) => s.playAll)

  const load = async (reset: boolean) => {
    const reqId = ++requestRef.current
    if (reset) {
      setLoading(true)
      setError('')
      setPlaylists([])
      setHasMore(false)
    } else {
      setLoadingMore(true)
    }
    try {
      const offset = reset ? 0 : playlists.length
      const res = await window.pulque.api.playlistSquare(cat, order, 24, offset)
      if (reqId !== requestRef.current) return
      if (reset) setPlaylists(res.playlists)
      else {
        setPlaylists((prev) => {
          const seen = new Set(prev.map((p) => p.id))
          return [...prev, ...(res.playlists as OnlinePlaylist[]).filter((p) => !seen.has(p.id))]
        })
      }
      setHasMore(Boolean(res.hasMore))
    } catch (err) {
      if (reqId !== requestRef.current) return
      if (reset) setError(safeError(err))
      else toast.error('加载更多失败', safeError(err))
    } finally {
      if (reqId === requestRef.current) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }

  useEffect(() => {
    load(true).catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cat, order])

  const playPlaylist = async (pl: OnlinePlaylist) => {
    try {
      const detail = await window.pulque.api.playlist(pl.id)
      if (!detail.tracks?.length) {
        toast.info('歌单暂无歌曲', detail.name)
        return
      }
      await playAll(detail.tracks, 0)
      toast.success('开始播放', `${detail.name} · ${detail.tracks.length} 首`)
    } catch (err) {
      toast.error('播放歌单失败', safeError(err))
    }
  }

  return (
    <div className="page square-page">
      <div className="page-head">
        <div>
          <h1 className="page-title">歌单广场</h1>
          <p className="page-subtitle">按心情与风格探索歌单，总有一张歌单适合此刻</p>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => load(true).catch(() => undefined)} disabled={loading}>
          <RefreshCw size={15} className={loading ? 'spin' : ''} />
          刷新
        </button>
      </div>

      <div className="square-filters">
        <div className="category-chips">
          {CATEGORIES.map((c) => (
            <button
              key={c}
              type="button"
              className={cn('category-chip', cat === c && 'active')}
              onClick={() => setCat(c)}
            >
              {c}
            </button>
          ))}
        </div>
        <div className="order-switch">
          {ORDERS.map((o) => (
            <button
              key={o.value}
              type="button"
              className={cn('order-btn', order === o.value && 'active')}
              onClick={() => setOrder(o.value)}
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>

      {loading && <CardGridSkeleton count={12} />}

      {!loading && error && (
        <EmptyState
          icon={<LayoutGrid size={30} />}
          title="歌单加载失败"
          description={error}
          action={
            <button type="button" className="btn btn-primary" onClick={() => load(true).catch(() => undefined)}>
              <RefreshCw size={16} />
              重试
            </button>
          }
        />
      )}

      {!loading && !error && playlists.length === 0 && (
        <EmptyState icon={<LayoutGrid size={30} />} title="这个分类暂时没有歌单" description="换一个分类看看吧" />
      )}

      {!loading && !error && playlists.length > 0 && (
        <>
          <div className="playlist-grid square-grid">
            {playlists.map((pl) => (
              <PlaylistCard
                key={pl.id}
                playlist={pl}
                onOpen={() => navigate({ name: 'playlist', id: pl.id, kind: 'online', title: pl.name, cover: pl.cover })}
                onPlay={() => playPlaylist(pl)}
              />
            ))}
          </div>
          {hasMore && (
            <div className="load-more-wrap">
              <button type="button" className="btn btn-secondary load-more-btn" onClick={() => load(false).catch(() => undefined)} disabled={loadingMore}>
                {loadingMore ? <Loader2 size={16} className="spin" /> : null}
                {loadingMore ? '正在加载…' : '加载更多歌单'}
              </button>
            </div>
          )}
          {!hasMore && <div className="list-end">已经到底啦 · 共 {playlists.length} 个歌单</div>}
        </>
      )}
    </div>
  )
}
