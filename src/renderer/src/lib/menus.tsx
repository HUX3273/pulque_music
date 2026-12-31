import {
  Copy,
  Disc3,
  Download,
  FolderOpen,
  FolderPlus,
  Heart,
  HeartOff,
  ListMusic,
  ListPlus,
  ListX,
  MessageCircle,
  MicVocal,
  Play,
  Search,
  Trash2,
  User
} from 'lucide-react'
import type { Track } from '@shared/types'
import { useAppStore, type MenuItem } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { useDownloadsStore } from '@/store/downloads'
import { toast } from '@/store/toast'
import { sourceLabel } from '@/lib/utils'
import { isLocalPlaceholder, isFavoriteTrack } from '@/lib/localSync'

export interface TrackMenuOptions {
  x: number
  y: number
  list?: Track[]
  onPlay?: () => void
  onRemove?: () => void
  removeLabel?: string
  onReveal?: () => void
  hideDownload?: boolean
  extraItems?: MenuItem[]
}

export function openTrackMenu(track: Track, options: TrackMenuOptions): void {
  const app = useAppStore.getState()
  const player = usePlayerStore.getState()
  const library = useLibraryStore.getState()
  const fav = isFavoriteTrack(library.favorites, track)
  const isLocal = track.source === 'local'
  const placeholder = isLocalPlaceholder(track)
  const items: MenuItem[] = []

  items.push({
    id: 'play',
    label: '播放',
    icon: <Play size={16} />,
    onClick: () => {
      if (options.onPlay) options.onPlay()
      else player.playTrack(track, options.list).catch(() => undefined)
    }
  })
  items.push({
    id: 'next',
    label: '下一首播放',
    icon: <ListPlus size={16} />,
    onClick: () => player.playNext(track)
  })
  items.push({
    id: 'queue',
    label: '添加到播放队列',
    icon: <ListMusic size={16} />,
    onClick: () => player.addToQueue(track)
  })
  items.push({ separator: true })
  if (options.extraItems && options.extraItems.length) {
    items.push(...options.extraItems)
    items.push({ separator: true })
  }
  items.push({
    id: 'favorite',
    label: fav ? '取消喜欢' : '喜欢',
    icon: fav ? <HeartOff size={16} /> : <Heart size={16} />,
    onClick: () => {
      const added = library.toggleFavorite(track)
      toast.success(added ? '已添加到我喜欢' : '已取消喜欢', `${track.name} - ${track.artist.join(' / ')}`)
    }
  })
  if (!isLocal && !options.hideDownload) {
    items.push({
      id: 'download',
      label: '下载',
      icon: <Download size={16} />,
      onClick: () => app.openDownloadDialog([track])
    })
  }
  items.push({
    id: 'add-playlist',
    label: '添加到歌单',
    icon: <FolderPlus size={16} />,
    onClick: () => app.openAddToPlaylist([track])
  })
  items.push({
    id: 'lyric-match',
    label: '换歌词 / 匹配歌词',
    icon: <MicVocal size={16} />,
    onClick: () => app.openLyricMatch(track)
  })
  items.push({ separator: true })

  if (!isLocal) {
    if (track.artistIds?.[0]) {
      items.push({
        id: 'artist',
        label: '查看歌手',
        icon: <User size={16} />,
        onClick: () => app.navigate({ name: 'artist', id: track.artistIds![0], title: track.artist[0] })
      })
    }
    if (track.albumId) {
      items.push({
        id: 'album',
        label: '查看专辑',
        icon: <Disc3 size={16} />,
        onClick: () => app.navigate({ name: 'album', id: track.albumId!, title: track.album })
      })
    }
    if (track.source === 'netease') {
      items.push({
        id: 'comments',
        label: '查看评论',
        icon: <MessageCircle size={16} />,
        onClick: () => app.openComments(track)
      })
    }
  } else if (placeholder) {
    items.push({
      id: 'search-online',
      label: '在线搜索这首歌',
      icon: <Search size={16} />,
      onClick: () => app.navigate({ name: 'search', query: `${track.name} ${track.artist?.[0] || ''}`.trim() })
    })
  } else {
    items.push({
      id: 'reveal',
      label: '在文件夹中显示',
      icon: <FolderOpen size={16} />,
      onClick: () => {
        if (options.onReveal) options.onReveal()
        else if (track.filePath) window.pulque.local.reveal(track.filePath)
      }
    })
    if (track.filePath) {
      items.push({
        id: 'delete-local-file',
        label: '删除本地文件',
        icon: <Trash2 size={16} />,
        danger: true,
        onClick: () => {
          const filePath = track.filePath
          if (!filePath) return
          const ok = window.confirm(
            `确定永久删除本地文件「${track.name}」吗？\n文件将从磁盘删除，无法恢复；同时会移除同名 .lrc 歌词文件。`
          )
          if (!ok) return
          window.pulque.local
            .deleteFiles([filePath])
            .then(async (res) => {
              if (res.needPermission) {
                toast.warning('需要授予「所有文件访问权限」', '请在系统设置中开启后再次点击删除')
                return
              }
              if (res.deleted > 0) {
                library.removeLocalTrack(track.id, true)
                const player = usePlayerStore.getState()
                if (player.currentTrack && player.currentTrack.source === 'local' && player.currentTrack.id === track.id) {
                  player.stop()
                }
                const tasks = useDownloadsStore.getState().tasks
                const match = tasks.find((t) => t.filePath === filePath || (t as any).localUri === filePath)
                if (match) await useDownloadsStore.getState().remove(match.id, false).catch(() => undefined)
                toast.success('已删除本地文件', track.name)
              } else {
                toast.error('删除失败', res.failed.length ? '文件可能已被移动或占用' : '未知错误')
              }
            })
            .catch((err) => toast.error('删除失败', String(err?.message || err)))
        }
      })
    }
  }

  items.push({
    id: 'copy',
    label: '复制歌曲信息',
    icon: <Copy size={16} />,
    onClick: () => {
      const text = `${track.name} - ${track.artist.join(' / ')}${track.album ? `（${track.album}）` : ''}`
      navigator.clipboard
        .writeText(text)
        .then(() => toast.success('已复制歌曲信息', text))
        .catch(() => toast.error('复制失败'))
    }
  })

  if (options.onRemove) {
    items.push({ separator: true })
    items.push({
      id: 'remove',
      label: options.removeLabel || '从列表中移除',
      icon: <ListX size={16} />,
      danger: true,
      onClick: options.onRemove
    })
  }

  app.openContextMenu({
    x: options.x,
    y: options.y,
    items,
    header: {
      title: track.name,
      subtitle: `${track.artist.join(' / ') || '未知歌手'} · ${sourceLabel(track.source)}`,
      cover: track.pic
    }
  })
}

export function openDownloadTaskMenu(
  taskId: string,
  x: number,
  y: number,
  options: {
    title: string
    subtitle?: string
    cover?: string | null
    filePath?: string
    status: string
    onOpenFile?: () => void
    onOpenFolder?: () => void
    onRemove?: () => void
    onDeleteFile?: () => void
    onRetry?: () => void
  }
): void {
  const items: MenuItem[] = []
  if (options.filePath && options.status === 'completed') {
    items.push({
      id: 'open-file',
      label: '用默认播放器打开',
      icon: <Play size={16} />,
      onClick: options.onOpenFile
    })
    items.push({
      id: 'open-folder',
      label: '打开所在文件夹',
      icon: <FolderOpen size={16} />,
      onClick: options.onOpenFolder
    })
    items.push({ separator: true })
  }
  if (options.onRetry) {
    items.push({
      id: 'retry',
      label: '重新下载',
      icon: <Download size={16} />,
      onClick: options.onRetry
    })
  }
  if (options.onRemove) {
    items.push({
      id: 'remove',
      label: options.status === 'completed' ? '删除下载记录' : '删除下载任务',
      icon: <Trash2 size={16} />,
      onClick: options.onRemove
    })
  }
  if (options.onDeleteFile) {
    items.push({
      id: 'delete-file',
      label: '删除记录和本地文件',
      icon: <Trash2 size={16} />,
      danger: true,
      onClick: options.onDeleteFile
    })
  }
  useAppStore.getState().openContextMenu({
    x,
    y,
    items,
    header: { title: options.title, subtitle: options.subtitle, cover: options.cover }
  })
}
