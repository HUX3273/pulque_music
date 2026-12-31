import { useMemo, useRef, useState } from 'react'
import type { UserPlaylist } from '@shared/types'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { toast } from '@/store/toast'
import { safeError } from '@/lib/utils'
import { parseExternalPlaylistInput as parseExternalLink } from '@shared/externalPlaylist'
import { Cover } from '@/components/Cover'
import { Modal } from '@/components/Modal'
import { PlaylistCoverPicker } from '@/components/PlaylistCoverPicker'
import { PlaylistPlatformShareModal } from '@/components/PlaylistPlatformShareModal'
import { MobileQqHeader } from '@/components/MobileQqHeader'
import { SwipePager } from '@/components/SwipePager'
import {
  QqAddPlaylist,
  QqChevronRight,
  QqFilter,
  QqImport,
  QqList,
  QqMore,
  QqPlay,
  QqPlus,
  QqSearch,
  QqSort,
  QqShare
} from '@/components/QqIcons'

type SortKey = 'default' | 'name' | 'count'

export function MobilePlaylistsPage() {
  const navigate = useAppStore((s) => s.navigate)
  const openDownloadDialog = useAppStore((s) => s.openDownloadDialog)
  const openContextMenu = useAppStore((s) => s.openContextMenu)
  const playlists = useLibraryStore((s) => s.playlists)
  const createPlaylist = useLibraryStore((s) => s.createPlaylist)
  const renamePlaylist = useLibraryStore((s) => s.renamePlaylist)
  const deletePlaylist = useLibraryStore((s) => s.deletePlaylist)
  const importPlaylist = useLibraryStore((s) => s.importPlaylist)
  const playAll = usePlayerStore((s) => s.playAll)

  const [tab, setTab] = useState<'created' | 'collected'>('created')
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<SortKey>('default')
  const [createOpen, setCreateOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [newDesc, setNewDesc] = useState('')
  const [importOpen, setImportOpen] = useState(false)
  const [importInput, setImportInput] = useState('')
  const [importing, setImporting] = useState(false)
  const [editing, setEditing] = useState<UserPlaylist | null>(null)
  const [editName, setEditName] = useState('')
  const [editDesc, setEditDesc] = useState('')
  const [editCover, setEditCover] = useState<string | null>(null)
  const [sharePlaylist, setSharePlaylist] = useState<UserPlaylist | null>(null)
  const pressRef = useRef<{ timer: number | null; x: number; y: number; id: string } | null>(null)
  const suppressClickRef = useRef(false)

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase()
    let list = playlists.filter((p) => {
      if (!q) return true
      return (
        p.name.toLowerCase().includes(q) ||
        (p.description || '').toLowerCase().includes(q) ||
        p.tracks.some((t) => t.name.toLowerCase().includes(q) || t.artist.join(' ').toLowerCase().includes(q))
      )
    })
    if (sort === 'name') list = [...list].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    else if (sort === 'count') list = [...list].sort((a, b) => b.tracks.length - a.tracks.length)
    return list
  }, [playlists, search, sort])

  const clearPress = () => {
    if (pressRef.current?.timer) window.clearTimeout(pressRef.current.timer)
    pressRef.current = null
  }

  const openPlaylistMenu = (pl: UserPlaylist, x: number, y: number) => {
    openContextMenu({
      x,
      y,
      header: { title: pl.name, subtitle: `${pl.tracks.length} 首歌曲`, cover: pl.cover },
      items: [
        { id: 'open', label: '打开歌单', icon: <QqList size={16} />, onClick: () => navigate({ name: 'user-playlist', id: pl.id }) },
        { id: 'play', label: '播放全部', icon: <QqPlay size={16} />, disabled: !pl.tracks.length, onClick: () => playAll(pl.tracks, 0).catch(() => undefined) },
        {
          id: 'edit',
          label: '编辑歌单信息',
          icon: <QqMore size={16} />,
          onClick: () => {
            setEditing(pl)
            setEditName(pl.name)
            setEditDesc(pl.description || '')
            setEditCover(pl.cover || null)
          }
        },
        {
          id: 'download',
          label: '下载全部歌曲',
          icon: <QqImport size={16} />,
          disabled: !pl.tracks.some((t) => t.source !== 'local'),
          onClick: () => openDownloadDialog(pl.tracks.filter((t) => t.source !== 'local'), pl.name)
        },
        {
          id: 'share-platform',
          label: '转为网易云 / QQ 音乐分享链接',
          icon: <QqShare size={16} />,
          disabled: !pl.tracks.length,
          onClick: () => setSharePlaylist(pl)
        },
        {
          id: 'delete',
          label: '删除歌单',
          icon: <QqMore size={16} />,
          danger: true,
          onClick: () => {
            if (!window.confirm(`确定删除歌单「${pl.name}」吗？歌单内的歌曲不会从本地删除。`)) return
            deletePlaylist(pl.id)
            toast.success('歌单已删除', pl.name)
          }
        }
      ]
    })
  }

  const submitCreate = () => {
    const n = newName.trim()
    if (!n) return
    const pl = createPlaylist(n, newDesc.trim())
    setCreateOpen(false)
    setNewName('')
    setNewDesc('')
    toast.success('歌单已创建', n)
    navigate({ name: 'user-playlist', id: pl.id })
  }

  const submitImport = async () => {
    const parsed = parseExternalLink(importInput)
    if (!parsed) {
      toast.error('无法识别歌单', '请输入网易云音乐或 QQ 音乐的歌单分享链接')
      return
    }
    if (importing) return
    setImporting(true)
    try {
      const external = (window.pulque.api as any).externalPlaylist
      const pl =
        typeof external === 'function'
          ? await external(importInput)
          : await window.pulque.api.playlist(parsed.id)
      const newId = importPlaylist(pl)
      setImportOpen(false)
      setImportInput('')
      toast.success('歌单导入成功', `${pl.name} · ${pl.tracks?.length || 0} 首歌曲`)
      navigate({ name: 'user-playlist', id: newId })
    } catch (err) {
      toast.error('歌单导入失败', safeError(err))
    } finally {
      setImporting(false)
    }
  }

  const submitEdit = () => {
    if (!editing) return
    renamePlaylist(editing.id, editName, editDesc, editCover)
    toast.success('歌单信息已更新', editName.trim() || editing.name)
    setEditing(null)
  }

  const openSortMenu = (e: React.MouseEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    openContextMenu({
      x: rect.right - 8,
      y: rect.bottom + 6,
      items: [
        { id: 'default', label: `${sort === 'default' ? '✓ ' : ''}默认排序`, icon: <QqList size={16} />, onClick: () => setSort('default') },
        { id: 'name', label: `${sort === 'name' ? '✓ ' : ''}按名称排序`, icon: <QqSort size={16} />, onClick: () => setSort('name') },
        { id: 'count', label: `${sort === 'count' ? '✓ ' : ''}按歌曲数量排序`, icon: <QqList size={16} />, onClick: () => setSort('count') }
      ]
    })
  }

  return (
    <div className="qq-subpage qq-plpage">
      <MobileQqHeader
        title={
          <span className="qq-plpage-title">
            <button type="button" className={tab === 'created' ? 'active' : ''} onClick={() => setTab('created')}>自建歌单</button>
            <i />
            <button type="button" className={tab === 'collected' ? 'active' : ''} onClick={() => setTab('collected')}>收藏歌单</button>
          </span>
        }
      />

      <SwipePager
        autoHeight
        index={tab === 'created' ? 0 : 1}
        count={2}
        onIndexChange={(i) => setTab(i === 0 ? 'created' : 'collected')}
        ignoreSelector="input, textarea"
        className="qq-plpage-pager"
      >
      <div className="qq-plpage-pane" role="tabpanel" aria-label="自建歌单">
        <>
          <div className="qq-plpage-search">
            <QqSearch size={18} />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜索我的自建歌单" />
          </div>

          <div className="qq-plpage-head">
            <strong>{visible.length}张歌单</strong>
            <div>
              <button type="button" onClick={() => setCreateOpen(true)} aria-label="新建歌单"><QqPlus size={26} /></button>
              <button type="button" className={sort !== 'default' ? 'active' : ''} onClick={openSortMenu} aria-label="排序"><QqSort size={25} /></button>
            </div>
          </div>

          <div className="qq-plpage-list">
            <button type="button" className="qq-plpage-row qq-plpage-import" onClick={() => setImportOpen(true)}>
              <div className="qq-plpage-import-ic"><QqImport size={28} /></div>
              <div className="qq-plpage-info">
                <strong>导入外部歌单</strong>
              </div>
              <QqChevronRight size={22} />
            </button>

            {visible.map((pl) => {
              const first = pl.tracks[0]
              const sub = first
                ? `${first.artist[0] || '未知歌手'} - ${first.name}`
                : pl.description || '暂无歌曲'
              return (
                <button
                  key={pl.id}
                  type="button"
                  className="qq-plpage-row"
                  onClick={() => {
                    if (suppressClickRef.current) return
                    navigate({ name: 'user-playlist', id: pl.id })
                  }}
                  onTouchStart={(e) => {
                    clearPress()
                    const t = e.touches[0]
                    const id = pl.id
                    const timer = window.setTimeout(() => {
                      suppressClickRef.current = true
                      try {
                        navigator.vibrate?.(10)
                      } catch {
                        // ignore
                      }
                      openPlaylistMenu(pl, Math.min(window.innerWidth - 220, t.clientX), t.clientY)
                      window.setTimeout(() => {
                        suppressClickRef.current = false
                      }, 600)
                    }, 450)
                    pressRef.current = { timer, x: t.clientX, y: t.clientY, id }
                  }}
                  onTouchMove={(e) => {
                    const p = pressRef.current
                    if (!p) return
                    const t = e.touches[0]
                    if (Math.abs(t.clientX - p.x) > 12 || Math.abs(t.clientY - p.y) > 12) clearPress()
                  }}
                  onTouchEnd={clearPress}
                  onTouchCancel={clearPress}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    openPlaylistMenu(pl, e.clientX, e.clientY)
                  }}
                >
                  <div className="qq-plpage-cover">
                    <Cover src={pl.cover || pl.tracks.find((t) => t.pic)?.pic} seed={pl.name} />
                    <span className="qq-plpage-play" onClick={(e) => {
                      e.stopPropagation()
                      if (pl.tracks.length) playAll(pl.tracks, 0).catch(() => undefined)
                      else toast.info('歌单暂无歌曲', pl.name)
                    }}>
                      <QqPlay size={15} />
                    </span>
                  </div>
                  <div className="qq-plpage-info">
                    <strong>{pl.name}</strong>
                    <span>{sub}</span>
                  </div>
                  <div className="qq-plpage-row-actions">
                    <button
                      type="button"
                      className="qq-plpage-more"
                      aria-label="歌单更多操作"
                      onClick={(e) => {
                        e.stopPropagation()
                        openPlaylistMenu(pl, Math.max(12, e.clientX - 210), e.clientY + 8)
                      }}
                    >
                      <QqMore size={22} />
                    </button>
                    <QqChevronRight size={22} />
                  </div>
                </button>
              )
            })}

            {visible.length === 0 && (
              <div className="qq-sub-empty">
                <QqAddPlaylist size={42} />
                <strong>{playlists.length ? '没有匹配的歌单' : '还没有自建歌单'}</strong>
                <span>{playlists.length ? '换个关键词试试' : '点击右上角 + 创建歌单，收藏你喜欢的音乐'}</span>
                {!playlists.length && <button type="button" className="qq-empty-pill" onClick={() => setCreateOpen(true)}>新建歌单</button>}
              </div>
            )}
          </div>
        </>
      </div>
      <div className="qq-plpage-pane" role="tabpanel" aria-label="收藏歌单">
        <div className="qq-sub-empty qq-plpage-collected">
          <QqAddPlaylist size={44} />
          <strong>暂无收藏歌单</strong>
          <span>去歌单广场发现更多好音乐</span>
          <button type="button" className="qq-empty-pill" onClick={() => navigate({ name: 'square' })}>去歌单广场</button>
        </div>
      </div>
      </SwipePager>

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="新建歌单"
        subtitle="给歌单起个名字，之后可以随时修改"
        width={420}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setCreateOpen(false)}>取消</button>
            <button type="button" className="btn btn-primary" onClick={submitCreate} disabled={!newName.trim()}>创建歌单</button>
          </>
        }
      >
        <div className="form-field">
          <label>歌单名称</label>
          <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="例如：通勤路上" maxLength={40} autoFocus />
        </div>
        <div className="form-field">
          <label>歌单描述（可选）</label>
          <textarea value={newDesc} onChange={(e) => setNewDesc(e.target.value)} rows={3} maxLength={200} placeholder="写一句关于这个歌单的心情" />
        </div>
      </Modal>

      <Modal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title="导入外部歌单"
        subtitle="支持网易云音乐、QQ 音乐歌单分享链接"
        width={440}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setImportOpen(false)}>取消</button>
            <button type="button" className="btn btn-primary" onClick={() => submitImport().catch(() => undefined)} disabled={importing || !importInput.trim()}>
              {importing ? '正在导入…' : '导入歌单'}
            </button>
          </>
        }
      >
        <div className="form-field">
          <label>歌单分享链接 / 歌单 ID</label>
          <input
            value={importInput}
            onChange={(e) => setImportInput(e.target.value)}
            placeholder="粘贴网易云 / QQ 音乐歌单分享链接"
            autoFocus
          />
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
        width={440}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setEditing(null)}>取消</button>
            <button type="button" className="btn btn-primary" onClick={submitEdit} disabled={!editName.trim()}>保存修改</button>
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
