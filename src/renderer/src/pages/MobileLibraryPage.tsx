import { useEffect, useMemo, useRef, useState } from 'react'
import type { Track } from '@shared/types'
import { maskCloudPhone } from '@shared/cloudPhone'

import { useAppStore } from '@/store/app'
import { useLibraryStore, localDateKey } from '@/store/library'
import { useDownloadsStore, activeDownloadCount } from '@/store/downloads'
import { useSyncStore } from '@/store/sync'
import { useSettingsStore } from '@/store/settings'
import { usePlayerStore } from '@/store/player'
import { toast } from '@/store/toast'
import { Cover } from '@/components/Cover'
import { Modal } from '@/components/Modal'
import { SwipePager } from '@/components/SwipePager'
import { QqChevronRight, QqCloud, QqCloudCheck, QqDownloadCircle, QqFolder, QqHeart, QqImport, QqNote, QqPlay, QqPlus, QqQueue, QqUser } from '@/components/QqIcons'
import { recordRecentPlaylist, useRecentPlaylists } from '@/lib/recentPlaylists'

export function MobileLibraryPage() {
  const navigate = useAppStore((s) => s.navigate)
  const openLogin = useAppStore((s) => s.openLogin)
  const favorites = useLibraryStore((s) => s.favorites)
  const playlists = useLibraryStore((s) => s.playlists)
  const history = useLibraryStore((s) => s.history)
  const dailyPlays = useLibraryStore((s) => s.dailyPlays)
  const localTracks = useLibraryStore((s) => s.localTracks)
  const createPlaylist = useLibraryStore((s) => s.createPlaylist)
  const reorderPlaylists = useLibraryStore((s) => s.reorderPlaylists)
  const tasks = useDownloadsStore((s) => s.tasks)
  const status = useSyncStore((s) => s.status)
  const avatar = useSettingsStore((s) => s.settings.avatar || '')
  const displayName = useSettingsStore((s) => (s.settings.displayName || '').trim())
  const playAll = usePlayerStore((s) => s.playAll)
  const playTrack = usePlayerStore((s) => s.playTrack)
  const recentPlaylists = useRecentPlaylists()
  const [createOpen, setCreateOpen] = useState(false)
  const [name, setName] = useState('')
  const [tab, setTab] = useState<'created' | 'collected' | 'history'>('created')
  const [dragId, setDragId] = useState<string | null>(null)
  const [dragTarget, setDragTarget] = useState<number | null>(null)
  const [dragOffset, setDragOffset] = useState(0)
  const [settling, setSettling] = useState(false)
  const listRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<{
    id: string
    startY: number
    pointerY: number
    active: boolean
    timer: number | null
    order: string[]
    fromIndex: number
    targetIndex: number
    centers: number[]
    step: number
    grabOffset: number
    rowHeight: number
    raf: number | null
  } | null>(null)
  const justDraggedRef = useRef(false)
  const settleTimerRef = useRef<number | null>(null)

  const activeDownloads = activeDownloadCount(tasks)
  const completed = tasks.filter((t) => t.status === 'completed').length
  const username = status?.configured ? maskCloudPhone(status.config.username) : ''
  const shownName = displayName || username || '本地用户'
  const initial = shownName ? shownName.slice(0, 1).toUpperCase() : ''
  const listenStreak = useMemo(() => {
    if (!history.length) return 0
    const days = new Set<number>()
    for (const entry of history) {
      if (!entry?.playedAt) continue
      const d = new Date(entry.playedAt)
      d.setHours(0, 0, 0, 0)
      days.add(d.getTime())
    }
    const cursor = new Date()
    cursor.setHours(0, 0, 0, 0)
    // 今天还没听歌时从昨天往前统计，连续记录不因当天尚未开播而归零
    if (!days.has(cursor.getTime())) cursor.setDate(cursor.getDate() - 1)
    let streak = 0
    while (days.has(cursor.getTime()) && streak < 9999) {
      streak += 1
      cursor.setDate(cursor.getDate() - 1)
    }
    return streak
  }, [history])
  const openProfile = () => navigate({ name: 'settings', sub: 'profile' })
  const todayPlays = useMemo(() => {
    // 只读取独立的当日真实计数；旧版历史里被合并膨胀的 playCount 不再参与统计
    const n = Number(dailyPlays?.[localDateKey()] || 0)
    return Number.isFinite(n) && n > 0 ? Math.min(99999, Math.floor(n)) : 0
  }, [dailyPlays])
  const lastSyncText = useMemo(() => {
    const at = status?.config?.lastSyncAt
    if (!at) return status?.configured ? '尚未同步' : '登录后跨设备同步'
    const date = new Date(at)
    if (Number.isNaN(date.getTime())) return '尚未同步'
    const now = new Date()
    const sameDay = date.toDateString() === now.toDateString()
    const hm = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
    if (sameDay) return `今天 ${hm} 已同步`
    const yesterday = new Date(now)
    yesterday.setDate(yesterday.getDate() - 1)
    if (date.toDateString() === yesterday.toDateString()) return `昨天 ${hm} 已同步`
    return `${date.getMonth() + 1}月${date.getDate()}日已同步`
  }, [status])

  const dragOffsets = useMemo(() => {
    const map = new Map<string, number>()
    const d = dragRef.current
    if (!dragId || !d || !d.active || dragTarget === null) return map
    for (let i = 0; i < d.order.length; i++) {
      const id = d.order[i]
      if (id === dragId) map.set(id, dragOffset)
      else if (dragTarget > d.fromIndex && i > d.fromIndex && i <= dragTarget) map.set(id, -d.step)
      else if (dragTarget < d.fromIndex && i >= dragTarget && i < d.fromIndex) map.set(id, d.step)
      else map.set(id, 0)
    }
    return map
  }, [dragId, dragTarget, dragOffset, playlists])

  const applyPointer = (clientY: number) => {
    const d = dragRef.current
    if (!d || !d.active) return
    const offset = clientY - d.startY
    const draggedCenter = clientY - d.grabOffset + d.rowHeight / 2
    let target = 0
    for (let i = 0; i < d.centers.length; i++) {
      if (i === d.fromIndex) continue
      if (d.centers[i] < draggedCenter) target++
    }
    target = Math.max(0, Math.min(d.order.length - 1, target))
    d.targetIndex = target
    setDragOffset(offset)
    setDragTarget(target)
  }

  const schedulePointer = (clientY: number) => {
    const d = dragRef.current
    if (!d || !d.active) return
    d.pointerY = clientY
    if (d.raf) return
    d.raf = window.requestAnimationFrame(() => {
      const cur = dragRef.current
      if (!cur || !cur.active) return
      cur.raf = null
      applyPointer(cur.pointerY)
    })
  }

  const finishDrag = (commit = true) => {
    const d = dragRef.current
    if (!d) return
    if (d.timer) window.clearTimeout(d.timer)
    if (d.raf) window.cancelAnimationFrame(d.raf)
    dragRef.current = null
    if (!d.active) return
    justDraggedRef.current = true
    window.setTimeout(() => {
      justDraggedRef.current = false
    }, 260)
    const from = d.fromIndex
    const to = d.targetIndex
    if (commit && to !== from && to >= 0) {
      const next = [...d.order]
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current)
      setSettling(true)
      reorderPlaylists(next)
      setDragId(null)
      setDragTarget(null)
      setDragOffset(0)
      settleTimerRef.current = window.setTimeout(() => {
        settleTimerRef.current = null
        setSettling(false)
      }, 60)
      try {
        navigator.vibrate?.(8)
      } catch {
        // ignore
      }
    } else {
      setDragId(null)
      setDragTarget(null)
      setDragOffset(0)
    }
  }

  const startLongPress = (id: string, startY: number, isTouch: boolean) => {
    if (dragRef.current?.timer) window.clearTimeout(dragRef.current.timer)
    if (dragRef.current?.raf) window.cancelAnimationFrame(dragRef.current.raf)
    const timer = window.setTimeout(() => {
      const d = dragRef.current
      if (!d || d.active) return
      const el = listRef.current
      if (!el) return
      const rowEls = Array.from(el.querySelectorAll<HTMLElement>('[data-playlist-id]'))
      const ids = rowEls.map((node) => node.dataset.playlistId || '').filter(Boolean)
      const fromIndex = ids.indexOf(id)
      if (fromIndex < 0) return
      const rects = rowEls.map((node) => node.getBoundingClientRect())
      const centers = rects.map((r) => r.top + r.height / 2)
      const rowHeight = rects[fromIndex].height
      const gap = rects.length > 1 ? Math.max(0, rects[1].top - rects[0].bottom) : 8
      d.active = true
      d.order = ids
      d.fromIndex = fromIndex
      d.targetIndex = fromIndex
      d.centers = centers
      d.rowHeight = rowHeight
      d.step = rowHeight + gap
      d.grabOffset = Math.max(0, Math.min(rowHeight, startY - rects[fromIndex].top))
      d.pointerY = startY
      setDragId(id)
      setDragTarget(fromIndex)
      setDragOffset(0)
      try {
        navigator.vibrate?.(12)
      } catch {
        // ignore
      }
    }, 450)
    dragRef.current = {
      id,
      startY,
      pointerY: startY,
      active: false,
      timer,
      order: [],
      fromIndex: -1,
      targetIndex: -1,
      centers: [],
      step: 0,
      grabOffset: 0,
      rowHeight: 0,
      raf: null
    }
    if (isTouch) return
    const onMove = (ev: MouseEvent) => {
      const d = dragRef.current
      if (!d) return
      if (!d.active) {
        if (Math.abs(ev.clientY - d.startY) > 10) {
          if (d.timer) window.clearTimeout(d.timer)
          dragRef.current = null
          cleanup()
        }
        return
      }
      ev.preventDefault()
      schedulePointer(ev.clientY)
    }
    const onUp = () => {
      finishDrag(true)
      cleanup()
    }
    const cleanup = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  useEffect(() => {
    const el = listRef.current
    if (!el) return
    const onTouchMove = (e: TouchEvent) => {
      const d = dragRef.current
      if (!d) return
      const t = e.touches[0]
      if (!t) return
      if (!d.active) {
        if (Math.abs(t.clientY - d.startY) > 10) {
          if (d.timer) window.clearTimeout(d.timer)
          dragRef.current = null
        }
        return
      }
      e.preventDefault()
      schedulePointer(t.clientY)
    }
    const onTouchEnd = () => finishDrag(true)
    const onTouchCancel = () => finishDrag(false)
    el.addEventListener('touchmove', onTouchMove, { passive: false })
    el.addEventListener('touchend', onTouchEnd)
    el.addEventListener('touchcancel', onTouchCancel)
    return () => {
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('touchend', onTouchEnd)
      el.removeEventListener('touchcancel', onTouchCancel)
    }
  }, [])

  useEffect(() => {
    return () => {
      if (dragRef.current?.timer) window.clearTimeout(dragRef.current.timer)
      if (dragRef.current?.raf) window.cancelAnimationFrame(dragRef.current.raf)
      if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current)
    }
  }, [])

  const submitCreate = () => {
    const n = name.trim()
    if (!n) return
    const pl = createPlaylist(n)
    setName('')
    setCreateOpen(false)
    toast.success('已创建歌单', n)
    navigate({ name: 'user-playlist', id: pl.id })
  }

  const playPlaylist = async (playlistId: string) => {
    const pl = playlists.find((p) => p.id === playlistId)
    if (!pl) return
    if (!pl.tracks.length) {
      toast.info('歌单暂无歌曲', pl.name)
      return
    }
    try {
      await playAll(pl.tracks, 0)
      recordRecentPlaylist({
        kind: 'user',
        id: pl.id,
        title: pl.name,
        cover: pl.cover || pl.tracks.find((t) => t.pic)?.pic || null,
        subtitle: `${pl.tracks.length} 首歌曲`
      })
      toast.success('开始播放', `${pl.name} · ${pl.tracks.length} 首`)
    } catch {
      toast.error('播放歌单失败')
    }
  }

  const playRemoteRecentPlaylist = async (entry: { kind: 'online' | 'chart'; id: string; title: string; cover?: string | null }) => {
    try {
      const detail = await window.pulque.api.playlist(entry.id)
      const tracks = detail?.tracks || []
      if (!tracks.length) {
        toast.info('歌单暂无歌曲', entry.title)
        return
      }
      await playAll(tracks, 0)
      const title = detail?.name || entry.title || '歌单'
      recordRecentPlaylist({
        kind: entry.kind,
        id: entry.id,
        title,
        cover: detail?.cover || entry.cover || null,
        subtitle: `${tracks.length} 首歌曲`
      })
      toast.success('开始播放', `${title} · ${tracks.length} 首`)
    } catch {
      toast.error('播放歌单失败')
    }
  }

  const recentPlaylistRows = useMemo(() => {
    const rows: {
      key: string
      title: string
      meta: string
      cover?: string | null
      seed: string
      onClick: () => void
      onPlay: () => void
    }[] = []
    for (const entry of recentPlaylists) {
      if (entry.kind === 'user') {
        const pl = playlists.find((p) => p.id === entry.id)
        if (!pl) continue
        const artistLine = pl.description || pl.tracks.slice(0, 2).map((t) => t.artist[0]).filter(Boolean).join(' · ') || '暂无歌曲'
        rows.push({
          key: `user:${pl.id}`,
          title: pl.name,
          meta: `${pl.tracks.length}首 · ${artistLine}`,
          cover: pl.cover || pl.tracks.find((t) => t.pic)?.pic || entry.cover || null,
          seed: pl.name,
          onClick: () => navigate({ name: 'user-playlist', id: pl.id }),
          onPlay: () => {
            playPlaylist(pl.id).catch(() => undefined)
          }
        })
      } else {
        const title = entry.title || '歌单'
        const remoteKind: 'online' | 'chart' = entry.kind === 'chart' ? 'chart' : 'online'
        const remoteEntry = { kind: remoteKind, id: entry.id, title, cover: entry.cover || null }
        rows.push({
          key: `${entry.kind}:${entry.id}`,
          title,
          meta: entry.subtitle || (remoteKind === 'chart' ? '排行榜' : '歌单'),
          cover: entry.cover || null,
          seed: title,
          onClick: () =>
            navigate({
              name: 'playlist',
              id: entry.id,
              kind: remoteKind,
              title,
              cover: entry.cover || null
            }),
          onPlay: () => {
            playRemoteRecentPlaylist(remoteEntry).catch(() => undefined)
          }
        })
      }
    }
    return rows
  }, [recentPlaylists, playlists, navigate])

  const recentCards = useMemo(() => {
    type RecentCard = {
      key: string
      kind: 'playlist' | 'track'
      title: string
      sub: string
      cover?: string | null
      track?: Track
      seed: string
      playedAt: number
      onClick: () => void
      count?: number
    }
    const played: RecentCard[] = []
    const seenPlaylists = new Set<string>()
    // 最近播放歌单：按真实打开/播放时间参与统一排序，而不是永远固定在最左侧
    for (const entry of recentPlaylists) {
      const dedupeKey = `pl:${entry.kind}:${entry.id}`
      if (seenPlaylists.has(dedupeKey)) continue
      if (entry.kind === 'user') {
        const pl = playlists.find((p) => p.id === entry.id)
        if (!pl) continue
        seenPlaylists.add(dedupeKey)
        played.push({
          key: dedupeKey,
          kind: 'playlist',
          title: pl.name,
          sub: pl.tracks.length ? `${pl.tracks.length} 首歌曲` : (pl.description || '暂无歌曲'),
          count: pl.tracks.length,
          cover: pl.cover || pl.tracks.find((t) => t.pic)?.pic || entry.cover || null,
          seed: pl.name,
          playedAt: entry.playedAt || 0,
          onClick: () => navigate({ name: 'user-playlist', id: pl.id })
        })
      } else {
        seenPlaylists.add(dedupeKey)
        const shownTitle = entry.title || '歌单'
        played.push({
          key: dedupeKey,
          kind: 'playlist',
          title: shownTitle,
          sub: entry.subtitle || '歌单',
          cover: entry.cover || null,
          seed: shownTitle,
          playedAt: entry.playedAt || 0,
          onClick: () => navigate({ name: 'playlist', id: entry.id, kind: entry.kind === 'chart' ? 'chart' : 'online', title: shownTitle, cover: entry.cover || null })
        })
      }
    }
    // 最近播放歌曲：同一首歌只保留最近一次，queue 仍为去重后的歌曲时间线
    const seenTracks = new Set<string>()
    const recentTracksWithTime: { track: Track; playedAt: number }[] = []
    for (const entry of history) {
      const track = entry.track
      const key = `${track.source}:${track.id}`
      if (seenTracks.has(key)) continue
      seenTracks.add(key)
      recentTracksWithTime.push({ track, playedAt: entry.playedAt || 0 })
      if (recentTracksWithTime.length >= 10) break
    }
    const queue = recentTracksWithTime.map((item) => item.track)
    for (const { track, playedAt } of recentTracksWithTime) {
      played.push({
        key: `track:${track.source}:${track.id}`,
        kind: 'track',
        title: track.name,
        sub: track.artist.join(' / ') || '未知歌手',
        cover: track.pic || null,
        track,
        seed: track.name,
        playedAt,
        onClick: () => playTrack(track, queue).catch(() => undefined)
      })
    }
    // 真实时间倒序合并：最新操作的在最左，歌单与歌曲公平竞争
    const merged = played.sort((a, b) => b.playedAt - a.playedAt)
    if (!merged.length) {
      for (const pl of playlists.slice(0, 4)) {
        merged.push({
          key: `fallback:${pl.id}`,
          kind: 'playlist',
          title: pl.name,
          sub: `${pl.tracks.length} 首歌曲`,
          count: pl.tracks.length,
          cover: pl.cover || pl.tracks.find((t) => t.pic)?.pic || null,
          seed: pl.name,
          playedAt: 0,
          onClick: () => navigate({ name: 'user-playlist', id: pl.id })
        })
      }
    }
    return merged.slice(0, 6)
  }, [history, playlists, playTrack, navigate, recentPlaylists])

  const quickStats = [
    { key: 'fav', label: '收藏', sub: `${favorites.length}`, render: () => <QqHeart size={26} filled />, onClick: () => navigate({ name: 'liked' }), dot: false },
    { key: 'local', label: '本地', sub: `${localTracks.length}`, render: () => <QqFolder size={26} />, onClick: () => navigate({ name: 'local' }), dot: false },
    { key: 'playlists', label: '歌单', sub: `${playlists.length}`, render: () => <QqQueue size={26} />, onClick: () => navigate({ name: 'playlists' }), dot: false },
    { key: 'downloads', label: '下载', sub: activeDownloads > 0 ? `${activeDownloads} 进行中` : `${completed}`, render: () => <QqDownloadCircle size={26} />, onClick: () => navigate({ name: 'downloads' }), dot: activeDownloads > 0 }
  ]
  const watermark = String(Math.max(1, Math.min(99, listenStreak)))

  return (
    <div className="mobile-page qq-mine">
      <div className="qq-profile-wrap qq-user-wrap">
        <div className={`qq-mc${status?.configured ? ' is-connected' : ''}`}>
          <div className="qq-mc-bg" aria-hidden="true">
            <span className="qq-mc-watermark">{watermark}</span>
            <span className="qq-mc-fillet" />
          </div>

          <div className="qq-mc-top">
            <button
              type="button"
              className="qq-mc-avatar"
              onClick={openProfile}
              aria-label="头像：点击进入个人资料"
              title="个人资料"
            >
              {avatar ? <img src={avatar} alt="头像" /> : initial || <QqUser size={22} />}
            </button>

            <div className="qq-mc-id">
              <button type="button" className="qq-mc-name" onClick={openProfile} aria-label="查看个人资料">
                <span>{status?.configured ? shownName : displayName || '本地用户'}</span>
                <span className={`qq-mc-name-badge${status?.configured ? ' on' : ''}`} aria-hidden="true">
                  <QqCloud size={12} />
                </span>
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4 20h4l10.5-10.5a2.12 2.12 0 0 0-3-3L5 17v3Z" />
                  <path d="m13.5 6.5 3 3" />
                </svg>
              </button>
              <div className="qq-mc-badges">
                <button
                  type="button"
                  className={`qq-mc-badge qq-mc-badge-connect${status?.configured ? ' on' : ''}`}
                  onClick={openLogin}
                  aria-label={status?.configured ? '云同步已开启' : '云端未登录，点击登录'}
                >
                  <svg viewBox="0 0 24 24" width="10" height="10" fill="currentColor" aria-hidden="true">
                    <path d="M13.2 2 4.5 13.1h5.6L8.8 22l8.7-11.1h-5.6L13.2 2Z" />
                  </svg>
                  <span>{status?.configured ? '云同步' : '本地模式'}</span>
                </button>
                <span className="qq-mc-badge qq-mc-badge-hifi">
                  <svg viewBox="0 0 24 24" width="10" height="10" fill="currentColor" aria-hidden="true">
                    <path d="M12 2.6 14.9 9l6.9.6-5.2 4.6 1.6 6.8L12 17.4 5.8 21l1.6-6.8L2.2 9.6 9.1 9 12 2.6Z" />
                  </svg>
                  <span>无损音质</span>
                </span>
                <span className="qq-mc-badge qq-mc-badge-streak">
                  <svg viewBox="0 0 24 24" width="10" height="10" fill="currentColor" aria-hidden="true">
                    <path d="M12 2.5 14.6 8l6 .7-4.5 4 1.3 5.9L12 15.6 6.6 18.6 7.9 12.7l-4.5-4 6-.7L12 2.5Z" />
                  </svg>
                  <span>连续 {listenStreak} 天</span>
                </span>
              </div>
            </div>

            <button
              type="button"
              className="qq-mc-today"
              onClick={() => navigate({ name: 'history' })}
              aria-label={`今日收听 ${todayPlays} 首，查看听歌记录`}
            >
              <span className="qq-mc-today-row">
                <strong>{todayPlays}</strong>
                <i className="qq-mc-coin"><QqNote size={12} /></i>
              </span>
              <em>今日收听 <QqChevronRight size={11} /></em>
            </button>
          </div>

          <div className="qq-mc-divider" aria-hidden="true" />

          <div className="qq-mc-bottom">
            <button
              type="button"
              className="qq-mc-sync"
              onClick={openLogin}
              aria-label="云同步中心：登录或管理账号"
            >
              <strong>云同步中心 <QqChevronRight size={14} /></strong>
              <em>{status?.configured ? `${username || 'PQ 云账号'} · ${lastSyncText}` : '登录账号，跨设备同步歌单与收藏'}</em>
            </button>
            <div className="qq-mc-actions">
              <button type="button" onClick={() => navigate({ name: 'local' })} aria-label="本地音乐">
                <span className="qq-mc-act-icon is-blue"><QqFolder size={16} /></span>
                <em>本地</em>
              </button>
              <button type="button" onClick={() => navigate({ name: 'cloud-library' })} aria-label="自建云端曲库">
                <span className="qq-mc-act-icon is-green"><QqCloudCheck size={16} /></span>
                <em>云库</em>
              </button>
              <button type="button" onClick={() => navigate({ name: 'history' })} aria-label="听歌记录">
                <span className="qq-mc-act-icon is-coral">
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="m5 12.5 4.4 4.3L19 7" />
                  </svg>
                </span>
                <em>记录</em>
              </button>
              <button type="button" onClick={openProfile} aria-label="个人资料">
                <span className="qq-mc-act-icon is-orange"><QqUser size={16} /></span>
                <em>资料</em>
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="qq-stats">
        {quickStats.map((s) => (
          <button key={s.key} type="button" className="qq-stat" onClick={s.onClick}>
            <span className="qq-stat-icon">
              {s.render()}
              {s.dot && <i className="qq-red-dot" />}
            </span>
            <span className="qq-stat-label">{s.label}</span>
            <span className="qq-stat-sub">{s.sub}</span>
          </button>
        ))}
      </div>

      <section className="qq-recent-section">
        <div className="qq-mine-head">
          <h2>最近播放</h2>
          <button type="button" onClick={() => navigate({ name: 'history' })} aria-label="最近播放">
            <QqChevronRight size={20} />
          </button>
        </div>
        <div className="qq-recent-scroll">
          {recentCards.map((c) => (
            <button key={c.key} type="button" className={`qq-recent-card is-${c.kind}`} onClick={c.onClick}>
              <div className={`qq-recent-cover is-${c.kind}`}>
                {c.kind === 'playlist' && <span className="qq-recent-stack" aria-hidden="true" />}
                <div className="qq-recent-cover-main">
                  <Cover src={c.cover} track={c.track} seed={c.seed} className="qq-recent-cover-inner" />
                  {c.kind === 'playlist' && <span className="qq-recent-kind">歌单</span>}
                </div>
              </div>
              <div className="qq-recent-title"><span className="qq-recent-title-text">{c.title}</span></div>
              <div className="qq-recent-sub">
                {c.kind === 'playlist' ? (
                  <span className="qq-recent-sub-list">
                    <QqQueue size={12} />
                    <span className="qq-recent-sub-text">{c.sub}</span>
                  </span>
                ) : (
                  <span className="qq-recent-sub-track">
                    <QqNote size={12} />
                    <span className="qq-recent-sub-text">{c.sub}</span>
                  </span>
                )}
              </div>
            </button>
          ))}
        </div>
      </section>

      <section className="qq-playlists-section">
        <div className="qq-pl-tabs">
          <button type="button" className={`qq-pl-tab${tab === 'created' ? ' active' : ''}`} onClick={() => setTab('created')}>
            我的歌单 {playlists.length}
          </button>
          <button type="button" className={`qq-pl-tab${tab === 'collected' ? ' active' : ''}`} onClick={() => setTab('collected')}>
            收藏歌单 0
          </button>
          <button type="button" className={`qq-pl-tab${tab === 'history' ? ' active' : ''}`} onClick={() => setTab('history')}>
            历史歌单 {recentPlaylistRows.length}
          </button>
          <div className="qq-pl-actions">
            <button type="button" onClick={() => setCreateOpen(true)} aria-label="新建歌单"><QqPlus size={22} /></button>
            <button type="button" onClick={() => navigate({ name: 'square' })} aria-label="导入歌单"><QqImport size={20} /></button>
            <button type="button" onClick={() => navigate({ name: 'playlists' })} aria-label="管理全部歌单"><QqChevronRight size={22} /></button>
          </div>
        </div>

        <SwipePager
          autoHeight
          index={tab === 'created' ? 0 : tab === 'collected' ? 1 : 2}
          count={3}
          onIndexChange={(i) => setTab(i === 0 ? 'created' : i === 1 ? 'collected' : 'history')}
          ignoreSelector="input, textarea"
          className="qq-pl-pager"
        >
        <div className="qq-pl-pane" role="tabpanel" aria-label="我的歌单">
          <div className={`qq-pl-list${settling ? ' settling' : ''}`} ref={listRef}>
            {playlists.map((pl) => {
              const isDragging = dragId === pl.id
              const offset = dragOffsets.get(pl.id) || 0
              const style = dragId
                ? {
                    transform: `translate3d(0, ${offset}px, 0)${isDragging ? ' scale(1.02)' : ''}`,
                    transition: isDragging ? 'none' : undefined,
                    zIndex: isDragging ? 6 : undefined
                  }
                : undefined
              const meta = pl.description || pl.tracks.slice(0, 2).map((t) => t.artist[0]).filter(Boolean).join(' · ') || '暂无歌曲'
              return (
                <div
                  key={pl.id}
                  data-playlist-id={pl.id}
                  className={`qq-pl-row${isDragging ? ' dragging' : ''}`}
                  style={style}
                  onClick={() => {
                    if (justDraggedRef.current) return
                    navigate({ name: 'user-playlist', id: pl.id })
                  }}
                  onTouchStart={(e) => startLongPress(pl.id, e.touches[0].clientY, true)}
                  onMouseDown={(e) => {
                    if (e.button === 0) startLongPress(pl.id, e.clientY, false)
                  }}
                  onContextMenu={(e) => e.preventDefault()}
                >
                  <div className="qq-pl-cover">
                    <Cover src={pl.cover || pl.tracks.find((t) => t.pic)?.pic} seed={pl.name} className="qq-pl-cover-inner" />
                    <button
                      type="button"
                      className="qq-pl-play"
                      onClick={(e) => {
                        e.stopPropagation()
                        playPlaylist(pl.id).catch(() => undefined)
                      }}
                      aria-label="播放歌单"
                    >
                      <QqPlay size={13} />
                    </button>
                  </div>
                  <div className="qq-pl-info">
                    <div className="qq-pl-name">{pl.name}</div>
                    <div className="qq-pl-meta">{pl.tracks.length}首 · {meta}</div>
                  </div>
                </div>
              )
            })}
            {playlists.length === 0 && (
              <button type="button" className="qq-pl-empty" onClick={() => setCreateOpen(true)}>
                <span><QqPlus size={22} /></span>
                <strong>创建第一个歌单</strong>
                <em>收藏你喜欢的音乐，随时想听就听</em>
              </button>
            )}
          </div>
        </div>
        <div className="qq-pl-pane" role="tabpanel" aria-label="收藏歌单">
          <div className="qq-pl-empty qq-collected-empty">
            <span><QqQueue size={22} /></span>
            <strong>暂无收藏歌单</strong>
            <em>去歌单广场发现更多好音乐</em>
            <button type="button" className="qq-empty-btn" onClick={() => navigate({ name: 'square' })}>去歌单广场</button>
          </div>
        </div>
        <div className="qq-pl-pane" role="tabpanel" aria-label="历史歌单">
          <div className="qq-pl-list">
            {recentPlaylistRows.map((row) => (
              <div key={row.key} className="qq-pl-row" onClick={row.onClick}>
                <div className="qq-pl-cover">
                  <Cover src={row.cover || undefined} seed={row.seed} className="qq-pl-cover-inner" />
                  <button
                    type="button"
                    className="qq-pl-play"
                    onClick={(e) => {
                      e.stopPropagation()
                      row.onPlay()
                    }}
                    aria-label="播放歌单"
                  >
                    <QqPlay size={13} />
                  </button>
                </div>
                <div className="qq-pl-info">
                  <div className="qq-pl-name">{row.title}</div>
                  <div className="qq-pl-meta">{row.meta}</div>
                </div>
              </div>
            ))}
            {recentPlaylistRows.length === 0 && (
              <div className="qq-pl-empty qq-collected-empty">
                <span><QqQueue size={22} /></span>
                <strong>还没有播放过歌单</strong>
                <em>从我的歌单、歌单广场或排行榜中打开并播放后，会出现在这里</em>
                <button type="button" className="qq-empty-btn" onClick={() => navigate({ name: 'square' })}>去歌单广场</button>
              </div>
            )}
          </div>
        </div>
        </SwipePager>
      </section>

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="新建歌单"
        subtitle="给歌单起个名字"
        width={420}
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setCreateOpen(false)}>取消</button>
            <button type="button" className="btn btn-primary" onClick={submitCreate} disabled={!name.trim()}>创建</button>
          </>
        }
      >
        <input
          className="input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="歌单名称"
          maxLength={40}
          autoFocus
          onKeyDown={(e) => {
            if (e.key === 'Enter') submitCreate()
          }}
        />
      </Modal>
    </div>
  )
}
