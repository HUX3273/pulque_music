import { useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { OnlinePlaylist } from '@shared/types'
import { useAppStore } from '@/store/app'
import { usePlayerStore } from '@/store/player'
import { toast } from '@/store/toast'
import { cn, formatCount, safeError } from '@/lib/utils'
import { Cover } from '@/components/Cover'
import { MobileQqHeader } from '@/components/MobileQqHeader'
import { InfiniteScrollTrigger } from '@/components/InfiniteScrollTrigger'
import { QqPlay, QqRefresh } from '@/components/QqIcons'
import { useHorizontalSwipe } from '@/lib/useHorizontalSwipe'

const CATEGORIES = ['全部', '华语', '流行', '摇滚', '民谣', '电子', '说唱', '轻音乐', '爵士', '古典', '影视原声', '动漫', '游戏', '夜晚', '学习', '工作', '运动', '治愈']

interface MobileSquarePageProps {
  embedded?: boolean
  active?: boolean
}

export function MobileSquarePage({ embedded = false, active = true }: MobileSquarePageProps) {
  const navigate = useAppStore((s) => s.navigate)
  const setHomeTab = useAppStore((s) => s.setHomeTab)
  const playAll = usePlayerStore((s) => s.playAll)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [activated, setActivated] = useState(!embedded || active)
  const [cat, setCat] = useState('全部')
  const [order, setOrder] = useState<'hot' | 'new'>('hot')
  const [playlists, setPlaylists] = useState<OnlinePlaylist[]>([])
  const [charts, setCharts] = useState<OnlinePlaylist[]>([])
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [error, setError] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const requestRef = useRef(0)

  const loadCharts = async () => {
    try {
      const list = await window.pulque.api.charts()
      setCharts((list || []).slice(0, 6))
    } catch {
      // charts are optional
    }
  }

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
      if (reset) setPlaylists(res.playlists || [])
      else {
        setPlaylists((prev) => {
          const seen = new Set(prev.map((p) => p.id))
          return [...prev, ...((res.playlists || []) as OnlinePlaylist[]).filter((p) => !seen.has(p.id))]
        })
      }
      setHasMore(Boolean(res.hasMore) && (res.playlists || []).length > 0)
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
    if (active) setActivated(true)
  }, [active])

  useEffect(() => {
    if (!activated) return
    setHomeTab('乐馆')
    loadCharts().catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activated])

  useHorizontalSwipe(rootRef, {
    enabled: !embedded,
    canNext: true,
    canPrev: true,
    onNext: () => navigate({ name: 'listen' }),
    onPrev: () => {
      setHomeTab('刷歌')
      navigate({ name: 'home' })
    },
    ignoreSelector: '.qq-square-cats, .qq-square-charts, input'
  })

  useEffect(() => {
    if (!activated) return
    load(true).catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activated, cat, order])

  const openPlaylist = (pl: OnlinePlaylist, kind: 'online' | 'chart' = 'online') => {
    navigate({ name: 'playlist', id: pl.id, kind, title: pl.name, cover: pl.cover || null })
  }

  const playPlaylist = async (pl: OnlinePlaylist) => {
    if (busyId) return
    setBusyId(pl.id)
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
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className={`qq-subpage qq-square-page${embedded ? ' qq-embed' : ''}`} ref={rootRef}>
      {!embedded && (
        <MobileQqHeader
          title="乐馆"
          right={
            <button
              type="button"
              className="qq-square-refresh"
              onClick={() => {
                loadCharts().catch(() => undefined)
                load(true).catch(() => undefined)
              }}
              aria-label="刷新"
            >
              <QqRefresh size={19} className={loading ? 'spin' : ''} />
            </button>
          }
        />
      )}

      {charts.length > 0 && (
        <section className="qq-square-section">
          <div className="qq-square-section-head">
            <h2>排行榜</h2>
            <span>实时热门榜单</span>
          </div>
          <div className="qq-square-charts">
            {charts.map((c, i) => (
              <button key={c.id} type="button" className="qq-square-chart-card" onClick={() => openPlaylist(c, 'chart')}>
                <Cover src={c.cover} seed={c.name} className="qq-square-chart-cover" />
                <div className="qq-square-chart-rank">{String(i + 1).padStart(2, '0')}</div>
                <strong>{c.name}</strong>
                <span>{formatCount(c.playCount)} 次播放</span>
              </button>
            ))}
          </div>
        </section>
      )}

      <section className="qq-square-section">
        <div className="qq-square-section-head">
          <h2>精选歌单</h2>
          <div className="qq-square-order">
            <button type="button" className={cn(order === 'hot' && 'active')} onClick={() => setOrder('hot')}>最热</button>
            <button type="button" className={cn(order === 'new' && 'active')} onClick={() => setOrder('new')}>最新</button>
          </div>
        </div>
        <div className="qq-square-cats">
          {CATEGORIES.map((c) => (
            <button key={c} type="button" className={cn('qq-square-cat', cat === c && 'active')} onClick={() => setCat(c)}>
              {c}
            </button>
          ))}
        </div>

        {loading ? (
          <div className="qq-square-loading">
            <Loader2 size={22} className="spin" />
            <span>正在加载歌单…</span>
          </div>
        ) : error ? (
          <div className="qq-square-empty">
            <p>歌单加载失败：{error}</p>
            <button type="button" className="qq-square-retry" onClick={() => load(true).catch(() => undefined)}>重新加载</button>
          </div>
        ) : playlists.length === 0 ? (
          <div className="qq-square-empty"><p>这个分类暂时没有歌单</p></div>
        ) : (
          <>
            <div className="qq-square-grid">
              {playlists.map((pl, idx) => (
                <div key={pl.id} className="qq-square-card" style={{ animationDelay: `${Math.min(idx, 8) * 24}ms` }}>
                  <button type="button" className="qq-square-cover-btn" onClick={() => openPlaylist(pl)}>
                    <Cover src={pl.cover} seed={pl.name} className="qq-square-cover" />
                    <span className="qq-square-plays">{formatCount(pl.playCount)}</span>
                    <span
                      className="qq-square-play"
                      role="button"
                      aria-label="播放"
                      onClick={(e) => {
                        e.stopPropagation()
                        playPlaylist(pl).catch(() => undefined)
                      }}
                    >
                      {busyId === pl.id ? <Loader2 size={15} className="spin" /> : <QqPlay size={15} />}
                    </span>
                  </button>
                  <button type="button" className="qq-square-title" onClick={() => openPlaylist(pl)}>{pl.name}</button>
                  <span className="qq-square-desc">{pl.description || pl.creator || '精选歌单'}</span>
                </div>
              ))}
            </div>
            <InfiniteScrollTrigger
              hasMore={hasMore}
              loading={loadingMore}
              onLoadMore={() => {
                if (loadingMore || loading || !hasMore) return
                load(false).catch(() => undefined)
              }}
              endText={`已经到底啦 · 共 ${playlists.length} 个歌单`}
            />
          </>
        )}
      </section>
    </div>
  )
}
