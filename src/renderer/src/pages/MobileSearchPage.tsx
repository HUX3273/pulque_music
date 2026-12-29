import { useEffect, useRef, useState } from 'react'
import { Flame, History, Loader2, Play, Search, Shuffle, X } from 'lucide-react'
import type { ApiSource, Track } from '@shared/types'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { toast } from '@/store/toast'
import { cn, safeError } from '@/lib/utils'
import { TrackList } from '@/components/TrackList'

const HOT_SEARCHES = ['爱久见人心', '晴天', '起风了', '夜曲', '稻香', '光年之外', '演员', '孤勇者', '后来', '小幸运', '海阔天空', '富士山下']
const SOURCES: { value: ApiSource; label: string }[] = [
  { value: 'all', label: '综合' },
  { value: 'netease', label: '网易云' },
  { value: 'joox', label: 'Joox' }
]

export function MobileSearchPage() {
  const page = useAppStore((s) => s.page)
  const navigate = useAppStore((s) => s.navigate)
  const playAll = usePlayerStore((s) => s.playAll)
  const shufflePlay = usePlayerStore((s) => s.shufflePlay)
  const searchHistory = useLibraryStore((s) => s.searchHistory)
  const addSearchHistory = useLibraryStore((s) => s.addSearchHistory)
  const removeSearchHistory = useLibraryStore((s) => s.removeSearchHistory)
  const clearSearchHistory = useLibraryStore((s) => s.clearSearchHistory)

  const initialQuery = page.name === 'search' ? page.query || '' : ''
  const [query, setQuery] = useState(initialQuery)
  const [source, setSource] = useState<ApiSource>(page.name === 'search' ? page.source || 'all' : 'all')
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
      setHasMore(res.hasMore)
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

  return (
    <div className="mobile-page mobile-search">
      <div className="mobile-search-bar">
        <Search size={18} />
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
          <button type="button" className="mobile-search-clear" onClick={() => { setQuery(''); setSearched(false); setResults([]); setSearchedQuery('') }} aria-label="清空">
            <X size={16} />
          </button>
        )}
        <button type="button" className="mobile-search-submit" onClick={() => submit()}>搜索</button>
      </div>

      <div className="mobile-source-chips">
        {SOURCES.map((s) => (
          <button
            key={s.value}
            type="button"
            className={cn('mobile-chip', source === s.value && 'active')}
            onClick={() => changeSource(s.value)}
          >
            {s.label}
          </button>
        ))}
      </div>

      {!searched && (
        <>
          {searchHistory.length > 0 && (
            <section className="mobile-section">
              <div className="mobile-section-head">
                <h2><History size={17} /> 搜索历史</h2>
                <button type="button" onClick={clearSearchHistory}>清空</button>
              </div>
              <div className="mobile-chip-wrap">
                {searchHistory.map((k) => (
                  <span key={k} className="mobile-history-chip">
                    <button type="button" onClick={() => pickKeyword(k)}>{k}</button>
                    <button type="button" onClick={() => removeSearchHistory(k)} aria-label="删除"><X size={12} /></button>
                  </span>
                ))}
              </div>
            </section>
          )}
          <section className="mobile-section">
            <div className="mobile-section-head">
              <h2><Flame size={17} /> 热门搜索</h2>
            </div>
            <div className="mobile-hot-grid">
              {HOT_SEARCHES.map((k, i) => (
                <button key={k} type="button" className="mobile-hot-item" onClick={() => pickKeyword(k)}>
                  <span className={cn('mobile-hot-rank', i < 3 && 'top')}>{i + 1}</span>
                  <span>{k}</span>
                </button>
              ))}
            </div>
          </section>
        </>
      )}

      {searched && (
        <section className="mobile-section mobile-search-results">
          <div className="mobile-section-head">
            <h2>{loading ? '搜索中…' : `搜索结果${total ? ` · ${total} 首` : ''}`}</h2>
            {results.length > 0 && (
              <div className="mobile-section-actions">
                <button type="button" onClick={() => playAll(results, 0).catch(() => undefined)}><Play size={14} />播放</button>
                <button type="button" onClick={() => shufflePlay(results).catch(() => undefined)}><Shuffle size={14} />随机</button>
              </div>
            )}
          </div>
          {loading ? (
            <div className="mobile-home-loading"><Loader2 size={22} className="spin" /><span>正在搜索 {searchedQuery}…</span></div>
          ) : results.length === 0 ? (
            <div className="mobile-empty"><Search size={28} /><p>没有找到「{searchedQuery}」相关的歌曲</p></div>
          ) : (
            <>
              <TrackList tracks={results} showAlbum={false} showSource list={results} />
              {hasMore && (
                <button
                  type="button"
                  className="btn btn-secondary mobile-load-more"
                  disabled={loadingMore}
                  onClick={() => runSearch(searchedQuery, source, pageNum + 1, true).catch(() => undefined)}
                >
                  {loadingMore ? <Loader2 size={16} className="spin" /> : null}
                  {loadingMore ? '加载中…' : '加载更多'}
                </button>
              )}
            </>
          )}
        </section>
      )}
    </div>
  )
}
