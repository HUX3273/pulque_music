import { useEffect, useMemo, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { HomeData, OnlinePlaylist, Track } from '@shared/types'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { toast } from '@/store/toast'
import { useDownloadsStore } from '@/store/downloads'
import { formatCount, safeError, sourceLabel } from '@/lib/utils'
import { Cover } from '@/components/Cover'
import { MarqueeText } from '@/components/MarqueeText'
import { QqClose, QqComment, QqDownload, QqHeadphones, QqHeart, QqLeaf, QqNext, QqPause, QqPlay, QqPlus, QqPrev, QqRefresh } from '@/components/QqIcons'
import { isFavoriteTrack } from '@/lib/localSync'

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

function seededShuffle<T>(input: T[], seed: string): T[] {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  const rand = () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507)
    h = Math.imul(h ^ (h >>> 13), 3266489909)
    return ((h >>> 0) % 100000) / 100000
  }
  const arr = [...input]
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr
}

function todayKey(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function buildDaily30(poolTracks: Track[]): Track[] {
  const seen = new Set<string>()
  const pool: Track[] = []
  for (const t of poolTracks) {
    const key = `${t.source}:${t.id}`
    if (seen.has(key)) continue
    seen.add(key)
    pool.push(t)
  }
  return seededShuffle(pool, `daily30:${todayKey()}`).slice(0, 30)
}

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
  const openComments = useAppStore((s) => s.openComments)
  const openDownloadDialog = useAppStore((s) => s.openDownloadDialog)
  const openAddToPlaylist = useAppStore((s) => s.openAddToPlaylist)
  const playAll = usePlayerStore((s) => s.playAll)
  const playTrack = usePlayerStore((s) => s.playTrack)
  const shufflePlay = usePlayerStore((s) => s.shufflePlay)
  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const isPlaying = usePlayerStore((s) => s.isPlaying)
  const currentIndex = usePlayerStore((s) => s.currentIndex)
  const queue = usePlayerStore((s) => s.queue)
  const togglePlay = usePlayerStore((s) => s.togglePlay)
  const favorites = useLibraryStore((s) => s.favorites)
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite)
  const history = useLibraryStore((s) => s.history)
  const downloadTasks = useDownloadsStore((s) => s.tasks)
  const [swipeLoading, setSwipeLoading] = useState(false)
  const [feedDragY, setFeedDragY] = useState(0)
  const [feedDragging, setFeedDragging] = useState(false)
  const [feedDir, setFeedDir] = useState<1 | -1>(1)
  const swipeTouchRef = useRef<{ y: number; t: number } | null>(null)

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

  const dailyTracks = useMemo(() => {
    const pool: Track[] = []
    for (const pl of recommended.slice(0, 3)) pool.push(...(tracksByPl[pl.id] || []))
    if (pool.length < 30) pool.push(...forYouTracks)
    return buildDaily30(pool)
  }, [recommended, tracksByPl, forYouTracks])

  const forYouMix = useMemo(() => {
    const pool: Track[] = []
    for (const t of favorites) pool.push(t)
    for (const h of history) pool.push(h.track)
    for (const t of forYouTracks) pool.push(t)
    for (const pl of recommended.slice(1, 3)) pool.push(...(tracksByPl[pl.id] || []))
    const seen = new Set<string>()
    const unique: Track[] = []
    for (const t of pool) {
      const key = `${t.source}:${t.id}`
      if (seen.has(key)) continue
      seen.add(key)
      unique.push(t)
    }
    return seededShuffle(unique, `foryou:${todayKey()}`).slice(0, 50)
  }, [favorites, history, forYouTracks, recommended, tracksByPl])

  const playForYou = async () => {
    let tracks = forYouMix
    if (!tracks.length) {
      const lists = await Promise.all(
        recommended.slice(0, 2).map(async (pl) => {
          const cached = tracksByPl[pl.id]
          if (cached?.length) return cached
          try {
            const full = await window.pulque.api.playlist(pl.id)
            return full.tracks || []
          } catch {
            return [] as Track[]
          }
        })
      )
      const pool = [...favorites, ...history.map((h) => h.track), ...lists.flat()]
      const seen = new Set<string>()
      const unique = pool.filter((t) => {
        const key = `${t.source}:${t.id}`
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      tracks = seededShuffle(unique, `foryou:${todayKey()}`).slice(0, 50)
    }
    if (!tracks.length) {
      toast.info('正在准备 For You', '请稍后再试')
      return
    }
    await playAll(tracks, 0)
    toast.success('For You', '已为你混合播放喜欢、最近播放与推荐')
  }

  const playDaily = async () => {
    let tracks = dailyTracks
    if (!tracks.length) {
      const lists = await Promise.all(
        recommended.slice(0, 3).map(async (pl) => {
          const cached = tracksByPl[pl.id]
          if (cached?.length) return cached
          try {
            const full = await window.pulque.api.playlist(pl.id)
            return full.tracks || []
          } catch {
            return [] as Track[]
          }
        })
      )
      tracks = buildDaily30(lists.flat())
      if (tracks.length) setTracksByPl((prev) => ({ ...prev, [recommended[0]?.id || 'daily']: lists[0] || [] }))
    }
    if (!tracks.length) {
      toast.info('正在准备今日 30 首', '请稍后再试')
      return
    }
    await playAll(tracks, 0)
    toast.success('Daily 30', `今日 ${tracks.length} 首已开始播放`)
  }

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

  const playMood = async (pl?: OnlinePlaylist) => {
    if (busyId) return
    setBusyId(pl?.id || 'mood')
    try {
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
      const ids = Array.from(new Set([pl?.id, ...recommended.slice(0, 4).map((p) => p.id)].filter(Boolean) as string[]))
      const lists = await Promise.all(
        ids.slice(0, 4).map(async (id) => {
          const cached = tracksByPl[id]
          if (cached?.length) return cached
          try {
            const full = await window.pulque.api.playlist(id)
            return full.tracks || []
          } catch {
            return [] as Track[]
          }
        })
      )
      for (const list of lists) for (const t of list) push(t)
      if (pool.length < 8) {
        try {
          const res = await window.pulque.api.search('轻音乐 治愈 华语', 'all', 1, 30)
          for (const t of res.items || []) push(t)
        } catch {
          // ignore fallback search failure
        }
      }
      if (!pool.length) {
        toast.info('心情电台正在准备中', '请稍后再试，或先去搜索喜欢的歌曲')
        return
      }
      const queue = seededShuffle(pool, `mood:${todayKey()}`).slice(0, 50)
      await playAll(queue, 0)
      toast.success('心情电台', `已为你播放今日心情电台 · ${queue.length} 首`)
    } catch (err) {
      toast.error('播放心情电台失败', safeError(err))
    } finally {
      setBusyId(null)
    }
  }

  const collectSwipePool = (extra: Track[] = []): Track[] => {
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
    for (const t of forYouMix) push(t)
    for (const t of Object.values(tracksByPl).flat()) push(t)
    for (const t of extra) push(t)
    return pool
  }

  const startSwipe = async () => {
    if (swipeLoading) return
    setActiveTab('刷歌')
    let pool = collectSwipePool()
    if (pool.length < 8) {
      setSwipeLoading(true)
      try {
        const ids = recommended.slice(0, 4).map((p) => p.id)
        const lists = await Promise.all(
          ids.map(async (id) => {
            const cached = tracksByPl[id]
            if (cached?.length) return cached
            try {
              const full = await window.pulque.api.playlist(id)
              return full.tracks || []
            } catch {
              return [] as Track[]
            }
          })
        )
        const extra = lists.flat()
        if (ids.length && lists.length) {
          setTracksByPl((prev) => {
            const next = { ...prev }
            ids.forEach((id, i) => {
              if (lists[i]?.length) next[id] = lists[i]
            })
            return next
          })
        }
        pool = collectSwipePool(extra)
        if (pool.length < 8) {
          try {
            const res = await window.pulque.api.search('热门 华语 流行', 'all', 1, 40)
            for (const t of res.items || []) {
              if (!pool.some((p) => p.source === t.source && p.id === t.id)) pool.push(t)
            }
          } catch {
            // ignore
          }
        }
      } finally {
        setSwipeLoading(false)
      }
    }
    if (!pool.length) {
      toast.info('暂无歌曲可刷', '请稍后再试或先搜索一些歌曲')
      return
    }
    const shuffled = seededShuffle(pool, `swipe:${Date.now()}`).slice(0, 50)
    await playAll(shuffled, 0)
    setFeedDragY(0)
  }

  const switchSwipe = async (dir: 1 | -1) => {
    const state = usePlayerStore.getState()
    const len = state.queue.length
    if (!len) return
    setFeedDir(dir)
    const nextIdx = (state.currentIndex + dir + len) % len
    await state.jumpTo(nextIdx)
    setFeedDragY(dir > 0 ? 70 : -70)
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => setFeedDragY(0))
    })
  }

  const onFeedTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) return
    swipeTouchRef.current = { y: e.touches[0].clientY, t: Date.now() }
    setFeedDragging(true)
  }

  const onFeedTouchMove = (e: React.TouchEvent) => {
    const start = swipeTouchRef.current
    if (!start) return
    const dy = e.touches[0].clientY - start.y
    const limit = window.innerHeight * 0.42
    setFeedDragY(Math.max(-limit, Math.min(limit, dy)))
  }

  const onFeedTouchEnd = () => {
    const start = swipeTouchRef.current
    swipeTouchRef.current = null
    setFeedDragging(false)
    if (!start) return
    const dy = feedDragY
    const dt = Date.now() - start.t
    const threshold = Math.abs(dy) > 80 || (Math.abs(dy) > 36 && dt < 260)
    if (!threshold) {
      setFeedDragY(0)
      return
    }
    const dir: 1 | -1 = dy < 0 ? 1 : -1
    setFeedDir(dir)
    setFeedDragY(dir > 0 ? -320 : 320)
    window.setTimeout(() => {
      switchSwipe(dir).catch(() => undefined)
    }, 130)
  }

  const openPlaylist = (pl: OnlinePlaylist) => {
    navigate({ name: 'playlist', id: pl.id, kind: 'online', title: pl.name, cover: pl.cover })
  }

  const cardBottomText = (pl: OnlinePlaylist, idx: number) => {
    const t = idx === 0 ? forYouMix[0] : idx === 1 ? dailyTracks[0] : (tracksByPl[pl.id] || [])[0]
    return t ? `${t.name} - ${t.artist[0] || '未知歌手'}` : pl.name
  }

  const onTab = (tab: string) => {
    if (tab === '推荐') {
      setActiveTab('推荐')
      return
    }
    if (tab === '刷歌') {
      startSwipe().catch(() => undefined)
      return
    }
    if (tab === '乐馆') {
      navigate({ name: 'square' })
      return
    }
    if (tab === '听书') {
      navigate({ name: 'listen' })
      return
    }
    if (tab === 'AI作歌') {
      navigate({ name: 'ai-lab' })
    }
  }

  const playRedList = () => {
    if (!redTracks.length) {
      toast.info('暂无歌曲', '先收藏一些喜欢的歌曲吧')
      return
    }
    playAll(redTracks, 0).catch(() => undefined)
  }

  const feedTrack = currentTrack
  const feedFav = isFavoriteTrack(favorites, feedTrack)
  const feedDownloaded = feedTrack
    ? downloadTasks.some(
        (task) =>
          task.status === 'completed' &&
          ((task.track.source === feedTrack.source && task.track.id === feedTrack.id) ||
            Boolean(
              task.resolvedTrack &&
                task.resolvedTrack.source === feedTrack.source &&
                task.resolvedTrack.id === feedTrack.id
            ))
      )
    : false
  const feedCardStyle = {
    transform: `translate3d(0, ${feedDragY}px, 0) rotate(${feedDragY * 0.015}deg) scale(${Math.max(0.94, 1 - Math.abs(feedDragY) / 2600)})`,
    opacity: Math.max(0.4, 1 - Math.abs(feedDragY) / 900),
    transition: feedDragging ? 'none' : 'transform 0.34s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.24s ease'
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

      {activeTab === '刷歌' ? (
        <div className="qq-swipe-feed">
          {swipeLoading ? (
            <div className="qq-swipe-state">
              <Loader2 size={24} className="spin" />
              <span>正在准备刷歌队列…</span>
            </div>
          ) : !feedTrack ? (
            <div className="qq-swipe-state">
              <QqHeadphones size={28} />
              <span>还没有可刷的歌曲</span>
              <button type="button" className="qq-swipe-refresh-btn" onClick={() => startSwipe().catch(() => undefined)}>
                <QqRefresh size={15} />重新加载
              </button>
            </div>
          ) : (
            <>
              <div
                className="qq-swipe-stage"
                onTouchStart={onFeedTouchStart}
                onTouchMove={onFeedTouchMove}
                onTouchEnd={onFeedTouchEnd}
                onTouchCancel={() => {
                  swipeTouchRef.current = null
                  setFeedDragging(false)
                  setFeedDragY(0)
                }}
              >
                <div className="qq-swipe-card" style={feedCardStyle}>
                  <div className="qq-swipe-bg">
                    <Cover src={feedTrack.pic} seed={feedTrack.name} />
                  </div>
                  <div className="qq-swipe-shade" />
                  <div className="qq-swipe-head">
                    <span className="qq-swipe-badge">沉浸刷歌</span>
                    <span className="qq-swipe-count">{queue.length ? `${currentIndex + 1} / ${queue.length}` : ''}</span>
                  </div>
                  <div className="qq-swipe-cover-wrap">
                    <Cover src={feedTrack.pic} seed={feedTrack.name} className="qq-swipe-cover" radius={28} />
                  </div>
                  <div className="qq-swipe-meta">
                    <h2><MarqueeText text={feedTrack.name} speed={30} hold={1600} holdStart={700} /></h2>
                    <p><MarqueeText text={feedTrack.artist.join(' / ') || '未知歌手'} speed={26} hold={1600} holdStart={700} /></p>
                    <div className="qq-swipe-tags">
                      <span>{sourceLabel(feedTrack.source)}</span>
                      {feedTrack.album ? <span>{feedTrack.album}</span> : null}
                      {feedTrack.lossless ? <span>无损</span> : null}
                    </div>
                  </div>
                  <div className="qq-swipe-actions">
                    <button
                      type="button"
                      className={feedFav ? 'active' : ''}
                      onClick={() => toggleFavorite(feedTrack)}
                      aria-label={feedFav ? '取消喜欢' : '喜欢'}
                    >
                      <QqHeart size={25} filled={feedFav} />
                    </button>
                    {feedDownloaded ? (
                      <button type="button" className="downloaded" onClick={() => toast.info('已下载到本地', feedTrack.name)} aria-label="已下载">
                        <QqDownload size={24} />
                      </button>
                    ) : (
                      <button type="button" onClick={() => openDownloadDialog([feedTrack], feedTrack.name)} aria-label="下载">
                        <QqDownload size={24} />
                      </button>
                    )}
                    <button type="button" onClick={() => openComments(feedTrack)} aria-label="评论">
                      <QqComment size={24} />
                    </button>
                    <button type="button" onClick={() => openAddToPlaylist([feedTrack])} aria-label="添加到歌单">
                      <QqPlus size={24} />
                    </button>
                  </div>
                </div>
              </div>
              <div className="qq-swipe-controls">
                <button type="button" onClick={() => switchSwipe(-1).catch(() => undefined)} aria-label="上一首">
                  <QqPrev size={26} />
                </button>
                <button type="button" className="qq-swipe-play" onClick={() => togglePlay().catch(() => undefined)} aria-label={isPlaying ? '暂停' : '播放'}>
                  {isPlaying ? <QqPause size={30} /> : <QqPlay size={30} />}
                </button>
                <button type="button" onClick={() => switchSwipe(1).catch(() => undefined)} aria-label="下一首">
                  <QqNext size={26} />
                </button>
                <button type="button" onClick={() => startSwipe().catch(() => undefined)} aria-label="换一批">
                  <QqRefresh size={22} />
                </button>
              </div>
              <div className="qq-swipe-hint">上滑切换下一首 · 下滑返回上一首</div>
            </>
          )}
        </div>
      ) : loading && !data ? (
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
              const isDaily = idx === 1
              const isForYou = idx === 0
              return (
                <div
                  key={pl.id}
                  className="qq-hero-card"
                  onClick={() => {
                    if (isForYou) playForYou().catch(() => undefined)
                    else if (isDaily) playDaily().catch(() => undefined)
                    else playMood(pl).catch(() => undefined)
                  }}
                >
                  <Cover src={pl.cover} seed={pl.name} className="qq-hero-bg" />
                  <div className="qq-hero-shade" />
                  <div className="qq-hero-head">
                    <div className="qq-hero-title">{title}</div>
                    <div className="qq-hero-sub">{subtitle}</div>
                  </div>
                  <div className="qq-hero-foot">
                    <span>{cardBottomText(pl, idx)}</span>
                    <button
                      type="button"
                      className="qq-hero-play"
                      onClick={(e) => {
                        e.stopPropagation()
                        if (isForYou) playForYou().catch(() => undefined)
                        else if (isDaily) playDaily().catch(() => undefined)
                        else playMood(pl).catch(() => undefined)
                      }}
                      aria-label="播放"
                    >
                      {busyId === pl.id ? <Loader2 size={16} className="spin" /> : <QqPlay size={16} />}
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
                <QqPlay size={14} />
              </button>
              <button
                type="button"
                className="qq-section-refresh"
                onClick={() => load(true).catch(() => undefined)}
                aria-label="换一批"
              >
                <QqRefresh size={18} className={refreshing ? 'spin' : ''} />
              </button>
            </div>
            <div className="qq-song-columns">
              {redColumns.length === 0 && (
                <div className="qq-inline-empty">收藏或播放几首歌后，这里会出现你的专属推荐</div>
              )}
              {redColumns.map((col, ci) => (
                <div key={`col-${ci}`} className="qq-song-col">
                  {col.map((track, idx) => {
                    const fav = isFavoriteTrack(favorites, track)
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
                          <QqHeart size={20} filled={fav} />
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
                <h2>热门节目，听点不一样的<span className="qq-leaf"><QqLeaf size={17} /></span></h2>
                <button type="button" className="qq-section-close" onClick={() => setHidePrograms(true)} aria-label="关闭">
                  <QqClose size={18} />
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
                            <span className="qq-program-plays"><QqHeadphones size={12} />{formatCount(pl.playCount)}</span>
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
                          {busyId === pl.id ? <Loader2 size={16} className="spin" /> : <QqPlay size={16} />}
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
