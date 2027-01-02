import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { HomeData, OnlinePlaylist, Track } from '@shared/types'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { toast } from '@/store/toast'
import { formatCount, safeError, sourceLabel } from '@/lib/utils'
import { Cover } from '@/components/Cover'
import { QqLoading } from '@/components/QqLoading'
import { MarqueeText } from '@/components/MarqueeText'
import { QqClose, QqComment, QqDownload, QqHeadphones, QqHeart, QqLeaf, QqNext, QqPause, QqPlay, QqPlus, QqPrev, QqRefresh } from '@/components/QqIcons'
import { isFavoriteTrack } from '@/lib/localSync'
import {
  buildDailyMix,
  buildDiscoveryMix,
  buildRedTracks,
  dedupeTrackLists,
  seededShuffle,
  trackIdentity
} from '@/lib/recommendMix'
import { MOTION_EASE, MOTION_SETTLE_MS, PAGE_EDGE_RESISTANCE, resolvePagerTarget } from '@/lib/motion'
import { ShuageFeed } from '@/components/ShuageFeed'
import { MobileSquarePage } from './MobileSquarePage'

let mobileHomeCache: HomeData | null = null
let mobileHomeCacheAt = 0
const HOME_CACHE_KEY = 'qiyin_home_cache'
const HOME_DAILY_REFRESH_KEY = 'qiyin_home_daily_refresh_day'
const HOME_TRACKS_CACHE_KEY = 'qiyin_home_tracks_cache_v2'

/** 首页骨架与首屏推荐曲目都做本地持久缓存：同一天内冷启动直接离线首帧；跨天只自动刷新一次。 */
function readHomeCache(): HomeData | null {
  if (mobileHomeCache) return mobileHomeCache
  try {
    const raw = localStorage.getItem(HOME_CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { at?: number; data?: HomeData }
    if (parsed?.data && Array.isArray(parsed.data.recommended) && parsed.data.recommended.length) {
      mobileHomeCache = parsed.data
      mobileHomeCacheAt = Number(parsed.at || parsed.data.fetchedAt || 0)
      return parsed.data
    }
  } catch {
    // ignore
  }
  return null
}

function dayKeyOf(ts: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** 每天最多自动刷新一次首页：当天已刷新过（或缓存就是当天拉的）就直接用本地缓存。 */
function claimDailyHomeRefresh(): boolean {
  const today = todayKey()
  if (dayKeyOf(mobileHomeCacheAt) === today) return false
  try {
    if (localStorage.getItem(HOME_DAILY_REFRESH_KEY) === today) return false
    localStorage.setItem(HOME_DAILY_REFRESH_KEY, today)
  } catch {
    // localStorage 不可用时仍允许本次自动刷新
  }
  return true
}

function readHomeTracksCache(): Record<string, Track[]> {
  try {
    const raw = localStorage.getItem(HOME_TRACKS_CACHE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as { map?: Record<string, Track[]> }
    const out: Record<string, Track[]> = {}
    for (const [id, list] of Object.entries(parsed?.map || {})) {
      if (Array.isArray(list) && list.length) out[id] = list
    }
    return out
  } catch {
    return {}
  }
}

function persistHomeTracksCache(map: Record<string, Track[]>, data: HomeData | null): void {
  try {
    // 只缓存首页首屏混合推荐真正会用到的前 3 个推荐歌单，避免本地缓存无限膨胀。
    const keepIds = (data?.recommended || []).slice(0, 3).map((p) => p.id)
    const slim: Record<string, Track[]> = {}
    for (const id of keepIds) {
      if (map[id]?.length) slim[id] = map[id]
    }
    localStorage.setItem(HOME_TRACKS_CACHE_KEY, JSON.stringify({ at: Date.now(), map: slim }))
  } catch {
    // ignore quota errors
  }
}

const HOME_TABS = ['推荐', '刷歌', '乐馆'] as const
type HomeTab = (typeof HOME_TABS)[number]

function tabIndexFromStore(tab: string): number {
  const i = (HOME_TABS as readonly string[]).indexOf(tab)
  return i >= 0 ? i : 0
}

function todayKey(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function MobileHomePage({ active = true }: { active?: boolean } = {}) {
  const initialDataRef = useRef<HomeData | null>(readHomeCache())
  const [data, setData] = useState<HomeData | null>(initialDataRef.current)
  const [loading, setLoading] = useState(!initialDataRef.current)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshNonce, setRefreshNonce] = useState(0)
  const [pullState, setPullState] = useState<'idle' | 'pulling' | 'ready' | 'refreshing'>('idle')
  const refreshingRef = useRef(refreshing)
  refreshingRef.current = refreshing
  const [busyId, setBusyId] = useState<string | null>(null)
  const homeTab = useAppStore((s) => s.homeTab)
  const [initialTabIndex] = useState(() => tabIndexFromStore(useAppStore.getState().homeTab || homeTab))
  const [index, setIndex] = useState(initialTabIndex)
  const indexRef = useRef(initialTabIndex)
  const pagerRef = useRef<HTMLDivElement | null>(null)
  const trackRef = useRef<HTMLDivElement | null>(null)
  const homeSlideTimerRef = useRef<number | null>(null)
  const tabsBarRef = useRef<HTMLDivElement | null>(null)
  const tabElsRef = useRef<(HTMLButtonElement | null)[]>([])
  // 只挂载当前页；相邻页在用户真正横滑/点击切换时再按需挂载，
  // 避免首页首帧就渲染刷歌（整屏高斯模糊背景 + 三帧 + 定时器）和乐馆。
  const [mountedPages, setMountedPages] = useState<number[]>(() => [initialTabIndex])
  const mountedRef = useRef<Set<number>>(new Set(mountedPages))
  const [hidePrograms, setHidePrograms] = useState(false)
  const initialTracksRef = useRef<Record<string, Track[]> | null>(null)
  if (initialTracksRef.current === null) initialTracksRef.current = readHomeTracksCache()
  const [tracksByPl, setTracksByPl] = useState<Record<string, Track[]>>(initialTracksRef.current)
  const fetchedRef = useRef<Set<string>>(new Set(Object.keys(initialTracksRef.current)))
  const dataRef = useRef<HomeData | null>(initialDataRef.current)
  dataRef.current = data
  const navigate = useAppStore((s) => s.navigate)
  const playAll = usePlayerStore((s) => s.playAll)
  const playTrack = usePlayerStore((s) => s.playTrack)
  const favorites = useLibraryStore((s) => s.favorites)
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite)
  const history = useLibraryStore((s) => s.history)
  const [swipeLoading, setSwipeLoading] = useState(false)

  const load = async (force = false, silent = false) => {
    if (!force && mobileHomeCache) return
    if (force) {
      if (!silent) setRefreshing(true)
    } else setLoading(!mobileHomeCache)
    try {
      const d = await window.pulque.api.home(force)
      mobileHomeCache = d
      mobileHomeCacheAt = Date.now()
      if (force) {
        // 下拉刷新 / 换一批：清空歌单曲目抓取标记并换一组混合种子，确保推荐内容真的换新
        fetchedRef.current.clear()
        setTracksByPl((prev) => {
          const keep = new Set(d.recommended.slice(0, 3).map((p: OnlinePlaylist) => p.id))
          const next = Object.fromEntries(Object.entries(prev).filter(([id]) => keep.has(id)))
          persistHomeTracksCache(next, d)
          return next
        })
        setRefreshNonce((n) => n + 1)
      }
      try {
        localStorage.setItem(HOME_CACHE_KEY, JSON.stringify({ at: Date.now(), data: d }))
      } catch {
        // ignore
      }
      setData(d)
    } catch (err) {
      if (!silent) toast.error('首页加载失败', safeError(err))
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }

  useEffect(() => {
    // 冷启动先用本地首页快照直出；首次无缓存才请求一次。
    // 有缓存时每天最多自动刷新一次（当天已拉取或已尝试过则完全离线），其余刷新仅由下拉刷新/换一批显式触发。
    if (!initialDataRef.current) {
      load().catch(() => undefined)
    } else if (claimDailyHomeRefresh()) {
      load(true, true).catch(() => undefined)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const loadRef = useRef(load)
  loadRef.current = load

  const recommended = data?.recommended || []
  const charts = data?.charts || []

  // 只预取首屏混合推荐真正用到的前 3 个推荐歌单（且已有持久曲目缓存时完全不请求）；
  // 每日推荐/心情/榜单等歌单曲目全部推迟到用户实际点击播放或刷新时才按需拉取。
  useEffect(() => {
    if (!data) return
    const ids = data.recommended.slice(0, 3).map((p) => p.id)
    let cancelled = false
    for (const id of ids) {
      if (fetchedRef.current.has(id)) continue
      fetchedRef.current.add(id)
      window.pulque.api
        .playlist(id)
        .then((full) => {
          if (cancelled) return
          const list = full.tracks || []
          setTracksByPl((prev) => {
            const next = { ...prev, [id]: list }
            persistHomeTracksCache(next, dataRef.current)
            return next
          })
        })
        .catch(() => {
          if (!cancelled) fetchedRef.current.delete(id)
        })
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
  const historyTracks = useMemo(() => history.map((h) => h.track), [history])

  // 首页推荐多样性：红心栏最多保留 3 首用户收藏，其余位置放多歌单里未收藏/未听过的「同频好歌」
  const redTracks = useMemo(() => {
    const discovery = dedupeTrackLists([forYouTracks, ...Object.values(tracksByPl)])
    return buildRedTracks(favorites, historyTracks, discovery, `red:${todayKey()}:${refreshNonce}`, 9)
  }, [favorites, historyTracks, forYouTracks, tracksByPl, refreshNonce])

  const redColumns = useMemo(() => {
    const cols: Track[][] = []
    for (let i = 0; i < redTracks.length; i += 3) cols.push(redTracks.slice(i, i + 3))
    return cols
  }, [redTracks])

  // Daily 30：优先全部使用多歌单里未收藏的新歌，新歌不足 30 首时才用其余候选补齐
  const dailyTracks = useMemo(() => {
    const all = dedupeTrackLists([
      ...recommended.slice(0, 6).map((pl) => tracksByPl[pl.id]),
      ...charts.slice(0, 3).map((pl) => tracksByPl[pl.id]),
      forYouTracks
    ])
    return buildDailyMix(favorites, all, `daily:${todayKey()}:${refreshNonce}`, 30)
  }, [favorites, recommended, charts, tracksByPl, forYouTracks, refreshNonce])

  const forYouMix = useMemo(() => {
    const discovery = dedupeTrackLists([
      forYouTracks,
      ...recommended.slice(0, 6).map((pl) => tracksByPl[pl.id]),
      ...charts.slice(0, 3).map((pl) => tracksByPl[pl.id]),
      ...Object.values(tracksByPl)
    ])
    return buildDiscoveryMix(discovery, favorites, historyTracks, 50, `foryou:${todayKey()}:${refreshNonce}`)
  }, [favorites, historyTracks, forYouTracks, recommended, charts, tracksByPl, refreshNonce])

  const playForYou = async () => {
    let tracks = forYouMix
    if (!tracks.length) {
      const lists = await Promise.all(
        recommended.slice(0, 4).map(async (pl) => {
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
      tracks = buildDiscoveryMix(lists.flat(), favorites, historyTracks, 50, `foryou:${todayKey()}:${refreshNonce}`)
    }
    if (!tracks.length) {
      toast.info('正在准备 For You', '请稍后再试')
      return
    }
    await playAll(tracks, 0)
    toast.success('For You', '已为你混合播放新鲜推荐、喜欢与最近播放')
  }

  const playDaily = async () => {
    let tracks = dailyTracks
    if (!tracks.length) {
      const lists = await Promise.all(
        recommended.slice(0, 5).map(async (pl) => {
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
      tracks = buildDailyMix(favorites, lists.flat(), `daily:${todayKey()}:${refreshNonce}`, 30)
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
      const ids = Array.from(new Set([pl?.id, ...recommended.slice(0, 5).map((p) => p.id)].filter(Boolean) as string[]))
      const lists = await Promise.all(
        ids.slice(0, 6).map(async (id) => {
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
      const extra: Track[] = []
      if (dedupeTrackLists([...lists, forYouTracks]).length < 12) {
        try {
          const res = await window.pulque.api.search('轻音乐 治愈 华语', 'all', 1, 30)
          for (const t of res.items || []) extra.push(t)
        } catch {
          // ignore fallback search failure
        }
      }
      const discovery = dedupeTrackLists([...lists, forYouTracks, extra])
      const queue = buildDiscoveryMix(discovery, favorites, historyTracks, 50, `mood:${todayKey()}`)
      if (!queue.length) {
        toast.info('心情电台正在准备中', '请稍后再试，或先去搜索喜欢的歌曲')
        return
      }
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
    for (const t of dailyTracks) push(t)
    for (const t of Object.values(tracksByPl).flat()) push(t)
    for (const t of extra) push(t)
    return pool
  }

  const buildSwipeQueue = (pool: Track[]): Track[] => {
    const norm = (v: string) => (v || '').toLowerCase().replace(/[\s\-_·.,，。!！?？'"“”‘’()（）[\]【】《》<>/\\|:：;；~～]/g, '')
    const affinity = new Map<string, number>()
    for (const t of favorites) {
      for (const a of t.artist || []) {
        const key = norm(a)
        if (key) affinity.set(key, (affinity.get(key) || 0) + 4)
      }
    }
    history.slice(0, 80).forEach((h, idx) => {
      const weight = Math.max(1, 3 - idx / 35)
      for (const a of h.track.artist || []) {
        const key = norm(a)
        if (key) affinity.set(key, (affinity.get(key) || 0) + weight)
      }
    })
    const playCounts = new Map<string, number>()
    for (const h of history) {
      const key = `${h.track.source}:${h.track.id}`
      playCounts.set(key, (playCounts.get(key) || 0) + (h.playCount || 1))
    }
    const favKeys = new Set(favorites.map((t) => `${t.source}:${t.id}`))
    const badTitle = /试听|片段|铃声|伴奏|纯音乐|dj版|加速版|降调版|cover|翻唱/i
    const candidates = pool.filter((t) => {
      if (!t || !t.name) return false
      if (t.duration && t.duration > 0 && t.duration < 45_000) return false
      const key = `${t.source}:${t.id}`
      if (!favKeys.has(key) && badTitle.test(t.name)) return false
      return true
    })
    const scored = candidates.map((t) => {
      let score = 1 + Math.random() * 2.2
      for (const a of t.artist || []) score += affinity.get(norm(a)) || 0
      const key = `${t.source}:${t.id}`
      if (favKeys.has(key)) score += 0.4
      if (t.popularity && t.popularity > 1) score += Math.min(3, t.popularity)
      const plays = playCounts.get(key) || 0
      if (plays > 0) score += Math.min(3, Math.log2(plays + 1))
      if (t.lossless) score += 0.4
      return { t, score }
    })
    const queue: Track[] = []
    const deferred: { t: Track; score: number }[] = []
    const remaining = [...scored]
    const artistCounts = new Map<string, number>()
    while (queue.length < 50) {
      if (!remaining.length) {
        if (!deferred.length) break
        remaining.push(...deferred.splice(0))
        artistCounts.clear()
        continue
      }
      const total = remaining.reduce((sum, item) => sum + item.score, 0)
      let roll = Math.random() * total
      let idx = 0
      for (; idx < remaining.length - 1; idx++) {
        roll -= remaining[idx].score
        if (roll <= 0) break
      }
      const pick = remaining.splice(idx, 1)[0]
      const primary = norm((pick.t.artist || [])[0] || '')
      const count = artistCounts.get(primary) || 0
      if (queue.length < 26 && count >= 2 && remaining.length > 4) {
        deferred.push(pick)
        continue
      }
      queue.push(pick.t)
      if (primary) artistCounts.set(primary, count + 1)
    }
    // 收藏歌曲在刷歌队列中最多保留 8 首，其余用未收藏候选替换，保证刷歌也能持续遇到新歌
    const favInQueue = queue.filter((t) => favKeys.has(trackIdentity(t))).length
    if (favInQueue > 8) {
      const inQueue = new Set(queue.map(trackIdentity))
      const spare = scored
        .filter((item) => !favKeys.has(trackIdentity(item.t)) && !inQueue.has(trackIdentity(item.t)))
        .sort((a, b) => b.score - a.score)
        .map((item) => item.t)
      let keptFav = 0
      for (let i = 0; i < queue.length; i++) {
        if (!favKeys.has(trackIdentity(queue[i]))) continue
        keptFav++
        if (keptFav > 8 && spare.length) {
          const replacement = spare.shift()
          if (replacement) queue[i] = replacement
        }
      }
    }
    return queue
  }

  const startSwipe = async (force = false) => {
    if (swipeLoading) return
    useAppStore.getState().setHomeTab('刷歌')
    // 已有正在播放的歌曲和队列时，进入刷歌直接沿用当前队列（不重建、不跳回 queue[0]、
    // 不打断正在播放的歌）。只有首次进入（没有歌曲 / 队列不足）或用户主动「换一批」才重建并播放。
    const playerState = usePlayerStore.getState()
    if (!force && playerState.currentTrack && playerState.queue.length > 1) return
    let pool = collectSwipePool()
    if (pool.length < 12) {
      setSwipeLoading(true)
      try {
        const ids = recommended.slice(0, 5).map((p) => p.id)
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
        if (pool.length < 12) {
          try {
            const res = await window.pulque.api.search('热门 华语 流行 经典', 'all', 1, 40)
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
    const queue = buildSwipeQueue(pool)
    await playAll(queue.length ? queue : seededShuffle(pool, `swipe:${Date.now()}`).slice(0, 50), 0)
  }

  useEffect(() => {
    if (homeTab === '刷歌') startSwipe().catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const switchSwipe = async (dir: 1 | -1) => {
    const state = usePlayerStore.getState()
    const len = state.queue.length
    if (!len) return
    const nextIdx = (state.currentIndex + dir + len) % len
    await state.jumpTo(nextIdx)
  }

  const openPlaylist = (pl: OnlinePlaylist) => {
    navigate({ name: 'playlist', id: pl.id, kind: 'online', title: pl.name, cover: pl.cover })
  }

  const cardBottomText = (pl: OnlinePlaylist, idx: number) => {
    const t = idx === 0 ? forYouMix[0] : idx === 1 ? dailyTracks[0] : (tracksByPl[pl.id] || [])[0]
    return t ? `${t.name} - ${t.artist[0] || '未知歌手'}` : pl.name
  }

  const ensureMounted = (i: number) => {
    if (i < 0 || i >= HOME_TABS.length) return
    if (mountedRef.current.has(i)) return
    mountedRef.current.add(i)
    setMountedPages(Array.from(mountedRef.current).sort((a, b) => a - b))
  }

  const startSwipeRef = useRef(startSwipe)
  startSwipeRef.current = startSwipe

  const applyTab = (next: number) => {
    const tab = HOME_TABS[next]
    if (!tab) return
    useAppStore.getState().setHomeTab(tab)
    if (tab === '刷歌') startSwipeRef.current().catch(() => undefined)
  }

  const resetTabStyles = () => {
    const bar = tabsBarRef.current
    if (bar) bar.classList.remove('dragging')
    tabElsRef.current.forEach((el) => {
      if (!el) return
      el.style.transform = ''
      el.style.color = ''
      const caret = el.querySelector<HTMLElement>('.qq-home-caret')
      if (caret) {
        caret.style.opacity = ''
        caret.style.transform = ''
      }
    })
  }

  const paintTabs = (pos: number) => {
    const bar = tabsBarRef.current
    if (!bar) return
    bar.classList.add('dragging')
    tabElsRef.current.forEach((el, i) => {
      if (!el) return
      const p = Math.max(0, Math.min(1, 1 - Math.abs(i - pos)))
      // 仅使用合成层属性（transform/color/opacity），避免拖动过程中修改 font-size / font-weight
      // 触发布局重排，从而消除停在两页中间时的闪烁与字体跳动。
      el.style.transform = `scale(${(1 + 0.14 * p).toFixed(3)})`
      const r = Math.round(142 + (245 - 142) * p)
      const g = Math.round(142 + (245 - 142) * p)
      const b = Math.round(147 + (247 - 147) * p)
      el.style.color = `rgb(${r}, ${g}, ${b})`
      const caret = el.querySelector<HTMLElement>('.qq-home-caret')
      if (caret) {
        caret.style.opacity = String(p)
        caret.style.transform = `scaleX(${0.35 + 0.65 * p})`
      }
    })
  }

  /** 首页横滑性能 + 后台节能：非当前页始终 visibility:hidden，横滑时才放行相邻页预览 */
  const syncAwayPages = (activeIdx: number, keepNear = false) => {
    const track = trackRef.current
    if (!track) return
    for (let i = 0; i < track.children.length; i++) {
      const near = keepNear && Math.abs(i - activeIdx) <= 1
      track.children[i].classList.toggle('qq-home-page-away', i !== activeIdx && !near)
    }
  }

  /** 首页横滑性能：过渡期间只让“起点/终点及其相邻页”可见，其余整页 visibility:hidden（保留滚动状态与布局） */
  const homeSlideBegin = (from: number, to: number) => {
    const viewport = pagerRef.current
    const track = trackRef.current
    if (!viewport || !track) return
    if (homeSlideTimerRef.current) {
      window.clearTimeout(homeSlideTimerRef.current)
      homeSlideTimerRef.current = null
    }
    viewport.classList.add('is-sliding')
    for (let i = 0; i < track.children.length; i++) {
      const near = Math.abs(i - from) <= 1 || Math.abs(i - to) <= 1
      track.children[i].classList.toggle('qq-home-page-away', !near)
    }
  }

  const homeSlideEnd = () => {
    homeSlideTimerRef.current = null
    const viewport = pagerRef.current
    if (viewport) viewport.classList.remove('is-sliding')
    syncAwayPages(indexRef.current, false)
  }

  const homeSlideScheduleEnd = () => {
    if (homeSlideTimerRef.current) window.clearTimeout(homeSlideTimerRef.current)
    homeSlideTimerRef.current = window.setTimeout(homeSlideEnd, MOTION_SETTLE_MS + 60)
  }

  const animateTo = (target: number) => {
    const track = trackRef.current
    const width = pagerRef.current?.clientWidth || window.innerWidth || 412
    if (track) {
      track.style.transition = `transform ${MOTION_SETTLE_MS}ms ${MOTION_EASE}`
      track.style.transform = `translate3d(${-target * width}px, 0, 0)`
    }
    homeSlideScheduleEnd()
  }

  const goTo = (target: number) => {
    const next = Math.max(0, Math.min(HOME_TABS.length - 1, target))
    if (next === indexRef.current) return
    ensureMounted(next)
    homeSlideBegin(indexRef.current, next)
    indexRef.current = next
    setIndex(next)
    animateTo(next)
    applyTab(next)
  }

  useLayoutEffect(() => {
    const track = trackRef.current
    const width = pagerRef.current?.clientWidth || window.innerWidth || 412
    if (track) {
      track.style.transition = 'none'
      track.style.transform = `translate3d(${-indexRef.current * width}px, 0, 0)`
    }
    syncAwayPages(indexRef.current, false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const viewport = pagerRef.current
    if (!viewport) return
    let resizeTimer = 0
    const snapToIndex = () => {
      const track = trackRef.current
      const width = viewport.clientWidth || window.innerWidth || 412
      if (!track) return
      track.style.transition = 'none'
      track.style.transform = `translate3d(${-indexRef.current * width}px, 0, 0)`
    }
    const onResize = () => {
      if (resizeTimer) window.clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(snapToIndex, 80)
    }
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null
    ro?.observe(viewport)
    window.addEventListener('resize', onResize)

    const IGNORE =
      'input, textarea, select, .shuage-progress, .qq-hero-cards, .qq-song-columns, .qq-program-columns, .qq-recent-scroll, .qq-square-banner, .qq-square-charts, .qq-square-cats, .qq-square-v2 .qq-sp-cards, [data-home-swipe-ignore]'
    let start: { x: number; y: number; t: number } | null = null
    let locked: 'h' | 'v' | null = null
    let lastDx = 0
    let pendingDx = 0
    let dragWidth = 0

    const paintDrag = () => {
      const track = trackRef.current
      if (!track) return
      const width = dragWidth || viewport.clientWidth || window.innerWidth || 412
      const idx = indexRef.current
      let shift = pendingDx
      const atEdge = (idx === 0 && shift > 0) || (idx === HOME_TABS.length - 1 && shift < 0)
      if (atEdge) shift *= PAGE_EDGE_RESISTANCE
      track.style.transform = `translate3d(${-idx * width + shift}px, 0, 0)`
      const pos = Math.max(0, Math.min(HOME_TABS.length - 1, idx - shift / Math.max(1, width)))
      paintTabs(pos)
    }

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return
      const target = e.target as HTMLElement | null
      if (target && target.closest(IGNORE)) return
      const t = e.touches[0]
      start = { x: t.clientX, y: t.clientY, t: Date.now() }
      locked = null
      lastDx = 0
      pendingDx = 0
      dragWidth = 0
    }

    const onMove = (e: TouchEvent) => {
      if (!start) return
      const t = e.touches[0]
      if (!t) return
      const dx = t.clientX - start.x
      const dy = t.clientY - start.y
      if (!locked) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
        if (Math.abs(dx) >= Math.abs(dy) * 1.12) {
          locked = 'h'
          dragWidth = viewport.clientWidth || window.innerWidth || 412
          // 确认是横向滑动后再挂载相邻页，避免普通纵向滚动也提前挂载整屏刷歌
          ensureMounted(indexRef.current - 1)
          ensureMounted(indexRef.current + 1)
          const track = trackRef.current
          if (track) {
            track.style.transition = 'none'
            track.style.willChange = 'transform'
          }
          homeSlideBegin(indexRef.current, indexRef.current)
        } else {
          locked = 'v'
          start = null
          return
        }
      }
      if (locked !== 'h') return
      if (e.cancelable) e.preventDefault()
      lastDx = dx
      pendingDx = dx
      // 直接在 touchmove 内写 transform（不再绕 rAF），少一帧跟手延迟
      paintDrag()
    }

    const finish = (commit: boolean, endEvent?: TouchEvent) => {
      const st = start
      start = null
      if (!st) {
        locked = null
        lastDx = 0
        return
      }
      if (locked !== 'h') {
        // 兜底：部分安卓 WebView/输入法注入的滑动只派发 touchstart + touchend（没有任何 touchmove），
        // 这时用起止坐标判断是否构成一次横向翻页，避免“滑了但没反应”。
        const ct = endEvent?.changedTouches?.[0]
        if (commit && ct) {
          const dx = ct.clientX - st.x
          const dy = ct.clientY - st.y
          if (Math.abs(dx) < 48 || Math.abs(dx) <= Math.abs(dy) * 1.35) {
            locked = null
            lastDx = 0
            return
          }
          const width = viewport.clientWidth || window.innerWidth || 412
          const dt = Math.max(1, Date.now() - st.t)
          const isFlip = Math.abs(dx) >= Math.max(48, width * 0.22) && Math.abs(dx) > Math.abs(dy) * 1.35 && dt < 1500
          if (isFlip) {
            locked = null
            lastDx = 0
            const idx = indexRef.current
            const target = resolvePagerTarget(idx, HOME_TABS.length, dx, dt, width)
            resetTabStyles()
            homeSlideBegin(idx, target)
            animateTo(target)
            if (target !== idx) {
              ensureMounted(target)
              indexRef.current = target
              setIndex(target)
              applyTab(target)
            }
            return
          }
        }
        locked = null
        lastDx = 0
        return
      }
      locked = null
      const width = viewport.clientWidth || window.innerWidth || 412
      const idx = indexRef.current
      const dx = lastDx
      lastDx = 0
      const dt = Math.max(1, Date.now() - st.t)
      // 复用模块化滑动判定：宽度 18% / 最小 64px 距离阈值，或速度 >0.45px/ms 且 >36px 的甩动
      const target = commit ? resolvePagerTarget(idx, HOME_TABS.length, dx, Math.max(1, dt), width) : idx
      resetTabStyles()
      homeSlideBegin(idx, target)
      animateTo(target)
      if (target !== idx) {
        ensureMounted(target)
        indexRef.current = target
        setIndex(target)
        applyTab(target)
      }
    }

    const onEnd = (e: TouchEvent) => finish(true, e)
    const onCancel = () => finish(false)

    viewport.addEventListener('touchstart', onStart, { passive: true })
    viewport.addEventListener('touchmove', onMove, { passive: false })
    viewport.addEventListener('touchend', onEnd, { passive: true })
    viewport.addEventListener('touchcancel', onCancel, { passive: true })
    return () => {
      if (resizeTimer) window.clearTimeout(resizeTimer)
      if (homeSlideTimerRef.current) {
        window.clearTimeout(homeSlideTimerRef.current)
        homeSlideTimerRef.current = null
      }
      ro?.disconnect()
      window.removeEventListener('resize', onResize)
      viewport.removeEventListener('touchstart', onStart)
      viewport.removeEventListener('touchmove', onMove)
      viewport.removeEventListener('touchend', onEnd)
      viewport.removeEventListener('touchcancel', onCancel)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 1.7.13 首页推荐页下拉刷新：只在推荐页顶部、向下拖动达到阈值后松手触发刷新
  useEffect(() => {
    const viewport = pagerRef.current
    if (!viewport) return
    const THRESHOLD = 60
    const MAX_PULL = 120
    let start: { x: number; y: number } | null = null
    let active = false
    let pulling = false
    let dist = 0
    let raf = 0
    let settleTimer = 0
    let refreshingLocal = false
    let state: 'idle' | 'pulling' | 'ready' | 'refreshing' = 'idle'

    const getScroll = () => viewport.querySelector<HTMLElement>('.qq-home-page-recommend')
    const getPtr = () => getScroll()?.querySelector<HTMLElement>('.qq-home-ptr') || null
    const setPullUiState = (next: typeof state) => {
      if (state === next) return
      state = next
      setPullState(next)
    }
    const paint = () => {
      raf = 0
      const ptr = getPtr()
      if (!ptr) return
      ptr.style.height = `${dist}px`
      ptr.style.setProperty('--ptr-rot', `${Math.min(1, dist / THRESHOLD) * 180}deg`)
      ptr.style.setProperty('--ptr-op', String(Math.max(0.25, Math.min(1, dist / 36))))
    }
    const schedulePaint = () => {
      if (!raf) raf = window.requestAnimationFrame(paint)
    }
    const collapse = (delay = 0) => {
      if (settleTimer) window.clearTimeout(settleTimer)
      const ptr = getPtr()
      if (ptr) {
        ptr.classList.remove('dragging')
        ptr.style.height = '0px'
        ptr.style.setProperty('--ptr-op', '0')
      }
      settleTimer = window.setTimeout(() => {
        if (active || pulling || refreshingLocal) return
        setPullUiState('idle')
        getPtr()?.style.removeProperty('--ptr-rot')
      }, 320 + delay)
    }

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return
      if (indexRef.current !== 0 || refreshingLocal || refreshingRef.current) return
      const scroll = getScroll()
      if (!scroll || scroll.scrollTop > 0.5) return
      if (scroll.querySelector('.qq-home-skeleton, .qq-home-loading-wrap .qq-loading')) return
      const t = e.touches[0]
      start = { x: t.clientX, y: t.clientY }
      active = true
      pulling = false
      dist = 0
    }

    const onTouchMove = (e: TouchEvent) => {
      if (!active || !start || e.touches.length !== 1) return
      const t = e.touches[0]
      const dx = t.clientX - start.x
      const dy = t.clientY - start.y
      if (!pulling) {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return
        const scroll = getScroll()
        if (!scroll) return
        if (dy > 0 && dy > Math.abs(dx) * 1.08 && scroll.scrollTop <= 0.5) {
          pulling = true
          if (settleTimer) window.clearTimeout(settleTimer)
          const ptr = getPtr()
          if (ptr) {
            ptr.classList.add('dragging')
            ptr.style.height = '0px'
          }
          setPullUiState('pulling')
        } else {
          active = false
          start = null
          return
        }
      }
      if (e.cancelable) e.preventDefault()
      const raw = Math.max(0, dy)
      // 跟手阶段 1:1 跟随手指，超过 64px 后逐渐阻尼，最高 120px
      const eased = raw <= 64 ? raw : 64 + (raw - 64) * 0.38
      dist = Math.min(MAX_PULL, eased)
      schedulePaint()
      if (dist >= THRESHOLD) setPullUiState('ready')
      else if (dist > 0) setPullUiState('pulling')
    }

    const finish = (cancelled: boolean) => {
      if (!active) return
      active = false
      start = null
      if (!pulling) return
      pulling = false
      const ptr = getPtr()
      if (!ptr) {
        setPullUiState('idle')
        return
      }
      ptr.classList.remove('dragging')
      if (!cancelled && dist >= THRESHOLD) {
        refreshingLocal = true
        ptr.style.height = '58px'
        ptr.style.setProperty('--ptr-rot', '180deg')
        ptr.style.setProperty('--ptr-op', '1')
        setPullUiState('refreshing')
        Promise.resolve(loadRef.current(true))
          .catch(() => undefined)
          .finally(() => {
            refreshingLocal = false
            collapse()
          })
      } else {
        collapse()
      }
    }

    const onTouchEnd = () => finish(false)
    const onTouchCancel = () => finish(true)

    viewport.addEventListener('touchstart', onTouchStart, { passive: true })
    viewport.addEventListener('touchmove', onTouchMove, { passive: false })
    viewport.addEventListener('touchend', onTouchEnd, { passive: true })
    viewport.addEventListener('touchcancel', onTouchCancel, { passive: true })
    return () => {
      if (raf) window.cancelAnimationFrame(raf)
      if (settleTimer) window.clearTimeout(settleTimer)
      viewport.removeEventListener('touchstart', onTouchStart)
      viewport.removeEventListener('touchmove', onTouchMove)
      viewport.removeEventListener('touchend', onTouchEnd)
      viewport.removeEventListener('touchcancel', onTouchCancel)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const onTabClick = (i: number) => {
    if (i === indexRef.current) {
      const pages = pagerRef.current?.querySelectorAll<HTMLElement>('.qq-home-page')
      pages?.[i]?.scrollTo({ top: 0, behavior: 'smooth' })
      return
    }
    goTo(i)
  }

  const playRedList = () => {
    if (!redTracks.length) {
      toast.info('暂无歌曲', '先收藏一些喜欢的歌曲吧')
      return
    }
    playAll(redTracks, 0).catch(() => undefined)
  }

  return (
    <div className="mobile-page qq-home qq-home-pager">
      <div className="qq-home-tabs" ref={tabsBarRef}>
        {HOME_TABS.map((tab, i) => (
          <button
            key={tab}
            type="button"
            ref={(el) => {
              tabElsRef.current[i] = el
            }}
            className={`qq-home-tab${index === i ? ' active' : ''}`}
            onClick={() => onTabClick(i)}
          >
            {tab}
            <i className="qq-home-caret" aria-hidden="true" />
          </button>
        ))}
      </div>

      <div className="qq-home-pager" ref={pagerRef}>
        <div className="qq-home-track" ref={trackRef}>
          <section className="qq-home-page qq-home-page-recommend" aria-hidden={index !== 0}>
            <div className={`qq-home-ptr${pullState !== 'idle' ? ` ${pullState}` : ''}`} aria-hidden={pullState === 'idle'}>
              <div className="qq-home-ptr-inner">
                <QqRefresh size={18} className={pullState === 'refreshing' ? 'spin' : ''} />
              </div>
              <span className="qq-home-ptr-label">
                {pullState === 'refreshing'
                  ? '正在刷新推荐…'
                  : pullState === 'ready'
                    ? '松开刷新推荐'
                    : '下拉刷新推荐'}
              </span>
            </div>
            {mountedPages.includes(0) && (
              <div className="qq-home-recommend">
                {loading && !data ? (
                  <div className="qq-home-loading-wrap">
                    <QqLoading page label="正在载入…" />
                  </div>
                ) : (
                  <>
          <div className="qq-hero-cards" data-home-swipe-ignore>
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
            <div className="qq-song-columns" data-home-swipe-ignore>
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
                        <Cover src={track.pic} seed={track.name} track={track} className="qq-song-cover" />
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
              <div className="qq-program-columns" data-home-swipe-ignore>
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
            )}
          </section>

          <section className="qq-home-page qq-home-page-feed" aria-hidden={index !== 1}>
            {mountedPages.includes(1) && (
              <ShuageFeed
                embedded
                active={active && index === 1}
                loading={swipeLoading}
                onSwipe={switchSwipe}
                onRefresh={() => {
                  startSwipe(true).catch(() => undefined)
                }}
                onExit={() => goTo(0)}
              />
            )}
          </section>

          <section className="qq-home-page" aria-hidden={index !== 2}>
            {mountedPages.includes(2) && <MobileSquarePage embedded active={active && index === 2} />}
          </section>
        </div>
      </div>
    </div>
  )
}
