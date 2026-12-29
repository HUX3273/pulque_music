import { useEffect, useMemo, useRef, useState } from 'react'
import type { Track } from '@shared/types'
import {
  AudioWaveform,
  Heart,
  ListPlus,
  MessageCircle,
  MicVocal,
  Pause,
  Play,
  Search,
  Share2,
  SkipForward,
  Sparkles,
  Trash2,
  UserRound
} from 'lucide-react'
import { usePlayerStore } from '@/store/player'
import { useLibraryStore } from '@/store/library'
import { useDownloadsStore } from '@/store/downloads'
import { useAppStore } from '@/store/app'
import { lyricKey, useLyricsStore } from '@/store/lyrics'
import { toast } from '@/store/toast'
import { getLyricWindow } from '@/lib/lrc'
import { isFavoriteTrack } from '@/lib/localSync'
import { shareText } from '@/lib/share'
import { formatCount } from '@/lib/utils'
import { Cover } from './Cover'

interface ShuageFeedProps {
  tabs: string[]
  activeTab: string
  loading: boolean
  onTab: (tab: string) => void
  onExit: () => void
  onSwipe: (dir: 1 | -1) => Promise<void>
  onRefresh: () => void
}

function feedTime(seconds?: number): string {
  const total = Math.max(0, Math.floor(Number(seconds) || 0))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function HomeGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="100%" height="100%" fill="currentColor" aria-hidden="true">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M11.25 3.15a1.1 1.1 0 0 1 1.5 0l8.25 7.55c.2.18.3.44.3.7V20a1 1 0 0 1-1 1h-4.55v-5.7c0-.5-.4-.9-.9-.9h-4.2c-.5 0-.9.4-.9.9V21H4.5a1 1 0 0 1-1-1v-8.6c0-.26.1-.52.3-.7l7.45-7.55zm-1.1 17.85v-5h4v5h-4z"
      />
    </svg>
  )
}

function UserGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="100%" height="100%" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="7.4" r="3.35" />
      <path d="M4.6 20c.35-4.1 3.25-6.4 7.4-6.4s7.05 2.3 7.4 6.4" />
    </svg>
  )
}

export function ShuageFeed({ tabs, activeTab, loading, onTab, onExit, onSwipe, onRefresh }: ShuageFeedProps) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const layerRef = useRef<HTMLDivElement | null>(null)
  const progressRef = useRef<HTMLDivElement | null>(null)
  const fillRef = useRef<HTMLSpanElement | null>(null)
  const thumbRef = useRef<HTMLSpanElement | null>(null)
  const timeCurRef = useRef<HTMLSpanElement | null>(null)
  const animTimerRef = useRef<number | null>(null)

  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const queue = usePlayerStore((s) => s.queue)
  const currentIndex = usePlayerStore((s) => s.currentIndex)
  const isPlaying = usePlayerStore((s) => s.isPlaying)
  const currentTime = usePlayerStore((s) => s.currentTime)
  const duration = usePlayerStore((s) => s.duration)
  const togglePlay = usePlayerStore((s) => s.togglePlay)
  const seek = usePlayerStore((s) => s.seek)
  const setFullPlayerOpen = usePlayerStore((s) => s.setFullPlayerOpen)

  const favorites = useLibraryStore((s) => s.favorites)
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite)
  const tasks = useDownloadsStore((s) => s.tasks)

  const navigate = useAppStore((s) => s.navigate)
  const openComments = useAppStore((s) => s.openComments)
  const openDownloadDialog = useAppStore((s) => s.openDownloadDialog)
  const openAddToPlaylist = useAppStore((s) => s.openAddToPlaylist)
  const openContextMenu = useAppStore((s) => s.openContextMenu)
  const openLyricMatch = useAppStore((s) => s.openLyricMatch)

  const [effectOn, setEffectOn] = useState(false)
  const [commentCount, setCommentCount] = useState<number | null>(null)

  const track = currentTrack
  const trackDuration = duration > 0 ? duration : track?.duration || 0
  const progress = trackDuration > 0 ? Math.max(0, Math.min(1, currentTime / trackDuration)) : 0

  const parsedLyrics = useLyricsStore((s) => (track ? s.cache[lyricKey(track)] || null : null))
  const lyricLoading = useLyricsStore((s) => (track ? Boolean(s.loading[lyricKey(track)]) : false))

  useEffect(() => {
    if (!track) return
    useLyricsStore.getState().fetch(track).catch(() => undefined)
  }, [track?.source, track?.id])

  useEffect(() => {
    if (!track) {
      setCommentCount(null)
      return
    }
    let cancelled = false
    setCommentCount(null)
    const neteaseId =
      track.source === 'netease'
        ? track.id
        : track.online?.source === 'netease'
          ? track.online.id
          : ''
    if (!neteaseId) return
    window.pulque.api
      .comments(neteaseId, 1, 0)
      .then((res) => {
        if (!cancelled) setCommentCount(Number(res?.total || 0))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [track?.source, track?.id])

  const lyricLines = useMemo(() => {
    if (!track) return [] as string[]
    if (!parsedLyrics || !parsedLyrics.lines.length) {
      return lyricLoading ? ['歌词加载中…'] : ['暂无歌词']
    }
    const win = getLyricWindow(parsedLyrics, currentTime)
    if (win.index < 0) {
      const first = parsedLyrics.lines[0]?.text || ''
      const second = parsedLyrics.lines[1]?.text || ''
      return [first, second].filter(Boolean)
    }
    const lines = [win.current, win.next].filter(Boolean)
    if (win.translation) lines[1] = lines[1] ? `${lines[1]} · ${win.translation}` : win.translation
    return lines.slice(0, 2)
  }, [parsedLyrics, currentTime, lyricLoading, track])

  const fav = track ? isFavoriteTrack(favorites, track) : false
  const downloaded = track
    ? tasks.some(
        (task) =>
          task.status === 'completed' &&
          ((task.track.source === track.source && task.track.id === track.id) ||
            Boolean(task.resolvedTrack && task.resolvedTrack.source === track.source && task.resolvedTrack.id === track.id))
      )
    : false

  // Vertical swipe + progress drag using native touch listeners & direct DOM writes
  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    let start: { x: number; y: number; t: number; locked: 'v' | 'h' | null; mode: 'page' | 'seek' } | null = null
    let dragY = 0
    let raf = 0
    let seekRatio = 0
    let animating = false

    const layer = () => layerRef.current
    const applyDrag = (y: number) => {
      const node = layer()
      if (!node) return
      node.style.transform = `translate3d(0, ${y}px, 0)`
    }
    const scheduleDrag = () => {
      if (raf) return
      raf = window.requestAnimationFrame(() => {
        raf = 0
        applyDrag(dragY)
      })
    }
    const clearTransition = () => {
      const node = layer()
      if (node) {
        node.style.transition = ''
      }
    }
    const seekFromClientX = (clientX: number) => {
      const bar = progressRef.current
      if (!bar) return
      const rect = bar.getBoundingClientRect()
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)))
      seekRatio = ratio
      if (fillRef.current) fillRef.current.style.width = `${ratio * 100}%`
      if (thumbRef.current) thumbRef.current.style.left = `${ratio * 100}%`
      if (timeCurRef.current) {
        const dur = usePlayerStore.getState().duration || usePlayerStore.getState().currentTrack?.duration || 0
        timeCurRef.current.textContent = feedTime((ratio * dur) / 1000)
      }
    }

    const onStart = (e: TouchEvent) => {
      if (animating) return
      if (e.touches.length !== 1) return
      const t = e.touches[0]
      const target = e.target as HTMLElement | null
      if (target && target.closest('.shuage-progress')) {
        start = { x: t.clientX, y: t.clientY, t: Date.now(), locked: null, mode: 'seek' }
        seekFromClientX(t.clientX)
        return
      }
      if (target && target.closest('.shuage-tabs, .shuage-nav')) return
      start = { x: t.clientX, y: t.clientY, t: Date.now(), locked: null, mode: 'page' }
    }

    const onMove = (e: TouchEvent) => {
      if (!start) return
      const t = e.touches[0]
      if (!t) return
      if (start.mode === 'seek') {
        seekFromClientX(t.clientX)
        return
      }
      const dx = t.clientX - start.x
      const dy = t.clientY - start.y
      if (!start.locked) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
        start.locked = Math.abs(dy) >= Math.abs(dx) * 1.12 ? 'v' : 'h'
        if (start.locked === 'v') {
          const node = layer()
          if (node) node.style.transition = 'none'
        }
      }
      if (start.locked !== 'v') return
      const h = el.clientHeight || window.innerHeight || 700
      dragY = Math.max(-h * 0.72, Math.min(h * 0.72, dy))
      scheduleDrag()
    }

    const finishSnapBack = () => {
      const node = layer()
      if (!node) return
      node.style.transition = 'transform 0.34s cubic-bezier(0.22, 1, 0.36, 1)'
      node.style.transform = 'translate3d(0, 0, 0)'
      window.setTimeout(clearTransition, 360)
    }

    const onEnd = (e: TouchEvent) => {
      if (!start) return
      const st = start
      start = null
      const t = e.changedTouches[0]
      if (st.mode === 'seek') {
        const dur = usePlayerStore.getState().duration || usePlayerStore.getState().currentTrack?.duration || 0
        if (dur > 0) seek((seekRatio * dur) / 1000)
        return
      }
      if (raf) {
        window.cancelAnimationFrame(raf)
        raf = 0
      }
      const dx = t ? t.clientX - st.x : 0
      const dy = t ? t.clientY - st.y : dragY
      const dt = Date.now() - st.t
      const h = el.clientHeight || window.innerHeight || 700
      if (st.locked !== 'v') {
        dragY = 0
        return
      }
      const threshold = Math.max(70, h * 0.1)
      const fast = Math.abs(dy) / Math.max(1, dt) > 0.45 && Math.abs(dy) > 40
      const horizontalOk = Math.abs(dy) >= Math.abs(dx) * 0.9
      if (!horizontalOk || (!(Math.abs(dy) > threshold) && !fast)) {
        dragY = 0
        finishSnapBack()
        return
      }
      const dir: 1 | -1 = dy < 0 ? 1 : -1
      dragY = 0
      animating = true
      const node = layer()
      if (node) {
        node.style.transition = 'transform 0.18s cubic-bezier(0.4, 0, 1, 1)'
        node.style.transform = `translate3d(0, ${dir > 0 ? -h : h}px, 0)`
      }
      if (animTimerRef.current) window.clearTimeout(animTimerRef.current)
      animTimerRef.current = window.setTimeout(async () => {
        try {
          await onSwipe(dir)
        } catch {
          // ignore
        }
        const n = layer()
        if (n) {
          n.style.transition = 'none'
          n.style.transform = `translate3d(0, ${dir > 0 ? h * 0.16 : -h * 0.16}px, 0)`
          void n.offsetHeight
          window.requestAnimationFrame(() => {
            n.style.transition = 'transform 0.3s cubic-bezier(0.22, 1, 0.36, 1)'
            n.style.transform = 'translate3d(0, 0, 0)'
            window.setTimeout(clearTransition, 330)
          })
        }
        animating = false
      }, 190)
    }

    const onCancel = () => {
      if (!start) return
      const mode = start.mode
      start = null
      if (mode === 'seek') return
      if (raf) {
        window.cancelAnimationFrame(raf)
        raf = 0
      }
      dragY = 0
      finishSnapBack()
    }

    el.addEventListener('touchstart', onStart, { passive: true })
    el.addEventListener('touchmove', onMove, { passive: true })
    el.addEventListener('touchend', onEnd, { passive: true })
    el.addEventListener('touchcancel', onCancel, { passive: true })
    return () => {
      if (raf) window.cancelAnimationFrame(raf)
      if (animTimerRef.current) window.clearTimeout(animTimerRef.current)
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', onMove)
      el.removeEventListener('touchend', onEnd)
      el.removeEventListener('touchcancel', onCancel)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const openMore = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (!track) return
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    openContextMenu({
      x: Math.max(12, rect.right - 220),
      y: Math.max(80, rect.top - 10),
      header: { title: track.name, subtitle: (track.artist || []).join(' / ') || '未知歌手', cover: track.pic },
      items: [
        {
          id: 'next',
          label: '下一首',
          icon: <SkipForward size={16} />,
          onClick: () => onSwipe(1).catch(() => undefined)
        },
        {
          id: 'playlist',
          label: '添加到歌单',
          icon: <ListPlus size={16} />,
          onClick: () => openAddToPlaylist([track])
        },
        {
          id: 'lyric',
          label: '匹配歌词',
          icon: <MicVocal size={16} />,
          onClick: () => openLyricMatch(track)
        },
        {
          id: 'player',
          label: '打开播放页',
          icon: <Play size={16} />,
          onClick: () => setFullPlayerOpen(true)
        },
        {
          id: 'share',
          label: '分享歌曲',
          icon: <Share2 size={16} />,
          onClick: () => {
            const text = `${track.name} - ${(track.artist || []).join(' / ') || '未知歌手'}`
            shareText(track.name, text)
              .then((res) => {
                if (res === 'shared') toast.success('已分享', text)
                else if (res === 'copied') toast.success('已复制歌曲信息', text)
              })
              .catch(() => undefined)
          }
        },
        {
          id: 'refresh',
          label: '换一批',
          icon: <Sparkles size={16} />,
          onClick: () => onRefresh()
        }
      ]
    })
  }

  const handleTabClick = (tab: string) => {
    if (tab === activeTab) return
    onTab(tab)
  }

  const bgPic = track?.pic || ''

  return (
    <div className="shuage-feed" ref={rootRef}>
      <div className="shuage-bg">
        <Cover src={bgPic} seed={track?.name || 'pulque'} />
      </div>
      <div className="shuage-shade" />

      <div className="shuage-tabs">
        {tabs.map((tab) => (
          <button
            key={tab}
            type="button"
            className={`shuage-tab${tab === activeTab ? ' active' : ''}`}
            onClick={() => handleTabClick(tab)}
          >
            {tab}
            {tab === activeTab && <i className="shuage-tab-caret" />}
          </button>
        ))}
      </div>

      {loading && !track ? (
        <div className="shuage-state">
          <span className="shuage-spinner" />
          <p>正在准备刷歌队列…</p>
        </div>
      ) : !track ? (
        <div className="shuage-state">
          <UserRound size={34} />
          <p>还没有可刷的歌曲</p>
          <button type="button" className="shuage-state-btn" onClick={onRefresh}>
            重新加载
          </button>
        </div>
      ) : (
        <div className="shuage-layer" ref={layerRef}>
          <div className="shuage-art" onClick={() => togglePlay().catch(() => undefined)} role="button" aria-label={isPlaying ? '暂停' : '播放'}>
            <Cover src={track.pic} seed={track.name} />
          </div>

          <div className="shuage-info">
            <div className="shuage-title-row">
              <h1>{track.name}</h1>
              <button
                type="button"
                className={`shuage-heart${fav ? ' active' : ''}`}
                onClick={() => {
                  const added = toggleFavorite(track)
                  toast.success(added ? '已添加到我喜欢' : '已取消喜欢', track.name)
                }}
                aria-label={fav ? '取消喜欢' : '喜欢'}
              >
                <Heart size={84} strokeWidth={1.7} fill={fav ? 'currentColor' : 'none'} />
              </button>
            </div>
            <p className="shuage-artist">{(track.artist || []).join(' / ') || '未知歌手'}</p>
            <div className="shuage-lyrics">
              {lyricLines.map((line, i) => (
                <p key={`${i}-${line}`} className={i === 0 ? 'current' : 'next'}>
                  {line}
                </p>
              ))}
            </div>
          </div>

          <div className="shuage-spacer" />

          <div className="shuage-actions">
            <button
              type="button"
              className="shuage-action"
              onClick={() => navigate({ name: 'search', query: track.name })}
              aria-label="搜索相似歌曲"
            >
              <Search size={56} strokeWidth={1.7} />
              <em className="shuage-badge">4</em>
            </button>
            <button
              type="button"
              className="shuage-action"
              onClick={() => {
                const next = !effectOn
                setEffectOn(next)
                toast.info(next ? '音效已开启' : '音效已关闭', next ? '清澈人声' : undefined, 1400)
              }}
              aria-label="音效"
            >
              <AudioWaveform size={56} strokeWidth={1.7} />
              <em className="shuage-badge text">{effectOn ? 'On' : 'Off'}</em>
            </button>
            <button
              type="button"
              className={`shuage-action${downloaded ? ' downloaded' : ''}`}
              onClick={() => {
                if (downloaded) toast.info('已下载到本地', track.name)
                else openDownloadDialog([track], track.name)
              }}
              aria-label={downloaded ? '已下载' : '下载'}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 4.2v10.6" />
                <path d="m7.6 10.6 4.4 4.4 4.4-4.4" />
                <path d="M4.3 15.6c1 2.9 3.9 4.2 7.7 4.2s6.7-1.3 7.7-4.2" />
              </svg>
              <em className="shuage-coin">¥</em>
            </button>
            <button
              type="button"
              className="shuage-action"
              onClick={() => openComments(track)}
              aria-label="评论"
            >
              <MessageCircle size={54} strokeWidth={1.7} />
              {commentCount != null && commentCount > 0 ? (
                <em className="shuage-badge">{formatCount(commentCount)}</em>
              ) : null}
            </button>
            <button type="button" className="shuage-action more" onClick={openMore} aria-label="更多">
              <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <circle cx="12" cy="5" r="1.9" />
                <circle cx="12" cy="12" r="1.9" />
                <circle cx="12" cy="19" r="1.9" />
              </svg>
            </button>
          </div>

          <div className="shuage-progress-block">
            <div className="shuage-progress" ref={progressRef} role="slider" aria-label="播放进度">
              <span className="shuage-progress-fill" ref={fillRef} style={{ width: `${progress * 100}%` }} />
              <span className="shuage-progress-thumb" ref={thumbRef} style={{ left: `${progress * 100}%` }} />
            </div>
            <div className="shuage-times">
              <span ref={timeCurRef}>{feedTime(currentTime / 1000)}</span>
              <span>{feedTime(trackDuration / 1000)}</span>
            </div>
          </div>
        </div>
      )}

      <div className="shuage-nav">
        <button type="button" className="shuage-nav-item active" onClick={onExit}>
          <span className="shuage-nav-icon"><HomeGlyph /></span>
          <span>首页</span>
        </button>
        <button type="button" className="shuage-nav-item" onClick={() => navigate({ name: 'library' })}>
          <span className="shuage-nav-icon"><UserGlyph /></span>
          <span>我的</span>
        </button>
      </div>
    </div>
  )
}
