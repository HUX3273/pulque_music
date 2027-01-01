import { useEffect, useMemo } from 'react'
import type { Track } from '@shared/types'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { refreshCloudFromRemote } from '@/store/sync'
import { toast } from '@/store/toast'
import { Cover } from '@/components/Cover'
import { MobileQqHeader } from '@/components/MobileQqHeader'
import { VirtualList } from '@/components/VirtualList'
import {
  QqAddPlaylist,
  QqDownload,
  QqHeart,
  QqMore,
  QqPlay,
  QqTrash
} from '@/components/QqIcons'
import { isFavoriteTrack, buildFavoriteLookup, isFavoriteInLookup } from '@/lib/localSync'

function timeLabel(ts: number): string {
  const diff = Date.now() - ts
  if (diff < 60_000) return '刚刚'
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 24 * 3600_000) return `${Math.floor(diff / 3600_000)} 小时前`
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()}`
}

export function MobileHistoryPage() {
  const navigate = useAppStore((s) => s.navigate)
  const openAddToPlaylist = useAppStore((s) => s.openAddToPlaylist)
  const openDownloadDialog = useAppStore((s) => s.openDownloadDialog)
  const openContextMenu = useAppStore((s) => s.openContextMenu)
  const history = useLibraryStore((s) => s.history)
  const favorites = useLibraryStore((s) => s.favorites)
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite)
  const removeHistory = useLibraryStore((s) => s.removeHistory)
  const clearHistory = useLibraryStore((s) => s.clearHistory)
  const playTrack = usePlayerStore((s) => s.playTrack)
  const playAll = usePlayerStore((s) => s.playAll)

  const tracks = useMemo(() => history.map((h) => h.track), [history])
  const favoriteLookup = useMemo(() => buildFavoriteLookup(favorites), [favorites])

  useEffect(() => {
    // 打开最近播放页立即轻量校准云端，保证看到/点击的历史歌曲能拿到另一端的封面、歌词、音源覆盖
    refreshCloudFromRemote().catch(() => undefined)
  }, [])

  const openMenu = (e: React.MouseEvent, entry: (typeof history)[number]) => {
    e.stopPropagation()
    const track = entry.track
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    openContextMenu({
      x: Math.max(12, rect.right - 210),
      y: rect.bottom + 4,
      header: { title: track.name, subtitle: track.artist.join(' / '), cover: track.pic },
      items: [
        { id: 'play', label: '播放', icon: <QqPlay size={16} />, onClick: () => playTrack(track, tracks).catch(() => undefined) },
        { id: 'add', label: '添加到歌单', icon: <QqAddPlaylist size={16} />, onClick: () => openAddToPlaylist([track]) },
        { id: 'download', label: '下载', icon: <QqDownload size={16} />, disabled: track.source === 'local', onClick: () => openDownloadDialog([track], track.name) },
        {
          id: 'remove',
          label: '从最近播放移除',
          icon: <QqTrash size={16} />,
          danger: true,
          onClick: () => {
            removeHistory(entry.id)
            toast.success('已从最近播放移除', track.name)
          }
        }
      ]
    })
  }

  const clearAll = (e: React.MouseEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    openContextMenu({
      x: Math.max(12, rect.right - 180),
      y: rect.bottom + 6,
      items: [
        {
          id: 'play-all',
          label: '播放全部',
          icon: <QqPlay size={16} />,
          disabled: !tracks.length,
          onClick: () => playAll(tracks, 0).catch(() => undefined)
        },
        {
          id: 'clear',
          label: '清空播放记录',
          icon: <QqTrash size={16} />,
          danger: true,
          disabled: !history.length,
          onClick: () => {
            if (!window.confirm('确定清空最近播放记录吗？歌单与收藏不会受影响。')) return
            clearHistory()
            toast.success('已清空最近播放')
          }
        }
      ]
    })
  }

  return (
    <div className="qq-subpage qq-history">
      <MobileQqHeader
        title="最近播放"
        right={
          <button type="button" className="qq-head-btn" onClick={clearAll} aria-label="最近播放选项">
            <QqMore size={24} />
          </button>
        }
      />
      {history.length === 0 ? (
        <div className="qq-sub-empty">
          <QqPlay size={42} />
          <strong>还没有播放记录</strong>
          <span>播放过的歌曲会出现在这里，方便随时再听</span>
          <button type="button" className="qq-empty-pill" onClick={() => navigate({ name: 'home' })}>去听歌</button>
        </div>
      ) : (
        <VirtualList
          items={history}
          className="qq-history-list"
          estimateRowHeight={56}
          keyOf={(entry) => entry.id}
          renderItem={(entry) => {
            const track = entry.track
            const fav = isFavoriteInLookup(favoriteLookup, track)
            return (
              <div
                key={entry.id}
                className="qq-history-row"
                onClick={() => playTrack(track, tracks).catch(() => undefined)}
              >
                <div className="qq-history-cover">
                  <Cover src={track.pic} seed={track.name} track={track} />
                  <span><QqPlay size={14} /></span>
                </div>
                <div className="qq-history-info">
                  <strong>{track.name}</strong>
                  <span>
                    {track.artist.join(' / ') || '未知歌手'} · {timeLabel(entry.playedAt)}
                    {entry.playCount > 1 ? ` · 播放 ${entry.playCount} 次` : ''}
                  </span>
                </div>
                <div className="qq-history-actions">
                  <button
                    type="button"
                    className={fav ? 'active' : ''}
                    onClick={(e) => {
                      e.stopPropagation()
                      toggleFavorite(track)
                    }}
                    aria-label={fav ? '取消喜欢' : '喜欢'}
                  >
                    <QqHeart size={22} filled={fav} />
                  </button>
                  <button type="button" onClick={(e) => openMenu(e, entry)} aria-label="更多">
                    <QqMore size={22} />
                  </button>
                </div>
              </div>
            )
          }}
        />
      )}
    </div>
  )
}
