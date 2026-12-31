import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, MouseEvent as ReactMouseEvent } from 'react'
import {
  BadgeCheck,
  Check,
  ChevronDown,
  ChevronLeft,
  Loader2,
  MoreVertical,
  Music2,
  Sparkles,
  Star,
  Zap
} from 'lucide-react'
import type { ArtistDetail, SearchArtist, Track } from '@shared/types'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { toast } from '@/store/toast'
import { Cover } from '@/components/Cover'
import { SwipePager } from '@/components/SwipePager'
import { ImageViewerModal, IMAGE_VIEWER_ICONS } from '@/components/ImageViewerModal'
import { fetchArtistCached, peekArtistMemory, peekArtistMemoryAge, ARTIST_MEMORY_FRESH_MS } from '@/lib/artistCache'
import { saveImageToDevice } from '@/lib/saveImage'
import { isFavoriteTrack } from '@/lib/localSync'
import {
  QqAddPlaylist,
  QqCheckList,
  QqChevronRight,
  QqDiamond,
  QqFilter,
  QqHeart,
  QqPause,
  QqPlay,
  QqSearch,
  QqShare,
  QqSort
} from '@/components/QqIcons'

type ArtistTab = 'wiki' | 'songs' | 'albums' | 'videos'
type SongSort = 'hot' | 'new' | 'name'
type SongFilter = 'all' | 'free' | 'vip'

const FOLLOW_KEY = 'pulque:followed-artists:v1'
const SORT_LABELS: Record<SongSort, string> = { hot: '热门', new: '最新', name: '名称' }
const SORT_OPTIONS: { id: SongSort; label: string; hint: string }[] = [
  { id: 'hot', label: '热门优先', hint: '按歌手热门排行' },
  { id: 'new', label: '最新发行', hint: '按专辑发行时间' },
  { id: 'name', label: '名称排序', hint: '按歌曲名称 A-Z' }
]
const FILTER_OPTIONS: { id: SongFilter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'free', label: '免费畅听' },
  { id: 'vip', label: 'VIP 专享' }
]

function readFollowed(): Record<string, { name: string; at: number }> {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(FOLLOW_KEY) || '{}')
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function hiResPic(url?: string | null): string {
  if (!url) return ''
  return url.replace(/([?&]param=)\d+y\d+/, '$11280y1280')
}

function isVipTrack(track: Track): boolean {
  return track.fee === 1 || track.fee === 4
}

function popularityLabel(track: Track, index: number, total: number): string {
  const pop = Number(track.popularity || 0)
  if (pop > 0) {
    const count = pop > 10 ? Math.round(pop * 4.7) : Math.round(pop * 92 + 20)
    return `${Math.max(1, count)}w+`
  }
  return `${Math.max(1, Math.round((total - index) * 7.3))}w+`
}

export function MobileArtistPage({ id, artistName: artistNameProp }: { id: string; artistName?: string }) {
  const navigate = useAppStore((s) => s.navigate)
  const back = useAppStore((s) => s.back)
  const historyIndex = useAppStore((s) => s.historyIndex)
  const openAddToPlaylist = useAppStore((s) => s.openAddToPlaylist)
  const openComments = useAppStore((s) => s.openComments)

  const favorites = useLibraryStore((s) => s.favorites)
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite)
  const history = useLibraryStore((s) => s.history)

  const playAll = usePlayerStore((s) => s.playAll)
  const playTrack = usePlayerStore((s) => s.playTrack)
  const togglePlay = usePlayerStore((s) => s.togglePlay)
  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const isPlaying = usePlayerStore((s) => s.isPlaying)

  const [detail, setDetail] = useState<ArtistDetail | null>(() => peekArtistMemory(id) || null)
  const [loading, setLoading] = useState(() => !peekArtistMemory(id))
  const [error, setError] = useState('')
  const [tab, setTab] = useState<ArtistTab>('wiki')
  const [imageViewerOpen, setImageViewerOpen] = useState(false)
  const [sort, setSort] = useState<SongSort>('hot')
  const [filter, setFilter] = useState<SongFilter>('all')
  const [sortOpen, setSortOpen] = useState(false)
  const [filterOpen, setFilterOpen] = useState(false)
  const [compact, setCompact] = useState(false)
  const [descExpanded, setDescExpanded] = useState(false)
  const [followed, setFollowed] = useState(() => Boolean(readFollowed()[id]))
  const [followBurst, setFollowBurst] = useState(0)
  const [moreOpen, setMoreOpen] = useState(false)
  const [actionTrack, setActionTrack] = useState<Track | null>(null)
  const [likeBurstId, setLikeBurstId] = useState<string | null>(null)
  const [zapKey, setZapKey] = useState(0)
  const [imgReady, setImgReady] = useState(false)
  const [indicator, setIndicator] = useState({ left: 0, width: 0, ready: false })

  const rootRef = useRef<HTMLDivElement | null>(null)
  const tabsWrapRef = useRef<HTMLDivElement | null>(null)
  const tabBarRef = useRef<HTMLDivElement | null>(null)
  const tabBtnRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const loadSeqRef = useRef(0)
  const likeTimerRef = useRef<number | null>(null)

  // 从播放页点击歌手名时先以歌手名即时进入本页（不等待搜索接口），页面先出骨架/英雄区，
  // 这里再异步解析歌手 ID、预取详情并用 replace 无感切到正式歌手页（命中内存缓存，零等待）。
  useEffect(() => {
    if (id) return
    let cancelled = false
    const artistName = String(artistNameProp || '').trim()
    const run = async () => {
      if (!artistName || typeof window.pulque.api.searchArtists !== 'function') {
        setLoading(false)
        setError('未能识别该歌手')
        return
      }
      setLoading(true)
      setError('')
      try {
        const res = await window.pulque.api.searchArtists(artistName, 1, 5)
        const items = (Array.isArray(res?.items) ? res.items : []) as SearchArtist[]
        const norm = (s: string) => String(s || '').toLowerCase().replace(/\s+/g, '')
        const target = norm(artistName)
        const exact = items.find((a: SearchArtist) => norm(a.name) === target)
        const fuzzy = items.find((a: SearchArtist) => {
          const n = norm(a.name)
          return n && (n.includes(target) || target.includes(n))
        })
        const picked = exact || fuzzy || items[0]
        if (!picked?.id) throw new Error('未找到该歌手的歌手主页')
        await fetchArtistCached(String(picked.id)).catch(() => undefined)
        if (cancelled) return
        navigate({ name: 'artist', id: String(picked.id), title: artistName, artistName }, { replace: true })
      } catch (err) {
        if (cancelled) return
        setLoading(false)
        setError(err instanceof Error ? err.message : '歌手信息加载失败')
      }
    }
    run().catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [id, artistNameProp, navigate])

  const load = async (opts?: { force?: boolean; silent?: boolean }) => {
    if (!id) return
    const seq = ++loadSeqRef.current
    const cached = peekArtistMemory(id)
    if (cached) {
      // 立即展示内存缓存，避免每次进入歌手页都先闪骨架屏/重新等待网络
      setDetail(cached)
      setLoading(false)
    } else if (!opts?.silent) {
      setLoading(true)
    }
    setError('')
    let timer: number | undefined
    try {
      const data = await Promise.race([
        fetchArtistCached(id, { force: opts?.force }),
        new Promise<never>((_, reject) => {
          timer = window.setTimeout(() => reject(new Error('加载超时，请检查网络后重试')), 15000)
        })
      ])
      if (seq !== loadSeqRef.current) return
      setDetail((prev) => {
        if (!prev || prev.id !== data.id) setImgReady(false)
        return data
      })
      setError('')
    } catch (err) {
      if (seq !== loadSeqRef.current) return
      // 有缓存时静默刷新失败不打断浏览
      if (!cached) setError(err instanceof Error ? err.message : '歌手信息加载失败')
    } finally {
      if (timer) window.clearTimeout(timer)
      if (seq === loadSeqRef.current) setLoading(false)
    }
  }

  useEffect(() => {
    if (!id) {
      setDetail(null)
      setLoading(true)
      setError('')
      return () => {
        loadSeqRef.current += 1
      }
    }
    const cached = peekArtistMemory(id)
    setDetail(cached || null)
    setLoading(!cached)
    setError('')
    setTab('wiki')
    setSort('hot')
    setFilter('all')
    setFilterOpen(false)
    setSortOpen(false)
    setCompact(false)
    setDescExpanded(false)
    setActionTrack(null)
    setMoreOpen(false)
    setImageViewerOpen(false)
    setIndicator({ left: 0, width: 0, ready: false })
    setFollowed(Boolean(readFollowed()[id]))
    if (cached) {
      setImgReady(false)
      // 缓存超过新鲜期时后台静默刷新（stale-while-revalidate），不阻塞滑动与浏览
      if (peekArtistMemoryAge(id) > ARTIST_MEMORY_FRESH_MS) {
        load({ force: true, silent: true }).catch(() => undefined)
      }
    } else {
      load().catch(() => undefined)
    }
    return () => {
      loadSeqRef.current += 1
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  useEffect(() => {
    return () => {
      if (likeTimerRef.current) window.clearTimeout(likeTimerRef.current)
    }
  }, [])

  // 滚动驱动：英雄图视差 + 顶部紧凑导航出现
  useEffect(() => {
    const root = rootRef.current
    const scroller = root?.closest('.mobile-main') as HTMLElement | null
    if (!root || !scroller) return
    let raf = 0
    const apply = () => {
      raf = 0
      const y = scroller.scrollTop
      root.style.setProperty('--qa-y', `${y}px`)
      root.classList.toggle('scrolled', y > 300)
    }
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(apply)
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    apply()
    return () => {
      scroller.removeEventListener('scroll', onScroll)
      if (raf) window.cancelAnimationFrame(raf)
    }
  }, [])

  const hotSongs = detail?.hotSongs || []
  const albums = detail?.albums || []

  const albumPublishMap = useMemo(() => {
    const map = new Map<string, number>()
    for (const a of albums) {
      if (a.publishTime) map.set(a.id, a.publishTime)
    }
    return map
  }, [albums])

  const sortedSongs = useMemo(() => {
    const indexed = hotSongs.map((track, index) => ({ track, index }))
    const filtered = indexed.filter(({ track }) => {
      if (filter === 'free') return !isVipTrack(track)
      if (filter === 'vip') return isVipTrack(track)
      return true
    })
    if (sort === 'name') {
      filtered.sort((a, b) => a.track.name.localeCompare(b.track.name, 'zh-Hans-CN'))
    } else if (sort === 'new') {
      const timeOf = (t: Track) => (t.albumId ? albumPublishMap.get(t.albumId) || 0 : 0)
      filtered.sort((a, b) => timeOf(b.track) - timeOf(a.track) || a.index - b.index)
    } else {
      filtered.sort((a, b) => a.index - b.index)
    }
    return filtered.map((it) => it.track)
  }, [hotSongs, filter, sort, albumPublishMap])

  const heardPercent = useMemo(() => {
    if (!detail) return 0
    const heardKeys = new Set<string>()
    for (const h of history) {
      heardKeys.add(`${h.track.name.toLowerCase()}|${h.track.artist.join('/').toLowerCase()}`)
    }
    const heard = hotSongs.filter((t) => heardKeys.has(`${t.name.toLowerCase()}|${t.artist.join('/').toLowerCase()}`)).length
    const total = Math.max(detail.musicSize || 0, hotSongs.length, 1)
    return Math.min(100, (heard / total) * 100)
  }, [detail, history, hotSongs])

  const tabs = useMemo(() => {
    if (!detail) return [] as { id: ArtistTab; label: string; count?: number }[]
    return [
      { id: 'wiki' as ArtistTab, label: '百科' },
      { id: 'songs' as ArtistTab, label: '歌曲', count: hotSongs.length },
      { id: 'albums' as ArtistTab, label: '专辑', count: detail.albumSize || albums.length },
      { id: 'videos' as ArtistTab, label: '视频' }
    ]
  }, [detail, hotSongs.length, albums.length])

  useLayoutEffect(() => {
    const measure = () => {
      const btn = tabBtnRefs.current[tab]
      const bar = tabBarRef.current
      if (!btn || !bar) return
      setIndicator({ left: btn.offsetLeft, width: btn.offsetWidth, ready: true })
    }
    const raf = requestAnimationFrame(measure)
    window.addEventListener('resize', measure)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', measure)
    }
  }, [tab, detail?.id, loading])

  const isGoodBack = historyIndex > 0
  const goBack = () => {
    if (isGoodBack) back()
    else navigate({ name: 'search', query: detail?.name || '' })
  }

  const thisArtistPlaying = Boolean(
    isPlaying &&
    currentTrack &&
    hotSongs.some((t) => t.id === currentTrack.id && t.source === currentTrack.source)
  )

  const playPrimary = (list: Track[] = sortedSongs.length ? sortedSongs : hotSongs, start = 0) => {
    if (!list.length) {
      toast.info('暂无可播放歌曲')
      return
    }
    if (thisArtistPlaying && list === hotSongs) {
      togglePlay().catch(() => toast.error('操作失败，请重试'))
      return
    }
    playAll(list, start).catch(() => toast.error('播放失败，请重试'))
  }

  const handleLike = (track: Track) => {
    const nowLiked = toggleFavorite(track)
    setLikeBurstId(track.id)
    if (likeTimerRef.current) window.clearTimeout(likeTimerRef.current)
    likeTimerRef.current = window.setTimeout(() => setLikeBurstId(null), 360)
    toast[nowLiked ? 'success' : 'info'](nowLiked ? '已喜欢' : '已取消喜欢', track.name)
  }

  const changeTab = (next: ArtistTab, opts?: { fromSwipe?: boolean }) => {
    if (next === tab) {
      if (opts?.fromSwipe) return
      const scroller = rootRef.current?.closest('.mobile-main') as HTMLElement | null
      if (scroller && scroller.scrollTop > 300) {
        const top = tabsWrapRef.current
          ? tabsWrapRef.current.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
          : 0
        scroller.scrollTo({ top: Math.max(0, top - 40), behavior: 'smooth' })
      }
      return
    }
    setTab(next)
    setSortOpen(false)
    // 横滑落页不参与纵向滚动修正：手势落定瞬间只做内容切换，避免任何额外滚动/布局变化引起视觉弹闪
    if (opts?.fromSwipe) return
    const scroller = rootRef.current?.closest('.mobile-main') as HTMLElement | null
    const wrap = tabsWrapRef.current
    if (scroller && wrap) {
      const wrapTop = wrap.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
      const headerPx = (window.innerWidth / 1264) * 112
      if (scroller.scrollTop > wrapTop - 8) {
        requestAnimationFrame(() => {
          scroller.scrollTo({ top: Math.max(0, wrapTop - headerPx), behavior: 'smooth' })
        })
      }
    }
  }

  const toggleFollow = () => {
    if (!detail) return
    const map = readFollowed()
    if (map[id]) {
      delete map[id]
      toast.info('已取消关注', detail.name)
    } else {
      map[id] = { name: detail.name, at: Date.now() }
      toast.success('已关注歌手', detail.name)
    }
    try {
      window.localStorage.setItem(FOLLOW_KEY, JSON.stringify(map))
    } catch {
      // 忽略本地存储写入失败
    }
    setFollowed(Boolean(map[id]))
    if (!map[id]) return
    setFollowBurst((k) => k + 1)
  }

  const copyArtistName = () => {
    const name = detail?.name || ''
    if (!name) return
    const done = () => toast.success('已复制歌手名', name)
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(name).then(done).catch(() => toast.error('复制失败，请手动选择文字'))
    } else {
      toast.info('歌手名', name)
    }
  }

  const openActionSheet = (e: ReactMouseEvent, track: Track) => {
    e.stopPropagation()
    setActionTrack(track)
  }

  const onRowKeyDown = (e: KeyboardEvent<HTMLDivElement>, track: Track) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      playTrack(track, sortedSongs.length ? sortedSongs : hotSongs).catch(() => toast.error('播放失败，请重试'))
    }
  }

  const renderSongs = () => (
    <div className="qqa-tab-panel" key={`songs-${sort}-${filter}-${compact ? 'c' : 'n'}`}>
      <div className="qqa-tools">
        <button
          type="button"
          className="qqa-heard"
          onClick={() => navigate({ name: 'history' })}
          aria-label="查看听歌记录"
        >
          <span className="qqa-ring" style={{ '--p': `${heardPercent}%` } as CSSProperties}>
            <span className="qqa-ring-inner" />
          </span>
          <span className="qqa-heard-text">已听 {heardPercent.toFixed(2)}%</span>
          <QqChevronRight size={22} />
        </button>

        <div className="qqa-tools-right">
          <div className="qqa-tool-sort">
            <button
              type="button"
              className={`qqa-sortbtn${sortOpen ? ' open' : ''}`}
              onClick={() => {
                setSortOpen((v) => !v)
                setFilterOpen(false)
              }}
              aria-expanded={sortOpen}
              aria-label="排序方式"
            >
              <span>{SORT_LABELS[sort]}</span>
              <ChevronDown size={24} className="qqa-sort-caret" />
            </button>
            {sortOpen && (
              <>
                <div className="qqa-pop-mask" onClick={() => setSortOpen(false)} />
                <div className="qqa-sort-pop" role="menu">
                  {SORT_OPTIONS.map((opt, i) => (
                    <button
                      key={opt.id}
                      type="button"
                      role="menuitem"
                      className={`qqa-sort-opt${sort === opt.id ? ' active' : ''}`}
                      style={{ '--i': i } as CSSProperties}
                      onClick={() => {
                        setSort(opt.id)
                        setSortOpen(false)
                      }}
                    >
                      <span className="qqa-sort-opt-text">
                        <strong>{opt.label}</strong>
                        <em>{opt.hint}</em>
                      </span>
                      {sort === opt.id && <Check size={26} />}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
          <button
            type="button"
            className={`qqa-tool-icon${filterOpen ? ' active' : ''}`}
            onClick={() => {
              setFilterOpen((v) => !v)
              setSortOpen(false)
            }}
            aria-label="筛选歌曲"
            aria-pressed={filterOpen}
          >
            <QqFilter size={27} />
          </button>
          <button
            type="button"
            className="qqa-tool-icon qqa-zap"
            onClick={() => {
              setZapKey((k) => k + 1)
              const target = sortedSongs.length ? sortedSongs : hotSongs
              if (!target.length) {
                toast.info('暂无可播放歌曲')
                return
              }
              playAll(target, 0)
                .then(() => toast.success('极速播放', `${detail?.name || ''} 热门歌曲`))
                .catch(() => toast.error('播放失败，请重试'))
            }}
            aria-label="极速播放全部歌曲"
          >
            <span key={zapKey} className={`qqa-zap-pop${zapKey ? ' go' : ''}`}>
              <Zap size={26} fill="currentColor" />
            </span>
          </button>
          <button
            type="button"
            className={`qqa-tool-icon${compact ? ' active' : ''}`}
            onClick={() => setCompact((v) => !v)}
            aria-label={compact ? '切换为详细列表' : '切换为精简列表'}
            aria-pressed={compact}
          >
            <QqCheckList size={27} />
          </button>
        </div>
      </div>

      {filterOpen && (
        <div className="qqa-filter-row">
          {FILTER_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className={`qqa-chip${filter === opt.id ? ' active' : ''}`}
              onClick={() => setFilter(opt.id)}
            >
              {opt.label}
            </button>
          ))}
          <span className="qqa-filter-count">共 {sortedSongs.length} 首</span>
        </div>
      )}

      <div className={`qqa-songs${compact ? ' compact' : ''}`}>
        {sortedSongs.map((track, index) => {
          const fav = isFavoriteTrack(favorites, track)
          const playing = currentTrack?.id === track.id && currentTrack?.source === track.source
          const badges: { text: string; tone?: string }[] = []
          if (isVipTrack(track)) badges.push({ text: 'VIP', tone: 'vip' })
          if (index < 2 && sort === 'hot' && filter === 'all') badges.push({ text: '代表作', tone: 'hot' })
          const albumText = `${track.album || ''} ${track.name || ''}`
          if (/dts/i.test(albumText)) badges.push({ text: 'DTS:X' })
          if (/360/i.test(albumText)) badges.push({ text: '360RA' })
          return (
            <div
              key={`${track.source}:${track.id}`}
              className={`qqa-song-row${compact ? ' compact' : ''}${playing ? ' playing' : ''}`}
              style={{ '--i': Math.min(index, 10) } as CSSProperties}
              role="button"
              tabIndex={0}
              onClick={() => playTrack(track, sortedSongs.length ? sortedSongs : hotSongs).catch(() => toast.error('播放失败，请重试'))}
              onKeyDown={(e) => onRowKeyDown(e, track)}
            >
              <div className="qqa-song-main">
                <div className="qqa-song-title">
                  {playing && (
                    <span className="qqa-eq" aria-hidden="true">
                      <i />
                      <i />
                      <i />
                    </span>
                  )}
                  <span>{track.name}</span>
                </div>
                <div className="qqa-song-sub">
                  <span className="qqa-song-sub-text">
                    {track.artist.join(' / ') || detail?.name || '未知歌手'} · {track.album || '未知专辑'}
                  </span>
                  {badges.slice(0, 3).map((b) => (
                    <span key={b.text} className={`qqa-badge${b.tone ? ` ${b.tone}` : ''}`}>
                      {b.text}
                    </span>
                  ))}
                </div>
              </div>
              <div className="qqa-song-actions">
                <button
                  type="button"
                  className={`qqa-like${fav ? ' liked' : ''}${likeBurstId === track.id ? ' pop' : ''}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    handleLike(track)
                  }}
                  aria-label={fav ? '取消喜欢' : '喜欢'}
                >
                  <QqHeart size={26} filled={fav} />
                  <span>{popularityLabel(track, index, sortedSongs.length)}</span>
                </button>
                <button
                  type="button"
                  className="qqa-row-act"
                  onClick={(e) => {
                    e.stopPropagation()
                    openAddToPlaylist([track])
                  }}
                  aria-label="添加到歌单"
                >
                  <QqAddPlaylist size={27} />
                </button>
                <button
                  type="button"
                  className="qqa-row-act qqa-row-more"
                  onClick={(e) => openActionSheet(e, track)}
                  aria-label="更多操作"
                >
                  <MoreVertical size={27} />
                </button>
              </div>
            </div>
          )
        })}
        {!sortedSongs.length && (
          <div className="qqa-empty">
            <div className="qqa-empty-icon">
              <Music2 size={44} />
            </div>
            <strong>{filter === 'all' ? '暂无热门歌曲' : '没有符合条件的歌曲'}</strong>
            <p>{filter === 'all' ? '去搜索这位歌手的其他作品吧' : '试试切换到其他筛选条件'}</p>
            {filter !== 'all' && (
              <button type="button" className="qqa-pill-btn" onClick={() => setFilter('all')}>
                查看全部歌曲
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )

  const renderAlbums = () => (
    <div className="qqa-tab-panel qqa-album-panel" key="albums">
      {albums.length ? (
        <div className="qqa-album-grid">
          {albums.map((album, index) => {
            const year = album.publishTime ? new Date(album.publishTime).getFullYear() : ''
            return (
              <button
                key={album.id}
                type="button"
                className="qqa-album-card"
                style={{ '--i': Math.min(index, 10) } as CSSProperties}
                onClick={() => navigate({ name: 'album', id: album.id, title: album.name })}
              >
                <div className="qqa-album-cover">
                  <Cover src={album.cover} seed={album.name} className="qqa-album-cover-inner" />
                  <span className="qqa-album-play">
                    <QqPlay size={22} />
                  </span>
                </div>
                <div className="qqa-album-name">{album.name}</div>
                <div className="qqa-album-meta">
                  {year ? `${year} · ` : ''}
                  {album.trackCount || 0} 首
                </div>
              </button>
            )
          })}
        </div>
      ) : (
        <div className="qqa-empty">
          <div className="qqa-empty-icon">
            <Music2 size={44} />
          </div>
          <strong>暂无专辑</strong>
          <p>这位歌手的专辑还在整理中</p>
        </div>
      )}
    </div>
  )

  const renderWiki = () => {
    const desc = detail?.briefDesc?.trim() || ''
    const longDesc = desc.length > 180
    const fmtCount = (n: number) => (n >= 10000 ? `${(n / 10000).toFixed(1).replace(/\.0$/, '')}万` : String(n))
    const wikiStats = [
      { label: '单曲', value: detail?.musicSize ? fmtCount(detail.musicSize) : '' },
      { label: '专辑', value: detail?.albumSize ? fmtCount(detail.albumSize) : '' },
      { label: '视频', value: detail?.videoCount ? fmtCount(detail.videoCount) : '' },
      { label: '歌手榜', value: detail?.rank ? `No.${detail.rank}` : '' }
    ].filter((s) => s.value)
    const wikiTags = Array.from(
      new Set([...(detail?.identities || []), ...(detail?.identifyTag || [])].map((t) => t.trim()).filter(Boolean))
    )
    const wikiRoles = (detail?.expertRoles || []).slice(0, 6)
    const maxRoleCount = Math.max(1, ...wikiRoles.map((r) => r.count))
    return (
      <div className="qqa-tab-panel" key="wiki">
        <div className="qqa-wiki-card">
          <div className="qqa-wiki-head">
            <h3>歌手简介</h3>
            <span>ABOUT</span>
          </div>
          {desc ? (
            <div className={`qqa-wiki-desc${longDesc && !descExpanded ? ' collapsed' : ''}`}>
              {desc.split(/\n+/).filter(Boolean).map((p, i) => (
                <p key={i}>{p}</p>
              ))}
            </div>
          ) : (
            <p className="qqa-wiki-empty">暂无歌手简介，去听听 TA 的热门歌曲吧。</p>
          )}
          {longDesc && (
            <button type="button" className="qqa-wiki-more" onClick={() => setDescExpanded((v) => !v)}>
              {descExpanded ? '收起' : '展开全部'}
              <ChevronDown size={26} className={descExpanded ? 'up' : ''} />
            </button>
          )}
          {wikiStats.length > 0 && (
            <div className="qqa-wiki-stats">
              {wikiStats.map((s) => (
                <div className="qqa-wiki-stat" key={s.label}>
                  <strong>{s.value}</strong>
                  <span>{s.label}</span>
                </div>
              ))}
            </div>
          )}
          {wikiRoles.length > 0 && (
            <div className="qqa-wiki-roles">
              <div className="qqa-wiki-subhead">
                <h4>擅长领域</h4>
                <span>ROLES</span>
              </div>
              {wikiRoles.map((r) => (
                <div className="qqa-wiki-role" key={`${r.id ?? r.name}`}>
                  <span className="qqa-wiki-role-name">{r.name}</span>
                  <div className="qqa-wiki-role-bar">
                    <i style={{ width: `${Math.max(10, Math.round((r.count / maxRoleCount) * 100))}%` }} />
                  </div>
                  <em>{fmtCount(r.count)}</em>
                </div>
              ))}
            </div>
          )}
          {detail?.alias?.length ? (
            <div className="qqa-wiki-aliases">
              <span>别名</span>
              {detail.alias.map((a) => (
                <em key={a}>{a}</em>
              ))}
            </div>
          ) : null}
          {wikiTags.length > 0 && (
            <div className="qqa-wiki-aliases qqa-wiki-tags">
              <span>标签</span>
              {wikiTags.map((t) => (
                <em key={t}>{t}</em>
              ))}
            </div>
          )}
        </div>
      </div>
    )
  }

  const renderVideos = () => (
    <div className="qqa-tab-panel" key="videos">
      <div className="qqa-empty">
        <div className="qqa-empty-icon">
          <Music2 size={44} />
        </div>
        <strong>暂无相关视频</strong>
        <p>去搜索《{detail?.name || ''}》的 MV 与现场</p>
        <button
          type="button"
          className="qqa-pill-btn"
          onClick={() => navigate({ name: 'search', query: `${detail?.name || ''} MV` })}
        >
          <QqSearch size={24} />
          搜索视频
        </button>
      </div>
    </div>
  )

  return (
    <div className={`qqa-page${loading ? ' is-loading' : ''}`} ref={rootRef}>
      {detail && (
        <div className="qqa-sticky">
          <button type="button" className="qqa-sticky-btn" onClick={goBack} aria-label="返回">
            <ChevronLeft size={36} />
          </button>
          <div className="qqa-sticky-title">{detail.name}</div>
          <button
            type="button"
            className="qqa-sticky-play"
            onClick={() => playPrimary(hotSongs, 0)}
            aria-label={thisArtistPlaying ? '暂停播放' : '播放歌手热门歌曲'}
          >
            {thisArtistPlaying ? <QqPause size={26} /> : <QqPlay size={26} />}
          </button>
        </div>
      )}

      {loading ? (
        <div className="qqa-skeleton">
          <div className="qqa-skel-hero">
            <div className="qqa-skel-line name" />
            <div className="qqa-skel-line stat" />
          </div>
          <div className="qqa-skel-tools">
            <div className="qqa-skel-pill" />
            <div className="qqa-skel-pill short" />
          </div>
          <div className="qqa-skel-rows">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="qqa-skel-row" style={{ '--i': i } as CSSProperties}>
                <div className="qqa-skel-bar title" />
                <div className="qqa-skel-bar sub" />
              </div>
            ))}
          </div>
        </div>
      ) : error || !detail ? (
        <div className="qqa-state">
          <div className="qqa-state-icon">
            <Music2 size={52} />
          </div>
          <strong>歌手主页加载失败</strong>
          <p>{error || '请检查网络后重试'}</p>
          <div className="qqa-state-actions">
            <button type="button" className="qqa-state-primary" onClick={() => load().catch(() => undefined)} disabled={loading}>
              {loading ? <Loader2 size={26} className="spin" /> : null}
              重新加载
            </button>
            <button type="button" className="qqa-state-ghost" onClick={goBack}>
              返回上一页
            </button>
          </div>
        </div>
      ) : (
        <div className="qqa-content">
          <div className="qqa-hero">
            <div
              className="qqa-hero-bg qqa-hero-bg-clickable"
              role="button"
              tabIndex={0}
              aria-label={`查看 ${detail.name} 的歌手图片大图`}
              onClick={() => {
                if (detail.pic) setImageViewerOpen(true)
              }}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && detail.pic) {
                  e.preventDefault()
                  setImageViewerOpen(true)
                }
              }}
            >
              {detail.pic ? (
                <img
                  className={`qqa-hero-img${imgReady ? ' ready' : ''}`}
                  src={hiResPic(detail.pic)}
                  alt={detail.name}
                  draggable={false}
                  onLoad={() => setImgReady(true)}
                  onError={() => setImgReady(false)}
                />
              ) : (
                <div className="qqa-hero-fallback">{detail.name.slice(0, 1)}</div>
              )}
            </div>
            <div className="qqa-hero-scrim" />
            <div className="qqa-hero-side" />

            <div className="qqa-nav">
              <button type="button" className="qqa-nav-btn" onClick={goBack} aria-label="返回">
                <ChevronLeft size={38} />
              </button>
              <div className="qqa-nav-right">
                <button
                  type="button"
                  className="qqa-nav-btn qqa-nav-diamond"
                  onClick={() => {
                    setZapKey((k) => k + 1)
                    playPrimary(hotSongs, 0)
                    toast.success('歌手电台', `正在播放 ${detail.name} 的热门代表作`)
                  }}
                  aria-label="播放歌手电台"
                >
                  <QqDiamond size={34} />
                </button>
                <button
                  type="button"
                  className="qqa-nav-btn"
                  onClick={() => setMoreOpen(true)}
                  aria-label="更多操作"
                >
                  <MoreVertical size={36} />
                </button>
              </div>
            </div>

            <div className="qqa-hero-content">
              <h1 className="qqa-name">{detail.name}</h1>
              <div className="qqa-stats">
                <div className="qqa-stat-line">
                  <BadgeCheck size={30} />
                  <span>{detail.alias?.[0] || '入驻音乐人'}</span>
                </div>
                <div className="qqa-stat-line">
                  <Star size={24} fill="currentColor" />
                  <span>
                    共收录 {detail.musicSize || hotSongs.length} 首歌曲 · {detail.albumSize || albums.length} 张专辑
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div className="qqa-hero-actions">
            <button
              type="button"
              className="qqa-btn qqa-btn-play"
              onClick={() => playPrimary(hotSongs, 0)}
              disabled={!hotSongs.length && !thisArtistPlaying}
            >
              {thisArtistPlaying ? <QqPause size={30} /> : <QqPlay size={30} />}
              <span>{thisArtistPlaying ? '暂停' : '播放'}</span>
            </button>
            <button
              type="button"
              className={`qqa-btn qqa-btn-follow${followed ? ' followed' : ''}`}
              onClick={toggleFollow}
              aria-pressed={followed}
            >
              {followed ? <Check size={28} /> : <span className="qqa-plus">+</span>}
              <span>{followed ? '已关注' : '关注'}</span>
              {followBurst > 0 && (
                <span key={followBurst} className="qqa-follow-burst" aria-hidden="true">
                  {Array.from({ length: 6 }).map((_, i) => (
                    <i key={i} />
                  ))}
                </span>
              )}
            </button>
          </div>

          <button
            type="button"
            className="qqa-banner"
            onClick={() => playPrimary(hotSongs, 0)}
          >
            <span className="qqa-banner-icon">
              <Sparkles size={30} />
            </span>
            <span className="qqa-banner-text">
              <strong>歌手电台</strong>
              <em>连续畅听 {detail.name} 的热门代表作</em>
            </span>
            <span className="qqa-banner-go">
              立即播放
              <QqChevronRight size={22} />
            </span>
          </button>

          <div className="qqa-tabs-wrap" ref={tabsWrapRef}>
            <div className="qqa-tabs" ref={tabBarRef} role="tablist" aria-label="歌手内容分类">
              {tabs.map((t) => (
                <button
                  key={t.id}
                  ref={(el) => {
                    tabBtnRefs.current[t.id] = el
                  }}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.id}
                  className={`qqa-tab${tab === t.id ? ' active' : ''}`}
                  onClick={() => changeTab(t.id)}
                >
                  <span>{t.label}</span>
                  {typeof t.count === 'number' && <em>{t.count}</em>}
                  <ChevronDown
                    size={22}
                    className={`qqa-tab-caret${tab === t.id ? ' on' : ''}`}
                    aria-hidden={tab !== t.id}
                  />
                </button>
              ))}
              <span
                className={`qqa-tab-ink${indicator.ready ? ' ready' : ''}`}
                style={{ transform: `translateX(${indicator.left}px)`, width: indicator.width }}
              />
            </div>
          </div>

          <SwipePager
            autoHeight
            index={Math.max(0, tabs.findIndex((t) => t.id === tab))}
            count={tabs.length}
            onIndexChange={(i, meta) => {
              const next = tabs[i]
              if (next && next.id !== tab) changeTab(next.id, { fromSwipe: meta?.fromSwipe })
            }}
            ignoreSelector="input, textarea, .qqa-albums-track, .qqa-weights"
            className="qqa-pager"
          >
            <div className="qqa-pane" role="tabpanel" aria-label="百科">{renderWiki()}</div>
            <div className="qqa-pane" role="tabpanel" aria-label="歌曲">{renderSongs()}</div>
            <div className="qqa-pane" role="tabpanel" aria-label="专辑">{renderAlbums()}</div>
            <div className="qqa-pane" role="tabpanel" aria-label="视频">{renderVideos()}</div>
          </SwipePager>
        </div>
      )}

      {moreOpen && detail && (
        <div className="qqa-sheet-mask" onClick={() => setMoreOpen(false)}>
          <div className="qqa-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="qqa-sheet-grip" />
            <div className="qqa-sheet-head">
              <span className="qqa-sheet-avatar">
                {detail.pic ? <img src={hiResPic(detail.pic)} alt={detail.name} /> : detail.name.slice(0, 1)}
              </span>
              <div>
                <strong>{detail.name}</strong>
                <em>{hotSongs.length} 首热门歌曲 · {detail.albumSize || albums.length} 张专辑</em>
              </div>
            </div>
            <button
              type="button"
              className="qqa-sheet-item"
              onClick={() => {
                setMoreOpen(false)
                navigate({ name: 'search', query: detail.name })
              }}
            >
              <QqSearch size={30} />
              <span>搜索歌手相关歌曲</span>
            </button>
            <button
              type="button"
              className="qqa-sheet-item"
              onClick={() => {
                setMoreOpen(false)
                copyArtistName()
              }}
            >
              <QqShare size={30} />
              <span>复制歌手名</span>
            </button>
            <button
              type="button"
              className="qqa-sheet-item"
              onClick={() => {
                setMoreOpen(false)
                navigate({ name: 'library' })
              }}
            >
              <QqSort size={30} />
              <span>返回我的音乐</span>
            </button>
            <button type="button" className="qqa-sheet-cancel" onClick={() => setMoreOpen(false)}>
              取消
            </button>
          </div>
        </div>
      )}

      <ImageViewerModal
        open={imageViewerOpen && Boolean(detail?.pic)}
        onClose={() => setImageViewerOpen(false)}
        src={detail?.pic ? hiResPic(detail.pic) : ''}
        alt={detail?.name || '歌手'}
        shape="circle"
        title={detail?.name}
        subtitle={detail?.briefDesc ? '点击下方保存歌手高清图片' : '歌手高清图片'}
        fallbackText={detail?.name?.slice(0, 1)}
        actions={[
          {
            key: 'save',
            label: '保存图片',
            icon: IMAGE_VIEWER_ICONS.save,
            onClick: async () => {
              if (!detail?.pic) return
              try {
                const path = await saveImageToDevice(hiResPic(detail.pic), `${detail.name} - 歌手图片`)
                toast.success('歌手图片已保存到相册', path)
              } catch (err) {
                toast.error('保存歌手图片失败', err instanceof Error ? err.message : String(err))
              }
            }
          }
        ]}
      />

      {actionTrack && (
        <div className="qqa-sheet-mask" onClick={() => setActionTrack(null)}>
          <div className="qqa-sheet qqa-track-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="qqa-sheet-grip" />
            <div className="qqa-sheet-head">
              <span className="qqa-sheet-avatar square">
                <Cover src={actionTrack.pic} track={actionTrack} seed={actionTrack.name} className="qqa-sheet-cover" />
              </span>
              <div>
                <strong>{actionTrack.name}</strong>
                <em>{actionTrack.artist.join(' / ') || detail?.name || '未知歌手'}</em>
              </div>
            </div>
            <div className="qqa-sheet-grid">
              <button
                type="button"
                className="qqa-sheet-tile"
                onClick={() => {
                  const track = actionTrack
                  setActionTrack(null)
                  playTrack(track, hotSongs).catch(() => toast.error('播放失败，请重试'))
                }}
              >
                <QqPlay size={30} />
                <span>立即播放</span>
              </button>
              <button
                type="button"
                className="qqa-sheet-tile"
                onClick={() => {
                  const track = actionTrack
                  setActionTrack(null)
                  openAddToPlaylist([track])
                }}
              >
                <QqAddPlaylist size={30} />
                <span>添加到歌单</span>
              </button>
              <button
                type="button"
                className="qqa-sheet-tile"
                onClick={() => {
                  const track = actionTrack
                  setActionTrack(null)
                  handleLike(track)
                }}
              >
                <QqHeart size={30} filled={isFavoriteTrack(favorites, actionTrack)} />
                <span>{isFavoriteTrack(favorites, actionTrack) ? '取消喜欢' : '喜欢'}</span>
              </button>
              <button
                type="button"
                className="qqa-sheet-tile"
                onClick={() => {
                  const track = actionTrack
                  setActionTrack(null)
                  openComments(track)
                }}
              >
                <QqSearch size={30} />
                <span>查看评论</span>
              </button>
            </div>
            <button type="button" className="qqa-sheet-cancel" onClick={() => setActionTrack(null)}>
              取消
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
