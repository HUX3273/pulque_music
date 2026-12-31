import { useEffect, useMemo, useState } from 'react'
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Clock,
  Headphones,
  Loader2,
  Music2,
  Play,
  RefreshCw,
  Sparkles,
  TrendingUp
} from 'lucide-react'
import type { HomeData, OnlinePlaylist } from '@shared/types'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { toast } from '@/store/toast'
import { cn, formatCount, formatDuration, getGreeting, safeError } from '@/lib/utils'
import { Cover } from '@/components/Cover'
import { PlaylistCard } from '@/components/PlaylistCard'
import { SectionHeader } from '@/components/SectionHeader'
import { CardGridSkeleton, Skeleton } from '@/components/Skeleton'
import { EmptyState } from '@/components/EmptyState'

let homeCache: HomeData | null = null

export function HomePage() {
  const [data, setData] = useState<HomeData | null>(homeCache)
  const [loading, setLoading] = useState(!homeCache)
  const [error, setError] = useState('')
  const [slide, setSlide] = useState(0)
  const [heroBusyId, setHeroBusyId] = useState<string | null>(null)
  const [hovering, setHovering] = useState(false)

  const navigate = useAppStore((s) => s.navigate)
  const playAll = usePlayerStore((s) => s.playAll)
  const playTrack = usePlayerStore((s) => s.playTrack)
  const history = useLibraryStore((s) => s.history)

  const load = async (force = false) => {
    if (!force && homeCache) return
    setLoading(!homeCache)
    setError('')
    try {
      const d = await window.pulque.api.home(force)
      homeCache = d
      setData(d)
      setSlide(0)
    } catch (err) {
      setError(safeError(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load().catch(() => undefined)
  }, [])

  const slides = useMemo(() => data?.recommended.slice(0, 5) || [], [data])

  useEffect(() => {
    if (slides.length < 2 || hovering) return
    const timer = window.setInterval(() => {
      setSlide((s) => (s + 1) % slides.length)
    }, 6500)
    return () => window.clearInterval(timer)
  }, [slides.length, hovering])

  const playOnlinePlaylist = async (id: string, title?: string) => {
    try {
      const pl = await window.pulque.api.playlist(id)
      if (!pl.tracks?.length) {
        toast.info('歌单暂无歌曲', pl.name)
        return
      }
      await playAll(pl.tracks, 0)
      toast.success('开始播放', `${pl.name} · ${pl.tracks.length} 首`)
    } catch (err) {
      toast.error('播放歌单失败', safeError(err))
    }
  }

  const handleHeroPlay = async (pl: OnlinePlaylist) => {
    if (heroBusyId) return
    setHeroBusyId(pl.id)
    try {
      await playOnlinePlaylist(pl.id, pl.name)
    } finally {
      setHeroBusyId(null)
    }
  }

  const openPlaylist = (pl: OnlinePlaylist) => {
    navigate({ name: 'playlist', id: pl.id, kind: 'online', title: pl.name, cover: pl.cover })
  }

  const dateText = new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })

  if (loading && !data) {
    return (
      <div className="page home-page">
        <div className="page-head">
          <div>
            <Skeleton width={180} height={30} />
            <Skeleton width={260} height={14} style={{ marginTop: 12 }} />
          </div>
        </div>
        <Skeleton height={300} radius={24} />
        <div style={{ marginTop: 34 }}>
          <Skeleton width={140} height={22} />
          <div style={{ marginTop: 18 }}>
            <CardGridSkeleton count={10} />
          </div>
        </div>
      </div>
    )
  }

  if (error && !data) {
    return (
      <div className="page home-page">
        <EmptyState
          icon={<Music2 size={30} />}
          title="首页内容加载失败"
          description={error}
          action={
            <button type="button" className="btn btn-primary" onClick={() => load(true).catch(() => undefined)}>
              <RefreshCw size={16} />
              重新加载
            </button>
          }
        />
      </div>
    )
  }

  if (!data) return null

  return (
    <div className="page home-page">
      <div className="page-head">
        <div>
          <h1 className="page-greeting">{getGreeting()}，欢迎回到PQ音乐</h1>
          <p className="page-subtitle">{dateText} · 让每一首歌，都有归处</p>
        </div>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => load(true).catch(() => undefined)}
          disabled={loading}
        >
          <RefreshCw size={15} className={loading ? 'spin' : ''} />
          刷新
        </button>
      </div>

      {slides.length > 0 && (
        <section
          className="hero"
          onMouseEnter={() => setHovering(true)}
          onMouseLeave={() => setHovering(false)}
        >
          {slides.map((pl, i) => (
            <div key={pl.id} className={cn('hero-slide', i === slide && 'active')} aria-hidden={i !== slide}>
              <div
                className="hero-backdrop"
                style={pl.cover ? { backgroundImage: `url("${pl.cover}")` } : undefined}
              />
              <div className="hero-gradient" />
              <div className="hero-content">
                <div className="hero-badge">
                  <Sparkles size={14} />
                  今日精选 · 为你推荐
                </div>
                <h2 title={pl.name}>{pl.name}</h2>
                <p>{pl.description || '从海量歌单中精心挑选，陪你度过此刻的每一分钟。'}</p>
                <div className="hero-stats">
                  <span>
                    <Headphones size={15} />
                    {formatCount(pl.playCount)} 次播放
                  </span>
                  <span>
                    <Music2 size={15} />
                    {pl.trackCount || 0} 首歌曲
                  </span>
                </div>
                <div className="hero-actions">
                  <button
                    type="button"
                    className="btn btn-primary btn-lg"
                    onClick={() => handleHeroPlay(pl)}
                    disabled={Boolean(heroBusyId)}
                  >
                    {heroBusyId === pl.id ? (
                      <Loader2 size={18} className="spin" />
                    ) : (
                      <Play size={18} fill="currentColor" />
                    )}
                    立即播放
                  </button>
                  <button type="button" className="btn btn-glass btn-lg" onClick={() => openPlaylist(pl)}>
                    查看歌单
                    <ArrowRight size={17} />
                  </button>
                </div>
              </div>
              <div className="hero-art" onClick={() => openPlaylist(pl)}>
                <div className="hero-disc" />
                <Cover src={pl.cover} seed={pl.name} className="hero-cover" />
              </div>
            </div>
          ))}
          {slides.length > 1 && (
            <>
              <button
                type="button"
                className="hero-arrow left"
                onClick={() => setSlide((s) => (s - 1 + slides.length) % slides.length)}
                aria-label="上一张"
              >
                <ChevronLeft size={20} />
              </button>
              <button
                type="button"
                className="hero-arrow right"
                onClick={() => setSlide((s) => (s + 1) % slides.length)}
                aria-label="下一张"
              >
                <ChevronRight size={20} />
              </button>
              <div className="hero-dots">
                {slides.map((pl, i) => (
                  <button
                    key={pl.id}
                    type="button"
                    className={cn('hero-dot', i === slide && 'active')}
                    onClick={() => setSlide(i)}
                    aria-label={`第 ${i + 1} 张`}
                  />
                ))}
              </div>
            </>
          )}
        </section>
      )}

      {history.length > 0 && (
        <section className="home-section">
          <SectionHeader
            title="最近播放"
            subtitle="继续聆听你刚刚听过的旋律"
            actionLabel="查看全部"
            onAction={() => navigate({ name: 'history' })}
            icon={<Clock size={20} />}
          />
          <div className="recent-row">
            {history.slice(0, 8).map((entry) => (
              <button
                key={entry.id}
                type="button"
                className="recent-card"
                onClick={() =>
                  playTrack(
                    entry.track,
                    history.map((h) => h.track)
                  ).catch(() => undefined)
                }
              >
                <div className="recent-cover-wrap">
                  <Cover src={entry.track.pic} track={entry.track} seed={entry.track.name} className="recent-cover" />
                  <span className="recent-play">
                    <Play size={16} fill="currentColor" />
                  </span>
                </div>
                <div className="recent-title">{entry.track.name}</div>
                <div className="recent-artist">{entry.track.artist.join(' / ')}</div>
              </button>
            ))}
          </div>
        </section>
      )}

      {data.recommended.length > 0 && (
        <section className="home-section">
          <SectionHeader
            title="推荐歌单"
            subtitle="根据你的口味，每日更新"
            actionLabel="换一批"
            onAction={() => load(true).catch(() => undefined)}
            icon={<Sparkles size={20} />}
          />
          <div className="playlist-grid">
            {data.recommended.map((pl) => (
              <PlaylistCard
                key={pl.id}
                playlist={pl}
                onOpen={() => openPlaylist(pl)}
                onPlay={() => playOnlinePlaylist(pl.id, pl.name)}
              />
            ))}
          </div>
        </section>
      )}

      {data.charts.length > 0 && (
        <section className="home-section">
          <SectionHeader
            title="热门榜单"
            subtitle="网易云官方榜单，每日更新"
            actionLabel="全部榜单"
            onAction={() => navigate({ name: 'charts' })}
            icon={<TrendingUp size={20} />}
          />
          <div className="chart-grid">
            {data.charts.map((chart) => (
              <div
                key={chart.id}
                className="chart-card"
                role="button"
                tabIndex={0}
                onClick={() => navigate({ name: 'playlist', id: chart.id, kind: 'chart', title: chart.name, cover: chart.cover })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') navigate({ name: 'playlist', id: chart.id, kind: 'chart', title: chart.name, cover: chart.cover })
                }}
              >
                <div className="chart-card-top">
                  <Cover src={chart.cover} seed={chart.name} size={86} radius={16} />
                  <div className="chart-card-info">
                    <div className="chart-card-name">{chart.name}</div>
                    <div className="chart-card-freq">{chart.updateFrequency || '持续更新'}</div>
                    <button
                      type="button"
                      className="chart-play-btn"
                      onClick={(e) => {
                        e.stopPropagation()
                        playOnlinePlaylist(chart.id, chart.name)
                      }}
                    >
                      <Play size={14} fill="currentColor" />
                      播放榜单
                    </button>
                  </div>
                </div>
                <div className="chart-tracks">
                  {(chart.topTracks || []).slice(0, 3).map((t, i) => (
                    <div key={`${t.name}-${i}`} className="chart-track">
                      <span className={cn('chart-track-index', i === 0 && 'top')}>{i + 1}</span>
                      <span className="chart-track-name">{t.name}</span>
                      <span className="chart-track-artist">{t.artist}</span>
                    </div>
                  ))}
                  {(!chart.topTracks || !chart.topTracks.length) && (
                    <div className="chart-track-empty">点击查看完整榜单</div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {data.hotPlaylists.length > 0 && (
        <section className="home-section">
          <SectionHeader
            title="精选歌单"
            subtitle="发现更多好音乐"
            actionLabel="歌单广场"
            onAction={() => navigate({ name: 'square' })}
            icon={<Music2 size={20} />}
          />
          <div className="playlist-grid">
            {data.hotPlaylists.map((pl) => (
              <PlaylistCard
                key={pl.id}
                playlist={pl}
                onOpen={() => openPlaylist(pl)}
                onPlay={() => playOnlinePlaylist(pl.id, pl.name)}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
