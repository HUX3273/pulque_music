import { useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { Track } from '@shared/types'
import { usePlayerStore } from '@/store/player'
import { toast } from '@/store/toast'
import { cn, formatDuration, safeError, sourceLabel } from '@/lib/utils'
import { Cover } from '@/components/Cover'
import { MobileQqHeader } from '@/components/MobileQqHeader'
import { InfiniteScrollTrigger } from '@/components/InfiniteScrollTrigger'
import { QqPlay, QqSearch } from '@/components/QqIcons'
import { useAppStore } from '@/store/app'
import { useHorizontalSwipe } from '@/lib/useHorizontalSwipe'

const LISTEN_CHIPS = ['有声书', '播客', '历史', '相声', '儿童故事', '悬疑小说', '英语听力', '电台']

export function MobileListenPage({ embedded = false, active = true }: { embedded?: boolean; active?: boolean } = {}) {
  const playTrack = usePlayerStore((s) => s.playTrack)
  const navigate = useAppStore((s) => s.navigate)
  const setHomeTab = useAppStore((s) => s.setHomeTab)
  const rootRef = useRef<HTMLDivElement | null>(null)
  // 嵌入首页分页器时懒加载：第一次滑到该页才发起搜索
  const [activated, setActivated] = useState(active || !embedded)
  const [query, setQuery] = useState('有声书')
  const [searchedQuery, setSearchedQuery] = useState('')
  const [results, setResults] = useState<Track[]>([])
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [pageNum, setPageNum] = useState(1)
  const [total, setTotal] = useState<number | undefined>(undefined)
  const [searched, setSearched] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const requestRef = useRef(0)

  const runSearch = async (raw: string, pageNo: number, append: boolean) => {
    const keyword = raw.trim()
    if (!keyword) return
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
      const res = await window.pulque.api.search(keyword, 'all', pageNo, 20)
      if (reqId !== requestRef.current) return
      if (append) {
        setResults((prev) => {
          const seen = new Set(prev.map((t) => `${t.source}:${t.id}`))
          return [...prev, ...(res.items || []).filter((t: Track) => !seen.has(`${t.source}:${t.id}`))]
        })
      } else {
        setResults(res.items || [])
      }
      setHasMore(Boolean(res.hasMore) && (res.items || []).length > 0)
      setTotal(res.total)
      setPageNum(pageNo)
    } catch (err) {
      if (reqId !== requestRef.current) return
      toast.error('加载听书内容失败', safeError(err))
    } finally {
      if (reqId === requestRef.current) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }

  useEffect(() => {
    if (active) setActivated(true)
  }, [active])

  useEffect(() => {
    if (!activated) return
    if (!embedded) setHomeTab('听书')
    runSearch('有声书', 1, false).catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activated, embedded])

  const submit = (raw = query) => {
    const keyword = raw.trim()
    if (!keyword) return
    setQuery(keyword)
    inputRef.current?.blur()
    runSearch(keyword, 1, false).catch(() => undefined)
  }

  useHorizontalSwipe(rootRef, {
    enabled: !embedded,
    canNext: false,
    canPrev: true,
    onNext: () => undefined,
    onPrev: () => {
      setHomeTab('乐馆')
      navigate({ name: 'square' })
    },
    ignoreSelector: 'input, .qq-listen-chips'
  })

  return (
    <div className="qq-subpage qq-listen-page" ref={rootRef}>
      <MobileQqHeader title="听书" />
      <div className="qq-listen-search">
        <div className="qq-listen-input">
          <QqSearch size={17} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索有声书、播客、相声或电台"
            enterKeyHint="search"
            onKeyDown={(e) => {
              if (e.key === 'Enter') submit()
            }}
          />
          {query && (
            <button type="button" className="qq-listen-clear" onClick={() => { setQuery(''); inputRef.current?.focus() }} aria-label="清空">×</button>
          )}
        </div>
        <button type="button" className="qq-listen-submit" onClick={() => submit()}>搜索</button>
      </div>
      <div className="qq-listen-chips">
        {LISTEN_CHIPS.map((chip) => (
          <button
            key={chip}
            type="button"
            className={cn('qq-listen-chip', searchedQuery === chip && 'active')}
            onClick={() => {
              setQuery(chip)
              runSearch(chip, 1, false).catch(() => undefined)
            }}
          >
            {chip}
          </button>
        ))}
      </div>
      <div className="qq-listen-hint">听书与播客内容来自公开音频搜索，点击即可播放；更多内容可切换关键词。</div>

      {loading ? (
        <div className="qq-listen-state">
          <Loader2 size={22} className="spin" />
          <span>正在搜索「{searchedQuery}」…</span>
        </div>
      ) : !searched || results.length === 0 ? (
        <div className="qq-listen-state">
          <QqSearch size={28} />
          <p>没有找到「{searchedQuery || query}」相关的声音内容</p>
          <button type="button" className="qq-listen-retry" onClick={() => runSearch(query || '有声书', 1, false).catch(() => undefined)}>重新搜索</button>
        </div>
      ) : (
        <>
          <div className="qq-listen-summary">找到 {total ?? results.length} 条声音内容 · {searchedQuery}</div>
          <div className="qq-listen-list">
            {results.map((track) => (
              <div key={`${track.source}:${track.id}`} className="qq-listen-row" onClick={() => playTrack(track, results).catch(() => undefined)}>
                <Cover src={track.pic} seed={track.name} track={track} className="qq-listen-cover" />
                <div className="qq-listen-info">
                  <strong>{track.name}</strong>
                  <span>{track.artist.join(' / ') || '未知主播'}</span>
                  <em>{sourceLabel(track.source)}{track.album ? ` · ${track.album}` : ''}</em>
                </div>
                <div className="qq-listen-right">
                  {track.duration ? <span>{formatDuration(track.duration)}</span> : null}
                  <button type="button" className="qq-listen-play" onClick={(e) => { e.stopPropagation(); playTrack(track, results).catch(() => undefined) }} aria-label="播放">
                    <QqPlay size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>
          <InfiniteScrollTrigger
            hasMore={hasMore}
            loading={loadingMore}
            onLoadMore={() => {
              if (loadingMore || loading || !hasMore || !searchedQuery) return
              runSearch(searchedQuery, pageNum + 1, true).catch(() => undefined)
            }}
            endText={`已经到底啦 · 共 ${results.length} 条内容`}
          />
        </>
      )}
    </div>
  )
}
