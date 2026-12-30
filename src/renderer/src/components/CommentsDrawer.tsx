import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Heart, Loader2, MapPin, MessageCircle, RefreshCw, X } from 'lucide-react'
import type { CommentItem, Track } from '@shared/types'
import { useAppStore } from '@/store/app'
import { formatCount, formatRelativeTime, normalizeText, safeError } from '@/lib/utils'
import { matchOnlineTrackDetailed } from '@/lib/localSync'
import { Cover } from './Cover'
import { InfiniteScrollTrigger } from './InfiniteScrollTrigger'

interface ResolvedCommentTarget {
  id: string
  name?: string
  artist?: string
}

const commentTargetCache = new Map<string, ResolvedCommentTarget | null>()

function commentCacheKey(track: Track): string {
  return [track.source, track.id, normalizeText(track.name), (track.artist || []).map(normalizeText).join('/')].join('|')
}

function pickNeteaseMatch(track: Track, items: Track[]): Track | null {
  const nameKey = normalizeText(track.name)
  if (!nameKey) return null
  const artistKeys = (track.artist || [])
    .map(normalizeText)
    .filter((a) => a && a !== '未知歌手' && a !== 'unknown')
  let best: Track | null = null
  let bestScore = -1
  for (const item of items) {
    if (!item || item.source !== 'netease' || !item.id) continue
    const cn = normalizeText(item.name)
    if (!cn) continue
    const nameScore = cn === nameKey ? 5 : cn.includes(nameKey) || nameKey.includes(cn) ? 2 : 0
    if (!nameScore) continue
    const ca = (item.artist || []).map(normalizeText).filter(Boolean)
    let artistScore = 1
    if (artistKeys.length) {
      artistScore = artistKeys.some((a) => ca.some((b) => b === a || b.includes(a) || a.includes(b))) ? 4 : 0
      if (!artistScore) continue
    }
    const durDiffSec =
      track.duration && item.duration ? Math.abs(track.duration - item.duration) / 1000 : 0
    if (track.duration && item.duration && durDiffSec > 15) continue
    const score = nameScore * 10 + artistScore * 6 + (durDiffSec <= 2 ? 4 : durDiffSec <= 6 ? 2 : 0)
    if (score > bestScore) {
      best = item
      bestScore = score
    }
  }
  return best
}

async function searchNeteaseCandidates(keyword: string): Promise<Track[]> {
  const api = window.pulque.api as any
  if (typeof api.searchFast === 'function') {
    const res = await api.searchFast(keyword, 8)
    if (Array.isArray(res?.items) && res.items.length) return res.items
  }
  const res = await window.pulque.api.search(keyword, 'netease', 1, 8).catch(() => null)
  return res?.items || []
}

async function resolveCommentTarget(track: Track): Promise<ResolvedCommentTarget | null> {
  if (track.source === 'netease') return { id: track.id }
  const cacheKey = commentCacheKey(track)
  if (commentTargetCache.has(cacheKey)) return commentTargetCache.get(cacheKey) || null
  if (track.online?.source === 'netease' && track.online.id) {
    const direct = {
      id: String(track.online.id),
      name: track.name,
      artist: (track.artist || []).join(' / ')
    }
    commentTargetCache.set(cacheKey, direct)
    return direct
  }
  if (track.source === 'local') {
    try {
      const matched = await matchOnlineTrackDetailed(track)
      if (matched?.match?.source === 'netease' && matched.match.id) {
        const result = {
          id: String(matched.match.id),
          name: matched.match.name,
          artist: (matched.match.artist || []).join(' / ')
        }
        commentTargetCache.set(cacheKey, result)
        return result
      }
    } catch {
      // fall through to direct NetEase search
    }
  }
  try {
    const artist = (track.artist || []).find((a) => a && a !== '未知歌手' && a !== 'unknown') || ''
    const queries = [`${track.name} ${artist}`.trim(), track.name].filter((q, i, arr) => q && arr.indexOf(q) === i)
    for (const keyword of queries) {
      const items = await searchNeteaseCandidates(keyword)
      const pick = pickNeteaseMatch(track, items)
      if (pick) {
        const result = { id: String(pick.id), name: pick.name, artist: (pick.artist || []).join(' / ') }
        commentTargetCache.set(cacheKey, result)
        return result
      }
    }
  } catch {
    // no match
  }
  commentTargetCache.set(cacheKey, null)
  return null
}

function CommentRow({ item }: { item: CommentItem }) {
  return (
    <div className="comment-item">
      <div className="comment-avatar">
        {item.avatar ? (
          <img src={item.avatar} alt="" loading="lazy" referrerPolicy="no-referrer" />
        ) : (
          <span>{(item.user || '匿').slice(0, 1)}</span>
        )}
      </div>
      <div className="comment-main">
        <div className="comment-head">
          <span className="comment-user">{item.user}</span>
          {item.location && (
            <span className="comment-loc">
              <MapPin size={11} />
              {item.location}
            </span>
          )}
        </div>
        <div className="comment-content">{item.content}</div>
        {item.repliedContent && (
          <div className="comment-reply">
            <strong>{item.repliedUser || '回复'}：</strong>
            {item.repliedContent}
          </div>
        )}
        <div className="comment-foot">
          <span>{item.timeStr || formatRelativeTime(item.time)}</span>
          <span className="comment-like">
            <Heart size={13} />
            {formatCount(item.likedCount)}
          </span>
        </div>
      </div>
    </div>
  )
}

export function CommentsDrawer() {
  const target = useAppStore((s) => s.commentsTarget)
  const close = useAppStore((s) => s.closeComments)
  const [hot, setHot] = useState<CommentItem[]>([])
  const [comments, setComments] = useState<CommentItem[]>([])
  const [total, setTotal] = useState(0)
  const [more, setMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [resolving, setResolving] = useState(false)
  const [resolved, setResolved] = useState<ResolvedCommentTarget | null>(null)
  const [resolveMiss, setResolveMiss] = useState(false)
  const [error, setError] = useState('')
  const requestRef = useRef(0)
  const loadRef = useRef<(reset: boolean, id: string) => Promise<void>>(async () => undefined)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const touchStartRef = useRef<{ x: number; y: number } | null>(null)
  const targetKey = target
    ? `${target.source}:${target.id}:${normalizeText(target.name)}:${(target.artist || []).join('/')}`
    : ''

  const load = async (reset: boolean, id: string) => {
    if (!id) return
    const reqId = ++requestRef.current
    if (reset) {
      setLoading(true)
      setError('')
      setHot([])
      setComments([])
      setTotal(0)
      setMore(false)
    } else {
      setLoadingMore(true)
    }
    try {
      const offset = reset ? 0 : comments.length
      const res = await window.pulque.api.comments(id, 20, offset)
      if (reqId !== requestRef.current) return
      if (reset) {
        setHot(res.hot || [])
        setComments(res.comments || [])
      } else {
        setComments((prev) => [...prev, ...(res.comments || [])])
      }
      setTotal(res.total || 0)
      setMore(Boolean(res.more) && (res.comments || []).length > 0)
    } catch (err) {
      if (reqId !== requestRef.current) return
      setError(safeError(err))
    } finally {
      if (reqId === requestRef.current) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }

  useEffect(() => {
    if (!target) {
      requestRef.current += 1
      setHot([])
      setComments([])
      setTotal(0)
      setMore(false)
      setLoading(false)
      setLoadingMore(false)
      setResolving(false)
      setResolved(null)
      setResolveMiss(false)
      setError('')
      return
    }
    requestRef.current += 1
    setHot([])
    setComments([])
    setTotal(0)
    setMore(false)
    setError('')
    setResolveMiss(false)
    setLoading(false)
    setLoadingMore(false)
    if (target.source === 'netease') {
      setResolved({ id: target.id })
      setResolving(false)
      loadRef.current(true, target.id).catch(() => undefined)
      return
    }
    let cancelled = false
    setResolved(null)
    setResolving(true)
    resolveCommentTarget(target)
      .then((result) => {
        if (cancelled) return
        setResolving(false)
        if (result) {
          setResolved(result)
          loadRef.current(true, result.id).catch(() => undefined)
        } else {
          setResolveMiss(true)
        }
      })
      .catch(() => {
        if (cancelled) return
        setResolving(false)
        setResolveMiss(true)
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey])

  loadRef.current = load

  useEffect(() => {
    if (!target) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [target, close])

  if (!target) return null

  const matchedNote =
    resolved && target.source !== 'netease' && (resolved.name || resolved.artist)
      ? `已匹配网易云音乐 · ${resolved.name || target.name}${resolved.artist ? ` - ${resolved.artist}` : ''}`
      : ''
  const showComments = Boolean(resolved?.id) && !resolving
  const empty = !loading && !error && !hot.length && !comments.length

  return createPortal(
    <div
      className="drawer-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
      onTouchStart={(e) => {
        const t = e.touches[0]
        touchStartRef.current = { x: t.clientX, y: t.clientY }
      }}
      onTouchEnd={(e) => {
        const start = touchStartRef.current
        touchStartRef.current = null
        if (!start) return
        const t = e.changedTouches[0]
        const dx = t.clientX - start.x
        const dy = t.clientY - start.y
        if (dx > 70 && Math.abs(dx) > Math.abs(dy) * 1.4) close()
      }}
    >
      <aside className="comments-drawer" onMouseDown={(e) => e.stopPropagation()}>
        <div className="comments-head">
          <div className="comments-head-title">
            <MessageCircle size={19} />
            <span>歌曲评论</span>
            {showComments && total > 0 && <em>{formatCount(total)}</em>}
          </div>
          <button type="button" className="icon-btn" onClick={close} aria-label="关闭评论">
            <X size={18} />
          </button>
        </div>
        <div className="comments-track">
          <Cover src={target.pic} seed={target.name} size={52} radius={12} />
          <div className="comments-track-text">
            <div className="comments-track-title">{target.name}</div>
            <div className="comments-track-artist">
              {target.artist.join(' / ') || '未知歌手'}
              {target.album ? ` · ${target.album}` : ''}
            </div>
          </div>
        </div>
        {matchedNote && <div className="comments-source-note">{matchedNote}</div>}

        <div className="comments-body" ref={bodyRef}>
          {resolving && (
            <div className="comments-loading">
              <Loader2 size={22} className="spin" />
              <span>正在匹配网易云歌曲评论…</span>
            </div>
          )}

          {!resolving && resolveMiss && (
            <div className="comments-empty">
              <MessageCircle size={30} />
              <h4>未找到对应的网易云评论</h4>
              <p>没有在网易云音乐找到与「{target.name}」匹配的歌曲，可以在歌曲信息中校正歌名和歌手后重试。</p>
            </div>
          )}

          {showComments && loading && (
            <div className="comments-loading">
              <Loader2 size={22} className="spin" />
              <span>正在加载精彩评论…</span>
            </div>
          )}

          {showComments && !loading && error && (
            <div className="comments-empty">
              <MessageCircle size={30} />
              <h4>评论加载失败</h4>
              <p>{error}</p>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => resolved && load(true, resolved.id).catch(() => undefined)}
              >
                <RefreshCw size={14} />
                重新加载
              </button>
            </div>
          )}

          {showComments && !loading && !error && empty && (
            <div className="comments-empty">
              <MessageCircle size={30} />
              <h4>还没有评论</h4>
              <p>来听听这首歌，写下第一条感受吧。</p>
            </div>
          )}

          {showComments && !loading && !error && hot.length > 0 && (
            <section className="comments-section">
              <div className="comments-section-title">
                <span className="hot-dot" />
                热门评论
              </div>
              {hot.map((c) => (
                <CommentRow key={`hot-${c.id}`} item={c} />
              ))}
            </section>
          )}

          {showComments && !loading && !error && comments.length > 0 && (
            <section className="comments-section">
              <div className="comments-section-title">最新评论</div>
              {comments.map((c) => (
                <CommentRow key={`c-${c.id}`} item={c} />
              ))}
            </section>
          )}

          {showComments && !loading && !error && (more || (!empty && comments.length > 0)) && (
            <InfiniteScrollTrigger
              hasMore={more}
              loading={loadingMore}
              root={bodyRef}
              onLoadMore={() => {
                if (loadingMore || !more || !resolved?.id) return
                load(false, resolved.id).catch(() => undefined)
              }}
              endText={total > 0 ? `已经到底啦 · 共 ${total} 条评论` : undefined}
            />
          )}
        </div>
      </aside>
    </div>,
    document.body
  )
}
