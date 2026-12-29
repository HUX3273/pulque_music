import { useEffect, useMemo, useRef, useState } from 'react'
import { Headphones, Heart, Leaf, Loader2, Play, RefreshCw, X } from 'lucide-react'
import type { HomeData, OnlinePlaylist, Track } from '@shared/types'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { toast } from '@/store/toast'
import { formatCount, safeError, sourceLabel } from '@/lib/utils'
import { Cover } from '@/components/Cover'

let mobileHomeCache: HomeData | null = null

function readHomeCache(): HomeData | null {
  if (mobileHomeCache) return mobileHomeCache
  try {
    const raw = localStorage.getItem('qiyin_home_cache')
    if (!raw) return null
    const parsed = JSON.parse(raw) as { at?: number; data?: HomeData }
    if (parsed?.data && parsed.at && Date.now() - parsed.at < 30 * 60_000) {
      mobileHomeCache = parsed.data
      return parsed.data
    }
  } catch {
    // ignore
  }
  return null
}

const HOME_TABS = ['推荐', '刷歌', '乐馆', '听书', 'AI作歌']

export function MobileHomePage() {
  const initialDataRef = useRef<HomeData | null>(readHomeCache())
  const [data, setData] = useState<HomeData | null>(initialDataRef.current)
  const [loading, setLoading] = useState(!initialDataRef.current)
  const [refreshing, setRefreshing] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState('推荐')
  const [hidePrograms, setHidePrograms] = useState(false)
  const [tracksByPl, setTracksByPl] = useState<Record<string, Track[]>>({})
  const fetchedRef = useRef<Set<string>>(new Set())
  const navigate = useAppStore((s) => s.navigate)
  const playAll = usePlayerStore((s) => s.playAll)
  const playTrack = usePlayerStore((s) => s.playTrack)
  const shufflePlay = usePlayerStore((s) => s.shufflePlay)
  const favorites = useLibraryStore((s) => s.favorites)
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite)
  const history = useLibraryStore((s) => s.history)

  const load = async (force = false) => {
    if (!force && mobileHomeCache) return
    if (force) setRefreshing(true)
    else setLoading(!mobileHomeCache)
    try {
      const d = await window.pulque.api.home(force)
      mobileHomeCache = d
      try {
        localStorage.setItem('qiyin_home_cache', JSON.stringify({ at: Date.now(), data: d }))
      } catch {
        // ignore
      }
      setData(d)
    } catch (err) {
      toast.error('首页加载失败', safeError(err))
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }

  useEffect(() => {
    if (initialDataRef.current) load(true).catch(() => undefined)
    else load().catch(() => undefined)
  }, [])

  const recommended = data?.recommended || []
  const charts = data?.charts || []

  useEffect(() => {
    if (!data) return
    const ids = [...data.recommended.slice(0, 3).map((p) => p.id), ...data.charts.slice(0, 2).map((p) => p.id)]
    let cancelled = false
    for (const id of ids) {
      if (fetchedRef.current.has(id)) continue
      fetchedRef.current.add(id)
      window.pulque.api
        .playlist(id)
        .then((full) => {
          if (cancelled) return
          setTracksByPl((prev) => ({ ...prev, [id]: full.tracks || [] }))
        })
        .catch(() => undefined)
    }
    return () => {
      cancelled = true
    }
  }, [data])

  const cards = useMemo(() => {
    const list = [...recommended.slice(0, 3)]
    if (list.length < 3) {
      for (const c of charts) {
        if (list.length >= 3) break
        if (!list.some((p) => p.id === c.id)) list.push(c)
      }
    }
    return list.slice(0, 3)
  }, [recommended, charts])

  const forYouTracks = recommended[0] ? tracksByPl[recommended[0].id] || [] : []
  const redTracks = useMemo(() => {
    const pool: Track[] = []
    const seen = new Set<string>()
    const push = (t: Track | undefined | null) => {
      if (!t) return
      const key = `${t.source}:${t.id}`
      if (seen.has(key)) return
      seen.add(key)
      pool.push(t)
    }
    for (const t of favorites) push(t)
    for (const h of history) push(h.track)
    for (const t of forYouTracks) push(t)
    return pool.slice(0, 9)
  }, [favorites, history, forYouTracks])

  const redColumns = useMemo(() => {
    const cols: Track[][] = []
    for (let i = 0; i < redTracks.length; i += 3) cols.push(redTracks.slice(i, i + 3))
    return cols
  }, [redTracks])

  const programs = useMemo(() => {
    const list = [...recommended.slice(2, 8)]
    if (list.length < 4) list.push(...charts.slice(0, 4))
    const seen = new Set<string>()
    return list.filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true))).slice(0, 6)
  }, [recommended, charts])

  const programColumns = useMemo(() => {
    const cols: OnlinePlaylist[][] = []
    for (let i = 0; i < programs.length; i += 2) cols.push(programs.slice(i, i + 2))
    return cols
  }, [programs])

  const playPlaylist = async (pl: OnlinePlaylist) => {
    if (busyId) return
    setBusyId(pl.id)
    try {
      let tracks = tracksByPl[pl.id]
      if (!tracks?.length) {
        const full = await window.pulque.api.playlist(pl.id)
        tracks = full.tracks || []
        setTracksByPl((prev) => ({ ...prev, [pl.id]: tracks as Track[] }))
      }
      if (!tracks.length) {
        toast.info('歌单暂无歌曲', pl.name)
        return
      }
      await playAll(tracks, 0)
      toast.success('开始播放', `${pl.name} · ${tracks.length} 首`)
    } catch (err) {
      toast.error('播放歌单失败', safeError(err))
    } finally {
      setBusyId(null)
    }
  }

  const openPlaylist = (pl: OnlinePlaylist) => {
    navigate({ name: 'playlist', id: pl.id, kind: 'online', title: pl.name, cover: pl.cover })
  }

  const cardBottomText = (pl: OnlinePlaylist) => {
    const t = (tracksByPl[pl.id] || [])[0]
    return t ? `${t.name} - ${t.artist[0] || '未知歌手'}` : pl.name
  }

  const onTab = (tab: string) => {
    if (tab === '推荐') {
      setActiveTab('推荐')
      return
    }
    if (tab === '刷歌') {
      setActiveTab('刷歌')
      const pool = redTracks.length ? redTracks : forYouTracks
      if (pool.length) {
        shufflePlay(pool).catch(() => undefined)
        toast.success('刷歌模式', '已为你随机播放同频好歌')
      } else {
        toast.info('暂无歌曲', '先搜索或收藏一些歌曲吧')
      }
      window.setTimeout(() => setActiveTab('推荐'), 1200)
      return
    }
    if (tab === '乐馆') {
      navigate({ name: 'square' })
      return
    }
    if (tab === '听书') {
      navigate({ name: 'local' })
      return
    }
    if (tab === 'AI作歌') {
      navigate({ name: 'search' })
    }
  }

  const playRedList = () => {
    if (!redTracks.length) {
      toast.info('暂无歌曲', '先收藏一些喜欢的歌曲吧')
      return
    }
    playAll(redTracks, 0).catch(() => undefined)
  }

  const playCountFor = (idx: number) => {
    const base = recommended[0]?.playCount || charts[0]?.playCount || 120000
    return formatCount(Math.max(1000, Math.round(base / (idx + 1) / 1.7)))
  }

  return (
    <div className="mobile-page qq-home">
      <div className="qq-home-tabs">
        {HOME_TABS.map((tab) => (
          <button
            key={tab}
            type="button"
            className={`qq-home-tab${activeTab === tab ? ' active' : ''}`}
            onClick={() => onTab(tab)}
          >
            {tab}
          </button>
        ))}
      </div>

      {loading && !data ? (
        <div className="qq-home-skeleton">
          <div className="qq-skel-cards">
            <span /><span /><span />
          </div>
          <div className="qq-skel-row" />
          <div className="qq-skel-row" />
          <div className="qq-skel-row" />
        </div>
      ) : (
        <>
          <div className="qq-hero-cards">
            {(cards.length ? cards : [null, null, null]).map((pl, idx) => {
              const title = idx === 0 ? 'For You' : idx === 1 ? 'Daily 30' : 'Mood'
              const subtitle = idx === 0 ? '猜你喜欢-沉浸刷歌' : idx === 1 ? '每日30首' : '心情电台'
              if (!pl) {
                return (
                  <div key={`${title}-${idx}`} className="qq-hero-card skeleton">
                    <div className="qq-hero-title">{title}</div>
                    <div className="qq-hero-sub">{subtitle}</div>
                  </div>
                )
              }
              return (
                <div key={pl.id} className="qq-hero-card" onClick={() => openPlaylist(pl)}>
                  <Cover src={pl.cover} seed={pl.name} className="qq-hero-bg" />
                  <div className="qq-hero-shade" />
                  <div className="qq-hero-head">
                    <div className="qq-hero-title">{title}</div>
                    <div className="qq-hero-sub">{subtitle}</div>
                  </div>
                  <div className="qq-hero-foot">
                    <span>{cardBottomText(pl)}</span>
                    <button
                      type="button"
                      className="qq-hero-play"
                      onClick={(e) => {
                        e.stopPropagation()
                        playPlaylist(pl).catch(() => undefined)
                      }}
                      aria-label="播放"
                    >
                      {busyId === pl.id ? <Loader2 size={16} className="spin" /> : <Play size={16} fill="currentColor" />}
                    </button>
                  </div>
                </div>
              )
            })}
          </div>

          <section className="qq-section">
            <div className="qq-section-head">
              <h2>你的红心歌曲与同频好歌</h2>
              <button type="button" className="qq-section-play" onClick={playRedList} aria-label="播放全部">
                <Play size={14} fill="currentColor" />
              </button>
              <button
                type="button"
                className="qq-section-refresh"
                onClick={() => load(true).catch(() => undefined)}
                aria-label="换一批"
              >
                <RefreshCw size={18} className={refreshing ? 'spin' : ''} />
              </button>
            </div>
            <div className="qq-song-columns">
              {redColumns.length === 0 && (
                <div className="qq-inline-empty">收藏或播放几首歌后，这里会出现你的专属推荐</div>
              )}
              {redColumns.map((col, ci) => (
                <div key={`col-${ci}`} className="qq-song-col">
                  {col.map((track, idx) => {
                    const fav = favorites.some((t) => t.id === track.id && t.source === track.source)
                    const globalIdx = ci * 3 + idx
                    return (
                      <div
                        key={`${track.source}:${track.id}:${globalIdx}`}
                        className="qq-song-row"
                        onClick={() => playTrack(track, redTracks).catch(() => undefined)}
                      >
                        <Cover src={track.pic} seed={track.name} className="qq-song-cover" />
                        <div className="qq-song-info">
                          <div className="qq-song-title-line">
                            <span className="qq-song-title">{track.name}</span>
                            <span className="qq-song-badge">{sourceLabel(track.source)}热歌 ›</span>
                          </div>
                          <div className="qq-song-artist">{track.artist.join(' / ') || '未知歌手'}</div>
                        </div>
                        <button
                          type="button"
                          className={`qq-song-like${fav ? ' active' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation()
                            toggleFavorite(track)
                          }}
                          aria-label={fav ? '取消喜欢' : '喜欢'}
                        >
                          <Heart size={20} fill={fav ? 'currentColor' : 'none'} />
                          <em>{playCountFor(globalIdx)}</em>
                        </button>
                      </div>
                    )
                  })}
                </div>
              ))}
            </div>
          </section>

          {!hidePrograms && programs.length > 0 && (
            <section className="qq-section qq-programs">
              <div className="qq-section-head">
                <h2>热门节目，听点不一样的<span className="qq-leaf"><Leaf size={17} fill="currentColor" /></span></h2>
                <button type="button" className="qq-section-close" onClick={() => setHidePrograms(true)} aria-label="关闭">
                  <X size={18} />
                </button>
              </div>
              <div className="qq-program-columns">
                {programColumns.map((col, ci) => (
                  <div key={`pcol-${ci}`} className="qq-program-col">
                    {col.map((pl) => (
                      <div key={pl.id} className="qq-program-row" onClick={() => openPlaylist(pl)}>
                        <Cover src={pl.cover} seed={pl.name} className="qq-program-cover" />
                        <div className="qq-program-info">
                          <div className="qq-program-title">{pl.name}</div>
                          <div className="qq-program-desc">
                            {pl.description || (pl.tracks?.[0] ? `${pl.tracks[0].name} · ${pl.tracks[0].artist[0]}` : '精选节目 · 沉浸聆听')}
                          </div>
                          <div className="qq-program-meta">
                            <span className="qq-program-plays"><Headphones size={12} />{formatCount(pl.playCount)}</span>
                            <span className="qq-program-badge">神作必听</span>
                          </div>
                        </div>
                        <button
                          type="button"
                          className="qq-program-play"
                          onClick={(e) => {
                            e.stopPropagation()
                            playPlaylist(pl).catch(() => undefined)
                          }}
                          aria-label="播放节目"
                        >
                          {busyId === pl.id ? <Loader2 size={16} className="spin" /> : <Play size={16} fill="currentColor" />}
                        </button>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  )
}
