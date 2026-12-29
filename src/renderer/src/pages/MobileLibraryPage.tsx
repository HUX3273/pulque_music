import { useEffect, useMemo, useRef, useState } from 'react'

import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { useDownloadsStore, activeDownloadCount } from '@/store/downloads'
import { useSyncStore } from '@/store/sync'
import { useSettingsStore } from '@/store/settings'
import { usePlayerStore } from '@/store/player'
import { toast } from '@/store/toast'
import { Cover } from '@/components/Cover'
import { Modal } from '@/components/Modal'
import { MobileUpdateModal } from '@/components/MobileUpdateModal'
import { QqBag, QqCamera, QqChevronRight, QqDownloadCircle, QqHeart, QqImport, QqPlay, QqPlus, QqQueue, QqUser } from '@/components/QqIcons'

export function MobileLibraryPage() {
  const navigate = useAppStore((s) => s.navigate)
  const openLogin = useAppStore((s) => s.openLogin)
  const favorites = useLibraryStore((s) => s.favorites)
  const playlists = useLibraryStore((s) => s.playlists)
  const history = useLibraryStore((s) => s.history)
  const localTracks = useLibraryStore((s) => s.localTracks)
  const createPlaylist = useLibraryStore((s) => s.createPlaylist)
  const reorderPlaylists = useLibraryStore((s) => s.reorderPlaylists)
  const tasks = useDownloadsStore((s) => s.tasks)
  const status = useSyncStore((s) => s.status)
  const avatar = useSettingsStore((s) => s.settings.avatar || '')
  const updateSettings = useSettingsStore((s) => s.update)
  const playAll = usePlayerStore((s) => s.playAll)
  const [createOpen, setCreateOpen] = useState(false)
  const [updateOpen, setUpdateOpen] = useState(false)
  const [name, setName] = useState('')
  const [tab, setTab] = useState<'created' | 'collected'>('created')
  const [dragId, setDragId] = useState<string | null>(null)
  const [dragTarget, setDragTarget] = useState<number | null>(null)
  const [dragOffset, setDragOffset] = useState(0)
  const [settling, setSettling] = useState(false)
  const listRef = useRef<HTMLDivElement | null>(null)
  const avatarInputRef = useRef<HTMLInputElement | null>(null)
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
  const username = status?.config.username || ''
  const initial = username ? username.slice(0, 1).toUpperCase() : ''
  const totalPlays = history.reduce((sum, h) => sum + (h.playCount || 1), 0)
  const todayStart = new Date()
  todayStart.setHours(0, 0, 0, 0)
  const todayPlays = history
    .filter((h) => h.playedAt >= todayStart.getTime())
    .reduce((sum, h) => sum + (h.playCount || 1), 0)
  const lastSyncText = status?.config.lastSyncAt
    ? `上次同步 ${new Date(status.config.lastSyncAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`
    : '尚未同步'

  useEffect(() => {
    const onOpenUpdate = () => setUpdateOpen(true)
    window.addEventListener('pulque:open-update', onOpenUpdate)
    return () => window.removeEventListener('pulque:open-update', onOpenUpdate)
  }, [])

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
      toast.success('开始播放', `${pl.name} · ${pl.tracks.length} 首`)
    } catch {
      toast.error('播放歌单失败')
    }
  }

  const recentCards = useMemo(() => {
    const cards: { key: string; title: string; sub: string; cover?: string | null; seed: string; onClick: () => void; playable?: boolean }[] = []
    cards.push({
      key: 'history',
      title: '已播歌曲',
      sub: `${history.length}首`,
      cover: history[0]?.track.pic || null,
      seed: '已播歌曲',
      onClick: () => navigate({ name: 'history' }),
      playable: history.length > 0
    })
    cards.push({
      key: 'downloads',
      title: '下载',
      sub: `${completed}个`,
      cover: tasks.find((t) => t.status === 'completed' && t.track.pic)?.track.pic || null,
      seed: '下载',
      onClick: () => navigate({ name: 'downloads' }),
      playable: completed > 0
    })
    for (const pl of playlists.slice(0, 3)) {
      cards.push({
        key: pl.id,
        title: pl.name,
        sub: `${pl.tracks.length}首`,
        cover: pl.cover || pl.tracks.find((t) => t.pic)?.pic || null,
        seed: pl.name,
        onClick: () => navigate({ name: 'user-playlist', id: pl.id }),
        playable: pl.tracks.length > 0
      })
    }
    return cards.slice(0, 6)
  }, [history, completed, tasks, playlists, navigate])

  const quickStats = [
    { key: 'fav', label: `收藏 ${favorites.length}`, render: () => <QqHeart size={25} filled />, onClick: () => navigate({ name: 'liked' }), dot: false },
    { key: 'local', label: `本地 ${localTracks.length}`, render: () => <QqDownloadCircle size={25} />, onClick: () => navigate({ name: 'local' }), dot: localTracks.length > 0 },
    { key: 'playlists', label: `歌单 ${playlists.length}`, render: () => <QqQueue size={25} />, onClick: () => navigate({ name: 'playlists' }), dot: false },
    { key: 'downloads', label: `下载 ${activeDownloads + completed}`, render: () => <QqBag size={25} />, onClick: () => navigate({ name: 'downloads' }), dot: activeDownloads > 0 }
  ]

  const openAvatarPicker = () => {
    if (!status?.configured) {
      openLogin()
      return
    }
    avatarInputRef.current?.click()
  }

  const handleAvatarFile = (file: File | undefined) => {
    if (!file) return
    if (!file.type.startsWith('image/')) {
      toast.error('头像格式不支持', '请选择图片文件')
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      const img = new Image()
      img.onload = () => {
        try {
          const size = 256
          const canvas = document.createElement('canvas')
          canvas.width = size
          canvas.height = size
          const ctx = canvas.getContext('2d')
          if (!ctx) return
          const side = Math.min(img.width, img.height)
          const sx = (img.width - side) / 2
          const sy = (img.height - side) / 2
          ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size)
          const dataUrl = canvas.toDataURL('image/jpeg', 0.86)
          updateSettings({ avatar: dataUrl })
          toast.success('头像已更新', '会随云同步到其他设备')
        } catch {
          toast.error('头像处理失败')
        }
      }
      img.onerror = () => toast.error('头像读取失败')
      img.src = String(reader.result || '')
    }
    reader.onerror = () => toast.error('头像读取失败')
    reader.readAsDataURL(file)
  }

  return (
    <div className="mobile-page qq-mine">
      <div className="qq-profile-wrap">
        <button type="button" className="qq-profile-avatar" onClick={openAvatarPicker} aria-label="头像与账号">
          {avatar ? <img src={avatar} alt="头像" /> : initial || <QqUser size={32} />}
          {status?.configured && <span className="qq-avatar-camera"><QqCamera size={11} /></span>}
        </button>
        <input
          ref={avatarInputRef}
          type="file"
          accept="image/*"
          className="qq-avatar-input"
          onChange={(e) => {
            handleAvatarFile(e.target.files?.[0])
            e.target.value = ''
          }}
        />
        <div className="qq-profile-card">
          <div className="qq-profile-main" onClick={openLogin}>
            <div className="qq-profile-info">
              <div className="qq-profile-name">
                {status?.configured ? username : '登录云账号'}
                {status?.configured && <span className="qq-verify">♪</span>}
              </div>
              <div className="qq-profile-badges">
                <span className="qq-badge renew">{status?.configured ? '云同步已开启' : '云同步未开启'}</span>
                <span className="qq-badge vip">{playlists.length} 歌单</span>
                <span className="qq-badge medal">{favorites.length} 收藏</span>
              </div>
            </div>
            <div className="qq-profile-right">
              <div className="qq-today-pill"><span>今日</span><em>{todayPlays} 首</em></div>
              <div className="qq-claim">{status?.configured ? '管理账号 ›' : '去登录 ›'}</div>
            </div>
          </div>
          <div className="qq-member-row">
            <div className="qq-member-left">
              <div className="qq-member-title">{status?.configured ? '云同步中心 ›' : '登录谱雀云账号 ›'}</div>
              <div className="qq-member-sub">
                {status?.configured ? `歌单、收藏与设置跨设备同步 · ${lastSyncText}` : '跨设备同步歌单、收藏与设置'}
                <button
                  type="button"
                  className="qq-member-btn"
                  onClick={(e) => {
                    e.stopPropagation()
                    openLogin()
                  }}
                >
                  {status?.configured ? '管理' : '去登录'}
                </button>
              </div>
            </div>
            <div className="qq-listen-days">
              <strong className={String(totalPlays).length > 2 ? 'small' : ''}>{totalPlays}</strong>
              <span>累计播放</span>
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
            <button key={c.key} type="button" className="qq-recent-card" onClick={c.onClick}>
              <div className="qq-recent-cover">
                <Cover src={c.cover} seed={c.seed} className="qq-recent-cover-inner" />
                {c.playable && (
                  <span className="qq-recent-play">
                    <QqPlay size={13} />
                  </span>
                )}
              </div>
              <div className="qq-recent-title">{c.title}</div>
              <div className="qq-recent-sub">{c.sub}</div>
            </button>
          ))}
        </div>
      </section>

      <section className="qq-playlists-section">
        <div className="qq-pl-tabs">
          <button type="button" className={`qq-pl-tab${tab === 'created' ? ' active' : ''}`} onClick={() => setTab('created')}>
            自建歌单 {playlists.length}
          </button>
          <button type="button" className={`qq-pl-tab${tab === 'collected' ? ' active' : ''}`} onClick={() => setTab('collected')}>
            收藏歌单 0
          </button>
          <div className="qq-pl-actions">
            <button type="button" onClick={() => setCreateOpen(true)} aria-label="新建歌单"><QqPlus size={22} /></button>
            <button type="button" onClick={() => navigate({ name: 'square' })} aria-label="导入歌单"><QqImport size={20} /></button>
            <button type="button" onClick={() => navigate({ name: 'playlists' })} aria-label="管理全部歌单"><QqChevronRight size={22} /></button>
          </div>
        </div>

        {tab === 'created' ? (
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
        ) : (
          <div className="qq-pl-empty qq-collected-empty">
            <span><QqQueue size={22} /></span>
            <strong>暂无收藏歌单</strong>
            <em>去歌单广场发现更多好音乐</em>
            <button type="button" className="qq-empty-btn" onClick={() => navigate({ name: 'square' })}>去歌单广场</button>
          </div>
        )}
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
      <MobileUpdateModal open={updateOpen} onClose={() => setUpdateOpen(false)} />
    </div>
  )
}
