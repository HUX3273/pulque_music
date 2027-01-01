import { useEffect, useMemo, useState } from 'react'
import { Check, Clock, Download, FolderPlus, Heart, History, ListChecks, Minus, Play, Trash2, X } from 'lucide-react'
import type { HistoryEntry } from '@shared/types'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { refreshCloudFromRemote } from '@/store/sync'
import { toast } from '@/store/toast'
import { formatDayLabel, formatDuration, formatRelativeTime } from '@/lib/utils'
import { Cover } from '@/components/Cover'
import { BatchBar } from '@/components/BatchBar'
import { EmptyState } from '@/components/EmptyState'
import { isFavoriteTrack } from '@/lib/localSync'

export function HistoryPage() {
  const history = useLibraryStore((s) => s.history)
  const removeHistory = useLibraryStore((s) => s.removeHistory)
  const clearHistory = useLibraryStore((s) => s.clearHistory)
  const favorites = useLibraryStore((s) => s.favorites)
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite)
  const navigate = useAppStore((s) => s.navigate)
  const openAddToPlaylist = useAppStore((s) => s.openAddToPlaylist)
  const openDownloadDialog = useAppStore((s) => s.openDownloadDialog)
  const playTrack = usePlayerStore((s) => s.playTrack)
  const [selectionMode, setSelectionMode] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())

  useEffect(() => {
    refreshCloudFromRemote().catch(() => undefined)
  }, [])

  const groups = useMemo(() => {
    const map = new Map<string, HistoryEntry[]>()
    for (const entry of history) {
      const label = formatDayLabel(entry.playedAt)
      const list = map.get(label) || []
      list.push(entry)
      map.set(label, list)
    }
    return [...map.entries()]
  }, [history])

  const queue = history.map((h) => h.track)
  const selectedEntries = useMemo(() => history.filter((h) => selected.has(h.id)), [history, selected])
  const selectedTracks = useMemo(() => selectedEntries.map((h) => h.track), [selectedEntries])
  const downloadable = useMemo(() => selectedTracks.filter((t) => t.source !== 'local'), [selectedTracks])
  const allSelected = history.length > 0 && history.every((h) => selected.has(h.id))
  const someSelected = history.some((h) => selected.has(h.id))

  const exitSelection = () => {
    setSelectionMode(false)
    setSelected(new Set())
  }

  const toggleAll = () => {
    if (allSelected) setSelected(new Set())
    else setSelected(new Set(history.map((h) => h.id)))
  }

  const toggleEntry = (id: string, isSelected: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (isSelected) next.add(id)
      else next.delete(id)
      return next
    })
  }

  const batchRemove = () => {
    if (!selectedEntries.length) return
    selectedEntries.forEach((h) => removeHistory(h.id))
    toast.success(`已从最近播放移除 ${selectedEntries.length} 条记录`)
    exitSelection()
  }

  const batchLike = () => {
    if (!selectedTracks.length) return
    let added = 0
    selectedTracks.forEach((t) => {
      const exists = isFavoriteTrack(favorites, t)
      if (!exists) {
        toggleFavorite(t)
        added++
      }
    })
    if (added > 0) toast.success(`已添加 ${added} 首到我喜欢`)
    else toast.info('选中的歌曲都已经在「我喜欢」中')
  }

  return (
    <div className="page history-page">
      <div className="page-head">
        <div>
          <h1 className="page-title">最近播放</h1>
          <p className="page-subtitle">记录你听过的每一段旋律 · 共 {history.length} 首歌曲</p>
        </div>
        {history.length > 0 && (
          <div className="page-head-actions">
            {!selectionMode && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSelectionMode(true)}>
                <ListChecks size={15} />
                批量管理
              </button>
            )}
            <button
              type="button"
              className="btn btn-danger-ghost btn-sm"
              onClick={() => {
                if (!window.confirm('确定清空全部播放记录吗？此操作不会删除歌单或本地文件。')) return
                clearHistory()
                toast.success('播放记录已清空')
              }}
            >
              <Trash2 size={15} />
              清空记录
            </button>
          </div>
        )}
      </div>

      {history.length === 0 ? (
        <EmptyState
          icon={<History size={30} />}
          title="还没有播放记录"
          description="播放任意一首歌曲后，它会自动出现在这里，方便你随时重温。"
          action={
            <button type="button" className="btn btn-primary" onClick={() => navigate({ name: 'home' })}>
              去发现音乐
            </button>
          }
        />
      ) : (
        <div className="history-groups">
          {groups.map(([label, entries]) => (
            <section key={label} className="history-group">
              <div className="history-group-title">
                <Clock size={15} />
                {label}
                <span>{entries.length} 首</span>
              </div>
              <div className="history-list">
                {entries.map((entry) => {
                  const checked = selectionMode && selected.has(entry.id)
                  return (
                  <div
                    key={entry.id}
                    className={`history-row ${checked ? 'selected' : ''}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      if (selectionMode) toggleEntry(entry.id, !checked)
                      else playTrack(entry.track, queue).catch(() => undefined)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        if (selectionMode) toggleEntry(entry.id, !checked)
                        else playTrack(entry.track, queue).catch(() => undefined)
                      }
                    }}
                  >
                    {selectionMode && (
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={checked}
                        className={`select-check ${checked ? 'checked' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          toggleEntry(entry.id, !checked)
                        }}
                        aria-label={checked ? '取消选择' : '选择记录'}
                      >
                        {checked ? <Check size={12} /> : null}
                      </button>
                    )}
                    <div className="history-play">
                      <Play size={16} fill="currentColor" />
                    </div>
                    <Cover src={entry.track.pic} track={entry.track} seed={entry.track.name} size={46} radius={10} />
                    <div className="history-text">
                      <div className="history-title">{entry.track.name}</div>
                      <div className="history-artist">
                        {entry.track.artist.join(' / ') || '未知歌手'}
                        {entry.track.album ? ` · ${entry.track.album}` : ''}
                      </div>
                    </div>
                    <span className="history-count">播放 {entry.playCount} 次</span>
                    <span className="history-duration">{formatDuration(entry.track.duration)}</span>
                    <span className="history-time">{formatRelativeTime(entry.playedAt)}</span>
                    {!selectionMode && (
                      <button
                        type="button"
                        className="row-action history-remove"
                        onClick={(e) => {
                          e.stopPropagation()
                          removeHistory(entry.id)
                          toast.success('已从最近播放移除', entry.track.name)
                        }}
                        title="移除记录"
                        aria-label="移除记录"
                      >
                        <X size={15} />
                      </button>
                    )}
                  </div>
                  )
                })}
              </div>
            </section>
          ))}
        </div>
      )}
      {selectionMode && history.length > 0 && (
        <BatchBar
          count={selectedEntries.length}
          total={history.length}
          allSelected={allSelected}
          someSelected={someSelected}
          onToggleAll={toggleAll}
          onExit={exitSelection}
          unit="条"
          actions={[
            {
              key: 'playlist',
              label: '添加到歌单',
              icon: <FolderPlus size={15} />,
              onClick: () => openAddToPlaylist(selectedTracks)
            },
            {
              key: 'download',
              label: '下载',
              icon: <Download size={15} />,
              disabled: downloadable.length === 0,
              onClick: () => openDownloadDialog(downloadable, '最近播放 · 选中歌曲')
            },
            {
              key: 'like',
              label: '喜欢',
              icon: <Heart size={15} />,
              onClick: batchLike
            },
            {
              key: 'remove',
              label: '移除记录',
              icon: <Trash2 size={15} />,
              danger: true,
              onClick: batchRemove
            }
          ]}
        />
      )}
    </div>
  )
}
