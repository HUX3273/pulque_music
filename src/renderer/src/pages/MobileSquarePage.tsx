import { useEffect, useMemo, useRef, useState } from 'react'
import { BarChart3, Loader2, MicVocal, Music2, ShoppingBag, Sparkles, X } from 'lucide-react'
import type { OnlinePlaylist, SearchArtist } from '@shared/types'
import { useAppStore } from '@/store/app'
import { usePlayerStore } from '@/store/player'
import { toast } from '@/store/toast'
import { cn, formatCount, safeError } from '@/lib/utils'
import { Cover } from '@/components/Cover'
import { QqLoading } from '@/components/QqLoading'
import { MobileQqHeader } from '@/components/MobileQqHeader'
import { InfiniteScrollTrigger } from '@/components/InfiniteScrollTrigger'
import { QqPlay, QqRefresh } from '@/components/QqIcons'
import { useHorizontalSwipe } from '@/lib/useHorizontalSwipe'

const CATEGORIES = ['全部', '华语', '流行', '摇滚', '民谣', '电子', '说唱', '轻音乐', '爵士', '古典', '影视原声', '动漫', '游戏', '夜晚', '学习', '工作', '运动', '治愈']

const STAFF_CARD_COLORS = ['#b7c84a', '#b07ad8', '#e0b04a', '#58aec9', '#d97b7b', '#6fc08a', '#8a8fe0', '#d18fc0']

interface MobileSquarePageProps {
  embedded?: boolean
  active?: boolean
}

interface BannerSlide {
  id: string
  name: string
  cover?: string | null
  kind: 'online' | 'chart'
  playCount?: number
  description?: string
}

export function MobileSquarePage({ embedded = false, active = true }: MobileSquarePageProps) {
  const navigate = useAppStore((s) => s.navigate)
  const setHomeTab = useAppStore((s) => s.setHomeTab)
  const playAll = usePlayerStore((s) => s.playAll)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const staffRef = useRef<HTMLElement | null>(null)
  const chartsRef = useRef<HTMLElement | null>(null)
  const pldRef = useRef<HTMLElement | null>(null)
  const bannerTrackRef = useRef<HTMLDivElement | null>(null)
  const bannerWrapRef = useRef<HTMLDivElement | null>(null)
  const bannerDragRef = useRef<{ x: number; y: number; dx: number; locked: boolean } | null>(null)
  const bannerTimerRef = useRef<number | null>(null)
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
  const [bannerIdx, setBannerIdx] = useState(0)
  const [entryFocus, setEntryFocus] = useState(0)
  const [artistSheet, setArtistSheet] = useState(false)
  const [artists, setArtists] = useState<SearchArtist[]>([])
  const [artistsLoading, setArtistsLoading] = useState(false)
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
    canNext: false,
    canPrev: true,
    onNext: () => undefined,
    onPrev: () => {
      setHomeTab('刷歌')
      navigate({ name: 'home' })
    },
    ignoreSelector: '.qq-square-cats, .qq-square-charts, .qq-square-banner, .qq-sp-cards, input'
  })

  useEffect(() => {
    if (!activated) return
    load(true).catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activated, cat, order])

  const bannerSlides: BannerSlide[] = useMemo(() => {
    const slides: BannerSlide[] = []
    const seen = new Set<string>()
    for (const c of charts) {
      const id = `chart:${c.id}`
      if (seen.has(id)) continue
      seen.add(id)
      slides.push({ id: c.id, name: c.name, cover: c.cover, kind: 'chart', playCount: c.playCount, description: c.updateFrequency || '实时热门榜单' })
    }
    for (const p of playlists) {
      const id = `online:${p.id}`
      if (seen.has(id) || slides.some((s) => s.id === p.id)) continue
      seen.add(id)
      slides.push({ id: p.id, name: p.name, cover: p.cover, kind: 'online', playCount: p.playCount, description: p.description || p.creator || '精选歌单' })
    }
    return slides.slice(0, 6)
  }, [charts, playlists])

  const slideCount = bannerSlides.length
  const safeBannerIdx = slideCount > 0 ? Math.min(bannerIdx, slideCount - 1) : 0

  const setBannerTransform = (offsetPx: number, idx: number, withTransition: boolean) => {
    const track = bannerTrackRef.current
    const width = bannerWrapRef.current?.clientWidth || 1
    if (!track) return
    track.style.transition = withTransition ? 'transform 0.42s cubic-bezier(0.22, 1, 0.36, 1)' : 'none'
    track.style.transform = `translate3d(${-idx * width + offsetPx}px, 0, 0)`
  }

  useEffect(() => {
    setBannerTransform(0, safeBannerIdx, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [safeBannerIdx, slideCount])

  // 自动轮播（手指按住时暂停）
  useEffect(() => {
    if (!activated || slideCount <= 1) return
    if (bannerTimerRef.current) window.clearInterval(bannerTimerRef.current)
    bannerTimerRef.current = window.setInterval(() => {
      if (bannerDragRef.current) return
      setBannerIdx((v) => (v + 1) % slideCount)
    }, 4200)
    return () => {
      if (bannerTimerRef.current) window.clearInterval(bannerTimerRef.current)
      bannerTimerRef.current = null
    }
  }, [activated, slideCount])

  const onBannerTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0]
    bannerDragRef.current = { x: t.clientX, y: t.clientY, dx: 0, locked: false }
    setBannerTransform(0, safeBannerIdx, false)
  }
  const onBannerTouchMove = (e: React.TouchEvent) => {
    const st = bannerDragRef.current
    if (!st) return
    const t = e.touches[0]
    const dx = t.clientX - st.x
    const dy = t.clientY - st.y
    if (!st.locked) {
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return
      st.locked = Math.abs(dx) >= Math.abs(dy)
    }
    if (!st.locked) return
    if (e.cancelable) e.preventDefault()
    st.dx = dx
    let realDx = dx
    if ((safeBannerIdx === 0 && dx > 0) || (safeBannerIdx === slideCount - 1 && dx < 0)) realDx = dx * 0.32
    setBannerTransform(realDx, safeBannerIdx, false)
  }
  const onBannerTouchEnd = () => {
    const st = bannerDragRef.current
    bannerDragRef.current = null
    if (!st) return
    const width = bannerWrapRef.current?.clientWidth || 1
    const threshold = Math.max(36, width * 0.16)
    if (st.locked && Math.abs(st.dx) > threshold && slideCount > 1) {
      const dir = st.dx < 0 ? 1 : -1
      setBannerIdx((safeBannerIdx + dir + slideCount) % slideCount)
    } else {
      setBannerTransform(0, safeBannerIdx, true)
    }
  }

  const openPlaylist = (pl: OnlinePlaylist | BannerSlide, kind?: 'online' | 'chart') => {
    const k = kind || ('kind' in pl ? pl.kind : 'online')
    navigate({ name: 'playlist', id: pl.id, kind: k, title: pl.name, cover: pl.cover || null })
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

  const scrollTo = (ref: React.RefObject<HTMLElement | null>) => {
    ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const openArtists = async () => {
    setArtistSheet(true)
    if (artists.length) return
    setArtistsLoading(true)
    try {
      const res = await window.pulque.api.searchArtists('华语', 1, 18)
      const list = ((res as any)?.artists || (res as any)?.items || res || []) as SearchArtist[]
      setArtists(Array.isArray(list) ? list.slice(0, 18) : [])
    } catch {
      setArtists([])
    } finally {
      setArtistsLoading(false)
    }
  }

  const entryClick = (key: string) => {
    if (key === 'singer') {
      openArtists().catch(() => undefined)
    } else if (key === 'chart') {
      setEntryFocus(0)
      scrollTo(chartsRef)
    } else if (key === 'playlist') {
      setEntryFocus(1)
      scrollTo(pldRef)
    } else if (key === 'star') {
      setEntryFocus(0)
      scrollTo(staffRef)
    } else {
      toast.info('商城', '周边商城正在筹备中，敬请期待')
    }
  }

  const staffCards = playlists.slice(0, 8)

  return (
    <div className={`qq-subpage qq-square-page qq-square-v2${embedded ? ' qq-embed' : ''}`} ref={rootRef}>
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

      {/* 顶部大圆角 Banner 轮播 */}
      {bannerSlides.length > 0 && (
        <div
          className="qq-square-banner"
          ref={bannerWrapRef}
          onTouchStart={onBannerTouchStart}
          onTouchMove={onBannerTouchMove}
          onTouchEnd={onBannerTouchEnd}
          onTouchCancel={onBannerTouchEnd}
        >
          <div className="qq-square-banner-track" ref={bannerTrackRef}>
            {bannerSlides.map((s) => (
              <button key={`${s.kind}:${s.id}`} type="button" className="qq-square-banner-slide" onClick={() => openPlaylist(s, s.kind)}>
                <Cover src={s.cover} seed={s.name} className="qq-square-banner-cover" />
                <span className="qq-square-banner-title">{s.name}</span>
              </button>
            ))}
          </div>
          {slideCount > 1 && (
            <div className="qq-square-banner-dots">
              {bannerSlides.map((s, i) => (
                <i key={`${s.kind}:${s.id}`} className={i === safeBannerIdx ? 'active' : ''} />
              ))}
            </div>
          )}
        </div>
      )}

      {/* 5 个入口：歌手 / 排行 / 歌单 / 星光 / 商城 */}
      <div className="qq-square-entries">
        <button type="button" className="qq-square-entry" onClick={() => entryClick('singer')}>
          <MicVocal size={26} strokeWidth={1.8} />
          <span>歌手</span>
        </button>
        <button type="button" className="qq-square-entry" onClick={() => entryClick('chart')}>
          <BarChart3 size={26} strokeWidth={1.8} />
          <span>排行</span>
        </button>
        <button type="button" className="qq-square-entry" onClick={() => entryClick('playlist')}>
          <Music2 size={26} strokeWidth={1.8} />
          <span>歌单</span>
        </button>
        <button type="button" className="qq-square-entry" onClick={() => entryClick('star')}>
          <Sparkles size={26} strokeWidth={1.8} />
          <span>星光</span>
        </button>
        <button type="button" className="qq-square-entry" onClick={() => entryClick('mall')}>
          <ShoppingBag size={26} strokeWidth={1.8} />
          <span>商城</span>
        </button>
      </div>
      <div className="qq-square-page-dots">
        <i className={entryFocus === 0 ? 'active' : ''} />
        <i className={entryFocus === 1 ? 'active' : ''} />
      </div>

      {/* Staff Picks 编辑甄选 */}
      {staffCards.length > 0 && (
        <section className="qq-square-section qq-square-staff" ref={staffRef as any}>
          <div className="qq-square-staff-head">
            <h2>Staff Picks 编辑甄选</h2>
          </div>
          <div className="qq-sp-cards">
            {staffCards.map((pl, idx) => (
              <button
                key={pl.id}
                type="button"
                className="qq-sp-card"
                style={{ animationDelay: `${Math.min(idx, 6) * 40}ms` }}
                onClick={() => openPlaylist(pl)}
              >
                <div className="qq-sp-card-cover">
                  <Cover src={pl.cover} seed={pl.name} />
                  <span className="qq-sp-play" role="button" aria-label="播放" onClick={(e) => { e.stopPropagation(); playPlaylist(pl).catch(() => undefined) }}>
                    {busyId === pl.id ? <Loader2 size={14} className="spin" /> : <QqPlay size={14} />}
                  </span>
                </div>
                <div className="qq-sp-card-body" style={{ background: STAFF_CARD_COLORS[idx % STAFF_CARD_COLORS.length] }}>
                  <strong>{pl.name}</strong>
                  <em>#活动</em>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {charts.length > 0 && (
        <section className="qq-square-section" ref={chartsRef as any}>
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

      <section className="qq-square-section" ref={pldRef as any}>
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
          active || !embedded ? (
            <div className="qq-square-loading-wrap">
              <QqLoading compact label="正在载入歌单…" />
            </div>
          ) : (
            <div className="qq-square-loading-wrap">
              <QqLoading compact label="正在载入…" />
            </div>
          )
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

      {artistSheet && (
        <div className="qq-listen-sheet-backdrop" onClick={() => setArtistSheet(false)}>
          <div className="qq-listen-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="qq-listen-sheet-head">
              <h3>热门歌手</h3>
              <button type="button" onClick={() => setArtistSheet(false)} aria-label="关闭"><X size={18} /></button>
            </div>
            {artistsLoading ? (
              <div className="qq-listen-sheet-state"><QqLoading compact label="正在载入歌手…" /></div>
            ) : artists.length === 0 ? (
              <div className="qq-listen-sheet-state">暂未获取到歌手，请稍后再试</div>
            ) : (
              <div className="qq-artist-grid">
                {artists.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    className="qq-artist-cell"
                    onClick={() => {
                      setArtistSheet(false)
                      navigate({ name: 'artist', id: a.id, title: a.name })
                    }}
                  >
                    <Cover src={a.pic} seed={a.name} className="qq-artist-avatar" />
                    <strong>{a.name}</strong>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}