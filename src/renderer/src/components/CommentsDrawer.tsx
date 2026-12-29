import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Heart, Loader2, MapPin, MessageCircle, RefreshCw, X } from 'lucide-react'
import type { CommentItem } from '@shared/types'
import { useAppStore } from '@/store/app'
import { formatCount, formatRelativeTime, safeError } from '@/lib/utils'
import { Cover } from './Cover'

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
  const [error, setError] = useState('')
  const requestRef = useRef(0)

  const load = async (reset: boolean) => {
    if (!target) return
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
      const res = await window.pulque.api.comments(target.id, 20, offset)
      if (reqId !== requestRef.current) return
      if (reset) {
        setHot(res.hot || [])
        setComments(res.comments || [])
      } else {
        setComments((prev) => [...prev, ...(res.comments || [])])
      }
      setTotal(res.total || 0)
      setMore(Boolean(res.more))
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
    if (!target) return
    if (target.source !== 'netease') {
      setHot([])
      setComments([])
      setTotal(0)
      setMore(false)
      setError('')
      setLoading(false)
      return
    }
    load(true).catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target?.id, target?.source])

  useEffect(() => {
    if (!target) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [target, close])

  if (!target) return null

  const supported = target.source === 'netease'
  const empty = !loading && !error && !hot.length && !comments.length

  return createPortal(
    <div
      className="drawer-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <aside className="comments-drawer" onMouseDown={(e) => e.stopPropagation()}>
        <div className="comments-head">
          <div className="comments-head-title">
            <MessageCircle size={19} />
            <span>歌曲评论</span>
            {supported && total > 0 && <em>{formatCount(total)}</em>}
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

        <div className="comments-body">
          {!supported && (
            <div className="comments-empty">
              <MessageCircle size={30} />
              <h4>该音源暂不支持评论</h4>
              <p>评论功能目前仅支持网易云音乐音源。</p>
            </div>
          )}

          {supported && loading && (
            <div className="comments-loading">
              <Loader2 size={22} className="spin" />
              <span>正在加载精彩评论…</span>
            </div>
          )}

          {supported && !loading && error && (
            <div className="comments-empty">
              <MessageCircle size={30} />
              <h4>评论加载失败</h4>
              <p>{error}</p>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => load(true).catch(() => undefined)}>
                <RefreshCw size={14} />
                重新加载
              </button>
            </div>
          )}

          {supported && !loading && !error && empty && (
            <div className="comments-empty">
              <MessageCircle size={30} />
              <h4>还没有评论</h4>
              <p>来听听这首歌，写下第一条感受吧。</p>
            </div>
          )}

          {supported && !loading && !error && hot.length > 0 && (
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

          {supported && !loading && !error && comments.length > 0 && (
            <section className="comments-section">
              <div className="comments-section-title">最新评论</div>
              {comments.map((c) => (
                <CommentRow key={`c-${c.id}`} item={c} />
              ))}
            </section>
          )}

          {supported && !loading && !error && more && (
            <button
              type="button"
              className="btn btn-secondary comments-more"
              onClick={() => load(false).catch(() => undefined)}
              disabled={loadingMore}
            >
              {loadingMore ? <Loader2 size={15} className="spin" /> : null}
              {loadingMore ? '加载中…' : '加载更多评论'}
            </button>
          )}
        </div>
      </aside>
    </div>,
    document.body
  )
}
