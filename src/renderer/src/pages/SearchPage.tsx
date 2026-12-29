import { useEffect, useRef, useState } from 'react'
import {
  Disc3,
  Download,
  Flame,
  History,
  ListMusic,
  Loader2,
  Music2,
  Play,
  RefreshCw,
  Search,
  Shuffle,
  Sparkles,
  User,
  X
} from 'lucide-react'
import type { ApiSource, Track } from '@shared/types'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { useSettingsStore } from '@/store/settings'
import { toast } from '@/store/toast'
import { cn, safeError, sourceLabel } from '@/lib/utils'
import { TrackList } from '@/components/TrackList'
import { TrackRowsSkeleton } from '@/components/Skeleton'
import { EmptyState } from '@/components/EmptyState'
import { InfiniteScrollTrigger } from '@/components/InfiniteScrollTrigger'

const HOT_SEARCHES = [
  '爱久见人心',
  '晴天',
  '起风了',
  '夜曲',
  '稻香',
  '光年之外',
  '演员',
  '孤勇者',
  '后来',
  '小幸运',
  '海阔天空',
  '富士山下'
]

const SOURCE_OPTIONS: { value: ApiSource; label: string; desc: string }[] = [
  { value: 'all', label: '综合搜索', desc: '网易云 + Joox + 无损音乐 + MusicFree' },
  { value: 'netease', label: '网易云', desc: '曲库最全' },
  { value: 'joox', label: 'Joox', desc: '备用音源' },
  { value: 'flac', label: '无损音乐', desc: '完整版 / 无损回退' },
  { value: 'musicfree', label: 'MusicFree', desc: '聚合酷我、酷狗、QQ、咪咕、网易、汽水插件并校验音频' }
]

const SUGGEST_ICONS: Record<string, typeof Music2> = {
  song: Music2,
  artist: User,
  album: Disc3,
  playlist: ListMusic
}

export function SearchPage() {
  const page = useAppStore((s) => s.page)
  const navigate = useAppStore((s) => s.navigate)
  const openDownloadDialog = useAppStore((s) => s.openDownloadDialog)
  const playAll = usePlayerStore((s) => s.playAll)
  const shufflePlay = usePlayerStore((s) => s.shufflePlay)
  const enabledSources = useSettingsStore((s) => s.settings.enabledSources)
  const searchHistory = useLibraryStore((s) => s.searchHistory)
  const addSearchHistory = useLibraryStore((s) => s.addSearchHistory)
  const removeSearchHistory = useLibraryStore((s) => s.removeSearchHistory)
  const clearSearchHistory = useLibraryStore((s) => s.clearSearchHistory)

  const initialQuery = page.name === 'search' ? page.query || '' : ''
  const initialSource = page.name === 'search' ? page.source || 'flac' : 'flac'

  const [query, setQuery] = useState(initialQuery)
  const [source, setSource] = useState<ApiSource>(initialSource)
  const [results, setResults] = useState<Track[]>([])
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [searched, setSearched] = useState(false)
  const [searchedQuery, setSearchedQuery] = useState('')
  const [pageNum, setPageNum] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [total, setTotal] = useState<number | undefined>(undefined)
  const [suggestions, setSuggestions] = useState<{ text: string; type: string }[]>([])
  const [showSuggest, setShowSuggest] = useState(false)

  const inputRef = useRef<HTMLInputElement>(null)
  const requestRef = useRef(0)
  const suggestTimer = useRef<number | null>(null)
  const suggestReqRef = useRef(0)
  const lastSearchedRef = useRef('')

  const runSearch = async (rawQuery: string, src: ApiSource, pageNo: number, append: boolean) => {
    const keyword = rawQuery.trim()
    if (!keyword) {
      setSearched(false)
      setResults([])
      setError('')
      setSearchedQuery('')
      lastSearchedRef.current = ''
      navigate({ name: 'search' }, { replace: true })
      return
    }
    const reqId = ++requestRef.current
    if (append) {
      setLoadingMore(true)
    } else {
      setLoading(true)
      setError('')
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
          return [...prev, ...(res.items as Track[]).filter((t) => !seen.has(`${t.source}:${t.id}`))]
        })
      } else {
        setResults(res.items)
        addSearchHistory(keyword)
        lastSearchedRef.current = `${src}:${keyword}`
        navigate({ name: 'search', query: keyword, source: src }, { replace: true })
      }
      setHasMore(Boolean(res.hasMore) && (res.items || []).length > 0)
      setTotal(res.total)
      setPageNum(pageNo)
    } catch (err) {
      if (reqId !== requestRef.current) return
      if (append) toast.error('加载更多失败', safeError(err))
      else setError(safeError(err))
    } finally {
      if (reqId === requestRef.current) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }

  useEffect(() => {
    if (page.name !== 'search') return
    const q = (page.query || '').trim()
    const src = page.source || 'flac'
    if (q && `${src}:${q}` !== lastSearchedRef.current) {
      setQuery(q)
      setSource(src)
      runSearch(q, src, 1, false).catch(() => undefined)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page])

  useEffect(() => {
    const focus = () => {
      inputRef.current?.focus()
      inputRef.current?.select()
    }
    window.addEventListener('pulque:focus-search', focus)
    return () => window.removeEventListener('pulque:focus-search', focus)
  }, [])

  const cancelSuggest = () => {
    suggestReqRef.current += 1
    if (suggestTimer.current) {
      window.clearTimeout(suggestTimer.current)
      suggestTimer.current = null
    }
    setSuggestions([])
    setShowSuggest(false)
  }

  const submit = (e?: React.FormEvent) => {
    e?.preventDefault()
    cancelSuggest()
    runSearch(query, source, 1, false).catch(() => undefined)
  }

  const chooseSource = (next: ApiSource) => {
    setSource(next)
    if (query.trim() && searched) {
      runSearch(query, next, 1, false).catch(() => undefined)
    }
  }

  const onInputChange = (value: string) => {
    setQuery(value)
    if (suggestTimer.current) window.clearTimeout(suggestTimer.current)
    const reqId = ++suggestReqRef.current
    if (!value.trim()) {
      setSuggestions([])
      setShowSuggest(false)
      return
    }
    suggestTimer.current = window.setTimeout(async () => {
      try {
        const list = await window.pulque.api.suggest(value.trim())
        if (reqId !== suggestReqRef.current) return
        setSuggestions(list || [])
        setShowSuggest(Boolean(list && list.length))
      } catch {
        if (reqId === suggestReqRef.current) setSuggestions([])
      }
    }, 240)
  }

  const pickKeyword = (keyword: string) => {
    cancelSuggest()
    setQuery(keyword)
    runSearch(keyword, source, 1, false).catch(() => undefined)
  }

  const clearSearch = () => {
    cancelSuggest()
    setQuery('')
    runSearch('', source, 1, false).catch(() => undefined)
    inputRef.current?.focus()
  }

  const loadMore = () => {
    if (loadingMore || loading || !hasMore || !searchedQuery) return
    runSearch(searchedQuery, source, pageNum + 1, true).catch(() => undefined)
  }

  const sourceOptions = SOURCE_OPTIONS.filter(
    (opt) => opt.value === 'all' || (enabledSources as any)?.[opt.value] !== false
  )

  useEffect(() => {
    if (source !== 'all' && (enabledSources as any)?.[source] === false) {
      setSource('all')
      if (searchedQuery) runSearch(searchedQuery, 'all', 1, false).catch(() => undefined)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabledSources])

  return (
    <div className="page search-page">
      <div className="page-head">
        <div>
          <h1 className="page-title">搜索音乐</h1>
          <p className="page-subtitle">搜索歌曲、歌手、专辑，多音源自动匹配可用播放地址</p>
        </div>
      </div>

      <div className="search-top">
        <form className="search-form" onSubmit={submit}>
          <Search size={20} className="search-form-icon" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => onInputChange(e.target.value)}
            onFocus={() => suggestions.length && setShowSuggest(true)}
            onBlur={() => window.setTimeout(() => setShowSuggest(false), 160)}
            placeholder="搜索歌曲、歌手或专辑，例如：爱久见人心"
            spellCheck={false}
            autoComplete="off"
            aria-label="搜索关键词"
          />
          {query && (
            <button type="button" className="search-clear" onClick={clearSearch} aria-label="清空搜索">
              <X size={16} />
            </button>
          )}
          <button type="submit" className="btn btn-primary search-submit" disabled={loading}>
            {loading ? <Loader2 size={17} className="spin" /> : <Search size={17} />}
            搜索
          </button>
          {showSuggest && suggestions.length > 0 && (
            <div className="search-suggest">
              {suggestions.map((s, i) => {
                const Icon = SUGGEST_ICONS[s.type] || Search
                return (
                  <button
                    key={`${s.type}-${s.text}-${i}`}
                    type="button"
                    className="suggest-item"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pickKeyword(s.text)}
                  >
                    <Icon size={15} />
                    <span>{s.text}</span>
                    <em>
                      {s.type === 'song' ? '歌曲' : s.type === 'artist' ? '歌手' : s.type === 'album' ? '专辑' : '歌单'}
                    </em>
                  </button>
                )
              })}
            </div>
          )}
        </form>
        <div className="search-filters">
          <div className="source-chips">
            {sourceOptions.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={cn('source-chip', source === opt.value && 'active')}
                onClick={() => chooseSource(opt.value)}
                title={opt.desc}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <span className="search-hint">按 Enter 搜索 · 支持多音源与 MusicFree 聚合搜索</span>
        </div>
      </div>

      {!searched && !loading && (
        <div className="search-discover">
          <section className="search-panel">
            <div className="search-panel-head">
              <h3>
                <History size={17} />
                搜索历史
              </h3>
              {searchHistory.length > 0 && (
                <button type="button" className="text-btn" onClick={clearSearchHistory}>
                  清空
                </button>
              )}
            </div>
            {searchHistory.length === 0 ? (
              <div className="search-panel-empty">还没有搜索记录，试试右侧的热门搜索吧</div>
            ) : (
              <div className="history-chips">
                {searchHistory.map((k) => (
                  <span key={k} className="history-chip">
                    <button type="button" onClick={() => pickKeyword(k)}>
                      {k}
                    </button>
                    <button
                      type="button"
                      className="history-chip-x"
                      onClick={() => removeSearchHistory(k)}
                      aria-label={`删除 ${k}`}
                    >
                      <X size={12} />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </section>

          <section className="search-panel">
            <div className="search-panel-head">
              <h3>
                <Flame size={17} />
                热门搜索
              </h3>
            </div>
            <div className="hot-search-grid">
              {HOT_SEARCHES.map((k, i) => (
                <button key={k} type="button" className="hot-search-item" onClick={() => pickKeyword(k)}>
                  <span className={cn('hot-rank', i < 3 && 'top')}>{i + 1}</span>
                  <span>{k}</span>
                </button>
              ))}
            </div>
          </section>

          <section className="search-tip-card">
            <div className="search-tip-icon">
              <Sparkles size={20} />
            </div>
            <div>
              <h4>关于搜索与音源</h4>
              <p>
                综合搜索会同时检索网易云、Joox、无损音乐与 MusicFree，识别歌曲、歌手、专辑等搜索意图，按精确匹配、版本过滤与跨平台热度智能排序并合并重复结果。播放或下载时，如果当前音源不可用，谱雀音乐会自动回退到其他可用音源或音质，并在界面中提示。
              </p>
            </div>
          </section>
        </div>
      )}

      {searched && (
        <div className="search-results">
          <div className="search-result-head">
            <div className="search-result-title">
              <h2>
                搜索结果 <span>“{searchedQuery}”</span>
              </h2>
              {!loading && !error && (
                <p>
                  共找到 {total ?? results.length} 首歌曲
                  {source === 'all' ? ' · 综合搜索' : ` · ${sourceLabel(source)}`}
                  {' · '}
                  <span className="smart-rank-hint">智能排序</span>
                </p>
              )}
            </div>
            {!loading && !error && results.length > 0 && (
              <div className="search-result-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => playAll(results, 0).catch(() => undefined)}
                >
                  <Play size={15} fill="currentColor" />
                  播放全部
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => shufflePlay(results).catch(() => undefined)}
                >
                  <Shuffle size={15} />
                  随机播放
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => openDownloadDialog(results, `搜索：${searchedQuery}`)}
                >
                  <Download size={15} />
                  下载全部
                </button>
              </div>
            )}
          </div>

          {loading && <TrackRowsSkeleton rows={8} />}

          {!loading && error && (
            <EmptyState
              icon={<Music2 size={28} />}
              title="搜索失败"
              description={error}
              action={
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => runSearch(searchedQuery, source, 1, false).catch(() => undefined)}
                >
                  <RefreshCw size={16} />
                  重试
                </button>
              }
            />
          )}

          {!loading && !error && results.length === 0 && (
            <EmptyState
              icon={<Search size={28} />}
              title="没有找到相关歌曲"
              description="换个关键词试试，或者切换到「综合搜索」同时检索多个音源。"
              action={
                <button type="button" className="btn btn-secondary" onClick={clearSearch}>
                  重新搜索
                </button>
              }
            />
          )}

          {!loading && !error && results.length > 0 && (
            <>
              <TrackList tracks={results} list={results} showAlbum showSource />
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
