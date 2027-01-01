import { useEffect, useMemo, useState } from 'react'
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Download,
  FolderOpen,
  HardDrive,
  ListChecks,
  Loader2,
  MoreVertical,
  Music2,
  Pause,
  Play,
  RotateCw,
  Settings,
  Trash2,
  X
} from 'lucide-react'
import type { DownloadTask, Track } from '@shared/types'
import { qualityOption, qualityShort } from '@shared/quality'
import { useAppStore } from '@/store/app'
import { useDownloadsStore } from '@/store/downloads'
import { useSettingsStore } from '@/store/settings'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { toast } from '@/store/toast'
import { openDownloadTaskMenu } from '@/lib/menus'
import { notifyTracksRemoved } from '@/lib/trackRemoval'
import {
  cn,
  formatBytes,
  formatDateTime,
  formatEta,
  formatSpeed,
  safeError
} from '@/lib/utils'
import { Cover } from '@/components/Cover'
import { isMobileApp } from '@/lib/platform'
import { EmptyState } from '@/components/EmptyState'
import { BatchBar } from '@/components/BatchBar'

type TabKey = 'all' | 'active' | 'completed' | 'error'

const ACTIVE_STATUSES = new Set(['queued', 'resolving', 'downloading', 'paused', 'processing'])

function statusText(task: DownloadTask): string {
  switch (task.status) {
    case 'queued':
      return '排队中，等待开始…'
    case 'resolving':
      return '正在解析下载地址…'
    case 'downloading':
      return `${formatBytes(task.receivedBytes)} / ${formatBytes(task.totalBytes)} · ${formatSpeed(task.speed)} · 剩余 ${formatEta(task.eta)}`
    case 'paused':
      return isMobileApp() ? '已暂停，点击继续重新下载' : '已暂停，点击继续即可断点续传'
    case 'processing':
      return '下载完成，正在写入封面与歌词标签…'
    case 'completed': {
      const parts = [formatBytes(task.totalBytes || task.receivedBytes), formatDateTime(task.completedAt)]
      if (task.coverEmbedded) parts.push('已内嵌封面')
      if (task.lyricsEmbedded) parts.push('已内嵌歌词')
      return parts.filter(Boolean).join(' · ')
    }
    case 'error':
      return task.error || '下载失败'
    default:
      return ''
  }
}

export function DownloadsPage() {
  const tasks = useDownloadsStore((s) => s.tasks)
  const settings = useSettingsStore((s) => s.settings)
  const updateSettings = useSettingsStore((s) => s.update)
  const navigate = useAppStore((s) => s.navigate)
  const openContextMenu = useAppStore((s) => s.openContextMenu)
  const playTrack = usePlayerStore((s) => s.playTrack)
  const [tab, setTab] = useState<TabKey>('all')
  const [selectionMode, setSelectionMode] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const mobile = isMobileApp()

  const counts = useMemo(() => {
    const active = tasks.filter((t) => ACTIVE_STATUSES.has(t.status)).length
    const completed = tasks.filter((t) => t.status === 'completed').length
    const error = tasks.filter((t) => t.status === 'error').length
    return { all: tasks.length, active, completed, error }
  }, [tasks])

  const completedBytes = useMemo(
    () => tasks.filter((t) => t.status === 'completed').reduce((sum, t) => sum + (t.totalBytes || t.receivedBytes || 0), 0),
    [tasks]
  )

  const visible = useMemo(() => {
    if (tab === 'all') return tasks
    if (tab === 'active') return tasks.filter((t) => ACTIVE_STATUSES.has(t.status))
    if (tab === 'completed') return tasks.filter((t) => t.status === 'completed')
    return tasks.filter((t) => t.status === 'error')
  }, [tasks, tab])

  useEffect(() => {
    setSelected(new Set())
  }, [tab])

  const selectedTasks = useMemo(() => visible.filter((t) => selected.has(t.id)), [visible, selected])
  const selectedCompleted = useMemo(() => selectedTasks.filter((t) => t.status === 'completed'), [selectedTasks])
  const allSelected = visible.length > 0 && visible.every((t) => selected.has(t.id))
  const someSelected = visible.some((t) => selected.has(t.id))

  const exitSelection = () => {
    setSelectionMode(false)
    setSelected(new Set())
  }

  const toggleAll = () => {
    if (allSelected) setSelected(new Set())
    else setSelected(new Set(visible.map((t) => t.id)))
  }

  const toggleTask = (id: string, isSelected: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (isSelected) next.add(id)
      else next.delete(id)
      return next
    })
  }

  const batchRemoveRecords = async () => {
    if (!selectedTasks.length) return
    if (!window.confirm(`确定删除选中的 ${selectedTasks.length} 条下载记录吗？本地已下载的文件不会被删除。`)) return
    try {
      for (const task of selectedTasks) {
        await useDownloadsStore.getState().remove(task.id, false)
      }
      toast.success(`已删除 ${selectedTasks.length} 条下载记录`)
      exitSelection()
    } catch (err) {
      toast.error('批量删除记录失败', safeError(err))
    }
  }

  const batchDeleteFiles = async () => {
    if (!selectedTasks.length) return
    const withFiles = selectedCompleted.filter((t) => t.filePath)
    if (!withFiles.length) {
      toast.info('选中的任务中没有已完成的本地文件')
      return
    }
    const ok = window.confirm(
      `确定永久删除选中的 ${withFiles.length} 个本地文件吗？\n文件将从磁盘删除，无法恢复；对应的下载记录也会一并移除。`
    )
    if (!ok) return
    try {
      const deletedPaths = new Set<string>()
      const removedForPlayback: Track[] = []
      for (const task of selectedTasks) {
        const deleteFile = task.status === 'completed' && Boolean(task.filePath)
        await useDownloadsStore.getState().remove(task.id, deleteFile)
        if (deleteFile && task.filePath) {
          deletedPaths.add(task.filePath)
          removedForPlayback.push({
            ...task.track,
            id: `local:dl:${task.id}`,
            source: 'local',
            filePath: task.filePath,
            fileName: task.fileName
          } as Track)
        }
      }
      if (deletedPaths.size) {
        const lib = useLibraryStore.getState()
        for (const t of lib.localTracks) {
          if (t.filePath && deletedPaths.has(t.filePath)) lib.removeLocalTrack(t.id, true)
        }
        notifyTracksRemoved(removedForPlayback)
      }
      toast.success(`已删除 ${withFiles.length} 个本地文件`, '对应的下载记录已移除')
      exitSelection()
    } catch (err) {
      toast.error('批量删除文件失败', safeError(err))
    }
  }

  const changeDir = async () => {
    try {
      const dir = await window.pulque.settings.chooseDownloadDir()
      if (dir) {
        updateSettings({ downloadDir: dir })
        toast.success('下载目录已更新', dir)
      }
    } catch (err) {
      toast.error('更改下载目录失败', safeError(err))
    }
  }

  const playLocalTask = (task: DownloadTask) => {
    if (!task.filePath) return
    const local = useLibraryStore.getState().localTracks.find((t) => t.filePath === task.filePath)
    const track: Track =
      local ||
      ({
        ...task.track,
        id: `local:dl:${task.id}`,
        source: 'local',
        filePath: task.filePath,
        fileName: task.fileName,
        url_id: task.filePath,
        lyric_id: task.filePath
      } as Track)
    playTrack(track).catch(() => undefined)
  }

  const removeTask = async (task: DownloadTask, deleteFile = false) => {
    if (deleteFile) {
      const ok = window.confirm(
        `确定删除本地文件「${task.fileName || task.track.name}」吗？\n文件将从磁盘永久删除，无法恢复。`
      )
      if (!ok) return
    }
    try {
      await useDownloadsStore.getState().remove(task.id, deleteFile)
      if (deleteFile && task.filePath) {
        const lib = useLibraryStore.getState()
        for (const t of lib.localTracks) {
          if (t.filePath === task.filePath) lib.removeLocalTrack(t.id, true)
        }
        notifyTracksRemoved([{
          ...task.track,
          id: `local:dl:${task.id}`,
          source: 'local',
          filePath: task.filePath,
          fileName: task.fileName
        } as Track])
      }
      toast.success(deleteFile ? '已删除下载记录和本地文件' : '已删除下载记录', task.track.name)
    } catch (err) {
      toast.error('操作失败', safeError(err))
    }
  }

  const openMenu = (e: React.MouseEvent, task: DownloadTask) => {
    e.stopPropagation()
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    openDownloadTaskMenu(task.id, rect.right - 4, rect.bottom + 4, {
      title: task.track.name,
      subtitle: `${task.track.artist.join(' / ')} · ${qualityShort(task.actualBr || task.quality)}`,
      cover: task.track.pic,
      filePath: task.filePath,
      status: task.status,
      onOpenFile: () => useDownloadsStore.getState().openFile(task.id).catch(() => undefined),
      onOpenFolder: () => useDownloadsStore.getState().openFolder(task.id).catch(() => undefined),
      onRetry: task.status === 'error' || task.status === 'paused' ? () => useDownloadsStore.getState().resume(task.id).catch(() => undefined) : undefined,
      onRemove: () => removeTask(task, false).catch(() => undefined),
      onDeleteFile: task.status === 'completed' ? () => removeTask(task, true).catch(() => undefined) : undefined
    })
  }

  const tabs: { key: TabKey; label: string; count: number }[] = [
    { key: 'all', label: '全部', count: counts.all },
    { key: 'active', label: '下载中', count: counts.active },
    { key: 'completed', label: '已完成', count: counts.completed },
    { key: 'error', label: '失败', count: counts.error }
  ]

  return (
    <div className="page downloads-page">
      <div className="page-head">
        <div>
          <h1 className="page-title">下载管理</h1>
          <p className="page-subtitle">{isMobileApp() ? '系统下载管理 · 保存到 Music/PQ音乐 · 支持通知栏进度' : '支持断点续传、多任务并发，MP3 / FLAC 自动内嵌封面与歌词'}</p>
        </div>
        <div className="page-head-actions">
          {tasks.length > 0 && !selectionMode && (
            <button type="button" className="btn btn-secondary" onClick={() => setSelectionMode(true)}>
              <ListChecks size={16} />
              批量管理
            </button>
          )}
          <button type="button" className="btn btn-secondary" onClick={() => window.pulque.app.openPath(settings.downloadDir)}>
            <FolderOpen size={16} />
            打开下载目录
          </button>
          {!mobile && (
            <button type="button" className="btn btn-secondary" onClick={changeDir}>
              <Settings size={16} />
              更改目录
            </button>
          )}
          {counts.completed > 0 && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                useDownloadsStore.getState().clearCompleted().catch(() => undefined)
                toast.success('已清除完成记录', '本地文件不会被删除')
              }}
            >
              <Trash2 size={15} />
              清除已完成
            </button>
          )}
        </div>
      </div>

      <div className="download-overview">
        <div className="download-stat">
          <div className="download-stat-icon active">
            <Download size={19} />
          </div>
          <div>
            <div className="download-stat-value">{counts.active}</div>
            <div className="download-stat-label">进行中的任务</div>
          </div>
        </div>
        <div className="download-stat">
          <div className="download-stat-icon done">
            <CheckCircle2 size={19} />
          </div>
          <div>
            <div className="download-stat-value">{counts.completed}</div>
            <div className="download-stat-label">已完成歌曲</div>
          </div>
        </div>
        <div className="download-stat">
          <div className="download-stat-icon size">
            <HardDrive size={19} />
          </div>
          <div>
            <div className="download-stat-value">{formatBytes(completedBytes)}</div>
            <div className="download-stat-label">已下载占用空间</div>
          </div>
        </div>
        <div className="download-dir-card" title={settings.downloadDir}>
          <div className="download-dir-label">
            <FolderOpen size={14} />
            当前下载目录
          </div>
          <div className="download-dir-path">{settings.downloadDir}</div>
        </div>
      </div>

      <div className="download-tabs">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            className={cn('download-tab', tab === t.key && 'active')}
            onClick={() => setTab(t.key)}
          >
            {t.label}
            <span>{t.count}</span>
          </button>
        ))}
      </div>

      {visible.length === 0 ? (
        <EmptyState
          icon={<Download size={30} />}
          title={
            tab === 'active'
              ? '当前没有进行中的下载'
              : tab === 'completed'
                ? '还没有已完成的下载'
                : tab === 'error'
                  ? '没有失败的下载任务'
                  : '下载队列是空的'
          }
          description={
            tab === 'all'
              ? '在搜索页、歌单页或播放栏点击下载按钮，选择音质后即可加入下载队列。'
              : '切换其他标签查看任务，或去搜索一首喜欢的歌。'
          }
          action={
            tab === 'all' ? (
              <button type="button" className="btn btn-primary" onClick={() => navigate({ name: 'search' })}>
                <Music2 size={16} />
                去搜索音乐
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="download-list">
          {visible.map((task) => {
            const active = ACTIVE_STATUSES.has(task.status)
            const isDownloading = task.status === 'downloading' || task.status === 'processing'
            const requested = qualityOption(task.quality)
            const actualShort = qualityShort(task.actualBr || task.quality)
            const fallback = task.fallback || (task.actualBr && task.actualBr < task.quality && !(task.quality === 999 && task.actualBr >= 740))
            return (
              <div
                key={task.id}
                className={cn('download-card', `status-${task.status}`, selectionMode && selected.has(task.id) && 'selected')}
                onClick={() => {
                  if (selectionMode) toggleTask(task.id, !selected.has(task.id))
                }}
              >
                {selectionMode && (
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={selected.has(task.id)}
                    className={cn('select-check', selected.has(task.id) && 'checked')}
                    onClick={(e) => {
                      e.stopPropagation()
                      toggleTask(task.id, !selected.has(task.id))
                    }}
                    aria-label={selected.has(task.id) ? '取消选择' : '选择下载任务'}
                  >
                    {selected.has(task.id) ? <Check size={12} /> : null}
                  </button>
                )}
                <div className="download-cover-wrap">
                  <Cover src={task.track.pic} seed={task.track.name} size={62} radius={13} />
                  {task.status === 'completed' && (
                    <span className="download-done-badge">
                      <CheckCircle2 size={14} />
                    </span>
                  )}
                  {task.status === 'error' && (
                    <span className="download-error-badge">
                      <AlertCircle size={14} />
                    </span>
                  )}
                </div>
                <div className="download-main">
                  <div className="download-title-row">
                    <div className="download-title" title={task.track.name}>
                      {task.track.name}
                    </div>
                    <span className="badge badge-quality">{requested.badge}</span>
                    {task.actualBr && actualShort !== requested.badge && (
                      <span className="badge badge-actual">实际 {actualShort}</span>
                    )}
                    {fallback && <span className="badge badge-fallback">已回退</span>}
                    {task.status === 'completed' && <span className="badge badge-done">已完成</span>}
                    {task.status === 'paused' && <span className="badge badge-paused">已暂停</span>}
                    {task.status === 'error' && <span className="badge badge-error">失败</span>}
                  </div>
                  <div className="download-artist">
                    {task.track.artist.join(' / ') || '未知歌手'}
                    {task.track.album ? ` · ${task.track.album}` : ''}
                  </div>
                  <div className={cn('download-status-line', task.status === 'error' && 'error')}>
                    {task.status === 'downloading' && <Loader2 size={13} className="spin" />}
                    {task.status === 'resolving' && <Loader2 size={13} className="spin" />}
                    {task.status === 'processing' && <Loader2 size={13} className="spin" />}
                    {task.status === 'queued' && <Clock size={13} />}
                    {task.status === 'completed' && <CheckCircle2 size={13} />}
                    {task.status === 'error' && <AlertCircle size={13} />}
                    <span>{statusText(task)}</span>
                  </div>
                  {task.tagError && task.status === 'completed' && (
                    <div className="download-tag-warning">{task.tagError}</div>
                  )}
                  <div className="download-progress">
                    <div className="download-progress-track">
                      <span
                        className={cn('download-progress-fill', task.status === 'error' && 'error', task.status === 'paused' && 'paused')}
                        style={{ width: `${Math.max(0, Math.min(100, task.progress))}%` }}
                      />
                    </div>
                    <span className="download-progress-pct">
                      {task.status === 'completed' ? '100%' : `${Math.round(task.progress)}%`}
                    </span>
                  </div>
                </div>
                <div className="download-actions" onClick={(e) => e.stopPropagation()}>
                  {(task.status === 'queued' || task.status === 'resolving' || task.status === 'downloading') && (
                    <>
                      <button
                        type="button"
                        className="download-action-btn"
                        onClick={() => useDownloadsStore.getState().pause(task.id).catch(() => undefined)}
                        title="暂停下载"
                      >
                        <Pause size={17} />
                      </button>
                      <button
                        type="button"
                        className="download-action-btn danger"
                        onClick={() => useDownloadsStore.getState().cancel(task.id).catch(() => undefined)}
                        title="取消下载"
                      >
                        <X size={17} />
                      </button>
                    </>
                  )}
                  {task.status === 'paused' && (
                    <>
                      <button
                        type="button"
                        className="download-action-btn primary"
                        onClick={() => useDownloadsStore.getState().resume(task.id).catch(() => undefined)}
                        title="继续下载"
                      >
                        <Play size={17} fill="currentColor" />
                      </button>
                      <button
                        type="button"
                        className="download-action-btn danger"
                        onClick={() => removeTask(task, false).catch(() => undefined)}
                        title="移除任务"
                      >
                        <Trash2 size={16} />
                      </button>
                    </>
                  )}
                  {task.status === 'processing' && (
                    <button type="button" className="download-action-btn" disabled title="正在写入标签">
                      <Loader2 size={17} className="spin" />
                    </button>
                  )}
                  {task.status === 'completed' && (
                    <>
                      <button
                        type="button"
                        className="download-action-btn primary"
                        onClick={() => playLocalTask(task)}
                        title="播放本地文件"
                      >
                        <Play size={17} fill="currentColor" />
                      </button>
                      <button
                        type="button"
                        className="download-action-btn"
                        onClick={() => useDownloadsStore.getState().openFolder(task.id).catch(() => undefined)}
                        title="打开所在文件夹"
                      >
                        <FolderOpen size={17} />
                      </button>
                    </>
                  )}
                  {task.status === 'error' && (
                    <>
                      <button
                        type="button"
                        className="download-action-btn primary"
                        onClick={() => useDownloadsStore.getState().resume(task.id).catch(() => undefined)}
                        title="重试下载"
                      >
                        <RotateCw size={16} />
                      </button>
                      <button
                        type="button"
                        className="download-action-btn danger"
                        onClick={() => removeTask(task, false).catch(() => undefined)}
                        title="移除任务"
                      >
                        <Trash2 size={16} />
                      </button>
                    </>
                  )}
                  <button type="button" className="download-action-btn" onClick={(e) => openMenu(e, task)} title="更多操作">
                    <MoreVertical size={17} />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
      {selectionMode && visible.length > 0 && (
        <BatchBar
          count={selectedTasks.length}
          total={visible.length}
          allSelected={allSelected}
          someSelected={someSelected}
          onToggleAll={toggleAll}
          onExit={exitSelection}
          unit="项"
          actions={[
            {
              key: 'remove',
              label: '删除记录',
              icon: <Trash2 size={15} />,
              onClick: () => batchRemoveRecords().catch(() => undefined)
            },
            {
              key: 'delete-files',
              label: '删除文件',
              icon: <Trash2 size={15} />,
              danger: true,
              disabled: selectedCompleted.length === 0,
              onClick: () => batchDeleteFiles().catch(() => undefined)
            }
          ]}
        />
      )}
    </div>
  )
}
