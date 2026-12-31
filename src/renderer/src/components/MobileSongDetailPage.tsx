import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type { ArtistDetail, OnlinePlaylist, Track } from '@shared/types'
import { songIdentityKey } from '@shared/cover'
import { Headphones, Flame, Play, RefreshCw, ChevronRight } from 'lucide-react'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { toast } from '@/store/toast'
import { fetchArtistCached } from '@/lib/artistCache'
import { LruCache } from '@/lib/lruCache'
import { isFavoriteTrack } from '@/lib/localSync'
import { cn, formatCount } from '@/lib/utils'
import { Cover } from './Cover'
import { QqHeart } from './QqIcons'

interface SongDetailData {
  artistId: string
  artistPic: string
  publishTime: number
  similar: Track[]
  playlists: OnlinePlaylist[]
  fetchedAt: number
}

const detailCache = new LruCache<string, SongDetailData>(24)
const detailInflight = new Map<string, Promise<SongDetailData>>()

function trackKey(track: Track): string {
  return `${songIdentityKey(track)}|${track.album || ''}`
}

function normName(s: string): string {
  return String(s || '').toLowerCase().replace(/\s+/g, '')
}

function formatDate(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return ''
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ''
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}年${m}月${day}日`
}

function sourceText(source: string): string {
  switch (source) {
    case 'netease':
      return '网易云音乐'
    case 'qq':
      return 'QQ 音乐'
    case 'local':
      return '本地音乐'
    case 'kugou':
      return '酷狗音乐'
    case 'kuwo':
      return '酷我音乐'
    case 'migu':
      return '咪咕音乐'
    default:
      return source ? String(source) : ''
  }
}

async function loadSongDetail(track: Track): Promise<SongDetailData> {
  const mainArtist = (track.artist || []).map((s) => String(s || '').trim()).find((s) => s && s !== '未知歌手') || ''
  let artist: ArtistDetail | undefined
  let artistId = ''
  if (track.artistIds && track.artistIds.length) {
    const candidate = String(track.artistIds[0] || '')
    if (/^\d+$/.test(candidate)) artistId = candidate
  }
  if (!artistId && mainArtist) {
    try {
      const res = await window.pulque.api.searchArtists(mainArtist, 1, 5)
      const items: any[] = Array.isArray(res?.items) ? res.items : []
      const target = normName(mainArtist)
      const hit =
        items.find((a: any) => normName(a.name) === target) ||
        items.find((a: any) => normName(a.name).includes(target) || target.includes(normName(a.name))) ||
        items[0]
      if (hit?.id) artistId = String(hit.id)
    } catch {
      // ignore
    }
  }
  if (artistId) {
    try {
      artist = await fetchArtistCached(artistId)
    } catch {
      artist = undefined
    }
  }

  // 发行日期：通过专辑详情获取（与参考图「2008年05月09日发行」一致）
  let publishTime = 0
  if (track.albumId) {
    try {
      const alb: any = await window.pulque.api.album(String(track.albumId))
      const t = Number(alb?.publishTime || alb?.album?.publishTime || 0)
      if (Number.isFinite(t) && t > 0) publishTime = t
    } catch {
      // ignore
    }
  }

  // 同歌手热门歌曲（排除当前歌曲），用于「听 TA 的也在听」
  const curKey = songIdentityKey(track)
  const hot = artist?.hotSongs || []
  let similar = hot.filter((t) => songIdentityKey(t) !== curKey).slice(0, 9)
  if (similar.length < 3 && mainArtist) {
    try {
      const res: any = await window.pulque.api.search(mainArtist, 'netease', 1, 12)
      const extra = ((res?.items || []) as Track[]).filter(
        (t) => songIdentityKey(t) !== curKey && !similar.some((s) => songIdentityKey(s) === songIdentityKey(t))
      )
      similar = [...similar, ...extra].slice(0, 9)
    } catch {
      // ignore
    }
  }

  // 歌单推荐（三轮卡片 + 换一批）
  let playlists: OnlinePlaylist[] = []
  try {
    const keyword = mainArtist || track.name
    const res: any = await window.pulque.api.searchPlaylists(keyword, 1, 18)
    playlists = ((res?.items || []) as OnlinePlaylist[]).filter((p) => p && p.id && p.name)
  } catch {
    playlists = []
  }

  return {
    artistId,
    artistPic: artist?.pic || '',
    publishTime,
    similar,
    playlists,
    fetchedAt: Date.now()
  }
}

export function getSongDetailCached(track: Track | null | undefined): SongDetailData | undefined {
  if (!track) return undefined
  return detailCache.get(trackKey(track))
}

/** 预加载歌曲详情页数据（LRU 只保留最近 24 首，不持久化占满内存） */
export function prefetchSongDetail(track: Track | null | undefined): Promise<SongDetailData | null> {
  if (!track) return Promise.resolve(null)
  const key = trackKey(track)
  const hit = detailCache.get(key)
  if (hit) return Promise.resolve(hit)
  const existing = detailInflight.get(key)
  if (existing) return existing
  const task = loadSongDetail(track)
    .then((data) => {
      detailCache.set(key, data)
      return data
    })
    .catch(() => null as any)
    .finally(() => {
      detailInflight.delete(key)
    })
  detailInflight.set(key, task as Promise<SongDetailData>)
  return task
}

interface MobileSongDetailPageProps {
  track: Track
  coverUrl: string
  genreTag: string
  listenCount: number
  favoriteCount: number
  onOpenArtist: () => void
  /** 当前是否处于相邻可见页（封面/详情）时预加载数据 */
  shouldLoad: boolean
}

/**
 * 播放界面左滑（向左一页）的「歌曲详情 / 百科」页，1:1 复刻参考图：
 * 标题/发行日期/歌手/专辑 → 胶囊信息 → AI 听感笔记 → 同歌手也在听 → 相关歌单。
 */
function MobileSongDetailPageInner({
  track,
  coverUrl,
  genreTag,
  listenCount,
  favoriteCount,
  onOpenArtist,
  shouldLoad
}: MobileSongDetailPageProps) {
  const navigate = useAppStore((s) => s.navigate)
  const favorites = useLibraryStore((s) => s.favorites)
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite)
  const playTrack = usePlayerStore((s) => s.playTrack)
  const closeFullPlayer = usePlayerStore((s) => s.closeFullPlayer)

  const key = trackKey(track)
  const [data, setData] = useState<SongDetailData | null>(() => detailCache.get(key) || null)
  const [loading, setLoading] = useState(() => !detailCache.get(key))
  const [metaOpen, setMetaOpen] = useState(false)
  const [cardOffset, setCardOffset] = useState(0)
  const [refreshTick, setRefreshTick] = useState(0)
  const seqRef = useRef(0)

  useEffect(() => {
    seqRef.current += 1
    const seq = seqRef.current
    setMetaOpen(false)
    setCardOffset(0)
    const hit = detailCache.get(key)
    setData(hit || null)
    setLoading(!hit)
    if (!shouldLoad) return
    if (hit) return
    const timer = window.setTimeout(() => {
      prefetchSongDetail(track).then((res) => {
        if (seq !== seqRef.current) return
        setLoading(false)
        if (res) setData(res)
      })
    }, 260)
    return () => {
      window.clearTimeout(timer)
      seqRef.current += 1
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, shouldLoad])

  const artistNames = (track.artist || []).map((s) => String(s || '').trim()).filter(Boolean)
  const mainArtist = artistNames[0] || ''
  const artistLabel = mainArtist || '未知歌手'
  const artistPic = data?.artistPic || ''
  const publishText = formatDate(data?.publishTime)
  const similar = data?.similar || []
  const playlists = data?.playlists || []
  const visiblePlaylists = useMemo(() => {
    if (!playlists.length) return []
    const start = cardOffset % playlists.length
    const out: OnlinePlaylist[] = []
    for (let i = 0; i < 3; i++) out.push(playlists[(start + i) % playlists.length])
    return out
  }, [playlists, cardOffset])

  const favLabel = favoriteCount > 0 ? `收藏${formatCount(favoriteCount)}` : ''
  // 按当前歌曲的真实元数据生成「歌曲解读」，不再使用所有歌都一样的模板句。
  // 缺少的数据直接略过，不编造发行年份、风格或听感评价。
  const publishYear = data?.publishTime ? new Date(data.publishTime).getFullYear() : 0
  const durationMs = Number(track.duration || 0)
  const durationText = durationMs > 0 ? `${Math.floor(durationMs / 60000)}:${String(Math.floor((durationMs % 60000) / 1000)).padStart(2, '0')}` : ''
  const isLocal = track.source === 'local'
  const sourceLabel = isLocal ? '本地音乐' : sourceText(track.source)
  const highlightFacts: string[] = []
  if (publishYear) highlightFacts.push(`${publishYear}年发行`)
  if (track.album) highlightFacts.push(`专辑《${track.album}》`)
  if (genreTag) highlightFacts.push(`#${genreTag}`)
  if (!highlightFacts.length && durationText) highlightFacts.push(`时长 ${durationText}`)
  if (!highlightFacts.length && sourceLabel) highlightFacts.push(sourceLabel)

  const headline = publishYear && track.album
    ? `《${track.name}》收录于${publishYear}年专辑《${track.album}》`
    : track.album
      ? `《${track.name}》收录于专辑《${track.album}》`
      : publishText
        ? `《${track.name}》发行于${publishText}`
        : genreTag
          ? `《${track.name}》· ${genreTag}`
          : `关于《${track.name}》`

  const sublineParts: string[] = []
  if (mainArtist) sublineParts.push(`${artistLabel}演唱`)
  if (durationText) sublineParts.push(`全长 ${durationText}`)
  if (sourceLabel && !isLocal) sublineParts.push(sourceLabel)
  const subline = sublineParts.join(' · ') || `${artistLabel} · 歌曲信息`

  const sentenceA = `${artistLabel}演唱的《${track.name}》${track.album ? `收录于专辑《${track.album}》` : ''}${
    publishText ? `，${publishText}发行` : ''
  }${genreTag ? `，带有${genreTag}风格标签` : ''}${durationText ? `，全曲时长 ${durationText}` : ''}。`
  const statParts: string[] = []
  if (listenCount > 0) statParts.push(`${formatCount(listenCount)} 人正在收听`)
  if (favoriteCount > 0) statParts.push(`${formatCount(favoriteCount)} 次收藏`)
  const sentenceB = statParts.length
    ? `${statParts.join('，')}。`
    : isLocal
      ? '当前为本地音乐，暂无线上收听与收藏数据。'
      : '当前暂无更多线上收听数据。'
  const sentenceC = similar.length
    ? `下方整理了${artistLabel}的其他热门作品，以及喜欢这首歌的人常听的歌单。`
    : playlists.length
      ? '下方收录了与这首歌相关的歌单，可以继续探索。'
      : '暂无更多关联推荐，可展开「歌曲详情」查看完整发行信息。'
  const paragraph = `${sentenceA}${sentenceB}${sentenceC}`

  const playSimilar = (list: Track[], start = 0) => {
    if (!list.length) return
    playTrack(list[start], list).catch(() => toast.error('播放失败，请重试'))
  }

  const openMoreArtist = () => {
    if (!mainArtist || mainArtist === '未知歌手') {
      toast.info('暂无歌手信息')
      return
    }
    onOpenArtist()
  }

  const openPlaylist = (pl: OnlinePlaylist) => {
    closeFullPlayer()
    window.setTimeout(() => {
      navigate({ name: 'playlist', id: String(pl.id), kind: 'online', title: pl.name, cover: pl.cover })
    }, 60)
    void refreshTick
  }

  const toggleRowFav = (t: Track) => {
    const now = toggleFavorite(t)
    toast[now ? 'success' : 'info'](now ? '已喜欢' : '已取消喜欢', t.name)
  }

  return (
    <div className="mobile-detail-scroll">
      <div className="mobile-detail-head">
        <h1 className="mobile-detail-title">{track.name}</h1>
        <div className="mobile-detail-subrow">
          <span>{publishText ? `${publishText}发行` : track.album ? `收录于《${track.album}》` : '暂无发行日期'}</span>
          <button
            type="button"
            className="mobile-detail-meta-btn"
            onClick={() => setMetaOpen((v) => !v)}
            aria-expanded={metaOpen}
          >
            歌曲详情
            <ChevronRight size={15} className={cn(metaOpen && 'open')} />
          </button>
        </div>
      </div>

      {metaOpen && (
        <div className="mobile-detail-meta-card">
          <div><span>专辑</span><em>{track.album || '未知专辑'}</em></div>
          <div><span>歌手</span><em>{artistNames.join(' / ') || '未知歌手'}</em></div>
          <div><span>音源</span><em>{track.source === 'local' ? '本地音乐' : track.source === 'netease' ? '网易云音乐' : track.source}</em></div>
          <div><span>时长</span><em>{track.duration ? `${Math.floor(track.duration / 60)}:${String(Math.floor(track.duration % 60)).padStart(2, '0')}` : '—'}</em></div>
        </div>
      )}

      <div className="mobile-detail-entity">
        <button type="button" className="mobile-detail-entity-row" onClick={openMoreArtist}>
          <span className="mobile-detail-entity-pic round">
            {artistPic ? <img src={artistPic} alt={artistLabel} /> : <span>{artistLabel.slice(0, 1)}</span>}
          </span>
          <span className="mobile-detail-entity-text">歌手：{artistLabel}</span>
          <ChevronRight size={15} className="mobile-detail-entity-arrow" />
        </button>
        <button
          type="button"
          className="mobile-detail-entity-row"
          onClick={() => {
            if (track.album) toast.info('专辑', track.album)
            else toast.info('暂无专辑信息')
          }}
        >
          <span className="mobile-detail-entity-pic square">
            <Cover src={coverUrl || track.pic} seed={track.name} className="mobile-detail-entity-cover" radius={5} />
          </span>
          <span className="mobile-detail-entity-text">专辑：{track.album || '未知专辑'}</span>
        </button>
      </div>

      <div className="mobile-detail-chips">
        {listenCount > 0 && (
          <span className="mobile-detail-chip">
            <Headphones size={14} strokeWidth={2.2} />
            {formatCount(listenCount)}人在听
          </span>
        )}
        {highlightFacts.slice(0, 2).map((fact) => (
          <span key={fact} className="mobile-detail-chip quote">{fact}</span>
        ))}
        {favLabel && (
          <span className="mobile-detail-chip">
            <Flame size={14} strokeWidth={2.1} />
            {favLabel}
          </span>
        )}
      </div>

      <section className="mobile-detail-ai">
        <div className="mobile-detail-ai-head">
          <h2>{headline}</h2>
          <span className="mobile-detail-ai-brand">
            <i aria-hidden="true">♪</i>
            歌曲解读
          </span>
        </div>
        <h3>{subline}</h3>
        <p>
          <span className="mobile-detail-ai-note" aria-hidden="true">♫</span>
          {paragraph}
        </p>
      </section>

      <section className="mobile-detail-similar">
        <div className="mobile-detail-section-head">
          <h2>听「{artistLabel}」的也在听</h2>
          <div className="mobile-detail-section-actions">
            <button
              type="button"
              className="mobile-detail-playall"
              disabled={!similar.length}
              onClick={() => playSimilar(similar, 0)}
            >
              <Play size={11} fill="currentColor" strokeWidth={0} />
              播放
            </button>
            <button type="button" className="mobile-detail-more" onClick={openMoreArtist}>
              更多
              <ChevronRight size={14} />
            </button>
          </div>
        </div>
        <div className="mobile-detail-songlist">
          {loading && similar.length === 0
            ? Array.from({ length: 3 }).map((_, i) => (
                <div className="mobile-detail-songrow skeleton" key={i}>
                  <span className="sk-cover" />
                  <div className="sk-lines">
                    <i />
                    <i />
                  </div>
                </div>
              ))
            : similar.slice(0, 3).map((t) => {
                const liked = isFavoriteTrack(favorites, t)
                const orig = normName(t.artist?.[0] || '') === normName(mainArtist)
                return (
                  <div
                    key={`${t.source}:${t.id}`}
                    className="mobile-detail-songrow"
                    role="button"
                    tabIndex={0}
                    onClick={() => playSimilar(similar, similar.findIndex((x) => x.source === t.source && x.id === t.id))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') playSimilar(similar, similar.findIndex((x) => x.source === t.source && x.id === t.id))
                    }}
                  >
                    <Cover src={t.pic} seed={t.name} track={t} size={42} radius={8} className="mobile-detail-song-cover" />
                    <div className="mobile-detail-song-meta">
                      <strong>{t.name}</strong>
                      <span>
                        {orig ? <em>原唱</em> : t.album ? <em>专辑</em> : null}
                        {t.artist?.join(' / ') || artistLabel}
                      </span>
                    </div>
                    <button
                      type="button"
                      className={cn('mobile-detail-song-heart', liked && 'active')}
                      onClick={(e) => {
                        e.stopPropagation()
                        toggleRowFav(t)
                      }}
                      aria-label={liked ? '取消喜欢' : '喜欢'}
                    >
                      <QqHeart size={22} filled={liked} />
                    </button>
                  </div>
                )
              })}
        </div>
      </section>

      {(loading || visiblePlaylists.length > 0) && (
        <section className="mobile-detail-playlists">
          <div className="mobile-detail-section-head">
            <h2>喜欢《{track.name}》的人也爱它们</h2>
            <button
              type="button"
              className="mobile-detail-refresh"
              onClick={() => {
                setCardOffset((v) => v + 3)
                setRefreshTick((v) => v + 1)
              }}
            >
              换一批
              <RefreshCw size={14} key={refreshTick} className={cn('refresh-icon', refreshTick > 0 && 'spin-once')} />
            </button>
          </div>
          <div className="mobile-detail-cards">
            {loading && visiblePlaylists.length === 0
              ? Array.from({ length: 3 }).map((_, i) => (
                  <div className="mobile-detail-card skeleton" key={i}>
                    <span className="sk-card-cover" />
                    <i />
                    <i />
                  </div>
                ))
              : visiblePlaylists.map((pl, idx) => (
                  <button
                    key={`${pl.id}-${idx}`}
                    type="button"
                    className="mobile-detail-card"
                    onClick={() => openPlaylist(pl)}
                  >
                    <span className="mobile-detail-card-cover">
                      <Cover src={pl.cover} seed={pl.name} className="mobile-detail-card-img" radius={10} />
                      {typeof pl.playCount === 'number' && pl.playCount > 0 && (
                        <em className="mobile-detail-card-plays">
                          <Play size={9} fill="currentColor" strokeWidth={0} />
                          {formatCount(pl.playCount)}
                        </em>
                      )}
                    </span>
                    <strong>{pl.name}</strong>
                  </button>
                ))}
          </div>
        </section>
      )}
    </div>
  )
}

export const MobileSongDetailPage = memo(MobileSongDetailPageInner)

/** 供父组件在切歌时触发预取（与页面组件解耦） */
export function useSongDetailPrefetch(track: Track | null | undefined, enabled: boolean): void {
  const key = track ? trackKey(track) : ''
  useEffect(() => {
    if (!enabled || !track || !key) return
    if (detailCache.get(key)) return
    const timer = window.setTimeout(() => {
      prefetchSongDetail(track).catch(() => undefined)
    }, 450)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled])
}

/** 供父组件读取预取进度/数据（避免额外状态） */
export function peekSongDetail(track: Track | null | undefined): SongDetailData | undefined {
  return track ? detailCache.peek(trackKey(track)) : undefined
}

export { detailCache as __songDetailCacheForTests }
