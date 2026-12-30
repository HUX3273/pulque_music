import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Clock,
  FileAudio,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Heart,
  ListChecks,
  ListX,
  Loader2,
  Music2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X
} from 'lucide-react'
import type { LocalScanProgress } from '@shared/types'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { useSettingsStore } from '@/store/settings'
import { useDownloadsStore } from '@/store/downloads'
import { toast } from '@/store/toast'
import { cn, formatBytes, formatDuration, safeError } from '@/lib/utils'
import { isMobileApp } from '@/lib/platform'
import { useAutoEnrichLocalTracks } from '@/lib/useAutoEnrichLocalTracks'
import { trackSelectKey } from '@/lib/selection'
import { TrackList } from '@/components/TrackList'
import { BatchBar } from '@/components/BatchBar'
import { EmptyState } from '@/components/EmptyState'
import { LocalCleanupSheet } from '@/components/LocalCleanupSheet'
import { isFavoriteTrack } from '@/lib/localSync'

type SortKey = 'default' | 'title' | 'artist' | 'duration' | 'recent'

export function LocalPage() {
  const localTracks = useLibraryStore((s) => s.localTracks)
  const localFolders = useLibraryStore((s) => s.localFolders)
  const localFiles = useLibraryStore((s) => s.localFiles)
  const lastScanAt = useLibraryStore((s) => s.lastScanAt)
  const addLocalFolder = useLibraryStore((s) => s.addLocalFolder)
  const removeLocalFolder = useLibraryStore((s) => s.removeLocalFolder)
  const addLocalFiles = useLibraryStore((s) => s.addLocalFiles)
  const setLocalTracks = useLibraryStore((s) => s.setLocalTracks)
  const removeLocalTrack = useLibraryStore((s) => s.removeLocalTrack)
  const favorites = useLibraryStore((s) => s.favorites)
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite)
  const addFavorites = useLibraryStore((s) => s.addFavorites)
  const openAddToPlaylist = useAppStore((s) => s.openAddToPlaylist)
  const downloadDir = useSettingsStore((s) => s.settings.downloadDir)
  const tasks = useDownloadsStore((s) => s.tasks)
  const navigate = useAppStore((s) => s.navigate)
  const mobile = isMobileApp()

  const [scanning, setScanning] = useState(false)
  const [progress, setProgress] = useState<LocalScanProgress | null>(null)
  const [filter, setFilter] = useState('')
  const [sort, setSort] = useState<SortKey>('default')
  const [selectionMode, setSelectionMode] = useState(false)
  const [cleanupOpen, setCleanupOpen] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  useAutoEnrichLocalTracks(localTracks)

  const allFolders = useMemo(
    () => Array.from(new Set([downloadDir, ...localFolders].filter(Boolean))),
    [downloadDir, localFolders]
  )
  const allFoldersRef = useRef(allFolders)
  allFoldersRef.current = allFolders
  const localFilesRef = useRef(localFiles)
  localFilesRef.current = localFiles
  const scanningRef = useRef(false)
  const autoScannedRef = useRef(false)

  const runScan = async (folders = allFoldersRef.current, files = localFilesRef.current) => {
    if (scanningRef.current) return
    scanningRef.current = true
    setScanning(true)
    setProgress({ current: 0, total: 0, file: '' })
    try {
      const res = await window.pulque.local.scan(mobile ? [] : folders, mobile ? [] : files)
      setLocalTracks(res.tracks, Date.now())
      toast.success(
        '扫描完成',
        `共找到 ${res.tracks.length} 首歌曲${res.skipped ? `，跳过 ${res.skipped} 个无效文件` : ''}`
      )
    } catch (err) {
      toast.error('扫描本地音乐失败', safeError(err))
    } finally {
      scanningRef.current = false
      setScanning(false)
      setProgress(null)
    }
  }
  const runScanRef = useRef(runScan)
  runScanRef.current = runScan

  useEffect(() => {
    const off = window.pulque.local.onProgress((p) => setProgress(p))
    const onRescan = () => {
      runScanRef.current().catch(() => undefined)
    }
    window.addEventListener('pulque:rescan-local', onRescan)
    return () => {
      off()
      window.removeEventListener('pulque:rescan-local', onRescan)
    }
  }, [])

  useEffect(() => {
    if (autoScannedRef.current) return
    autoScannedRef.current = true
    if (!lastScanAt && !scanningRef.current) {
      runScanRef.current().catch(() => undefined)
    }
  }, [lastScanAt])

  const addFolder = async () => {
    const dirs = await window.pulque.local.addFolderDialog()
    if (!dirs.length) return
    dirs.forEach((d) => addLocalFolder(d))
    const next = Array.from(new Set([...allFoldersRef.current, ...dirs]))
    await runScan(next, localFilesRef.current)
  }

  const addFiles = async () => {
    const files = await window.pulque.local.addFilesDialog()
    if (!files.length) return
    addLocalFiles(files)
    const nextFiles = Array.from(new Set([...localFilesRef.current, ...files]))
    await runScan(allFoldersRef.current, nextFiles)
  }

  const removeFolder = async (folder: string) => {
    removeLocalFolder(folder)
    const next = allFoldersRef.current.filter((f) => f !== folder)
    await runScan(next, localFilesRef.current)
  }

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase()
    let list = localTracks
    if (q) {
      list = list.filter(
        (t) =>
          t.name.toLowerCase().includes(q) ||
          t.artist.join(' ').toLowerCase().includes(q) ||
          t.album.toLowerCase().includes(q) ||
          (t.fileName || '').toLowerCase().includes(q)
      )
    }
    const sorted = [...list]
    if (sort === 'title') sorted.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    else if (sort === 'artist') sorted.sort((a, b) => a.artist.join('/').localeCompare(b.artist.join('/'), 'zh-CN'))
    else if (sort === 'duration') sorted.sort((a, b) => (b.duration || 0) - (a.duration || 0))
    else if (sort === 'recent') sorted.sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0))
    return sorted
  }, [localTracks, filter, sort])

  useEffect(() => {
    setSelected(new Set())
  }, [filter, sort])

  const selectedTracks = useMemo(() => filtered.filter((t) => selected.has(trackSelectKey(t))), [filtered, selected])
  const allSelected = filtered.length > 0 && filtered.every((t) => selected.has(trackSelectKey(t)))
  const someSelected = filtered.some((t) => selected.has(trackSelectKey(t)))

  const exitSelection = () => {
    setSelectionMode(false)
    setSelected(new Set())
  }

  const toggleAll = () => {
    if (allSelected) setSelected(new Set())
    else setSelected(new Set(filtered.map((t) => trackSelectKey(t))))
  }

  const batchRemoveFromList = () => {
    if (!selectedTracks.length) return
    selectedTracks.forEach((t) => removeLocalTrack(t.id))
    toast.success(`已从列表移除 ${selectedTracks.length} 首歌曲`, '重新扫描可恢复文件夹中的歌曲')
    exitSelection()
  }

  const batchDeleteFiles = async () => {
    if (!selectedTracks.length) return
    const ok = window.confirm(
      `确定永久删除选中的 ${selectedTracks.length} 个本地音频文件吗？\n文件将从磁盘删除，无法恢复；同时会移除同名 .lrc 歌词文件。`
    )
    if (!ok) return
    try {
      const paths = selectedTracks.map((t) => t.filePath).filter(Boolean) as string[]
      const res = await window.pulque.local.deleteFiles(paths)
      if (res.needPermission) {
        toast.warning('需要授予「所有文件访问权限」', '请在系统设置中开启后重试删除')
        return
      }
      const failedSet = new Set(res.failed)
      const removed = selectedTracks.filter((t) => !t.filePath || !failedSet.has(t.filePath))
      const removedIds = new Set(removed.map((t) => t.id))
      removed.forEach((t) => removeLocalTrack(t.id, true))
      const player = usePlayerStore.getState()
      if (player.currentTrack && player.currentTrack.source === 'local' && removedIds.has(player.currentTrack.id)) {
        player.stop()
      }
      const tasks = useDownloadsStore.getState().tasks
      for (const task of tasks) {
        if (task.filePath && paths.includes(task.filePath) && !failedSet.has(task.filePath)) {
          await useDownloadsStore.getState().remove(task.id, false).catch(() => undefined)
        }
      }
      if (res.failed.length) {
        toast.warning(`已删除 ${res.deleted} 个文件`, `${res.failed.length} 个文件删除失败，可能已被移动或占用`)
      } else {
        toast.success(`已删除 ${res.deleted} 个本地文件`)
      }
      exitSelection()
    } catch (err) {
      toast.error('批量删除文件失败', safeError(err))
    }
  }

  const batchLike = () => {
    if (!selectedTracks.length) return
    const pending = selectedTracks.filter((t) => !isFavoriteTrack(favorites, t))
    const added = addFavorites(pending)
    if (added > 0) toast.success(`已添加 ${added} 首到我喜欢`)
    else toast.info('选中的歌曲都已经在「我喜欢」中')
  }

  const stats = useMemo(() => {
    let duration = 0
    let size = 0
    for (const t of localTracks) {
      duration += t.duration || 0
      size += t.size || 0
    }
    return { count: localTracks.length, duration, size }
  }, [localTracks])

  const hasNewDownloads = tasks.some(
    (t) => t.status === 'completed' && t.completedAt && t.completedAt > (lastScanAt || 0)
  )

  const progressPct = progress && progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0

  return (
    <div className="page local-page">
      <div className="page-head">
        <div>
          <h1 className="page-title">本地音乐</h1>
          <p className="page-subtitle">{mobile ? '扫描并播放手机里的音乐文件，支持 MP3、FLAC、M4A、OGG、WAV 等格式' : '扫描并播放电脑里的音乐文件，支持 MP3、FLAC、M4A、OGG、WAV 等格式'}</p>
        </div>
        <div className="page-head-actions">
          {!mobile && (
            <>
              <button type="button" className="btn btn-secondary" onClick={() => addFolder().catch(() => undefined)} disabled={scanning}>
                <FolderPlus size={16} />
                添加文件夹
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => addFiles().catch(() => undefined)} disabled={scanning}>
                <FileAudio size={16} />
                添加文件
              </button>
            </>
          )}
          <button type="button" className="btn btn-secondary" onClick={() => setCleanupOpen(true)} disabled={!localTracks.length}>
            <ListChecks size={16} />
            体检清理
          </button>
          <button type="button" className="btn btn-primary" onClick={() => runScan().catch(() => undefined)} disabled={scanning}>
            {scanning ? <Loader2 size={16} className="spin" /> : <RefreshCw size={16} />}
            {scanning ? '扫描中…' : mobile ? '扫描手机音乐' : '重新扫描'}
          </button>
        </div>
      </div>

      <div className="local-stats">
        <div className="stat-card">
          <div className="stat-icon">
            <Music2 size={20} />
          </div>
          <div>
            <div className="stat-value">{stats.count}</div>
            <div className="stat-label">首本地歌曲</div>
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-icon">
            <Clock size={20} />
          </div>
          <div>
            <div className="stat-value">{formatDuration(stats.duration)}</div>
            <div className="stat-label">总播放时长</div>
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-icon">
            <HardDrive size={20} />
          </div>
          <div>
            <div className="stat-value">{formatBytes(stats.size)}</div>
            <div className="stat-label">占用磁盘空间</div>
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-icon">
            <FolderOpen size={20} />
          </div>
          <div>
            <div className="stat-value">{allFolders.length}</div>
            <div className="stat-label">个扫描目录</div>
          </div>
        </div>
      </div>

      {hasNewDownloads && !scanning && (
        <div className="local-banner">
          <div className="local-banner-text">
            <DownloadBadge />
            <span>检测到新下载完成的歌曲，刷新后即可在本地音乐中看到。</span>
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => runScan().catch(() => undefined)}>
            <RefreshCw size={14} />
            立即刷新
          </button>
        </div>
      )}

      {scanning && (
        <div className="scan-progress">
          <div className="scan-progress-head">
            <span>
              <Loader2 size={15} className="spin" />
              {progress?.total ? `正在扫描 ${progress.current} / ${progress.total}` : '正在准备扫描…'}
            </span>
            <strong>{progressPct}%</strong>
          </div>
          <div className="scan-progress-bar">
            <span style={{ width: `${progressPct}%` }} />
          </div>
          {progress?.file && <div className="scan-progress-file">{progress.file}</div>}
        </div>
      )}

      {!mobile && (
      <div className="folder-chips">
        {downloadDir && (
          <span className="folder-chip pinned" title={downloadDir}>
            <FolderOpen size={14} />
            <span className="folder-chip-name">下载目录</span>
            <em>{downloadDir}</em>
          </span>
        )}
        {localFolders.map((folder) => (
          <span key={folder} className="folder-chip" title={folder}>
            <FolderOpen size={14} />
            <em>{folder}</em>
            <button
              type="button"
              onClick={() => removeFolder(folder).catch(() => undefined)}
              title="移除扫描目录（不会删除文件）"
              aria-label="移除扫描目录"
              disabled={scanning}
            >
              <X size={13} />
            </button>
          </span>
        ))}
        <button type="button" className="folder-chip add" onClick={() => addFolder().catch(() => undefined)} disabled={scanning}>
          <Plus size={14} />
          添加目录
        </button>
      </div>
      )}

      {localTracks.length === 0 && !scanning ? (
        <EmptyState
          icon={<FolderOpen size={32} />}
          title="还没有本地音乐"
          description={mobile ? '点击「扫描手机音乐」查找设备里的音频文件；下载完成的歌曲也会自动出现在这里。' : '添加你存放音乐的文件夹，或直接把音乐文件拖进窗口。下载完成的歌曲也会自动出现在这里。'}
          action={
            mobile ? (
              <button type="button" className="btn btn-primary" onClick={() => runScan().catch(() => undefined)}>
                <RefreshCw size={16} />
                扫描手机音乐
              </button>
            ) : (
              <div style={{ display: 'flex', gap: 10 }}>
                <button type="button" className="btn btn-primary" onClick={() => addFolder().catch(() => undefined)}>
                  <FolderPlus size={16} />
                  添加文件夹
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => addFiles().catch(() => undefined)}>
                  <FileAudio size={16} />
                  添加文件
                </button>
              </div>
            )
          }
        />
      ) : (
        <>
          <div className="list-toolbar">
            <div className="list-toolbar-title">
              <h2>本地曲库</h2>
              <span>{filter.trim() ? `筛选出 ${filtered.length} 首` : `共 ${localTracks.length} 首`}</span>
            </div>
            <div className="list-toolbar-right">
              {!selectionMode && (
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSelectionMode(true)}>
                  <ListChecks size={15} />
                  批量管理
                </button>
              )}
              <div className="list-filter">
                <Search size={15} />
                <input
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder="搜索本地歌曲、歌手或专辑"
                  aria-label="搜索本地歌曲"
                />
                {filter && (
                  <button type="button" className="list-filter-clear" onClick={() => setFilter('')} aria-label="清空搜索">
                    ×
                  </button>
                )}
              </div>
              <select className="select-control" value={sort} onChange={(e) => setSort(e.target.value as SortKey)} aria-label="排序方式">
                <option value="default">默认排序</option>
                <option value="title">按歌名</option>
                <option value="artist">按歌手</option>
                <option value="duration">按时长</option>
                <option value="recent">按修改时间</option>
              </select>
            </div>
          </div>
          <TrackList
            tracks={filtered}
            list={filtered}
            showAlbum
            showSource={false}
            selectionMode={selectionMode}
            selectedKeys={selected}
            onToggleSelect={(key, isSelected) => {
              setSelected((prev) => {
                const next = new Set(prev)
                if (isSelected) next.add(key)
                else next.delete(key)
                return next
              })
            }}
            onToggleAll={toggleAll}
            onRemove={(track) => {
              removeLocalTrack(track.id)
              toast.success('已从列表移除', track.name)
            }}
            removeLabel="从列表移除"
            emptyText="没有匹配的本地歌曲"
            emptyHint="换个关键词，或重新扫描本地曲库"
          />
          {selectionMode && (
            <BatchBar
              count={selectedTracks.length}
              total={filtered.length}
              allSelected={allSelected}
              someSelected={someSelected}
              onToggleAll={toggleAll}
              onExit={exitSelection}
              actions={[
                {
                  key: 'playlist',
                  label: '添加到歌单',
                  icon: <FolderPlus size={15} />,
                  onClick: () => openAddToPlaylist(selectedTracks)
                },
                {
                  key: 'like',
                  label: '喜欢',
                  icon: <Heart size={15} />,
                  onClick: batchLike
                },
                {
                  key: 'remove',
                  label: '从列表移除',
                  icon: <ListX size={15} />,
                  onClick: batchRemoveFromList
                },
                {
                  key: 'delete',
                  label: '删除文件',
                  icon: <Trash2 size={15} />,
                  danger: true,
                  onClick: () => batchDeleteFiles().catch(() => undefined)
                }
              ]}
            />
          )}
        </>
      )}
      <LocalCleanupSheet open={cleanupOpen} onClose={() => setCleanupOpen(false)} />
    </div>
  )
}

function DownloadBadge() {
  return (
    <span className="local-banner-icon">
      <Music2 size={16} />
    </span>
  )
}
