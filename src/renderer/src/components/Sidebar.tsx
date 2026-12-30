import { useState } from 'react'
import {
  BarChart3,
  ChevronRight,
  Compass,
  Download,
  FolderOpen,
  Heart,
  History,
  LayoutGrid,
  LogIn,
  ListMusic,
  Music2,
  Play,
  Plus,
  Search,
  Settings,
  Trash2,
  Wifi
} from 'lucide-react'
import { useAppStore, type Page } from '@/store/app'
import { maskCloudPhone } from '@shared/cloudPhone'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { activeDownloadCount, useDownloadsStore } from '@/store/downloads'
import { useSyncStore } from '@/store/sync'
import { useSettingsStore } from '@/store/settings'
import { toast } from '@/store/toast'
import { cn } from '@/lib/utils'
import { Cover } from './Cover'

interface NavItem {
  key: string
  label: string
  icon: typeof Compass
  page: Page
  badge?: number
}

export function Sidebar() {
  const page = useAppStore((s) => s.page)
  const navigate = useAppStore((s) => s.navigate)
  const openContextMenu = useAppStore((s) => s.openContextMenu)
  const playlists = useLibraryStore((s) => s.playlists)
  const createPlaylist = useLibraryStore((s) => s.createPlaylist)
  const deletePlaylist = useLibraryStore((s) => s.deletePlaylist)
  const playAll = usePlayerStore((s) => s.playAll)
  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const setFullPlayerOpen = usePlayerStore((s) => s.setFullPlayerOpen)
  const tasks = useDownloadsStore((s) => s.tasks)
  const syncStatus = useSyncStore((s) => s.status)
  const avatar = useSettingsStore((s) => s.settings.avatar || '')
  const displayName = useSettingsStore((s) => (s.settings.displayName || '').trim())
  const openLogin = useAppStore((s) => s.openLogin)
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const activeDownloads = activeDownloadCount(tasks)

  const discover: NavItem[] = [
    { key: 'home', label: '发现音乐', icon: Compass, page: { name: 'home' } },
    { key: 'search', label: '搜索', icon: Search, page: { name: 'search' } },
    { key: 'charts', label: '排行榜', icon: BarChart3, page: { name: 'charts' } },
    { key: 'square', label: '歌单广场', icon: LayoutGrid, page: { name: 'square' } }
  ]
  const mine: NavItem[] = [
    { key: 'liked', label: '我喜欢', icon: Heart, page: { name: 'liked' } },
    { key: 'history', label: '最近播放', icon: History, page: { name: 'history' } },
    { key: 'local', label: '本地音乐', icon: FolderOpen, page: { name: 'local' } },
    { key: 'downloads', label: '下载管理', icon: Download, page: { name: 'downloads' }, badge: activeDownloads }
  ]

  const isActive = (item: NavItem) => {
    if (item.key === 'search') return page.name === 'search'
    return page.name === item.page.name
  }

  const submitCreate = () => {
    const n = name.trim()
    if (!n) {
      setCreating(false)
      return
    }
    const pl = createPlaylist(n)
    setName('')
    setCreating(false)
    navigate({ name: 'user-playlist', id: pl.id })
    toast.success('已创建歌单', n)
  }

  const onPlaylistContext = (e: React.MouseEvent, id: string) => {
    e.preventDefault()
    const pl = useLibraryStore.getState().playlists.find((p) => p.id === id)
    if (!pl) return
    openContextMenu({
      x: e.clientX,
      y: e.clientY,
      header: { title: pl.name, subtitle: `${pl.tracks.length} 首歌曲`, cover: pl.cover },
      items: [
        {
          id: 'open',
          label: '打开歌单',
          icon: <ListMusic size={16} />,
          onClick: () => navigate({ name: 'user-playlist', id })
        },
        {
          id: 'play',
          label: '播放全部',
          icon: <Play size={16} />,
          disabled: !pl.tracks.length,
          onClick: () => {
            if (pl.tracks.length) playAll(pl.tracks, 0).catch(() => undefined)
          }
        },
        { separator: true },
        {
          id: 'delete',
          label: '删除歌单',
          icon: <Trash2 size={16} />,
          danger: true,
          onClick: () => {
            if (!window.confirm(`确定删除歌单「${pl.name}」吗？歌单内的歌曲不会从本地删除。`)) return
            deletePlaylist(id)
            if (page.name === 'user-playlist' && page.id === id) navigate({ name: 'playlists' })
            toast.success('歌单已删除', pl.name)
          }
        }
      ]
    })
  }

  return (
    <aside className="sidebar">
      <div className="sidebar-scroll">
        <div className="sidebar-section">
          <div className="sidebar-label">发现</div>
          <nav className="sidebar-nav">
            {discover.map((item) => {
              const Icon = item.icon
              return (
                <button
                  key={item.key}
                  type="button"
                  className={cn('nav-item', isActive(item) && 'active')}
                  onClick={() => navigate(item.page)}
                >
                  <Icon size={18} strokeWidth={1.9} />
                  <span>{item.label}</span>
                </button>
              )
            })}
          </nav>
        </div>

        <div className="sidebar-section">
          <div className="sidebar-label">我的音乐</div>
          <nav className="sidebar-nav">
            {mine.map((item) => {
              const Icon = item.icon
              return (
                <button
                  key={item.key}
                  type="button"
                  className={cn('nav-item', isActive(item) && 'active')}
                  onClick={() => navigate(item.page)}
                >
                  <Icon size={18} strokeWidth={1.9} />
                  <span>{item.label}</span>
                  {item.badge ? <span className="nav-badge">{item.badge}</span> : null}
                </button>
              )
            })}
          </nav>
        </div>

        <div className="sidebar-section playlists-section">
          <div className="sidebar-label-row">
            <span className="sidebar-label">我的歌单</span>
            <button
              type="button"
              className="sidebar-mini-btn"
              onClick={() => setCreating((v) => !v)}
              title="新建歌单"
              aria-label="新建歌单"
            >
              <Plus size={15} />
            </button>
          </div>
          {creating && (
            <form
              className="sidebar-create-form"
              onSubmit={(e) => {
                e.preventDefault()
                submitCreate()
              }}
            >
              <input
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="歌单名称，回车创建"
                maxLength={40}
                onBlur={() => {
                  if (!name.trim()) setCreating(false)
                }}
              />
            </form>
          )}
          <div className="sidebar-playlists">
            {playlists.length === 0 && !creating && (
              <button type="button" className="sidebar-empty-playlists" onClick={() => setCreating(true)}>
                <Plus size={14} />
                <span>创建你的第一个歌单</span>
              </button>
            )}
            {playlists.map((pl) => {
              const active = page.name === 'user-playlist' && page.id === pl.id
              return (
                <button
                  key={pl.id}
                  type="button"
                  className={cn('playlist-nav-item', active && 'active')}
                  onClick={() => navigate({ name: 'user-playlist', id: pl.id })}
                  onContextMenu={(e) => onPlaylistContext(e, pl.id)}
                  title={pl.name}
                >
                  <Cover src={pl.cover || pl.tracks.find((t) => t.pic)?.pic} seed={pl.name} size={28} radius={7} />
                  <span className="playlist-nav-name">{pl.name}</span>
                  <span className="playlist-nav-count">{pl.tracks.length}</span>
                </button>
              )
            })}
          </div>
          {playlists.length > 0 && (
            <button type="button" className="sidebar-manage" onClick={() => navigate({ name: 'playlists' })}>
              管理全部歌单
            </button>
          )}
        </div>
      </div>

      <div className="sidebar-footer">
        <button
          type="button"
          className="sidebar-now-playing"
          onClick={() => {
            if (currentTrack) setFullPlayerOpen(true)
            else toast.info('还没有正在播放的歌曲', '去发现一首好歌吧')
          }}
          title="跳转到正在播放"
        >
          <span className="sidebar-now-playing-icon"><Music2 size={16} /></span>
          <span className="sidebar-now-playing-text">
            <strong>{currentTrack ? currentTrack.name : '正在播放'}</strong>
            <em>{currentTrack ? currentTrack.artist.join(' / ') || '未知歌手' : '暂无播放'}</em>
          </span>
          <ChevronRight size={15} />
        </button>
        <button type="button" className={cn('account-card', syncStatus?.configured && 'logged-in')} onClick={openLogin}>
          <div className="account-card-avatar">
            {avatar && syncStatus?.configured ? (
              <img src={avatar} alt="头像" />
            ) : syncStatus?.configured ? (
              (displayName || maskCloudPhone(syncStatus.config.username) || '云').slice(0, 1).toUpperCase()
            ) : (
              <LogIn size={16} />
            )}
          </div>
          <div className="account-card-text">
            <div className="account-card-title">
              {syncStatus?.configured ? `已登录 · ${displayName || maskCloudPhone(syncStatus.config.username)}` : '登录 PQ 云账号'}
            </div>
            <div className="account-card-sub">
              {syncStatus?.configured ? '云同步已开启 · 点击管理' : '手机号 + 密码一键登录'}
            </div>
          </div>
          {syncStatus?.configured && <span className="status-dot" />}
        </button>
        <button type="button" className="source-card" onClick={() => navigate({ name: 'settings' })}>
          <div className="source-card-icon">
            <Wifi size={16} />
          </div>
          <div className="source-card-text">
            <div className="source-card-title">
              <span className="status-dot" />
              网易云 · Joox
            </div>
            <div className="source-card-sub">多音源在线 · 自动回退</div>
          </div>
          <Settings size={15} className="source-card-gear" />
        </button>
      </div>
    </aside>
  )
}
