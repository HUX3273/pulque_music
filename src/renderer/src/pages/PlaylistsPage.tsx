import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Download,
  FolderPlus,
  GripVertical,
  Heart,
  LayoutGrid,
  List as ListIcon,
  ListMusic,
  MoreVertical,
  Pencil,
  Play,
  Plus,
  Share2,
  Trash2,
  Upload
} from 'lucide-react'
import type { UserPlaylist } from '@shared/types'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { toast } from '@/store/toast'
import { formatRelativeTime, parsePlaylistId, safeError } from '@/lib/utils'
import { isMobileApp } from '@/lib/platform'
import { cn } from '@/lib/utils'
import { Cover } from '@/components/Cover'
import { Modal } from '@/components/Modal'
import { EmptyState } from '@/components/EmptyState'
import { PlaylistCoverPicker } from '@/components/PlaylistCoverPicker'
import { PlaylistPlatformShareModal } from '@/components/PlaylistPlatformShareModal'

export function PlaylistsPage() {
  const playlists = useLibraryStore((s) => s.playlists)
  const favorites = useLibraryStore((s) => s.favorites)
  const createPlaylist = useLibraryStore((s) => s.createPlaylist)
  const renamePlaylist = useLibraryStore((s) => s.renamePlaylist)
  const deletePlaylist = useLibraryStore((s) => s.deletePlaylist)
  const reorderPlaylists = useLibraryStore((s) => s.reorderPlaylists)
  const importPlaylist = useLibraryStore((s) => s.importPlaylist)
  const navigate = useAppStore((s) => s.navigate)
  const openDownloadDialog = useAppStore((s) => s.openDownloadDialog)
  const openContextMenu = useAppStore((s) => s.openContextMenu)
  const playAll = usePlayerStore((s) => s.playAll)

  const [createOpen, setCreateOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [newDesc, setNewDesc] = useState('')
  const [importOpen, setImportOpen] = useState(false)
  const [importInput, setImportInput] = useState('')
  const [importing, setImporting] = useState(false)
  const [editing, setEditing] = useState<UserPlaylist | null>(null)
  const [sharePlaylist, setSharePlaylist] = useState<UserPlaylist | null>(null)
  const [editName, setEditName] = useState('')
  const [editDesc, setEditDesc] = useState('')
  const [editCover, setEditCover] = useState<string | null>(null)
  const [view, setView] = useState<'grid' | 'list'>(() => {
    try {
      const saved = localStorage.getItem('qiyin_playlists_view')
      if (saved === 'grid' || saved === 'list') return saved
    } catch {
      // ignore
    }
    return isMobileApp() ? 'list' : 'grid'
  })
  const [dragId, setDragId] = useState<string | null>(null)
  const [dragOrder, setDragOrder] = useState<string[]>([])
  const listRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<{ id: string; startY: number; active: boolean; timer: number | null; order: string[]; lastOver: string } | null>(null)
  const justDraggedRef = useRef(false)

  useEffect(() => {
    try {
      localStorage.setItem('qiyin_playlists_view', view)
    } catch {
      // ignore
    }
  }, [view])

  const displayPlaylists = useMemo(() => {
    if (!dragId || !dragOrder.length) return playlists
    const map = new Map(playlists.map((p) => [p.id, p]))
    return dragOrder.map((id) => map.get(id)).filter(Boolean) as UserPlaylist[]
  }, [playlists, dragId, dragOrder])

  const moveDragOver = (overId: string) => {
    const d = dragRef.current
    if (!d || !d.active || overId === d.id || overId === d.lastOver) return
    const from = d.order.indexOf(d.id)
    const to = d.order.indexOf(overId)
    if (from < 0 || to < 0) return
    const next = [...d.order]
    next.splice(from, 1)
    next.splice(to, 0, d.id)
    d.order = next
    d.lastOver = overId
    setDragOrder(next)
  }

  const finishDrag = () => {
    const d = dragRef.current
    if (!d) return
    if (d.timer) window.clearTimeout(d.timer)
    if (d.active) {
      justDraggedRef.current = true
      window.setTimeout(() => {
        justDraggedRef.current = false
      }, 220)
      reorderPlaylists(d.order)
      setDragId(null)
      setDragOrder([])
    }
    dragRef.current = null
  }

  const startLongPress = (id: string, startY: number, isTouch: boolean) => {
    if (dragRef.current?.timer) window.clearTimeout(dragRef.current.timer)
    const timer = window.setTimeout(() => {
      const d = dragRef.current
      if (!d || d.active) return
      d.active = true
      d.order = useLibraryStore.getState().playlists.map((p) => p.id)
      d.lastOver = id
      setDragId(id)
      setDragOrder(d.order)
      try {
        navigator.vibrate?.(10)
      } catch {
        // ignore
      }
    }, 450)
    dragRef.current = { id, startY, active: false, timer, order: [], lastOver: id }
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
      const target = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-playlist-id]') as HTMLElement | null
      if (target?.dataset.playlistId) moveDragOver(target.dataset.playlistId)
    }
    const onUp = () => {
      finishDrag()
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
    if (view !== 'list') return
    const el = listRef.current
    if (!el) return
    const onTouchMove = (e: TouchEvent) => {
      const d = dragRef.current
      if (!d) return
      const t = e.touches[0]
      if (!d.active) {
        if (Math.abs(t.clientY - d.startY) > 10) {
          if (d.timer) window.clearTimeout(d.timer)
          dragRef.current = null
        }
        return
      }
      e.preventDefault()
      const target = document.elementFromPoint(t.clientX, t.clientY)?.closest('[data-playlist-id]') as HTMLElement | null
      if (target?.dataset.playlistId) moveDragOver(target.dataset.playlistId)
    }
    const onTouchEnd = () => finishDrag()
    el.addEventListener('touchmove', onTouchMove, { passive: false })
    el.addEventListener('touchend', onTouchEnd)
    el.addEventListener('touchcancel', onTouchEnd)
    return () => {
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('touchend', onTouchEnd)
      el.removeEventListener('touchcancel', onTouchEnd)
    }
  }, [view])

  const submitCreate = () => {
    const n = newName.trim()
    if (!n) return
    const pl = createPlaylist(n, newDesc.trim())
    setCreateOpen(false)
    setNewName('')
    setNewDesc('')
    navigate({ name: 'user-playlist', id: pl.id })
    toast.success('歌单已创建', n)
  }

  const submitImport = async () => {
    const id = parsePlaylistId(importInput)
    if (!id) {
      toast.error('无法识别歌单', '请输入网易云歌单 ID 或完整歌单链接')
      return
    }
    if (importing) return
    setImporting(true)
    try {
      const pl = await window.pulque.api.playlist(id)
      const newId = importPlaylist(pl)
      setImportOpen(false)
      setImportInput('')
      navigate({ name: 'user-playlist', id: newId })
      toast.success('歌单导入成功', `${pl.name} · ${pl.tracks?.length || 0} 首歌曲`)
    } catch (err) {
      toast.error('歌单导入失败', safeError(err))
    } finally {
      setImporting(false)
    }
  }

  const openEdit = (pl: UserPlaylist) => {
    setEditing(pl)
    setEditName(pl.name)
    setEditDesc(pl.description || '')
    setEditCover(pl.cover || null)
  }

  const submitEdit = () => {
    if (!editing) return
    renamePlaylist(editing.id, editName, editDesc, editCover)
    toast.success('歌单信息已更新', editName.trim() || editing.name)
    setEditing(null)
  }

  const removePlaylist = (pl: UserPlaylist) => {
    if (!window.confirm(`确定删除歌单「${pl.name}」吗？歌单内的歌曲不会从本地删除。`)) return
    deletePlaylist(pl.id)
    toast.success('歌单已删除', pl.name)
  }

  const openMenu = (e: React.MouseEvent, pl: UserPlaylist) => {
    e.stopPropagation()
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    openContextMenu({
      x: rect.right - 4,
      y: rect.bottom + 4,
      header: { title: pl.name, subtitle: `${pl.tracks.length} 首歌曲`, cover: pl.cover },
      items: [
        {
          id: 'open',
          label: '打开歌单',
          icon: <ListMusic size={16} />,
          onClick: () => navigate({ name: 'user-playlist', id: pl.id })
        },
        {
          id: 'play',
          label: '播放全部',
          icon: <Play size={16} />,
          disabled: !pl.tracks.length,
          onClick: () => playAll(pl.tracks, 0).catch(() => undefined)
        },
        {
          id: 'download',
          label: '下载全部',
          icon: <Download size={16} />,
          disabled: !pl.tracks.length,
          onClick: () => openDownloadDialog(pl.tracks, pl.name)
        },
        {
          id: 'edit',
          label: '编辑歌单信息',
          icon: <Pencil size={16} />,
          onClick: () => openEdit(pl)
        },
        {
          id: 'share-platform',
          label: '转为网易云 / QQ 音乐分享链接',
          icon: <Share2 size={16} />,
          disabled: !pl.tracks.length,
          onClick: () => setSharePlaylist(pl)
        },
        { separator: true },
        {
          id: 'delete',
          label: '删除歌单',
          icon: <Trash2 size={16} />,
          danger: true,
          onClick: () => removePlaylist(pl)
        }
      ]
    })
  }

  return (
    <div className="page playlists-page">
      <div className="page-head">
        <div>
          <h1 className="page-title">我的歌单</h1>
          <p className="page-subtitle">收藏喜欢的歌单，整理属于自己的音乐角落</p>
        </div>
        <div className="page-head-actions">
          <div className="view-toggle" role="group" aria-label="歌单显示方式">
            <button type="button" className={cn(view === 'grid' && 'active')} onClick={() => setView('grid')} title="网格视图" aria-label="网格视图">
              <LayoutGrid size={16} />
            </button>
            <button type="button" className={cn(view === 'list' && 'active')} onClick={() => setView('list')} title="列表视图" aria-label="列表视图">
              <ListIcon size={16} />
            </button>
          </div>
          <button type="button" className="btn btn-secondary" onClick={() => setImportOpen(true)}>
            <Upload size={16} />
            导入歌单
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setCreateOpen(true)}>
            <Plus size={17} />
            新建歌单
          </button>
        </div>
      </div>

      {view === 'list' ? (
        <div className="my-playlist-list" ref={listRef}>
          <div
            className="my-playlist-list-row liked-row"
            role="button"
            tabIndex={0}
            onClick={() => navigate({ name: 'liked' })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') navigate({ name: 'liked' })
            }}
          >
            <div className="my-playlist-list-cover liked-cover">
              <Heart size={26} fill="currentColor" />
            </div>
            <div className="my-playlist-list-info">
              <div className="my-playlist-list-name">我喜欢</div>
              <div className="my-playlist-list-meta">{favorites.length} 首歌曲</div>
            </div>
            <button
              type="button"
              className="my-playlist-list-play"
              disabled={!favorites.length}
              onClick={(e) => {
                e.stopPropagation()
                playAll(favorites, 0).catch(() => undefined)
              }}
              aria-label="播放我喜欢"
            >
              <Play size={17} fill="currentColor" style={{ marginLeft: 2 }} />
            </button>
          </div>

          {displayPlaylists.map((pl) => (
            <div
              key={pl.id}
              data-playlist-id={pl.id}
              className={cn('my-playlist-list-row', dragId === pl.id && 'dragging', dragId && dragId !== pl.id && 'drag-active')}
              role="button"
              tabIndex={0}
              onTouchStart={(e) => {
                if ((e.target as HTMLElement).closest('button, a, input')) return
                startLongPress(pl.id, e.touches[0].clientY, true)
              }}
              onMouseDown={(e) => {
                if (e.button !== 0) return
                if ((e.target as HTMLElement).closest('button, a, input')) return
                startLongPress(pl.id, e.clientY, false)
              }}
              onClick={() => {
                if (justDraggedRef.current) return
                navigate({ name: 'user-playlist', id: pl.id })
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') navigate({ name: 'user-playlist', id: pl.id })
              }}
            >
              <span className="my-playlist-drag-handle" aria-hidden="true">
                <GripVertical size={18} />
              </span>
              <Cover src={pl.cover || pl.tracks.find((t) => t.pic)?.pic} seed={pl.name} size={54} radius={12} className="my-playlist-list-cover" />
              <div className="my-playlist-list-info">
                <div className="my-playlist-list-name">{pl.name}</div>
                <div className="my-playlist-list-meta">
                  {pl.tracks.length} 首歌曲 · {formatRelativeTime(pl.updatedAt)}更新
                </div>
              </div>
              <button
                type="button"
                className="my-playlist-list-play"
                disabled={!pl.tracks.length}
                onClick={(e) => {
                  e.stopPropagation()
                  playAll(pl.tracks, 0).catch(() => undefined)
                }}
                aria-label="播放歌单"
              >
                <Play size={17} fill="currentColor" style={{ marginLeft: 2 }} />
              </button>
              <button
                type="button"
                className="my-playlist-list-more"
                onClick={(e) => openMenu(e, pl)}
                aria-label="歌单操作"
              >
                <MoreVertical size={18} />
              </button>
            </div>
          ))}

          <button type="button" className="my-playlist-list-row add-row" onClick={() => setCreateOpen(true)}>
            <span className="my-playlist-list-add-icon">
              <Plus size={20} />
            </span>
            <div className="my-playlist-list-info">
              <div className="my-playlist-list-name">新建歌单</div>
              <div className="my-playlist-list-meta">创建一个新的音乐收藏夹</div>
            </div>
          </button>
        </div>
      ) : (
      <div className="my-playlist-grid">
        <div
          className="my-playlist-card liked-card"
          role="button"
          tabIndex={0}
          onClick={() => navigate({ name: 'liked' })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') navigate({ name: 'liked' })
          }}
        >
          <div className="my-playlist-cover liked-cover">
            <Heart size={54} fill="currentColor" />
            <span className="liked-cover-glow" />
          </div>
          <div className="my-playlist-name">我喜欢</div>
          <div className="my-playlist-meta">{favorites.length} 首歌曲</div>
          <button
            type="button"
            className="card-play-btn"
            disabled={!favorites.length}
            onClick={(e) => {
              e.stopPropagation()
              playAll(favorites, 0).catch(() => undefined)
            }}
            title="播放我喜欢"
          >
            <Play size={18} fill="currentColor" style={{ marginLeft: 2 }} />
          </button>
        </div>

        {playlists.map((pl) => (
          <div
            key={pl.id}
            className="my-playlist-card"
            role="button"
            tabIndex={0}
            onClick={() => navigate({ name: 'user-playlist', id: pl.id })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') navigate({ name: 'user-playlist', id: pl.id })
            }}
          >
            <div className="my-playlist-cover">
              <Cover src={pl.cover || pl.tracks.find((t) => t.pic)?.pic} seed={pl.name} className="my-playlist-cover-img" />
              <button
                type="button"
                className="card-play-btn"
                disabled={!pl.tracks.length}
                onClick={(e) => {
                  e.stopPropagation()
                  playAll(pl.tracks, 0).catch(() => undefined)
                }}
                title="播放歌单"
              >
                <Play size={18} fill="currentColor" style={{ marginLeft: 2 }} />
              </button>
            </div>
            <div className="my-playlist-row">
              <div className="my-playlist-name">{pl.name}</div>
              <button type="button" className="icon-btn my-playlist-more" onClick={(e) => openMenu(e, pl)} aria-label="歌单操作">
                <MoreVertical size={17} />
              </button>
            </div>
            <div className="my-playlist-meta">
              {pl.tracks.length} 首歌曲 · {formatRelativeTime(pl.updatedAt)}更新
            </div>
          </div>
        ))}

        <button type="button" className="my-playlist-card add-card" onClick={() => setCreateOpen(true)}>
          <div className="add-card-icon">
            <Plus size={28} />
          </div>
          <div className="my-playlist-name">新建歌单</div>
          <div className="my-playlist-meta">创建一个新的音乐收藏夹</div>
        </button>
      </div>

      )}

      {playlists.length === 0 && (
        <EmptyState
          icon={<FolderPlus size={28} />}
          title="还没有自定义歌单"
          description="点击「新建歌单」整理喜欢的歌曲，或导入一张网易云歌单。"
          action={
            <button type="button" className="btn btn-primary" onClick={() => setCreateOpen(true)}>
              <Plus size={16} />
              新建歌单
            </button>
          }
        />
      )}

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="新建歌单"
        subtitle="给歌单起个名字，之后可以随时修改"
        width={460}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setCreateOpen(false)}>
              取消
            </button>
            <button type="button" className="btn btn-primary" onClick={submitCreate} disabled={!newName.trim()}>
              创建歌单
            </button>
          </>
        }
      >
        <div className="form-field">
          <label>歌单名称</label>
          <input
            autoFocus
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="例如：深夜循环、通勤路上"
            maxLength={40}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submitCreate()
            }}
          />
        </div>
        <div className="form-field">
          <label>歌单描述（可选）</label>
          <textarea
            value={newDesc}
            onChange={(e) => setNewDesc(e.target.value)}
            placeholder="写一句话描述这个歌单的氛围"
            rows={3}
            maxLength={200}
          />
        </div>
      </Modal>

      <Modal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title="导入歌单"
        subtitle="从网易云音乐导入歌单快照"
        width={480}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setImportOpen(false)}>
              取消
            </button>
            <button type="button" className="btn btn-primary" onClick={submitImport} disabled={importing || !importInput.trim()}>
              {importing ? '正在导入…' : '导入歌单'}
            </button>
          </>
        }
      >
        <div className="form-field">
          <label>歌单链接或 ID</label>
          <input
            autoFocus
            value={importInput}
            onChange={(e) => setImportInput(e.target.value)}
            placeholder="例如：3778678 或 https://music.163.com/#/playlist?id=3778678"
            onKeyDown={(e) => {
              if (e.key === 'Enter') submitImport().catch(() => undefined)
            }}
          />
        </div>
        <div className="dialog-note">
          <Upload size={14} />
          <span>导入后会保存歌单内歌曲的快照，可离线查看列表；播放与下载仍需要网络。</span>
        </div>
      </Modal>

      <PlaylistPlatformShareModal
        playlist={sharePlaylist}
        open={Boolean(sharePlaylist)}
        onClose={() => setSharePlaylist(null)}
      />

      <Modal
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        title="编辑歌单信息"
        width={460}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setEditing(null)}>
              取消
            </button>
            <button type="button" className="btn btn-primary" onClick={submitEdit} disabled={!editName.trim()}>
              保存修改
            </button>
          </>
        }
      >
        <div className="form-field">
          <label>歌单封面</label>
          <PlaylistCoverPicker cover={editCover} tracks={editing?.tracks || []} onChange={setEditCover} />
        </div>
        <div className="form-field">
          <label>歌单名称</label>
          <input value={editName} onChange={(e) => setEditName(e.target.value)} maxLength={40} autoFocus />
        </div>
        <div className="form-field">
          <label>歌单描述</label>
          <textarea value={editDesc} onChange={(e) => setEditDesc(e.target.value)} rows={3} maxLength={200} />
        </div>
      </Modal>
    </div>
  )
}
