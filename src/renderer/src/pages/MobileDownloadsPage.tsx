import { useMemo, useState } from 'react'
import { Check, Trash2 } from 'lucide-react'
import type { DownloadTask, Track } from '@shared/types'
import { qualityShort } from '@shared/quality'
import { useAppStore } from '@/store/app'
import { useDownloadsStore, activeDownloadCount } from '@/store/downloads'
import { useSettingsStore } from '@/store/settings'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { toast } from '@/store/toast'
import { openDownloadTaskMenu } from '@/lib/menus'
import { notifyTracksRemoved } from '@/lib/trackRemoval'
import { formatBytes, formatDateTime, formatEta, formatSpeed, safeError } from '@/lib/utils'
import { MobileQqHeader } from '@/components/MobileQqHeader'
import { BatchBar } from '@/components/BatchBar'
import { Cover } from '@/components/Cover'
import { VirtualList } from '@/components/VirtualList'
import {
  QqCheckList,
  QqChevronLeft,
  QqDownload,
  QqDownloadCircle,
  QqMore,
  QqPause,
  QqPlay
} from '@/components/QqIcons'

const ACTIVE_STATUSES = new Set(['queued', 'resolving', 'downloading', 'paused', 'processing'])

function statusText(task: DownloadTask): string {
  switch (task.status) {
    case 'queued':
      return task.error || '排队中，点击可暂停'
    case 'resolving':
      return '正在解析下载地址…'
    case 'downloading':
      return `${formatBytes(task.receivedBytes)} / ${formatBytes(task.totalBytes)} · ${formatSpeed(task.speed)} · 剩余 ${formatEta(task.eta)}`
    case 'paused':
      return '点击继续下载'
    case 'processing':
      return '下载完成，正在写入封面与歌词…'
    case 'completed': {
      const parts = [formatBytes(task.totalBytes || task.receivedBytes), formatDateTime(task.completedAt)]
      return parts.filter(Boolean).join(' · ')
    }
    case 'error':
      return task.error || '下载失败，点击重试'
    default:
      return ''
  }
}

export function MobileDownloadsPage() {
  const navigate = useAppStore((s) => s.navigate)
  const back = useAppStore((s) => s.back)
  const historyIndex = useAppStore((s) => s.historyIndex)
  const openContextMenu = useAppStore((s) => s.openContextMenu)
  const tasks = useDownloadsStore((s) => s.tasks)
  const settings = useSettingsStore((s) => s.settings)
  const updateSettings = useSettingsStore((s) => s.update)
  const playTrack = usePlayerStore((s) => s.playTrack)
  const showCompleted = settings.downloadsShowCompleted !== false
  const setShowCompleted = (updater: boolean | ((prev: boolean) => boolean)) => {
    const next = typeof updater === 'function' ? updater(showCompleted) : updater
    updateSettings({ downloadsShowCompleted: next })
  }
  const [starting, setStarting] = useState(false)
  const [selectionMode, setSelectionMode] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())

  const activeCount = activeDownloadCount(tasks)
  const pausedTasks = tasks.filter((t) => t.status === 'paused' || t.status === 'error')
  const completedCount = tasks.filter((t) => t.status === 'completed').length
  const activeTasks = tasks.filter((t) => ['queued', 'resolving', 'downloading', 'processing'].includes(t.status))
  const startCount = pausedTasks.length + activeTasks.length

  const visible = useMemo(() => {
    const order: Record<string, number> = { downloading: 0, resolving: 1, queued: 2, processing: 3, paused: 4, error: 5, completed: 6 }
    const list = tasks.filter((t) => showCompleted || t.status !== 'completed')
    return [...list].sort((a, b) => {
      const d = (order[a.status] ?? 9) - (order[b.status] ?? 9)
      return d !== 0 ? d : (b.createdAt || 0) - (a.createdAt || 0)
    })
  }, [tasks, showCompleted])

  const selectedTasks = visible.filter((t) => selected.has(t.id))
  const selectedResumable = selectedTasks.filter((t) => t.status === 'paused' || t.status === 'error')
  const selectedActive = selectedTasks.filter((t) => ['queued', 'resolving', 'downloading', 'processing'].includes(t.status))
  const allSelected = visible.length > 0 && visible.every((t) => selected.has(t.id))
  const someSelected = selectedTasks.length > 0

  const exitSelection = () => {
    setSelectionMode(false)
    setSelected(new Set())
  }

  const toggleSelectTask = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleSelectAll = () => {
    if (allSelected) setSelected(new Set())
    else setSelected(new Set(visible.map((t) => t.id)))
  }

  const batchResume = async () => {
    if (!selectedResumable.length) return
    await useDownloadsStore.getState().resumeMany(selectedResumable.map((t) => t.id)).catch(() => undefined)
    toast.success(`已继续 ${selectedResumable.length} 个下载任务`)
    exitSelection()
  }

  const batchPause = async () => {
    if (!selectedActive.length) return
    await useDownloadsStore.getState().pauseMany(selectedActive.map((t) => t.id)).catch(() => undefined)
    toast.success(`已暂停 ${selectedActive.length} 个下载任务`)
    exitSelection()
  }

  const batchRemove = async () => {
    if (!selectedTasks.length) return
    const completedCountInBatch = selectedTasks.filter((t) => t.status === 'completed').length
    const incompleteCount = selectedTasks.length - completedCountInBatch
    await useDownloadsStore.getState().removeMany(selectedTasks.map((t) => t.id), false).catch(() => undefined)
    const parts = [
      incompleteCount ? `删除 ${incompleteCount} 个未完成任务` : '',
      completedCountInBatch ? `移除 ${completedCountInBatch} 条完成记录（本地文件已保留）` : ''
    ].filter(Boolean)
    toast.success('已批量处理', parts.join('，'))
    exitSelection()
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
      const ok = window.confirm(`确定删除本地文件「${task.fileName || task.track.name}」吗？\n文件将从磁盘永久删除，无法恢复。`)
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

  const openTaskMenu = (e: React.MouseEvent, task: DownloadTask) => {
    e.stopPropagation()
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    openDownloadTaskMenu(task.id, Math.max(12, rect.right - 220), rect.bottom + 4, {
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

  const startAll = async () => {
    if (starting) return
    if (!pausedTasks.length) {
      if (activeCount > 0) toast.info('任务正在下载中', `当前有 ${activeCount} 个任务进行中`)
      else toast.info('暂无可开始的任务')
      return
    }
    setStarting(true)
    try {
      await useDownloadsStore.getState().resumeMany(pausedTasks.map((t) => t.id)).catch(() => undefined)
      toast.success(`已开始 ${pausedTasks.length} 个下载任务`)
    } finally {
      setStarting(false)
    }
  }

  const pauseAll = async () => {
    if (starting || !activeTasks.length) return
    setStarting(true)
    try {
      await useDownloadsStore.getState().pauseMany(activeTasks.map((t) => t.id)).catch(() => undefined)
      toast.success(`已暂停 ${activeTasks.length} 个下载任务`)
    } finally {
      setStarting(false)
    }
  }

  const openHeaderMenu = (e: React.MouseEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    openContextMenu({
      x: Math.max(12, rect.right - 220),
      y: rect.bottom + 6,
      items: [
        { id: 'dir', label: '打开下载目录', icon: <QqDownloadCircle size={16} />, onClick: () => window.pulque.app.openPath(settings.downloadDir).catch(() => undefined) },
        { id: 'settings', label: '下载与音质设置', icon: <QqMore size={16} />, onClick: () => navigate({ name: 'settings' }) },
        {
          id: 'clear',
          label: '清除已完成记录',
          icon: <QqCheckList size={16} />,
          disabled: completedCount === 0,
          onClick: () => {
            useDownloadsStore.getState().clearCompleted().catch(() => undefined)
            toast.success('已清除完成记录', '本地文件不会被删除')
          }
        }
      ]
    })
  }

  const openTask = (task: DownloadTask) => {
    if (task.status === 'completed') {
      playLocalTask(task)
      return
    }
    if (task.status === 'paused' || task.status === 'error') {
      useDownloadsStore.getState().resume(task.id).catch((err) => toast.error('继续下载失败', safeError(err)))
      return
    }
    if (task.status === 'downloading' || task.status === 'queued' || task.status === 'resolving') {
      useDownloadsStore.getState().pause(task.id).catch((err) => toast.error('暂停失败', safeError(err)))
      return
    }
    toast.info('正在处理下载任务', task.track.name)
  }

  return (
    <div className="qq-subpage qq-dlpage">
      <header className="qq-ref-header qq-dl-header">
        <button
          type="button"
          className="qq-ref-back"
          onClick={() => (historyIndex > 0 ? back() : navigate({ name: 'home' }))}
          aria-label="返回"
        >
          <QqChevronLeft size={28} />
        </button>
        <div className="qq-ref-title-center">正在下载</div>
        {selectionMode ? (
          <button type="button" className="qq-dl-sel-done" onClick={exitSelection}>完成</button>
        ) : (
          <button type="button" className="qq-ref-more" onClick={openHeaderMenu} aria-label="下载管理">
            <QqMore size={26} />
          </button>
        )}
      </header>

      <div className="qq-play-toolbar qq-dl-toolbar">
        {startCount > 0 ? (
          <button
            type="button"
            className="qq-play-all qq-dl-start"
            disabled={starting}
            onClick={() => (pausedTasks.length ? startAll() : pauseAll()).catch(() => undefined)}
          >
            <span>{pausedTasks.length ? <QqDownload size={20} /> : <QqPause size={20} />}</span>
            {pausedTasks.length ? `全部开始(${pausedTasks.length})` : `全部暂停(${activeTasks.length})`}
          </button>
        ) : (
          <div className="qq-dl-summary">已完成 {completedCount} 首</div>
        )}
        <div className="qq-toolbar-icons">
          <button
            type="button"
            className={`qq-dl-filter${showCompleted ? ' active' : ''}`}
            onClick={() => setShowCompleted((v) => !v)}
            aria-label="显示或隐藏已完成任务"
          >
            {showCompleted ? '隐藏已完成' : '显示已完成'}
          </button>
          {tasks.length > 0 && (
            <button
              type="button"
              className={`qq-dl-filter qq-dl-batch-toggle${selectionMode ? ' active' : ''}`}
              onClick={() => {
                if (selectionMode) exitSelection()
                else setSelectionMode(true)
              }}
              aria-label="批量管理下载任务"
            >
              {selectionMode ? '退出批量' : '批量管理'}
            </button>
          )}
        </div>
      </div>

      {visible.length === 0 ? (
        <div className="qq-sub-empty">
          <QqDownloadCircle size={44} />
          <strong>{tasks.length ? '没有显示中的下载任务' : '还没有下载任务'}</strong>
          <span>{tasks.length ? '点击上方“显示已完成”可重新查看完成记录' : '在歌曲菜单中选择下载，即可离线畅听'}</span>
          {!tasks.length && <button type="button" className="qq-empty-pill" onClick={() => navigate({ name: 'search' })}>去搜索歌曲</button>}
        </div>
      ) : (
        <div className="qq-dl-list">
          <VirtualList
            items={visible}
            estimateRowHeight={52}
            keyOf={(task) => task.id}
            renderItem={(task) => {
            const vip = Number(task.track.fee || 0) === 1 || Number(task.track.fee || 0) === 4
            const hq = (task.actualBr || task.quality || 0) >= 320 || task.track.lossless
            const isActive = task.status === 'downloading' || task.status === 'resolving' || task.status === 'queued' || task.status === 'processing'
            const pct = Math.max(0, Math.min(100, Math.round(task.progress || 0)))
            const checked = selected.has(task.id)
            return (
              <div
                key={task.id}
                className={`qq-dl-row${task.status === 'completed' ? ' completed' : ''}${task.status === 'error' ? ' error' : ''}${checked ? ' selected' : ''}`}
                onClick={() => {
                  if (selectionMode) toggleSelectTask(task.id)
                  else openTask(task)
                }}
              >
                {selectionMode && (
                  <button
                    type="button"
                    className={`qqp-check qq-dl-check${checked ? ' checked' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      toggleSelectTask(task.id)
                    }}
                    aria-label={checked ? '取消选择' : '选择任务'}
                  >
                    {checked ? <Check size={14} strokeWidth={3} /> : null}
                  </button>
                )}
                <div className="qq-dl-cover">
                  <Cover src={task.track.pic} seed={task.track.name} track={task.track} />
                  <span className={`qq-dl-cover-badge ${task.status}`}>
                    {task.status === 'completed' ? <QqCheckList size={16} /> : task.status === 'error' ? '!' : task.status === 'paused' ? <QqPlay size={16} /> : <QqPause size={16} />}
                  </span>
                </div>
                <div className="qq-dl-row-main">
                  <div className="qq-dl-title">
                    <span>{task.track.name}</span>
                    {hq && <em className="qq-mini-badge hq">HQ</em>}
                    {vip && <em className="qq-mini-badge vip">VIP</em>}
                    {task.status === 'completed' && <em className="qq-mini-badge done">已完成</em>}
                  </div>
                  <div className="qq-dl-sub">
                    {isActive && task.status === 'downloading' && <QqPause size={13} />}
                    {(task.status === 'paused' || task.status === 'completed') && <QqPlay size={13} />}
                    <span>{statusText(task)}</span>
                  </div>
                  {(task.status === 'downloading' || task.status === 'processing') && (
                    <div className="qq-dl-progress">
                      <span style={{ width: `${pct}%` }} />
                    </div>
                  )}
                </div>
                {!selectionMode && (
                  <button type="button" className="qq-dl-more" onClick={(e) => openTaskMenu(e, task)} aria-label="更多操作">
                    <QqMore size={22} />
                  </button>
                )}
              </div>
            )
            }}
          />
        </div>
      )}
      {selectionMode && (
        <BatchBar
          count={selectedTasks.length}
          total={visible.length}
          allSelected={allSelected}
          someSelected={someSelected}
          onToggleAll={toggleSelectAll}
          onExit={exitSelection}
          unit="个"
          actions={[
            {
              key: 'resume',
              label: '继续',
              icon: <QqPlay size={15} />,
              disabled: selectedResumable.length === 0,
              onClick: () => batchResume().catch(() => undefined)
            },
            {
              key: 'pause',
              label: '暂停',
              icon: <QqPause size={15} />,
              disabled: selectedActive.length === 0,
              onClick: () => batchPause().catch(() => undefined)
            },
            {
              key: 'remove',
              label: '删除任务',
              icon: <Trash2 size={15} />,
              danger: true,
              disabled: selectedTasks.length === 0,
              onClick: () => batchRemove().catch(() => undefined)
            }
          ]}
        />
      )}
    </div>
  )
}
