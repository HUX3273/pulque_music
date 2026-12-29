import { useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { QqClose, QqFlame, QqHistory, QqMore, QqPlay, QqRefresh, QqSearch, QqShuffle } from '@/components/QqIcons'
import type { ApiSource, Track } from '@shared/types'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { useSettingsStore } from '@/store/settings'
import { toast } from '@/store/toast'
import { cn, formatDuration, safeError, sourceLabel } from '@/lib/utils'
import { openTrackMenu } from '@/lib/menus'
import { Cover } from '@/components/Cover'
import { InfiniteScrollTrigger } from '@/components/InfiniteScrollTrigger'

const HOT_SEARCHES = ['爱久见人心', '晴天', '起风了', '夜曲', '稻香', '光年之外', '演员', '孤勇者', '后来', '小幸运', '海阔天空', '富士山下']
const SOURCES: { value: ApiSource; label: string }[] = [
  { value: 'all', label: '综合' },
  { value: 'netease', label: '网易云' },
  { value: 'joox', label: 'Joox' },
  { value: 'flac', label: '无损音乐' },
  { value: 'musicfree', label: 'MusicFree' }
]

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
  const [source, setSource] = useState<ApiSource>(page.name === 'search' ? page.source || 'flac' : 'flac')
  const [results, setResults] = useState<Track[]>([])
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [searched, setSearched] = useState(false)
  const [searchedQuery, setSearchedQuery] = useState('')
  const [pageNum, setPageNum] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [total, setTotal] = useState<number | undefined>(undefined)
  const inputRef = useRef<HTMLInputElement>(null)
  const requestRef = useRef(0)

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
      const res = await window.pulque.api.search(keyword, src, pageNo, 20)
      if (reqId !== requestRef.current) return
      if (append) {
        setResults((prev) => {
          const seen = new Set(prev.map((t) => `${t.source}:${t.id}`))
          return [...prev, ...res.items.filter((t: Track) => !seen.has(`${t.source}:${t.id}`))]
        })
      } else {
        setResults(res.items)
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

  useEffect(() => {
    const focus = () => inputRef.current?.focus()
    window.addEventListener('pulque:focus-search', focus)
    if (initialQuery) runSearch(initialQuery, source, 1, false).catch(() => undefined)
    return () => window.removeEventListener('pulque:focus-search', focus)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const submit = (raw = query, src = source) => {
    const keyword = raw.trim()
    if (!keyword) return
    setQuery(keyword)
    addSearchHistory(keyword)
    navigate({ name: 'search', query: keyword, source: src }, { replace: true })
    runSearch(keyword, src, 1, false).catch(() => undefined)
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

  const enabledSourceList = SOURCES.filter(
    (s) => s.value === 'all' || (enabledSources as any)?.[s.value] !== false
  )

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

  const cancel = () => {
    if (historyIndex > 0) back()
    else navigate({ name: 'home' })
  }

  const clearInput = () => {
    setQuery('')
    setSearched(false)
    setResults([])
    setSearchedQuery('')
    inputRef.current?.focus()
  }

  const openMore = (e: React.MouseEvent, track: Track) => {
    e.stopPropagation()
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    openTrackMenu(track, {
      x: rect.right - 4,
      y: rect.bottom + 4,
      list: results,
      onPlay: () => playTrack(track, results).catch(() => undefined)
    })
  }

  return (
    <div className="mobile-page qq-search-page">
      <div className="qq-search-top">
        <div className="qq-search-input">
          <QqSearch size={18} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索歌曲、歌手或专辑"
            enterKeyHint="search"
            onKeyDown={(e) => {
              if (e.key === 'Enter') submit()
            }}
          />
          {query && (
            <button type="button" className="qq-search-clear" onClick={clearInput} aria-label="清空">
              <QqClose size={15} />
            </button>
          )}
        </div>
        <button type="button" className="qq-search-cancel" onClick={cancel}>取消</button>
      </div>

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

      {!searched && (
        <div className="qq-search-idle">
          {searchHistory.length > 0 && (
            <section className="qq-search-block">
              <div className="qq-search-block-head">
                <h2><QqHistory size={16} />搜索历史</h2>
                <button type="button" onClick={clearSearchHistory}>清空</button>
              </div>
              <div className="qq-search-history">
                {searchHistory.map((k) => (
                  <span key={k} className="qq-history-chip">
                    <button type="button" onClick={() => pickKeyword(k)}>{k}</button>
                    <button type="button" onClick={() => removeSearchHistory(k)} aria-label="删除"><QqClose size={11} /></button>
                  </span>
                ))}
              </div>
            </section>
          )}
          <section className="qq-search-block">
            <div className="qq-search-block-head">
              <h2><QqFlame size={16} />热门搜索</h2>
            </div>
            <div className="qq-hot-grid">
              {HOT_SEARCHES.map((k, i) => (
                <button key={k} type="button" className="qq-hot-item" onClick={() => pickKeyword(k)}>
                  <span className={cn('qq-hot-rank', i < 3 && 'top')}>{i + 1}</span>
                  <span>{k}</span>
                </button>
              ))}
            </div>
          </section>
        </div>
      )}

      {searched && (
        <div className="qq-search-results">
          <div className="qq-search-result-head">
            <h2>
              {loading ? '搜索中…' : `搜索结果${total ? ` · ${total} 首` : results.length ? ` · ${results.length} 首` : ''}`}
              {!loading && results.length > 0 && <em className="qq-smart-rank">智能排序</em>}
            </h2>
            {results.length > 0 && (
              <div className="qq-search-result-actions">
                <button type="button" onClick={() => playAll(results, 0).catch(() => undefined)}><QqPlay size={13} />播放</button>
                <button type="button" onClick={() => shufflePlay(results).catch(() => undefined)}><QqShuffle size={13} />随机</button>
              </div>
            )}
          </div>

          {loading ? (
            <div className="qq-search-loading">
              <Loader2 size={22} className="spin" />
              <span>正在搜索 {searchedQuery}…</span>
            </div>
          ) : results.length === 0 ? (
            <div className="qq-search-empty">
              <QqSearch size={28} />
              <p>没有找到「{searchedQuery}」相关的歌曲</p>
              {source === 'musicfree' && (
                <button
                  type="button"
                  className="qq-search-retry-btn"
                  onClick={() => {
                    try {
                      ;(window.pulque.api as any).warmupMusicFree?.()
                    } catch {
                      // best-effort
                    }
                    runSearch(searchedQuery, source, 1, false).catch(() => undefined)
                  }}
                >
                  <QqRefresh size={14} />
                  重新加载 MusicFree 音源
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="qq-search-list">
                {results.map((track) => {
                  const vip = Number(track.fee || 0) === 1 || Number(track.fee || 0) === 4
                  return (
                    <div
                      key={`${track.source}:${track.id}`}
                      className="qq-search-row"
                      onClick={() => playTrack(track, results).catch(() => undefined)}
                    >
                      <Cover src={track.pic} seed={track.name} className="qq-search-cover" />
                      <div className="qq-search-info">
                        <div className="qq-search-title-line">
                          <span className="qq-search-title">{track.name}</span>
                          {vip && <span className="qq-vip-tag">VIP</span>}
                          <span className={`qq-source-tag source-${track.source}`}>{sourceLabel(track.source)}</span>
                        </div>
                        <div className="qq-search-artist">{track.artist.join(' / ') || '未知歌手'}</div>
                      </div>
                      <div className="qq-search-right">
                        <span className="qq-search-duration">{formatDuration(track.duration || 0)}</span>
                        <button type="button" className="qq-search-more" onClick={(e) => openMore(e, track)} aria-label="更多操作">
                          <QqMore size={18} />
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
              <InfiniteScrollTrigger
                hasMore={hasMore}
                loading={loadingMore}
                onLoadMore={loadMore}
                endText={`已经到底啦 · 共 ${results.length} 首歌曲`}
              />
            </>
          )}
        </div>
      )}
    </div>
  )
}
