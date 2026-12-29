import { useEffect, useState } from 'react'
import { Compass, Headphones, ListMusic, Loader2, Play, RefreshCw, Sparkles, TrendingUp } from 'lucide-react'
import type { HomeData, OnlinePlaylist } from '@shared/types'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { toast } from '@/store/toast'
import { formatCount, getGreeting, safeError } from '@/lib/utils'
import { Cover } from '@/components/Cover'

let mobileHomeCache: HomeData | null = null

export function MobileHomePage() {
  const [data, setData] = useState<HomeData | null>(mobileHomeCache)
  const [loading, setLoading] = useState(!mobileHomeCache)
  const [busyId, setBusyId] = useState<string | null>(null)
  const navigate = useAppStore((s) => s.navigate)
  const playAll = usePlayerStore((s) => s.playAll)
  const playTrack = usePlayerStore((s) => s.playTrack)
  const history = useLibraryStore((s) => s.history)

  const load = async (force = false) => {
    if (!force && mobileHomeCache) return
    setLoading(!mobileHomeCache)
    try {
      const d = await window.pulque.api.home(force)
      mobileHomeCache = d
      setData(d)
    } catch (err) {
      toast.error('首页加载失败', safeError(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load().catch(() => undefined)
  }, [])

  const playPlaylist = async (pl: OnlinePlaylist) => {
    if (busyId) return
    setBusyId(pl.id)
    try {
      const full = await window.pulque.api.playlist(pl.id)
      if (!full.tracks?.length) {
        toast.info('歌单暂无歌曲', full.name)
        return
      }
      await playAll(full.tracks, 0)
      toast.success('开始播放', `${full.name} · ${full.tracks.length} 首`)
    } catch (err) {
      toast.error('播放歌单失败', safeError(err))
    } finally {
      setBusyId(null)
    }
  }

  const openPlaylist = (pl: OnlinePlaylist) => {
    navigate({ name: 'playlist', id: pl.id, kind: 'online', title: pl.name, cover: pl.cover })
  }

  const recommended = data?.recommended || []
  const charts = data?.charts || []

  return (
    <div className="mobile-page mobile-home">
      <div className="mobile-home-head">
        <div>
          <h1>{getGreeting()}，听点什么</h1>
          <p>{new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })}</p>
        </div>
        <button type="button" className="mobile-icon-btn" onClick={() => load(true).catch(() => undefined)} aria-label="刷新">
          <RefreshCw size={18} className={loading ? 'spin' : ''} />
        </button>
      </div>

      <div className="mobile-quick-grid">
        <button
          type="button"
          className="mobile-quick-item"
          onClick={() => recommended[0] && playPlaylist(recommended[0])}
        >
          <span className="mobile-quick-icon accent"><Sparkles size={22} /></span>
          <span>每日推荐</span>
        </button>
        <button type="button" className="mobile-quick-item" onClick={() => navigate({ name: 'charts' })}>
          <span className="mobile-quick-icon"><TrendingUp size={22} /></span>
          <span>排行榜</span>
        </button>
        <button type="button" className="mobile-quick-item" onClick={() => navigate({ name: 'square' })}>
          <span className="mobile-quick-icon"><ListMusic size={22} /></span>
          <span>歌单广场</span>
        </button>
        <button type="button" className="mobile-quick-item" onClick={() => navigate({ name: 'local' })}>
          <span className="mobile-quick-icon"><Headphones size={22} /></span>
          <span>本地音乐</span>
        </button>
      </div>

      {loading && !data && (
        <div className="mobile-home-loading">
          <Loader2 size={22} className="spin" />
          <span>正在加载好音乐…</span>
        </div>
      )}

      {history.length > 0 && (
        <section className="mobile-section">
          <div className="mobile-section-head">
            <h2>最近播放</h2>
            <button type="button" onClick={() => navigate({ name: 'history' })}>全部</button>
          </div>
          <div className="mobile-recent-row">
            {history.slice(0, 10).map((entry) => (
              <button
                key={entry.id}
                type="button"
                className="mobile-recent-item"
                onClick={() => playTrack(entry.track, history.map((h) => h.track)).catch(() => undefined)}
              >
                <Cover src={entry.track.pic} seed={entry.track.name} size={92} radius={14} />
                <span>{entry.track.name}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {recommended.length > 0 && (
        <section className="mobile-section">
          <div className="mobile-section-head">
            <h2>推荐歌单</h2>
            <button type="button" onClick={() => load(true).catch(() => undefined)}>换一批</button>
          </div>
          <div className="mobile-playlist-grid">
            {recommended.slice(0, 6).map((pl) => (
              <div key={pl.id} className="mobile-playlist-card" onClick={() => openPlaylist(pl)}>
                <div className="mobile-playlist-cover">
                  <Cover src={pl.cover} seed={pl.name} />
                  <span className="mobile-playlist-count">
                    <Headphones size={11} />
                    {formatCount(pl.playCount)}
                  </span>
                  <button
                    type="button"
                    className="mobile-playlist-play"
                    onClick={(e) => {
                      e.stopPropagation()
                      playPlaylist(pl).catch(() => undefined)
                    }}
                    aria-label="播放歌单"
                  >
                    {busyId === pl.id ? <Loader2 size={16} className="spin" /> : <Play size={16} fill="currentColor" />}
                  </button>
                </div>
                <div className="mobile-playlist-name">{pl.name}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      {charts.length > 0 && (
        <section className="mobile-section">
          <div className="mobile-section-head">
            <h2>热门榜单</h2>
            <button type="button" onClick={() => navigate({ name: 'charts' })}>全部</button>
          </div>
          <div className="mobile-chart-list">
            {charts.slice(0, 3).map((chart) => (
              <div
                key={chart.id}
                className="mobile-chart-card"
                onClick={() => navigate({ name: 'playlist', id: chart.id, kind: 'chart', title: chart.name, cover: chart.cover })}
              >
                <Cover src={chart.cover} seed={chart.name} size={64} radius={14} />
                <div className="mobile-chart-info">
                  <div className="mobile-chart-name">{chart.name}</div>
                  <div className="mobile-chart-tracks">
                    {(chart.topTracks || []).slice(0, 3).map((t, i) => (
                      <span key={`${t.name}-${i}`}>{i + 1}. {t.name}</span>
                    ))}
                  </div>
                </div>
                <button
                  type="button"
                  className="mobile-chart-play"
                  onClick={(e) => {
                    e.stopPropagation()
                    playPlaylist(chart).catch(() => undefined)
                  }}
                  aria-label="播放榜单"
                >
                  <Play size={16} fill="currentColor" />
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {!loading && !data && (
        <div className="mobile-empty">
          <Compass size={28} />
          <p>暂时没有加载到内容</p>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => load(true).catch(() => undefined)}>
            重新加载
          </button>
        </div>
      )}
    </div>
  )
}
