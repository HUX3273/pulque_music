import { useEffect, useMemo, useRef, useState } from 'react'
import type { LocalScanProgress, Track } from '@shared/types'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { useDownloadsStore } from '@/store/downloads'
import { toast } from '@/store/toast'
import { formatBytes, formatDuration, safeError } from '@/lib/utils'
import { useAutoEnrichLocalTracks } from '@/lib/useAutoEnrichLocalTracks'
import { MobileQqHeader } from '@/components/MobileQqHeader'
import { LocatePlayingButton } from '@/components/LocatePlayingButton'
import { LocalCleanupSheet } from '@/components/LocalCleanupSheet'
import { MobileSortSheet, type MobileSortOption } from '@/components/MobileSortSheet'
import { FolderOpen, Plus, X } from 'lucide-react'
import {
  QqAddPlaylist,
  QqCheckList,
  QqDiamond,
  QqDownload,
  QqFilter,
  QqHeadphones,
  QqHeart,
  QqMore,
  QqNote,
  QqPauseBars,
  QqPlay,
  QqRefresh,
  QqSearch,
  QqSort,
  QqTarget
} from '@/components/QqIcons'
import { isFavoriteTrack, findLocalTrackForOnline, buildFavoriteLookup, isFavoriteInLookup } from '@/lib/localSync'

type SortKey = 'default' | 'title' | 'artist' | 'duration' | 'mtime' | 'size' | 'plays'

const LOCAL_SORT_OPTIONS: MobileSortOption[] = [
  { key: 'default', label: '默认排序', hint: '按扫描结果当前顺序显示' },
  { key: 'mtime', label: '下载 / 编辑时间', hint: '最新下载或修改的文件排在前面' },
  { key: 'title', label: '按歌名排序', hint: 'A → Z / 拼音顺序' },
  { key: 'artist', label: '按歌手排序', hint: '同一歌手的歌曲排在一起' },
  { key: 'duration', label: '按时长排序', hint: '时长从短到长' },
  { key: 'size', label: '按文件大小', hint: '文件从大到小' },
  { key: 'plays', label: '按播放次数', hint: '播放次数最多的歌曲排在前面' }
]

function folderLabel(uri: string): string {
  try {
    const seg = decodeURIComponent((uri || '').split('/').pop() || '')
    const idx = seg.indexOf(':')
    const rel = idx >= 0 ? seg.slice(idx + 1) : seg
    const parts = rel.split('/').filter(Boolean)
    return parts[parts.length - 1] || '存储根目录'
  } catch {
    return '已选文件夹'
  }
}

function trackKey(t: Track): string {
  return `${t.source}:${t.id}`
}

export function MobileLocalPage() {
  const navigate = useAppStore((s) => s.navigate)
  const openAddToPlaylist = useAppStore((s) => s.openAddToPlaylist)
  const openContextMenu = useAppStore((s) => s.openContextMenu)
  const localTracks = useLibraryStore((s) => s.localTracks)
  const localFolders = useLibraryStore((s) => s.localFolders)
  const addLocalFolder = useLibraryStore((s) => s.addLocalFolder)
  const removeLocalFolder = useLibraryStore((s) => s.removeLocalFolder)
  const lastScanAt = useLibraryStore((s) => s.lastScanAt)
  const setLocalTracks = useLibraryStore((s) => s.setLocalTracks)
  const removeLocalTrack = useLibraryStore((s) => s.removeLocalTrack)
  const enrichLocalTrack = useLibraryStore((s) => s.enrichLocalTrack)
  const favorites = useLibraryStore((s) => s.favorites)
  const history = useLibraryStore((s) => s.history)
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite)
  const playAll = usePlayerStore((s) => s.playAll)
  const playTrack = usePlayerStore((s) => s.playTrack)
  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const tasks = useDownloadsStore((s) => s.tasks)
  useAutoEnrichLocalTracks(localTracks)

  const [scanning, setScanning] = useState(false)
  const [progress, setProgress] = useState<LocalScanProgress | null>(null)
  const [sort, setSort] = useState<SortKey>('default')
  const [sortOpen, setSortOpen] = useState(false)
  const [filterOpen, setFilterOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const [selectionMode, setSelectionMode] = useState(false)
  const [cleanupOpen, setCleanupOpen] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [renderLimit, setRenderLimit] = useState(80)
  const loadMoreRef = useRef<HTMLDivElement | null>(null)
  const scanningRef = useRef(false)
  const autoScannedRef = useRef(false)
  const listRef = useRef<HTMLDivElement | null>(null)
  const foldersRef = useRef<string[]>(localFolders)
  foldersRef.current = localFolders

  const runScan = async (foldersOverride?: string[]) => {
    if (scanningRef.current) return
    scanningRef.current = true
    setScanning(true)
    setProgress({ current: 0, total: 0, file: '' })
    try {
      const folders = foldersOverride ?? foldersRef.current
      const res = await window.pulque.local.scan(folders, [])
      setLocalTracks(res.tracks, Date.now())
      const scope = folders.length ? `所选 ${folders.length} 个文件夹中` : ''
      toast.success('扫描完成', `${scope}共找到 ${res.tracks.length} 首歌曲${res.skipped ? `，跳过 ${res.skipped} 个无效文件` : ''}`)
    } catch (err) {
      toast.error('扫描本地音乐失败', safeError(err))
    } finally {
      scanningRef.current = false
      setScanning(false)
      setProgress(null)
    }
  }

  const pickFolder = async () => {
    try {
      const dirs = await window.pulque.local.addFolderDialog()
      if (!dirs.length) return
      const next = Array.from(new Set([...foldersRef.current, ...dirs]))
      dirs.forEach((d) => addLocalFolder(d))
      foldersRef.current = next
      await runScan(next)
    } catch (err) {
      toast.error('选择文件夹失败', safeError(err))
    }
  }

  const removeFolder = async (folder: string) => {
    removeLocalFolder(folder)
    const next = foldersRef.current.filter((f) => f !== folder)
    foldersRef.current = next
    await runScan(next)
  }

  const scanAllFolders = async () => {
    foldersRef.current.forEach((f) => removeLocalFolder(f))
    foldersRef.current = []
    await runScan([])
  }
  const runScanRef = useRef(runScan)
  runScanRef.current = runScan

  useEffect(() => {
    const off = window.pulque.local.onProgress((p) => setProgress(p))
    const onRescan = () => runScanRef.current().catch(() => undefined)
    window.addEventListener('pulque:rescan-local', onRescan)
    return () => {
      off()
      window.removeEventListener('pulque:rescan-local', onRescan)
    }
  }, [])

  useEffect(() => {
    if (autoScannedRef.current) return
    autoScannedRef.current = true
    if (!lastScanAt && !scanningRef.current) runScanRef.current().catch(() => undefined)
  }, [lastScanAt])

  const playCounts = useMemo(() => {
    const map = new Map<string, number>()
    for (const h of history) {
      const key = trackKey(h.track)
      map.set(key, (map.get(key) || 0) + (h.playCount || 1))
    }
    return map
  }, [history])

  const stats = useMemo(() => {
    let duration = 0
    let size = 0
    for (const t of localTracks) {
      duration += t.duration || 0
      size += t.size || 0
    }
    return { count: localTracks.length, duration, size }
  }, [localTracks])

  const visibleTracks = useMemo(() => {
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
    else if (sort === 'duration') sorted.sort((a, b) => (a.duration || 0) - (b.duration || 0))
    else if (sort === 'mtime') sorted.sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0))
    else if (sort === 'size') sorted.sort((a, b) => (b.size || 0) - (a.size || 0))
    else if (sort === 'plays') sorted.sort((a, b) => (playCounts.get(trackKey(b)) || 0) - (playCounts.get(trackKey(a)) || 0))
    return sorted
  }, [localTracks, filter, sort, playCounts])

  const shownTracks = useMemo(() => visibleTracks.slice(0, renderLimit), [visibleTracks, renderLimit])
  useEffect(() => {
    setRenderLimit(80)
  }, [filter, sort, localTracks])
  useEffect(() => {
    const el = loadMoreRef.current
    if (!el || renderLimit >= visibleTracks.length) return
    if (typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setRenderLimit((v) => Math.min(visibleTracks.length, v + 100))
        }
      },
      { rootMargin: '500px 0px' }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [renderLimit, visibleTracks.length])

  const selectedTracks = useMemo(() => localTracks.filter((t) => selected.has(trackKey(t))), [localTracks, selected])
  const favoriteLookup = useMemo(() => buildFavoriteLookup(favorites), [favorites])
  const pausedCount = tasks.filter((t) => t.status === 'paused').length
  const progressPct = progress && progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0

  const exitSelection = () => {
    setSelectionMode(false)
    setSelected(new Set())
  }

  const toggleSelect = (key: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const batchLike = () => {
    if (!selectedTracks.length) return
    let added = 0
    for (const t of selectedTracks) {
      if (!isFavoriteInLookup(favoriteLookup, t)) {
        toggleFavorite(t)
        added++
      }
    }
    toast.success(added ? `已添加 ${added} 首到我喜欢` : '选中的歌曲都已经在「我喜欢」中')
    exitSelection()
  }

  const deleteLocalFile = async (track: Track) => {
    if (!track.filePath) return
    const ok = window.confirm(`确定永久删除本地文件「${track.fileName || track.name}」吗？\n文件将从磁盘删除，无法恢复；同时会从歌单、喜欢与历史中移除。`)
    if (!ok) return
    try {
      const res = await window.pulque.local.deleteFiles([track.filePath])
      if (res.needPermission) {
        toast.warning('需要授予「所有文件访问权限」', '请在系统设置中开启后重试删除')
        return
      }
      if (res.failed.includes(track.filePath)) {
        toast.error('删除文件失败', '文件可能已被移动或占用')
        return
      }
      removeLocalTrack(track.id, true)
      const player = usePlayerStore.getState()
      if (player.currentTrack && player.currentTrack.source === 'local' && player.currentTrack.id === track.id) player.stop()
      for (const task of useDownloadsStore.getState().tasks) {
        if (task.filePath === track.filePath) await useDownloadsStore.getState().remove(task.id, false).catch(() => undefined)
      }
      toast.success('已删除本地文件', track.name)
    } catch (err) {
      toast.error('删除本地文件失败', safeError(err))
    }
  }

  const batchDelete = async () => {
    if (!selectedTracks.length) return
    const ok = window.confirm(`确定永久删除选中的 ${selectedTracks.length} 个本地音频文件吗？\n文件将从磁盘删除，无法恢复。`)
    if (!ok) return
    try {
      const paths = selectedTracks.map((t) => t.filePath).filter(Boolean) as string[]
      const res = await window.pulque.local.deleteFiles(paths)
      if (res.needPermission) {
        toast.warning('需要授予「所有文件访问权限」', '请在系统设置中开启后重试删除')
        return
      }
      const failed = new Set(res.failed)
      const removed = selectedTracks.filter((t) => !t.filePath || !failed.has(t.filePath))
      const removedIds = new Set(removed.map((t) => t.id))
      removed.forEach((t) => removeLocalTrack(t.id, true))
      const player = usePlayerStore.getState()
      if (player.currentTrack && player.currentTrack.source === 'local' && removedIds.has(player.currentTrack.id)) player.stop()
      toast.success(`已删除 ${removed.length} 个本地文件`)
      exitSelection()
    } catch (err) {
      toast.error('批量删除文件失败', safeError(err))
    }
  }

  const openTrackMenu = (e: React.MouseEvent, track: Track) => {
    e.stopPropagation()
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    openContextMenu({
      x: rect.right - 8,
      y: rect.bottom + 4,
      header: { title: track.name, subtitle: track.artist.join(' / '), cover: track.pic },
      items: [
        { id: 'play', label: '播放', icon: <QqPlay size={16} />, onClick: () => playTrack(track, visibleTracks).catch(() => undefined) },
        { id: 'add', label: '添加到歌单', icon: <QqAddPlaylist size={16} />, onClick: () => openAddToPlaylist([track]) },
        {
          id: 'like',
          label: isFavoriteInLookup(favoriteLookup, track) ? '取消喜欢' : '添加到我喜欢',
          icon: <QqHeart size={16} />,
          onClick: () => toggleFavorite(track)
        },
        {
          id: 'swap',
          label: '交换歌名 / 歌手',
          icon: <QqRefresh size={16} />,
          onClick: () => {
            const nextName = track.artist?.[0] || '未知歌曲'
            const nextArtist = [track.name || '未知歌手']
            enrichLocalTrack(track, { name: nextName, artist: nextArtist })
            toast.success('已交换歌名与歌手', `${nextName} - ${nextArtist[0]}`)
          }
        },
        { id: 'delete', label: '删除本地文件', icon: <QqDownload size={16} />, danger: true, onClick: () => deleteLocalFile(track).catch(() => undefined) }
      ]
    })
  }

  const locateTarget = useMemo(
    () =>
      currentTrack
        ? currentTrack.source === 'local'
          ? currentTrack
          : findLocalTrackForOnline(currentTrack, localTracks)
        : null,
    [currentTrack, localTracks]
  )

  const locatePlaying = () => {
    if (!locateTarget) {
      toast.info('当前歌曲不在本地列表中', currentTrack?.name)
      return
    }
    const key = trackKey(locateTarget)
    const scrollToTarget = () => {
      const rows = listRef.current?.querySelectorAll<HTMLElement>('.qq-local-row')
      let el: HTMLElement | null = null
      if (rows) {
        for (const row of Array.from(rows)) {
          if (row.dataset.trackKey === key) {
            el = row
            break
          }
        }
      }
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      else toast.info('当前歌曲不在当前列表中', locateTarget.name)
    }
    const index = visibleTracks.findIndex((t) => trackKey(t) === key)
    if (index >= renderLimit) {
      setRenderLimit(index + 60)
      window.requestAnimationFrame(() => window.requestAnimationFrame(scrollToTarget))
      return
    }
    scrollToTarget()
  }

  return (
    <div className="qq-subpage qq-local">
      <MobileQqHeader
        title={
          <span className="qq-local-title">本地歌曲</span>
        }
        right={
          <button type="button" className="qq-head-btn" onClick={() => navigate({ name: 'downloads' })} aria-label="下载管理">
            <QqMore size={24} />
          </button>
        }
      />

      {scanning && (
        <div className="qq-scan-bar">
          <span style={{ width: `${progressPct}%` }} />
        </div>
      )}

      <div className="qq-local-status" onClick={() => (pausedCount > 0 ? navigate({ name: 'downloads' }) : undefined)}>
        {pausedCount > 0 ? <QqPauseBars size={20} /> : <QqNote size={20} />}
        <span>
          {pausedCount > 0
            ? `${pausedCount} 首歌曲暂停下载`
            : scanning
              ? progress?.total
                ? `正在扫描 ${progress.current} / ${progress.total}`
                : '正在准备扫描本地音乐…'
              : stats.count ? `共 ${stats.count} 首本地歌曲 · ${formatDuration(stats.duration)}` : '尚未扫描本地音乐'}
        </span>
      </div>

      <div className="qq-local-tip">
        <div className="qq-local-tip-pill">
          <span className="qq-tip-ic"><QqDownload size={20} /></span>
          <span>{localFolders.length ? `仅扫描所选 ${localFolders.length} 个文件夹` : '扫描手机里的本地音乐'}</span>
          <button type="button" onClick={() => runScan().catch(() => undefined)} disabled={scanning}>
            {scanning ? '扫描中' : '扫描'}
          </button>
        </div>
        <button type="button" className="qq-local-search-btn" onClick={() => setFilterOpen((v) => !v)} aria-label="搜索本地歌曲">
          <QqSearch size={30} />
        </button>
      </div>

      <div className="qq-folder-bar">
        <button type="button" className={`qq-folder-chip${localFolders.length === 0 ? ' active' : ''}`} onClick={() => scanAllFolders().catch(() => undefined)} disabled={scanning}>
          <FolderOpen size={26} />
          <span>全部音乐</span>
        </button>
        {localFolders.map((folder) => (
          <div key={folder} className="qq-folder-chip active selected">
            <FolderOpen size={26} />
            <span>{folderLabel(folder)}</span>
            <button type="button" onClick={() => removeFolder(folder).catch(() => undefined)} disabled={scanning} aria-label="移除文件夹">
              <X size={22} />
            </button>
          </div>
        ))}
        <button type="button" className="qq-folder-chip add" onClick={() => pickFolder().catch(() => undefined)} disabled={scanning}>
          <Plus size={26} />
          <span>选择文件夹</span>
        </button>
      </div>

      {filterOpen && (
        <div className="qq-inline-filter">
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="搜索本地歌曲、歌手或专辑"
            autoFocus
          />
          {filter && <button type="button" onClick={() => setFilter('')}>清除</button>}
        </div>
      )}

      <div className="qq-local-banner">
        <span className="qq-local-banner-ic"><QqDiamond size={28} /></span>
        <div className="qq-local-banner-text">
          <strong>{stats.count} 首本地歌曲</strong>
          <span>支持 FLAC / MP3 / M4A / OGG · 占用 {formatBytes(stats.size)}</span>
        </div>
      </div>

      <div className="qq-play-toolbar">
        <button
          type="button"
          className="qq-play-all"
          disabled={!visibleTracks.length}
          onClick={() => playAll(visibleTracks, 0).catch(() => undefined)}
        >
          <span><QqPlay size={22} /></span>
          全部播放({visibleTracks.length})
        </button>
      </div>

      <div className="qq-control-row">
        <button type="button" className={`qq-control-pill${sort !== 'default' ? ' active' : ''}`} onClick={() => setSortOpen(true)}>
          <QqSort size={30} />
          <span>排序：{LOCAL_SORT_OPTIONS.find((o) => o.key === sort)?.label || '默认排序'}</span>
        </button>
        <button type="button" className={`qq-control-pill${filterOpen ? ' active' : ''}`} onClick={() => setFilterOpen((v) => !v)}>
          <QqFilter size={30} />
          <span>筛选</span>
        </button>
        <button type="button" className={`qq-control-pill${selectionMode ? ' active' : ''}`} onClick={() => (selectionMode ? exitSelection() : setSelectionMode(true))}>
          <QqCheckList size={30} />
          <span>{selectionMode ? '完成' : '多选'}</span>
        </button>
        <button type="button" className="qq-control-pill" onClick={() => setCleanupOpen(true)}>
          <QqRefresh size={30} />
          <span>体检清理</span>
        </button>
      </div>

      {selectionMode && (
        <div className="qq-select-bar">
          <span>已选 {selectedTracks.length} 首</span>
          <div>
            <button type="button" onClick={() => setSelected(new Set(visibleTracks.map(trackKey)))}>全选</button>
            <button type="button" onClick={() => setSelected(new Set())}>取消</button>
            <button type="button" onClick={batchLike} disabled={!selectedTracks.length}>喜欢</button>
            <button type="button" onClick={() => openAddToPlaylist(selectedTracks)} disabled={!selectedTracks.length}>歌单</button>
            <button type="button" className="danger" onClick={batchDelete} disabled={!selectedTracks.length}>删除</button>
          </div>
        </div>
      )}

      {visibleTracks.length === 0 && !scanning ? (
        <div className="qq-sub-empty">
          <QqDownload size={42} />
          <strong>{localTracks.length ? '没有匹配的本地歌曲' : '还没有本地音乐'}</strong>
          <span>{localTracks.length ? '换个关键词试试' : '扫描手机里的音频文件，下载完成的歌曲也会自动出现在这里'}</span>
          <button type="button" className="qq-empty-pill" onClick={() => runScan().catch(() => undefined)}>
            <QqRefresh size={16} /> 扫描手机音乐
          </button>
        </div>
      ) : (
        <div className="qq-local-list" ref={listRef}>
          {shownTracks.map((track) => {
            const key = trackKey(track)
            const playing = currentTrack?.source === track.source && currentTrack?.id === track.id
            const fav = isFavoriteInLookup(favoriteLookup, track)
            const checked = selected.has(key)
            const plays = playCounts.get(key) || 0
            return (
              <div
                key={key}
                data-track-key={key}
                className={`qq-track-row qq-local-row${playing ? ' playing' : ''}${checked ? ' selected' : ''}`}
                onClick={() => {
                  if (selectionMode) toggleSelect(key)
                  else playTrack(track, visibleTracks).catch(() => undefined)
                }}
              >
                {selectionMode && <span className={`qq-row-check${checked ? ' on' : ''}`}>{checked ? '✓' : ''}</span>}
                <div className="qq-row-body">
                  <div className="qq-row-title">
                    {track.name}
                    {track.lossless && <em className="qq-mini-badge hq">HQ</em>}
                  </div>
                  <div className="qq-row-sub">
                    <span>{track.artist.join(' / ') || '未知歌手'}</span>
                    {track.duration ? <em className="qq-row-dur">{formatDuration(track.duration)}</em> : null}
                    {plays > 0 && (
                      <span className="qq-row-plays">
                        <QqHeadphones size={16} /> {plays}
                      </span>
                    )}
                  </div>
                </div>
                {!selectionMode && (
                  <div className="qq-row-actions">
                    <button
                      type="button"
                      className={fav ? 'active like' : ''}
                      onClick={(e) => {
                        e.stopPropagation()
                        toggleFavorite(track)
                      }}
                      aria-label={fav ? '取消喜欢' : '喜欢'}
                    >
                      <QqHeart size={27} filled={fav} />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        openAddToPlaylist([track])
                      }}
                      aria-label="添加到歌单"
                    >
                      <QqAddPlaylist size={27} />
                    </button>
                    <button type="button" onClick={(e) => openTrackMenu(e, track)} aria-label="更多">
                      <QqMore size={27} />
                    </button>
                  </div>
                )}
              </div>
            )
          })}
          {renderLimit < visibleTracks.length && (
            <div className="qq-local-more" ref={loadMoreRef}>
              已显示 {shownTracks.length} / {visibleTracks.length} 首，继续滑动加载更多
            </div>
          )}
        </div>
      )}

      {locateTarget && <LocatePlayingButton onClick={locatePlaying} />}
      <MobileSortSheet
        open={sortOpen}
        title="本地排序方式"
        options={LOCAL_SORT_OPTIONS}
        value={sort}
        onSelect={(key) => setSort(key as SortKey)}
        onClose={() => setSortOpen(false)}
      />
      <LocalCleanupSheet open={cleanupOpen} onClose={() => setCleanupOpen(false)} />
    </div>
  )
}
