import { useState } from 'react'
import {
  ChevronRight,
  Download,
  FolderOpen,
  Heart,
  History,
  LayoutList,
  ListMusic,
  Plus,
  RefreshCw,
  Settings,
  TrendingUp,
  UserRound
} from 'lucide-react'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { useDownloadsStore, activeDownloadCount } from '@/store/downloads'
import { useSyncStore } from '@/store/sync'
import { toast } from '@/store/toast'
import { Cover } from '@/components/Cover'
import { Modal } from '@/components/Modal'
import { MobileUpdateModal } from '@/components/MobileUpdateModal'

export function MobileLibraryPage() {
  const navigate = useAppStore((s) => s.navigate)
  const openLogin = useAppStore((s) => s.openLogin)
  const favorites = useLibraryStore((s) => s.favorites)
  const playlists = useLibraryStore((s) => s.playlists)
  const history = useLibraryStore((s) => s.history)
  const localTracks = useLibraryStore((s) => s.localTracks)
  const createPlaylist = useLibraryStore((s) => s.createPlaylist)
  const tasks = useDownloadsStore((s) => s.tasks)
  const status = useSyncStore((s) => s.status)
  const [createOpen, setCreateOpen] = useState(false)
  const [updateOpen, setUpdateOpen] = useState(false)
  const [name, setName] = useState('')
  const active = activeDownloadCount(tasks)
  const completed = tasks.filter((t) => t.status === 'completed').length
  const username = status?.config.username || ''
  const initial = username ? username.slice(0, 1).toUpperCase() : ''

  const submitCreate = () => {
    const n = name.trim()
    if (!n) return
    const pl = createPlaylist(n)
    setName('')
    setCreateOpen(false)
    toast.success('已创建歌单', n)
    navigate({ name: 'user-playlist', id: pl.id })
  }

  return (
    <div className="mobile-page mobile-library">
      <button type="button" className="mobile-account-card" onClick={openLogin}>
        <span className="mobile-account-avatar">{initial || <UserRound size={22} />}</span>
        <span className="mobile-account-text">
          <strong>{status?.configured ? username : '登录云账号'}</strong>
          <em>{status?.configured ? '云同步已开启 · 点击管理' : '跨设备同步歌单、喜欢与设置'}</em>
        </span>
        <ChevronRight size={18} />
      </button>

      <div className="mobile-quick-grid mobile-library-quick">
        <button type="button" className="mobile-quick-item" onClick={() => navigate({ name: 'liked' })}>
          <span className="mobile-quick-icon accent"><Heart size={22} /></span>
          <span>我喜欢</span>
          <em>{favorites.length}</em>
        </button>
        <button type="button" className="mobile-quick-item" onClick={() => navigate({ name: 'history' })}>
          <span className="mobile-quick-icon"><History size={22} /></span>
          <span>最近播放</span>
          <em>{history.length}</em>
        </button>
        <button type="button" className="mobile-quick-item" onClick={() => navigate({ name: 'local' })}>
          <span className="mobile-quick-icon"><FolderOpen size={22} /></span>
          <span>本地音乐</span>
          <em>{localTracks.length}</em>
        </button>
        <button type="button" className="mobile-quick-item" onClick={() => navigate({ name: 'downloads' })}>
          <span className="mobile-quick-icon"><Download size={22} /></span>
          <span>下载管理</span>
          <em>{active > 0 ? `${active} 进行中` : completed > 0 ? `${completed} 已完成` : '0'}</em>
        </button>
      </div>

      <section className="mobile-section">
        <div className="mobile-section-head">
          <h2>我的歌单</h2>
          <div className="mobile-section-actions">
            <button type="button" onClick={() => setCreateOpen(true)}><Plus size={15} />新建</button>
            <button type="button" onClick={() => navigate({ name: 'playlists' })}>全部</button>
          </div>
        </div>
        <div className="mobile-playlist-rows">
          {playlists.map((pl) => (
            <div key={pl.id} className="mobile-playlist-row" onClick={() => navigate({ name: 'user-playlist', id: pl.id })}>
              <Cover src={pl.cover || pl.tracks.find((t) => t.pic)?.pic} seed={pl.name} size={48} radius={12} />
              <div className="mobile-playlist-row-info">
                <div className="mobile-playlist-row-name">{pl.name}</div>
                <div className="mobile-playlist-row-meta">{pl.tracks.length} 首歌曲</div>
              </div>
              <ChevronRight size={17} />
            </div>
          ))}
          <button type="button" className="mobile-playlist-row mobile-playlist-row-add" onClick={() => setCreateOpen(true)}>
            <span className="mobile-playlist-row-add-icon"><Plus size={20} /></span>
            <div className="mobile-playlist-row-info">
              <div className="mobile-playlist-row-name">新建歌单</div>
              <div className="mobile-playlist-row-meta">创建一个新的音乐收藏夹</div>
            </div>
            <ChevronRight size={17} />
          </button>
        </div>
      </section>

      <section className="mobile-section">
        <div className="mobile-menu-list">
          <button type="button" className="mobile-menu-item" onClick={() => navigate({ name: 'charts' })}>
            <span className="mobile-menu-icon"><TrendingUp size={19} /></span>
            <span>排行榜</span>
            <ChevronRight size={17} />
          </button>
          <button type="button" className="mobile-menu-item" onClick={() => navigate({ name: 'square' })}>
            <span className="mobile-menu-icon"><LayoutList size={19} /></span>
            <span>歌单广场</span>
            <ChevronRight size={17} />
          </button>
          <button type="button" className="mobile-menu-item" onClick={() => navigate({ name: 'playlists' })}>
            <span className="mobile-menu-icon"><ListMusic size={19} /></span>
            <span>管理全部歌单</span>
            <ChevronRight size={17} />
          </button>
          <button type="button" className="mobile-menu-item" onClick={() => setUpdateOpen(true)}>
            <span className="mobile-menu-icon"><RefreshCw size={19} /></span>
            <span>检查更新</span>
            <ChevronRight size={17} />
          </button>
          <button type="button" className="mobile-menu-item" onClick={() => navigate({ name: 'settings' })}>
            <span className="mobile-menu-icon"><Settings size={19} /></span>
            <span>设置</span>
            <ChevronRight size={17} />
          </button>
        </div>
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
