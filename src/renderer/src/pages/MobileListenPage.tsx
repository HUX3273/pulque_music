import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Baby,
  BookOpen,
  Compass,
  Ghost,
  Landmark,
  Loader2,
  MicVocal,
  Mountain,
  Sparkles,
  X,
  type LucideIcon
} from 'lucide-react'
import type { Track } from '@shared/types'
import { usePlayerStore } from '@/store/player'
import { useSyncStore } from '@/store/sync'
import { toast } from '@/store/toast'
import { cn, formatCount, formatDuration, safeError } from '@/lib/utils'
import { Cover } from '@/components/Cover'
import { MobileQqHeader } from '@/components/MobileQqHeader'
import { QqDiamond, QqHeadphones, QqPlay, QqSearch } from '@/components/QqIcons'
import { useAppStore } from '@/store/app'
import { useHorizontalSwipe } from '@/lib/useHorizontalSwipe'

const LISTEN_CHIPS = ['有声书', '播客', '历史', '相声', '儿童故事', '悬疑小说', '英语听力', '电台']

interface CircleItem {
  name: string
  query: string
  color: [string, string]
  icon: LucideIcon
}

const CIRCLES: CircleItem[] = [
  { name: '全部分类', query: '', color: ['#59606e', '#2b2f38'], icon: Compass },
  { name: '哈利波特', query: '哈利波特 有声书', color: ['#5b6fd6', '#2b3a8f'], icon: Sparkles },
  { name: '喜马拉雅', query: '喜马拉雅 有声书', color: ['#e0a24a', '#8a4a1d'], icon: Mountain },
  { name: '趣听历史', query: '历史 有声书', color: ['#d05a4e', '#6e2320'], icon: Landmark },
  { name: '精神食粮', query: '好书 精读', color: ['#7a6bd8', '#3b2c7a'], icon: BookOpen },
  { name: '儿童故事', query: '儿童故事', color: ['#4aa8a0', '#1e5b58'], icon: Baby },
  { name: '相声评书', query: '相声 评书', color: ['#c08a3e', '#6b4314'], icon: MicVocal },
  { name: '悬疑推理', query: '悬疑推理 小说', color: ['#4a5568', '#1f2430'], icon: Ghost }
]

const RANK_TABS: { key: string; label: string; query: string }[] = [
  { key: 'premium', label: '精品榜', query: '有声书 精品' },
  { key: 'best', label: '畅销榜', query: '畅销 小说 有声书' },
  { key: 'rise', label: '飙升榜', query: '热门 有声书' },
  { key: 'fresh', label: '新品榜', query: '新书 有声书' }
]

const HERO_GRADIENTS: [string, string][] = [
  ['#b12a2a', '#3e0d0d'],
  ['#8a9a7a', '#3c4834']
]

export function MobileListenPage({ embedded = false, active = true }: { embedded?: boolean; active?: boolean } = {}) {
  const playTrack = usePlayerStore((s) => s.playTrack)
  const navigate = useAppStore((s) => s.navigate)
  const setHomeTab = useAppStore((s) => s.setHomeTab)
  const syncStatus = useSyncStore((s) => s.status) as any
  const rootRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const cacheRef = useRef<Map<string, Track[]>>(new Map())

  const [activated, setActivated] = useState(active || !embedded)
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState('premium')
  const [circle, setCircle] = useState('')
  const [rankItems, setRankItems] = useState<Track[]>([])
  const [guessItems, setGuessItems] = useState<Track[]>([])
  const [circleItems, setCircleItems] = useState<Track[]>([])
  const [loading, setLoading] = useState(false)
  const [circleLoading, setCircleLoading] = useState(false)
  const [sheetOpen, setSheetOpen] = useState(false)
  const reqRef = useRef(0)

  const fetchTracks = async (q: string): Promise<Track[]> => {
    const key = q.trim()
    if (!key) return []
    const cached = cacheRef.current.get(key)
    if (cached) return cached
    try {
      const res = await window.pulque.api.search(key, 'all', 1, 24)
      const items = (res.items || []).filter((t: Track) => Boolean(t && t.id))
      cacheRef.current.set(key, items)
      return items
    } catch (err) {
      throw err
    }
  }

  const loadRank = async (q: string) => {
    const reqId = ++reqRef.current
    setLoading(true)
    try {
      const items = await fetchTracks(q)
      if (reqId !== reqRef.current) return
      setRankItems(items)
    } catch (err) {
      if (reqId !== reqRef.current) return
      toast.error('加载听书内容失败', safeError(err))
    } finally {
      if (reqId === reqRef.current) setLoading(false)
    }
  }

  const loadCircle = async (item: CircleItem) => {
    if (!item.query) {
      setCircle('')
      setCircleItems([])
      return
    }
    setCircle(item.name)
    setCircleLoading(true)
    try {
      const items = await fetchTracks(item.query)
      setCircleItems(items)
    } catch (err) {
      toast.error('加载分类内容失败', safeError(err))
    } finally {
      setCircleLoading(false)
    }
  }

  useEffect(() => {
    if (active) setActivated(true)
  }, [active])

  useEffect(() => {
    if (!activated) return
    if (!embedded) setHomeTab('听书')
    loadRank('有声书 精品').catch(() => undefined)
    fetchTracks('儿童故事')
      .then((items) => setGuessItems(items))
      .catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activated, embedded])

  useEffect(() => {
    const open = () => setSheetOpen(true)
    window.addEventListener('pulque:listen-category', open)
    return () => window.removeEventListener('pulque:listen-category', open)
  }, [])

  useHorizontalSwipe(rootRef, {
    enabled: !embedded,
    canNext: false,
    canPrev: true,
    onNext: () => undefined,
    onPrev: () => {
      setHomeTab('乐馆')
      navigate({ name: 'square' })
    },
    ignoreSelector: 'input, .qq-listen-chips, .qq-listen-circles, .qq-listen-topcards'
  })

  const selectTab = (key: string) => {
    setTab(key)
    const t = RANK_TABS.find((x) => x.key === key)
    if (t) loadRank(circle ? CIRCLES.find((c) => c.name === circle)?.query || t.query : t.query).catch(() => undefined)
  }

  const submit = (raw = query) => {
    const keyword = raw.trim()
    if (!keyword) return
    setQuery(keyword)
    inputRef.current?.blur()
    setCircle(keyword)
    setCircleLoading(true)
    fetchTracks(keyword)
      .then((items) => setCircleItems(items))
      .catch((err) => toast.error('搜索失败', safeError(err)))
      .finally(() => setCircleLoading(false))
  }

  const heroList = useMemo(() => {
    const src = rankItems.length ? rankItems : guessItems
    // 优先挑选有完整标题的音频条目，避免把“有声书”这类占位结果放到大卡上
    const meaningful = src.filter((t) => t && t.name && t.name.trim() && t.name.trim() !== '有声书')
    const pool = meaningful.length >= 2 ? meaningful : src
    return pool.slice(0, 2)
  }, [rankItems, guessItems])

  const rankSource = circle ? circleItems : rankItems
  const rankLoading = circle ? circleLoading : loading
  const guessSource = guessItems.length ? guessItems.slice(0, 6) : rankItems.slice(2, 8)
  const userName = syncStatus?.name || syncStatus?.user || syncStatus?.username || '音乐爱好者'

  const playList = (list: Track[], idx: number) => {
    const track = list[idx]
    if (!track) return
    playTrack(track, list).catch(() => undefined)
  }

  return (
    <div className={`qq-subpage qq-listen-page qq-listen-v2${embedded ? ' qq-embed' : ''}`} ref={rootRef}>
      {!embedded && <MobileQqHeader title="听书" />}

      {!embedded && (
        <div className="qq-listen-search">
          <div className="qq-listen-input">
            <QqSearch size={17} />
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="2026年度听书报告 重温属于你的2026"
              enterKeyHint="search"
              onKeyDown={(e) => {
                if (e.key === 'Enter') submit()
              }}
            />
            {query && (
              <button type="button" className="qq-listen-clear" onClick={() => { setQuery(''); inputRef.current?.focus() }} aria-label="清空">×</button>
            )}
          </div>
          <button type="button" className="qq-listen-cat-btn" onClick={() => setSheetOpen(true)}>分类</button>
        </div>
      )}

      {/* 三张大卡片：SVIP 卡 / 精品必听 / 听书解乏 */}
      <div className="qq-listen-topcards">
        <button type="button" className="qq-listen-card qq-listen-card-vip" onClick={() => navigate({ name: 'history' })}>
          <div className="qq-listen-vip-top">
            <span className="qq-listen-vip-badge"><QqDiamond size={13} /> SVIP</span>
            <span className="qq-listen-vip-sub">¥9.9 开通无广畅听</span>
          </div>
          <div className="qq-listen-vip-avatar">
            <span>{String(userName).slice(0, 1).toUpperCase()}</span>
          </div>
          <strong className="qq-listen-vip-name">{userName}</strong>
          <span className="qq-listen-vip-more">我的收听 ›</span>
        </button>

        {[0, 1].map((i) => {
          const t = heroList[i]
          const tag = i === 0 ? '精品必听' : '听书解乏'
          const fallbackTitle = i === 0 ? '精品有声书' : '中医养生音乐疗法'
          const grad = HERO_GRADIENTS[i]
          return (
            <button
              key={`hero-${i}`}
              type="button"
              className="qq-listen-card qq-listen-card-hero"
              style={{ background: `linear-gradient(165deg, ${grad[0]} 0%, ${grad[1]} 100%)` }}
              onClick={() => {
                if (t) playList(heroList, i)
                else submit(i === 0 ? '有声书 精品' : '中医养生 音乐疗法')
              }}
            >
              {t ? (
                <Cover src={t.pic} seed={t.name} track={t} className="qq-listen-hero-bg" />
              ) : (
                <span className="qq-listen-hero-fallback">{i === 0 ? '有声书' : '养生'}</span>
              )}
              <span className="qq-listen-hero-tag">{tag}</span>
              <strong className="qq-listen-hero-title">{t?.name || fallbackTitle}</strong>
              <span className="qq-listen-hero-play"><QqPlay size={11} /> 立即收听</span>
            </button>
          )
        })}
      </div>

      {/* 圆形分类横滑 */}
      <div className="qq-listen-circles">
        {CIRCLES.map((c) => {
          const Icon = c.icon
          const activeCircle = c.name === '全部分类' ? !circle : circle === c.name
          return (
            <button
              key={c.name}
              type="button"
              className={cn('qq-listen-circle', activeCircle && 'active')}
              onClick={() => {
                if (c.name === '全部分类') {
                  setCircle('')
                  setCircleItems([])
                  loadRank(RANK_TABS.find((x) => x.key === tab)?.query || '有声书 精品').catch(() => undefined)
                } else {
                  loadCircle(c).catch(() => undefined)
                }
              }}
            >
              <span className="qq-listen-circle-img" style={{ background: `linear-gradient(150deg, ${c.color[0]}, ${c.color[1]})` }}>
                <Icon size={24} strokeWidth={1.7} />
              </span>
              <span className="qq-listen-circle-name">{c.name}</span>
            </button>
          )
        })}
      </div>

      {/* 榜单 tabs + 列表 */}
      <div className="qq-listen-rank-tabs">
        {RANK_TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            className={cn('qq-listen-rank-tab', tab === t.key && !circle && 'active')}
            onClick={() => {
              setCircle('')
              setCircleItems([])
              selectTab(t.key)
            }}
          >
            {t.label}
          </button>
        ))}
        <button type="button" className="qq-listen-rank-more" onClick={() => submit('有声书')} aria-label="更多">
          ›
        </button>
      </div>

      {circle && (
        <div className="qq-listen-filtering">
          <span>正在展示「{circle}」相关内容</span>
          <button type="button" onClick={() => { setCircle(''); setCircleItems([]) }}>返回榜单</button>
        </div>
      )}

      {rankLoading ? (
        <div className="qq-listen-state">
          <Loader2 size={22} className="spin" />
          <span>正在加载听书内容…</span>
        </div>
      ) : rankSource.length === 0 ? (
        <div className="qq-listen-state">
          <QqSearch size={28} />
          <p>{circle ? `没有找到「${circle}」相关的声音内容` : '暂时没有获取到听书内容'}</p>
          <button type="button" className="qq-listen-retry" onClick={() => loadRank('有声书 精品').catch(() => undefined)}>重新加载</button>
        </div>
      ) : (
        <div className="qq-listen-list">
          {rankSource.slice(0, circle ? 24 : 8).map((track, idx) => {
            const badge = circle || RANK_TABS.find((t) => t.key === tab)?.label?.replace('榜', '') || '有声书'
            const plays = Number(track.popularity || 0)
            return (
              <div key={`${track.source}:${track.id}`} className="qq-listen-row" onClick={() => playTrack(track, rankSource).catch(() => undefined)}>
                <Cover src={track.pic} seed={track.name} track={track} className="qq-listen-cover" />
                <span className="qq-listen-rank-num">{idx + 1}</span>
                <div className="qq-listen-info">
                  <strong>{track.name}</strong>
                  <span>{track.artist.join(' / ') || '未知主播'}{track.album ? ` · ${track.album}` : ''}</span>
                  <em>
                    <QqHeadphones size={12} />
                    {plays > 0 ? formatCount(plays) : track.duration ? formatDuration(track.duration) : '有声内容'}
                    <i className="qq-listen-gold-tag">{badge}</i>
                  </em>
                </div>
                <button
                  type="button"
                  className="qq-listen-play"
                  onClick={(e) => {
                    e.stopPropagation()
                    playList(rankSource, idx)
                  }}
                  aria-label="播放"
                >
                  <QqPlay size={14} />
                </button>
              </div>
            )
          })}
        </div>
      )}

      {/* 猜你喜欢 */}
      {guessSource.length > 0 && (
        <section className="qq-listen-guess">
          <h2>猜你喜欢</h2>
          <div className="qq-listen-guess-grid">
            {guessSource.map((track, idx) => (
              <button
                key={`${track.source}:${track.id}`}
                type="button"
                className="qq-listen-guess-card"
                onClick={() => playTrack(track, guessSource).catch(() => undefined)}
              >
                <div className="qq-listen-guess-cover">
                  <Cover src={track.pic} seed={track.name} track={track} />
                  <em>{idx % 2 === 0 ? '活动' : '热门'}</em>
                </div>
                <strong>{track.name}</strong>
                <span>{track.artist.join(' / ') || '未知主播'}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* 分类面板 */}
      {sheetOpen && (
        <div className="qq-listen-sheet-backdrop" onClick={() => setSheetOpen(false)}>
          <div className="qq-listen-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="qq-listen-sheet-head">
              <h3>听书分类</h3>
              <button type="button" onClick={() => setSheetOpen(false)} aria-label="关闭"><X size={18} /></button>
            </div>
            <div className="qq-listen-chips">
              {LISTEN_CHIPS.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  className={cn('qq-listen-chip', circle === chip && 'active')}
                  onClick={() => {
                    setSheetOpen(false)
                    submit(chip)
                  }}
                >
                  {chip}
                </button>
              ))}
            </div>
            <div className="qq-listen-sheet-sub">更多分类</div>
            <div className="qq-listen-chips">
              {CIRCLES.filter((c) => c.query).map((c) => (
                <button
                  key={c.name}
                  type="button"
                  className={cn('qq-listen-chip', circle === c.name && 'active')}
                  onClick={() => {
                    setSheetOpen(false)
                    loadCircle(c).catch(() => undefined)
                  }}
                >
                  {c.name}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}