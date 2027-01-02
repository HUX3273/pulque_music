import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Disc3,
  Film,
  ListMusic,
  MoreHorizontal,
  Play,
  Radio,
  Search,
  Shuffle,
  Trash2,
  TrendingUp,
  UserRound,
  X
} from 'lucide-react'
import type {
  AlbumSummary,
  ApiSource,
  OnlinePlaylist,
  SearchArtist,
  SearchProgram,
  SearchVideo,
  Track
} from '@shared/types'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { useSettingsStore } from '@/store/settings'
import { toast } from '@/store/toast'
import { cn, formatCount, formatDuration, formatTime, safeError, sourceLabel } from '@/lib/utils'
import { recordSearchResultClick } from '@/lib/searchPersonalization'
import { openTrackMenu } from '@/lib/menus'
import { Cover } from '@/components/Cover'
import { QqLoading } from '@/components/QqLoading'
import { InfiniteScrollTrigger } from '@/components/InfiniteScrollTrigger'
import { VirtualList } from '@/components/VirtualList'
import { SwipePager } from '@/components/SwipePager'

const HOT_SEARCHES = ['爱久见人心', '晴天', '起风了', '夜曲', '稻香', '光年之外', '演员', '孤勇者', '后来', '小幸运', '海阔天空', '富士山下']
const SOURCES: { value: ApiSource; label: string }[] = [
  { value: 'all', label: '综合' },
  { value: 'netease', label: '网易云' },
  { value: 'joox', label: 'Joox' },
  { value: 'flac', label: '无损音乐' },
  { value: 'musicfree', label: 'MusicFree' }
]

type SearchTab = 'all' | 'songs' | 'playlists' | 'programs' | 'albums' | 'artists' | 'videos'
const SEARCH_TABS: { key: SearchTab; label: string }[] = [
  { key: 'all', label: '综合' },
  { key: 'songs', label: '歌曲' },
  { key: 'playlists', label: '歌单' },
  { key: 'programs', label: '节目' },
  { key: 'albums', label: '专辑' },
  { key: 'artists', label: '歌手' },
  { key: 'videos', label: '视频' }
]

type PlaylistSort = 'default' | 'updated' | 'created' | 'plays'
const PLAYLIST_SORTS: { key: PlaylistSort; label: string }[] = [
  { key: 'default', label: '默认' },
  { key: 'updated', label: '最近更新' },
  { key: 'created', label: '最近创建' },
  { key: 'plays', label: '播放最多' }
]

function Highlight({ text, query }: { text: string; query: string }) {
  const q = (query || '').trim()
  if (!q) return <>{text}</>
  const lower = text.toLowerCase()
  const lowerQ = q.toLowerCase()
  const parts: ReactNode[] = []
  let cursor = 0
  let idx = lower.indexOf(lowerQ)
  let key = 0
  while (idx >= 0) {
    if (idx > cursor) parts.push(text.slice(cursor, idx))
    parts.push(<mark key={key++} className="qq-hl">{text.slice(idx, idx + q.length)}</mark>)
    cursor = idx + q.length
    idx = lower.indexOf(lowerQ, cursor)
  }
  if (cursor < text.length) parts.push(text.slice(cursor))
  return <>{parts}</>
}

function SkeletonRows({ count = 4 }: { count?: number }) {
  // 统一改用融入背景的律动加载态，不再画深色骨架占位块
  void count
  return <QqLoading compact label="正在载入…" className="qq-search-inline-loading" />
}

export function MobileSearchPage() {
  const page = useAppStore((s) => s.page)
  const navigate = useAppStore((s) => s.navigate)
  const back = useAppStore((s) => s.back)
  const historyIndex = useAppStore((s) => s.historyIndex)
  const playAll = usePlayerStore((s) => s.playAll)
  const playTrack = usePlayerStore((s) => s.playTrack)
  const shufflePlay = usePlayerStore((s) => s.shufflePlay)
  const enabledSources = useSettingsStore((s) => s.settings.enabledSources)
  const searchHistory = useLibraryStore((s) => s.searchHistory)
  const addSearchHistory = useLibraryStore((s) => s.addSearchHistory)
  const removeSearchHistory = useLibraryStore((s) => s.removeSearchHistory)
  const clearSearchHistory = useLibraryStore((s) => s.clearSearchHistory)

  const initialQuery = page.name === 'search' ? page.query || '' : ''
  const [query, setQuery] = useState(initialQuery)
  const [source, setSource] = useState<ApiSource>(page.name === 'search' ? page.source || 'all' : 'all')
  const [tab, setTab] = useState<SearchTab>('all')
  const [results, setResults] = useState<Track[]>([])
  const [playlists, setPlaylists] = useState<OnlinePlaylist[]>([])
  const [albums, setAlbums] = useState<AlbumSummary[]>([])
  const [artists, setArtists] = useState<SearchArtist[]>([])
  const [programs, setPrograms] = useState<SearchProgram[]>([])
  const [videos, setVideos] = useState<SearchVideo[]>([])
  const [playlistSort, setPlaylistSort] = useState<PlaylistSort>('default')
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [extraLoading, setExtraLoading] = useState(false)
  const [extraMoreLoading, setExtraMoreLoading] = useState(false)
  const [extraHasMore, setExtraHasMore] = useState<Record<string, boolean>>({})
  const [searched, setSearched] = useState(false)
  const [searchedQuery, setSearchedQuery] = useState('')
  const [pageNum, setPageNum] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [total, setTotal] = useState<number | undefined>(undefined)
  const [extraTotal, setExtraTotal] = useState<Record<string, number | undefined>>({})
  const [historyExpanded, setHistoryExpanded] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const tabsBarRef = useRef<HTMLDivElement | null>(null)
  const songsPaneRef = useRef<HTMLDivElement | null>(null)
  const getSongsScroller = useCallback(() => songsPaneRef.current, [])
  const requestRef = useRef(0)
  const extrasReqRef = useRef(0)

  const tabIndex = Math.max(
    0,
    SEARCH_TABS.findIndex((t) => t.key === tab)
  )

  const runSearch = async (raw: string, src: ApiSource, pageNo: number, append: boolean) => {
    const keyword = raw.trim()
    if (!keyword) {
      setSearched(false)
      setResults([])
      setSearchedQuery('')
      return
    }
    const reqId = ++requestRef.current
    if (append) setLoadingMore(true)
    else {
      setLoading(true)
      setSearched(true)
      setSearchedQuery(keyword)
      setResults([])
      setPageNum(1)
      setHasMore(false)
      setTotal(undefined)
    }
    try {
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false
      const q = keyword.toLowerCase()
      const localMatches =
        pageNo === 1
          ? (useLibraryStore.getState().localTracks || [])
              .filter((t) =>
                [t.name, ...(t.artist || []), t.album || '']
                  .filter(Boolean)
                  .some((text) => String(text).toLowerCase().includes(q))
              )
              .slice(0, 30)
          : []
      let res: any
      if (offline) {
        res = await Promise.race([
          window.pulque.api.search(keyword, src, pageNo, 20).catch(() => ({ items: [], hasMore: false })),
          new Promise((resolve) => setTimeout(() => resolve({ items: [], hasMore: false, offlineTimeout: true }), 1500))
        ])
        if (!append && localMatches.length) {
          const remote = ((res?.items || []) as Track[]).filter((t) => t.source !== 'local')
          res = { ...(res || {}), items: [...localMatches, ...remote] }
        }
      } else {
        res = await window.pulque.api.search(keyword, src, pageNo, 20)
        if (!append && pageNo === 1 && localMatches.length && !(res?.items || []).length) {
          res = { ...res, items: localMatches }
        }
      }
      if (reqId !== requestRef.current) return
      if (append) {
        setResults((prev) => {
          const seen = new Set(prev.map((t) => `${t.source}:${t.id}`))
          return [...prev, ...res.items.filter((t: Track) => !seen.has(`${t.source}:${t.id}`))]
        })
      } else {
        setResults(res.items || [])
      }
      setHasMore(Boolean(res.hasMore) && (res.items || []).length > 0)
      setTotal(res.total)
      setPageNum(pageNo)
    } catch (err) {
      if (reqId !== requestRef.current) return
      toast.error('搜索失败', safeError(err))
    } finally {
      if (reqId === requestRef.current) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }

  const loadExtras = async (keyword: string) => {
    const q = keyword.trim()
    if (!q) return
    const api = window.pulque.api as any
    const reqId = ++extrasReqRef.current
    setPlaylists([])
    setAlbums([])
    setArtists([])
    setPrograms([])
    setVideos([])
    setExtraTotal({})
    setExtraHasMore({})
    setExtraLoading(true)
    const run = (name: string, fn: any, apply: (res: any) => void) => {
      if (typeof fn !== 'function') return Promise.resolve()
      return Promise.resolve(fn.call(api, q, 1, 20))
        .then((res: any) => {
          if (reqId !== extrasReqRef.current) return
          apply(res)
          setExtraHasMore((prev) => ({ ...prev, [name]: Boolean(res?.hasMore) }))
          setExtraTotal((prev) => ({ ...prev, [name]: res?.total }))
        })
        .catch(() => {
          if (reqId === extrasReqRef.current) setExtraHasMore((prev) => ({ ...prev, [name]: false }))
        })
    }
    try {
      await Promise.all([
        run('playlists', api.searchPlaylists, (res) => setPlaylists(res?.items || [])),
        run('albums', api.searchAlbums, (res) => setAlbums(res?.items || [])),
        run('artists', api.searchArtists, (res) => setArtists(res?.items || [])),
        run('programs', api.searchPrograms, (res) => setPrograms(res?.items || [])),
        run('videos', api.searchVideos, (res) => setVideos(res?.items || []))
      ])
    } finally {
      if (reqId === extrasReqRef.current) setExtraLoading(false)
    }
  }

  useEffect(() => {
    const focus = () => inputRef.current?.focus()
    window.addEventListener('pulque:focus-search', focus)
    if (initialQuery) {
      runSearch(initialQuery, source, 1, false).catch(() => undefined)
      loadExtras(initialQuery).catch(() => undefined)
    }
    return () => window.removeEventListener('pulque:focus-search', focus)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 当前 tab 滚到标签栏中间
  useEffect(() => {
    if (!searched) return
    const bar = tabsBarRef.current
    if (!bar) return
    const active = bar.querySelector<HTMLElement>('.qq-search-tab.active')
    if (!active) return
    const target = active.offsetLeft - bar.clientWidth / 2 + active.clientWidth / 2
    try {
      bar.scrollTo({ left: Math.max(0, target), behavior: 'smooth' })
    } catch {
      bar.scrollLeft = Math.max(0, target)
    }
  }, [tab, searched])

  const submit = (raw = query, src = source) => {
    const keyword = raw.trim()
    if (!keyword) return
    setQuery(keyword)
    setTab('all')
    addSearchHistory(keyword)
    navigate({ name: 'search', query: keyword, source: src }, { replace: true })
    runSearch(keyword, src, 1, false).catch(() => undefined)
    loadExtras(keyword).catch(() => undefined)
    inputRef.current?.blur()
  }

  const pickKeyword = (k: string) => {
    setQuery(k)
    submit(k, source)
  }

  const changeSource = (src: ApiSource) => {
    setSource(src)
    if (searchedQuery) runSearch(searchedQuery, src, 1, false).catch(() => undefined)
  }

  const enabledSourceList = SOURCES.filter((s) => s.value === 'all' || (enabledSources as any)?.[s.value] !== false)

  useEffect(() => {
    if (source !== 'all' && (enabledSources as any)?.[source] === false) {
      setSource('all')
      if (searchedQuery) runSearch(searchedQuery, 'all', 1, false).catch(() => undefined)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabledSources])

  const loadMore = () => {
    if (loadingMore || loading || !hasMore || !searchedQuery) return
    runSearch(searchedQuery, source, pageNum + 1, true).catch(() => undefined)
  }

  const loadMoreExtra = async () => {
    if (extraMoreLoading || !searchedQuery) return
    const api = window.pulque.api as any
    const reqId = extrasReqRef.current
    const mergeById = <T extends { id: string }>(prev: T[], next: T[]) => {
      const seen = new Set(prev.map((p) => p.id))
      return [...prev, ...next.filter((n) => !seen.has(n.id))]
    }
    setExtraMoreLoading(true)
    try {
      if (tab === 'playlists' && typeof api.searchPlaylists === 'function') {
        const res = await api.searchPlaylists(searchedQuery, Math.floor(playlists.length / 20) + 1, 20)
        if (reqId !== extrasReqRef.current) return
        setPlaylists((prev) => mergeById(prev, res.items || []))
        setExtraHasMore((prev) => ({ ...prev, playlists: Boolean(res.hasMore) }))
      } else if (tab === 'albums' && typeof api.searchAlbums === 'function') {
        const res = await api.searchAlbums(searchedQuery, Math.floor(albums.length / 20) + 1, 20)
        if (reqId !== extrasReqRef.current) return
        setAlbums((prev) => mergeById(prev, res.items || []))
        setExtraHasMore((prev) => ({ ...prev, albums: Boolean(res.hasMore) }))
      } else if (tab === 'artists' && typeof api.searchArtists === 'function') {
        const res = await api.searchArtists(searchedQuery, Math.floor(artists.length / 20) + 1, 20)
        if (reqId !== extrasReqRef.current) return
        setArtists((prev) => mergeById(prev, res.items || []))
        setExtraHasMore((prev) => ({ ...prev, artists: Boolean(res.hasMore) }))
      } else if (tab === 'programs' && typeof api.searchPrograms === 'function') {
        const res = await api.searchPrograms(searchedQuery, Math.floor(programs.length / 20) + 1, 20)
        if (reqId !== extrasReqRef.current) return
        setPrograms((prev) => mergeById(prev, res.items || []))
        setExtraHasMore((prev) => ({ ...prev, programs: Boolean(res.hasMore) }))
      } else if (tab === 'videos' && typeof api.searchVideos === 'function') {
        const res = await api.searchVideos(searchedQuery, Math.floor(videos.length / 20) + 1, 20)
        if (reqId !== extrasReqRef.current) return
        setVideos((prev) => mergeById(prev, res.items || []))
        setExtraHasMore((prev) => ({ ...prev, videos: Boolean(res.hasMore) }))
      }
    } catch {
      // ignore load-more failure
    } finally {
      if (reqId === extrasReqRef.current) setExtraMoreLoading(false)
    }
  }

  const cancel = () => {
    if (historyIndex > 0) back()
    else navigate({ name: 'home' })
  }

  const clearInput = () => {
    setQuery('')
    setSearched(false)
    setResults([])
    setPlaylists([])
    setAlbums([])
    setArtists([])
    setPrograms([])
    setVideos([])
    setSearchedQuery('')
    setTab('all')
    inputRef.current?.focus()
  }

  const openMore = (e: React.MouseEvent, track: Track) => {
    e.stopPropagation()
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    openTrackMenu(track, {
      x: rect.right - 4,
      y: rect.bottom + 4,
      list: results,
      onPlay: () => {
        recordSearchResultClick(track)
        playTrack(track, results).catch(() => undefined)
      }
    })
  }

  const sortedPlaylists = useMemo(() => {
    const list = [...playlists]
    if (playlistSort === 'updated') list.sort((a, b) => (b.updateTime || 0) - (a.updateTime || 0))
    else if (playlistSort === 'created') list.sort((a, b) => (b.createTime || 0) - (a.createTime || 0))
    else if (playlistSort === 'plays') list.sort((a, b) => (b.playCount || 0) - (a.playCount || 0))
    return list
  }, [playlists, playlistSort])

  const topSong = results[0]
  const topCover = topSong?.pic || artists[0]?.pic || albums[0]?.cover || sortedPlaylists[0]?.cover || ''
  const playTopSong = () => {
    if (!topSong) return
    recordSearchResultClick(topSong)
    playTrack(topSong, results).catch(() => undefined)
  }
  const artistCount = artists.length
  const albumCount = albums.length
  const playlistCount = extraTotal.playlists || playlists.length
  const songCount = total || results.length

  const renderSong = (track: Track, index?: number) => {
    const vip = Number(track.fee || 0) === 1 || Number(track.fee || 0) === 4
    return (
      <div
        key={`${track.source}:${track.id}`}
        className="qq-sr-song"
        onClick={() => {
          recordSearchResultClick(track)
          playTrack(track, results).catch(() => undefined)
        }}
      >
        {typeof index === 'number' && <span className="qq-sr-song-idx">{index + 1}</span>}
        <div className="qq-sr-song-cover">
          <Cover src={track.pic} seed={track.name} track={track} />
          <span className="qq-sr-song-play"><Play size={16} fill="currentColor" /></span>
        </div>
        <div className="qq-sr-song-info">
          <div className="qq-sr-song-title">
            <span><Highlight text={track.name} query={searchedQuery} /></span>
            {vip && <em className="qq-sr-badge vip">VIP</em>}
            {track.lossless && <em className="qq-sr-badge hq">SQ</em>}
          </div>
          <div className="qq-sr-song-sub">
            <span className="qq-sr-song-artist">{(track.artist || []).join(' / ') || '未知歌手'}</span>
            <span className={`qq-sr-source source-${track.source}`}>{sourceLabel(track.source)}</span>
          </div>
        </div>
        <span className="qq-sr-song-dur">{track.duration && track.duration > 0 ? formatDuration(track.duration) : ''}</span>
        <button type="button" className="qq-sr-song-more" onClick={(e) => openMore(e, track)} aria-label="更多操作">
          <MoreHorizontal size={20} />
        </button>
      </div>
    )
  }

  const renderPlaylistRow = (pl: OnlinePlaylist, idx?: number) => (
    <button
      key={pl.id}
      type="button"
      className="qq-sr-pl-row"
      onClick={() => navigate({ name: 'playlist', id: pl.id, kind: 'online', title: pl.name, cover: pl.cover || null })}
    >
      <div className="qq-sr-pl-cover">
        <Cover src={pl.cover} seed={pl.name} />
        <span className="qq-sr-pl-quality">{pl.isQuality ? '优质' : '精选'}</span>
      </div>
      <div className="qq-sr-pl-info">
        <strong><Highlight text={pl.name} query={searchedQuery} /></strong>
        <span>
          {pl.trackCount ? `${pl.trackCount}首` : ''}
          {pl.creator ? `  ${pl.creator}` : ''}
          {pl.playCount ? `  ${formatCount(pl.playCount)}次播放` : ''}
        </span>
        {pl.description ? <em>{pl.description}</em> : null}
      </div>
      <ChevronRight size={22} className="qq-sr-chevron" />
    </button>
  )

  const playlistSortChips = (
    <div className="qq-sr-filters">
      {PLAYLIST_SORTS.map((s) => (
        <button
          key={s.key}
          type="button"
          className={cn('qq-sr-filter-chip', playlistSort === s.key && 'active')}
          onClick={() => setPlaylistSort(s.key)}
        >
          {s.label}
        </button>
      ))}
      {playlistSort !== 'default' && (
        <button type="button" className="qq-sr-filter-reset" onClick={() => setPlaylistSort('default')}>
          重置筛选
        </button>
      )}
    </div>
  )

  const renderPlaylistList = (limit?: number) => {
    const list = limit ? sortedPlaylists.slice(0, limit) : sortedPlaylists
    if (extraLoading && !playlists.length) return <SkeletonRows count={4} />
    if (!list.length) {
      return (
        <div className="qq-sr-empty">
          <ListMusic size={30} />
          <strong>暂无相关歌单</strong>
          <span>换个关键词试试，或查看歌曲结果</span>
        </div>
      )
    }
    return <div className="qq-sr-pl-list">{list.map((pl, i) => renderPlaylistRow(pl, i))}</div>
  }

  return (
    <div className="mobile-page qq-search-page qq-search-v2 qq-search-v3">
      <div className="qq-search-top">
        <button type="button" className="qq-search-back" onClick={cancel} aria-label="返回">
          <ArrowLeft size={24} />
        </button>
        <div className="qq-search-input">
          <Search size={20} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索歌曲、歌手、歌单"
            enterKeyHint="search"
            onKeyDown={(e) => {
              if (e.key === 'Enter') submit()
            }}
          />
          {query && (
            <button type="button" className="qq-search-clear" onClick={clearInput} aria-label="清空">
              <X size={16} />
            </button>
          )}
        </div>
        <button
          type="button"
          className={cn('qq-search-submit', query.trim() && 'ready')}
          onClick={() => submit()}
          disabled={!query.trim()}
        >
          搜索
        </button>
      </div>

      {searched && (
        <div className="qq-search-tabs" ref={tabsBarRef}>
          {SEARCH_TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              className={cn('qq-search-tab', tab === t.key && 'active')}
              onClick={() => setTab(t.key)}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}

      {!searched && (
        <div className="qq-search-idle">
          {searchHistory.length > 0 && (
            <section className="qq-search-block qq-history-block">
              <div className="qq-search-block-head">
                <h2>搜索历史</h2>
                <button
                  type="button"
                  className="qq-search-clear-all"
                  onClick={() => {
                    if (!window.confirm('确定清空全部搜索历史吗？')) return
                    clearSearchHistory()
                    setHistoryExpanded(false)
                    toast.success('已清空搜索历史')
                  }}
                >
                  <Trash2 size={14} />
                  清空
                </button>
              </div>
              <div className="qq-hchip-wrap">
                {(historyExpanded ? searchHistory : searchHistory.slice(0, 8)).map((k) => (
                  <div key={k} className="qq-hchip">
                    <button type="button" className="qq-hchip-main" onClick={() => pickKeyword(k)}>
                      <span>{k}</span>
                    </button>
                    <button
                      type="button"
                      className="qq-hchip-del"
                      onClick={(e) => {
                        e.stopPropagation()
                        removeSearchHistory(k)
                      }}
                      aria-label={`删除搜索记录 ${k}`}
                    >
                      <X size={12} />
                    </button>
                  </div>
                ))}
              </div>
              {searchHistory.length > 8 && (
                <button
                  type="button"
                  className="qq-history-toggle"
                  onClick={() => setHistoryExpanded((v) => !v)}
                >
                  {historyExpanded ? '收起' : `展开全部 ${searchHistory.length} 条`}
                  {historyExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                </button>
              )}
            </section>
          )}
          <section className="qq-search-block qq-hot-block">
            <div className="qq-search-block-head">
              <h2>热门搜索</h2>
              <span className="qq-search-block-hint">实时热度</span>
            </div>
            <div className="qq-hot-grid">
              {HOT_SEARCHES.map((k, i) => (
                <button
                  key={k}
                  type="button"
                  className={cn('qq-hot-item', i < 3 && 'top', i < 3 && `is-rank-${i + 1}`)}
                  onClick={() => pickKeyword(k)}
                >
                  <span className={cn('qq-hot-rank', i < 3 && 'top')}>{i + 1}</span>
                  <span className="qq-hot-text">{k}</span>
                  {i < 3 && <TrendingUp size={13} className="qq-hot-trend" />}
                </button>
              ))}
            </div>
          </section>
        </div>
      )}

      {searched && (
        <SwipePager
          index={tabIndex}
          count={SEARCH_TABS.length}
          onIndexChange={(i) => setTab(SEARCH_TABS[i].key)}
          ignoreSelector="input, textarea, .qq-search-chips, .qq-sr-filters, .qq-sr-more-btn"
          className="qq-search-pager"
        >
          {/* 综合 */}
          <div className="qq-sr-pane qq-search-results qq-sr-all">
            {loading && !results.length && extraLoading && !playlists.length ? (
              <QqLoading page label={`正在搜索 ${searchedQuery}…`} className="qq-search-loading-page" />
            ) : (
              <>
                <section className="qq-best-match">
                  {topSong && (
                    <>
                      <div className="qq-best-head">
                        <h2>最佳匹配</h2>
                        <span>综合排序</span>
                      </div>
                      <div className="qq-best-card">
                        <button
                          type="button"
                          className="qq-best-cover"
                          onClick={playTopSong}
                          aria-label={`播放 ${topSong.name}`}
                        >
                          <Cover src={topSong.pic || topCover} seed={topSong.name} track={topSong} />
                          <span className="qq-best-cover-play"><Play size={17} fill="currentColor" /></span>
                        </button>
                        <button type="button" className="qq-best-main" onClick={playTopSong}>
                          <span className="qq-best-kind">单曲{topSong.lossless ? ' · SQ' : ''}</span>
                          <strong className="qq-best-title"><Highlight text={topSong.name} query={searchedQuery} /></strong>
                          <span className="qq-best-sub">{(topSong.artist || []).join(' / ') || '未知歌手'}</span>
                          <span className="qq-best-meta">
                            {topSong.album ? `专辑《${topSong.album}》 · ` : ''}{sourceLabel(topSong.source)}
                          </span>
                        </button>
                        <button type="button" className="qq-best-go" onClick={playTopSong} aria-label="播放最佳匹配">
                          <Play size={22} fill="currentColor" />
                        </button>
                      </div>
                    </>
                  )}
                  <div className="qq-best-links">
                    <button type="button" onClick={() => setTab('songs')}>
                      <b>单曲</b><span>{songCount} 首</span><ChevronRight size={16} />
                    </button>
                    <button type="button" onClick={() => setTab('playlists')}>
                      <b>歌单</b><span>{playlistCount} 个</span><ChevronRight size={16} />
                    </button>
                    <button type="button" onClick={() => setTab(artistCount ? 'artists' : 'albums')}>
                      <b>{artistCount ? '歌手' : '专辑'}</b>
                      <span>{artistCount || albumCount} {artistCount ? '位' : '张'}</span>
                      <ChevronRight size={16} />
                    </button>
                  </div>
                </section>

                <section className="qq-sr-section">
                  <div className="qq-sr-section-head">
                    <div className="qq-sr-section-title">
                      <h2>歌单</h2>
                      <span>{extraTotal.playlists ? `${extraTotal.playlists} 个` : ''}</span>
                    </div>
                    <div className="qq-sr-section-actions">
                      <button type="button" onClick={() => setTab('playlists')}>查看全部</button>
                      {playlistSort !== 'default' && (
                        <button type="button" onClick={() => setPlaylistSort('default')}>重置筛选</button>
                      )}
                    </div>
                  </div>
                  {playlistSortChips}
                  {renderPlaylistList(5)}
                  {extraHasMore.playlists && sortedPlaylists.length > 5 && (
                    <button type="button" className="qq-sr-more-btn" onClick={() => setTab('playlists')}>
                      查看全部 {extraTotal.playlists ? `${extraTotal.playlists} ` : ''}个歌单
                      <ChevronRight size={16} />
                    </button>
                  )}
                </section>

                <section className="qq-sr-section">
                  <div className="qq-sr-section-head">
                    <div className="qq-sr-section-title">
                      <h2>歌曲</h2>
                      <span>{total ? `${total} 首` : results.length ? `${results.length} 首` : ''}</span>
                    </div>
                    <div className="qq-sr-section-actions">
                      <button type="button" onClick={() => playAll(results, 0).catch(() => undefined)} disabled={!results.length}>
                        <Play size={13} fill="currentColor" />播放
                      </button>
                      <button type="button" onClick={() => shufflePlay(results).catch(() => undefined)} disabled={!results.length}>
                        <Shuffle size={13} />随机
                      </button>
                    </div>
                  </div>
                  {loading && !results.length ? (
                    <SkeletonRows count={4} />
                  ) : results.length === 0 ? (
                    <div className="qq-sr-empty">
                      <Search size={28} />
                      <strong>没有找到相关歌曲</strong>
                      <span>可以尝试歌单、专辑或歌手分类</span>
                    </div>
                  ) : (
                    <>
                      <div className="qq-sr-song-list">{results.slice(0, 6).map((t, i) => renderSong(t, i))}</div>
                      <button type="button" className="qq-sr-more-btn" onClick={() => setTab('songs')}>
                        查看全部歌曲
                        <ChevronRight size={16} />
                      </button>
                    </>
                  )}
                </section>
              </>
            )}
          </div>

          {/* 歌曲 */}
          <div ref={songsPaneRef} className="qq-sr-pane qq-search-results qq-sr-songs">
            <div className="qq-search-chips">
              {enabledSourceList.map((s) => (
                <button
                  key={s.value}
                  type="button"
                  className={cn('qq-search-chip', source === s.value && 'active')}
                  onClick={() => changeSource(s.value)}
                >
                  {s.label}
                </button>
              ))}
            </div>
            <div className="qq-sr-section-head qq-sr-songs-head">
              <div className="qq-sr-section-title">
                <h2>歌曲</h2>
                <span>{loading ? '搜索中…' : total ? `${total} 首` : results.length ? `${results.length} 首` : ''}</span>
              </div>
              {results.length > 0 && (
                <div className="qq-sr-section-actions">
                  <button type="button" onClick={() => playAll(results, 0).catch(() => undefined)}>
                    <Play size={13} fill="currentColor" />播放
                  </button>
                  <button type="button" onClick={() => shufflePlay(results).catch(() => undefined)}>
                    <Shuffle size={13} />随机
                  </button>
                </div>
              )}
            </div>
            {loading ? (
              <QqLoading page label={`正在搜索 ${searchedQuery}…`} className="qq-search-loading-page" />
            ) : results.length === 0 ? (
              <div className="qq-sr-empty">
                <Search size={28} />
                <strong>没有找到「{searchedQuery}」相关的歌曲</strong>
                <span>换个音源或关键词再试试</span>
              </div>
            ) : (
              <>
                <VirtualList
                  items={results}
                  className="qq-sr-song-list qq-sr-song-list-full"
                  estimateRowHeight={54}
                  scroller={getSongsScroller}
                  keyOf={(track, i) => `${track.source}:${track.id}:${i}`}
                  renderItem={(track, i) => renderSong(track, i)}
                />
                <InfiniteScrollTrigger
                  hasMore={hasMore}
                  loading={loadingMore}
                  onLoadMore={loadMore}
                  endText={`已经到底啦 · 共 ${results.length} 首歌曲`}
                />
              </>
            )}
          </div>

          {/* 歌单 */}
          <div className="qq-sr-pane qq-search-results qq-sr-playlists">
            <div className="qq-sr-section-head">
              <div className="qq-sr-section-title">
                <h2>歌单</h2>
                <span>{extraLoading ? '加载中…' : extraTotal.playlists ? `${extraTotal.playlists} 个` : playlists.length ? `${playlists.length} 个` : ''}</span>
              </div>
            </div>
            {playlistSortChips}
            {renderPlaylistList()}
            {playlists.length > 0 && (
              <InfiniteScrollTrigger
                hasMore={Boolean(extraHasMore.playlists)}
                loading={extraMoreLoading}
                onLoadMore={loadMoreExtra}
                endText={`已经到底啦 · 共 ${playlists.length} 个歌单`}
              />
            )}
          </div>

          {/* 节目 */}
          <div className="qq-sr-pane qq-search-results qq-sr-programs">
            <div className="qq-sr-section-head">
              <div className="qq-sr-section-title">
                <h2>节目</h2>
                <span>{extraLoading ? '加载中…' : extraTotal.programs ? `${extraTotal.programs} 个` : programs.length ? `${programs.length} 个` : ''}</span>
              </div>
            </div>
            {extraLoading && !programs.length ? (
              <SkeletonRows count={4} />
            ) : programs.length === 0 ? (
              <div className="qq-sr-empty">
                <Radio size={30} />
                <strong>暂无相关节目</strong>
                <span>试试其他关键词，或切换到「歌单」中探索</span>
              </div>
            ) : (
              <>
                <div className="qq-sr-program-list">
                  {programs.map((p) => (
                    <button key={p.id} type="button" className="qq-sr-program-row" onClick={() => navigate({ name: 'playlist', id: p.id, kind: 'online', title: p.name, cover: p.cover || null })}>
                      <span className="qq-sr-program-cover"><Cover src={p.cover} seed={p.name} /></span>
                      <span className="qq-sr-program-info">
                        <strong><Highlight text={p.name} query={searchedQuery} /></strong>
                        <span>{p.creator || '未知主播'}{p.category ? ` · ${p.category}` : ''}</span>
                        <em>
                          {p.trackCount ? `${p.trackCount} 期` : ''}
                          {p.playCount ? ` · ${formatCount(p.playCount)} 次播放` : ''}
                        </em>
                      </span>
                      <span className="qq-sr-program-play"><Play size={16} fill="currentColor" /></span>
                    </button>
                  ))}
                </div>
                <InfiniteScrollTrigger
                  hasMore={Boolean(extraHasMore.programs)}
                  loading={extraMoreLoading}
                  onLoadMore={loadMoreExtra}
                  endText={`已经到底啦 · 共 ${programs.length} 个节目`}
                />
              </>
            )}
          </div>

          {/* 专辑 */}
          <div className="qq-sr-pane qq-search-results qq-sr-albums">
            <div className="qq-sr-section-head">
              <div className="qq-sr-section-title">
                <h2>专辑</h2>
                <span>{extraLoading ? '加载中…' : extraTotal.albums ? `${extraTotal.albums} 张` : albums.length ? `${albums.length} 张` : ''}</span>
              </div>
            </div>
            {extraLoading && !albums.length ? (
              <SkeletonRows count={4} />
            ) : albums.length === 0 ? (
              <div className="qq-sr-empty">
                <Disc3 size={30} />
                <strong>暂无相关专辑</strong>
                <span>试试其他关键词</span>
              </div>
            ) : (
              <>
                <div className="qq-sr-album-grid">
                  {albums.map((al) => (
                    <button
                      key={al.id}
                      type="button"
                      className="qq-sr-album-card"
                      onClick={() => navigate({ name: 'album', id: al.id, title: al.name })}
                    >
                      <span className="qq-sr-album-cover"><Cover src={al.cover} seed={al.name} /></span>
                      <strong><Highlight text={al.name} query={searchedQuery} /></strong>
                      <em>{al.artist || '未知歌手'}</em>
                      {al.publishTime ? <span>{formatTime(al.publishTime / 1000).replace(/^\d+:/, '')} 发行</span> : null}
                    </button>
                  ))}
                </div>
                <InfiniteScrollTrigger
                  hasMore={Boolean(extraHasMore.albums)}
                  loading={extraMoreLoading}
                  onLoadMore={loadMoreExtra}
                  endText={`已经到底啦 · 共 ${albums.length} 张专辑`}
                />
              </>
            )}
          </div>

          {/* 歌手 */}
          <div className="qq-sr-pane qq-search-results qq-sr-artists">
            <div className="qq-sr-section-head">
              <div className="qq-sr-section-title">
                <h2>歌手</h2>
                <span>{extraLoading ? '加载中…' : extraTotal.artists ? `${extraTotal.artists} 位` : artists.length ? `${artists.length} 位` : ''}</span>
              </div>
            </div>
            {extraLoading && !artists.length ? (
              <SkeletonRows count={4} />
            ) : artists.length === 0 ? (
              <div className="qq-sr-empty">
                <UserRound size={30} />
                <strong>暂无相关歌手</strong>
                <span>试试其他关键词</span>
              </div>
            ) : (
              <>
                <div className="qq-sr-artist-list">
                  {artists.map((ar) => (
                    <button
                      key={ar.id}
                      type="button"
                      className="qq-sr-artist-row"
                      onClick={() => navigate({ name: 'artist', id: ar.id, title: ar.name })}
                    >
                      <span className="qq-sr-artist-avatar"><Cover src={ar.pic} seed={ar.name} /></span>
                      <span className="qq-sr-artist-info">
                        <strong><Highlight text={ar.name} query={searchedQuery} /></strong>
                        <em>
                          {ar.alias?.length ? `${ar.alias.join(' / ')} · ` : ''}
                          {ar.musicSize ? `${ar.musicSize} 首单曲` : '歌手'}
                          {ar.albumSize ? ` · ${ar.albumSize} 张专辑` : ''}
                        </em>
                      </span>
                      <ChevronRight size={22} className="qq-sr-chevron" />
                    </button>
                  ))}
                </div>
                <InfiniteScrollTrigger
                  hasMore={Boolean(extraHasMore.artists)}
                  loading={extraMoreLoading}
                  onLoadMore={loadMoreExtra}
                  endText={`已经到底啦 · 共 ${artists.length} 位歌手`}
                />
              </>
            )}
          </div>

          {/* 视频 */}
          <div className="qq-sr-pane qq-search-results qq-sr-videos">
            <div className="qq-sr-section-head">
              <div className="qq-sr-section-title">
                <h2>视频</h2>
                <span>{extraLoading ? '加载中…' : extraTotal.videos ? `${extraTotal.videos} 个` : videos.length ? `${videos.length} 个` : ''}</span>
              </div>
            </div>
            {extraLoading && !videos.length ? (
              <SkeletonRows count={4} />
            ) : videos.length === 0 ? (
              <div className="qq-sr-empty">
                <Film size={30} />
                <strong>暂无相关视频</strong>
                <span>试试其他关键词</span>
              </div>
            ) : (
              <>
                <div className="qq-sr-video-grid">
                  {videos.map((v) => (
                    <button key={v.id} type="button" className="qq-sr-video-card" onClick={() => toast.info('视频播放', '当前版本暂支持音乐与音频播放')}>
                      <span className="qq-sr-video-cover">
                        <Cover src={v.cover} seed={v.title} />
                        <span className="qq-sr-video-play"><Play size={18} fill="currentColor" /></span>
                        {v.duration ? <em>{formatDuration(v.duration)}</em> : null}
                      </span>
                      <strong><Highlight text={v.title} query={searchedQuery} /></strong>
                      <span>{v.creator || '未知作者'}{v.playCount ? ` · ${formatCount(v.playCount)} 播放` : ''}</span>
                    </button>
                  ))}
                </div>
                <InfiniteScrollTrigger
                  hasMore={Boolean(extraHasMore.videos)}
                  loading={extraMoreLoading}
                  onLoadMore={loadMoreExtra}
                  endText={`已经到底啦 · 共 ${videos.length} 个视频`}
                />
              </>
            )}
          </div>
        </SwipePager>
      )}
    </div>
  )
}