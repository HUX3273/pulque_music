import { useEffect, useMemo, useRef, useState } from 'react'
import type { LocalScanProgress, Track } from '@shared/types'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { useDownloadsStore } from '@/store/downloads'
import { useCloudMusicStore } from '@/store/cloudMusic'
import { toast } from '@/store/toast'
import { formatBytes, formatDuration, safeError } from '@/lib/utils'
import { cloudUploadPercent, formatCloudUploadSummary } from '@/lib/cloudUploadUx'
import { useAutoEnrichLocalTracks } from '@/lib/useAutoEnrichLocalTracks'
import { MobileQqHeader } from '@/components/MobileQqHeader'
import { Cover } from '@/components/Cover'
import { LocatePlayingButton } from '@/components/LocatePlayingButton'
import { LocalCleanupSheet } from '@/components/LocalCleanupSheet'
import { MobileSortSheet, type MobileSortOption } from '@/components/MobileSortSheet'
import { VirtualList, type VirtualListHandle } from '@/components/VirtualList'
import { FolderOpen, Image as ImageIcon, Loader2, Plus, Sparkles, X } from 'lucide-react'
import type { CoverCandidate } from '@shared/types'
import { effectiveCoverOverrideForTrack } from '@shared/songOverrides'
import {
  QqAddPlaylist,
  QqCheckList,
  QqChevronLeft,
  QqCloudCheck,
  QqCloudSync,
  QqCloudUpload,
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

function LocalCloudUploadBar() {
  const upload = useCloudMusicStore((s) => s.upload)
  if (!(upload.active || upload.done > 0 || upload.paused > 0)) return null
  const pct = cloudUploadPercent(upload)
  return (
    <div className="qq-cloud-upload-bar">
      {upload.active ? <QqCloudSync size={16} className="spin" /> : <QqCloudCheck size={16} />}
      <span>
        {upload.active
          ? `正在上传 ${Math.min(upload.done + 1, upload.total)} / ${upload.total}`
          : upload.paused > 0
            ? `上传已暂停：成功 ${Math.max(0, upload.done - upload.failed)} 首 · 剩余 ${upload.paused} 首未上传`
            : `云端上传完成：成功 ${Math.max(0, upload.done - upload.failed)} 首${upload.failed ? ` · 失败 ${upload.failed} 首` : ''}`}
      </span>
      <div className="bar">
        <span style={{ width: `${pct}%` }} />
      </div>
      <strong>
        {upload.active && upload.currentTotalBytes > 0
          ? `${formatBytes(upload.currentUploadedBytes)} / ${formatBytes(upload.currentTotalBytes)}`
          : `${pct}%`}
      </strong>
      {upload.active && (
        <button
          type="button"
          className="qq-cloud-upload-cancel"
          disabled={upload.cancelling}
          onClick={() => useCloudMusicStore.getState().cancelUpload().catch(() => undefined)}
        >
          {upload.cancelling ? '取消中…' : '取消'}
        </button>
      )}
    </div>
  )
}

export function MobileLocalPage() {
  const navigate = useAppStore((s) => s.navigate)
  const back = useAppStore((s) => s.back)
  const historyIndex = useAppStore((s) => s.historyIndex)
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
  const addFavorites = useLibraryStore((s) => s.addFavorites)
  const playAll = usePlayerStore((s) => s.playAll)
  const playTrack = usePlayerStore((s) => s.playTrack)
  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const tasks = useDownloadsStore((s) => s.tasks)
  const cloudIndex = useCloudMusicStore((s) => s.index)
  const cloudIsAdmin = useCloudMusicStore((s) => s.isAdmin)
  const cloudAvailable = useCloudMusicStore((s) => s.available)
  const cloudUploadActive = useCloudMusicStore((s) => s.upload.active)

  const [scanning, setScanning] = useState(false)
  const [pendingDeleteKeys, setPendingDeleteKeys] = useState<Set<string>>(() => new Set())
  const [progress, setProgress] = useState<LocalScanProgress | null>(null)
  const [sort, setSort] = useState<SortKey>('default')
  const [sortOpen, setSortOpen] = useState(false)
  const [manageOpen, setManageOpen] = useState(false)
  const [filterOpen, setFilterOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const [selectionMode, setSelectionMode] = useState(false)
  const [cleanupOpen, setCleanupOpen] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [matchingCovers, setMatchingCovers] = useState(false)
  const [matchProgress, setMatchProgress] = useState<{ done: number; total: number; matched: number } | null>(null)
  const listRef = useRef<VirtualListHandle | null>(null)
  const scanningRef = useRef(false)
  const silentScanRef = useRef(false)
  const lastSilentScanRef = useRef(0)
  const autoScannedRef = useRef(false)
  const foldersRef = useRef<string[]>(localFolders)
  foldersRef.current = localFolders

  // 删除确认后先把歌曲从当前页面乐观隐藏，原生删除/MediaStore 同步完成后再落入 store；
  // 这样即使真实设备上删除系统媒体库耗时较长，列表、计数和“全部播放”也能立刻刷新。
  // 若删除失败（例如缺少权限或文件被占用），finally 清除 pending key 后条目会自动恢复。
  const optimisticTracks = useMemo(
    () => (pendingDeleteKeys.size ? localTracks.filter((t) => !pendingDeleteKeys.has(trackKey(t))) : localTracks),
    [localTracks, pendingDeleteKeys]
  )
  useAutoEnrichLocalTracks(optimisticTracks)
  const updatePendingDelete = (keys: string[], pending: boolean) => {
    if (!keys.length) return
    setPendingDeleteKeys((prev) => {
      const next = new Set(prev)
      if (pending) keys.forEach((key) => next.add(key))
      else keys.forEach((key) => next.delete(key))
      return next
    })
  }

  const runScan = async (foldersOverride?: string[], options?: { silent?: boolean }) => {
    if (scanningRef.current) return
    const silent = Boolean(options?.silent)
    scanningRef.current = true
    silentScanRef.current = silent
    if (silent) lastSilentScanRef.current = Date.now()
    else {
      setScanning(true)
      setProgress({ current: 0, total: 0, file: '' })
    }
    try {
      const folders = foldersOverride ?? foldersRef.current
      const res = await window.pulque.local.scan(folders, [])
      const libState = useLibraryStore.getState()
      const prevTracks = libState.localTracks
      const prevIds = new Set(prevTracks.map((t) => `${t.filePath || ''}|${t.id}`))
      const sameSet =
        prevTracks.length === res.tracks.length &&
        res.tracks.every((t: Track) => prevIds.has(`${t.filePath || ''}|${t.id}`))
      const nextKeys = new Set(res.tracks.map((t: Track) => `${t.filePath || ''}|${t.id}`))
      const addedCount = res.tracks.filter((t: Track) => !prevIds.has(`${t.filePath || ''}|${t.id}`)).length
      const removedCount = prevTracks.filter((t: Track) => !nextKeys.has(`${t.filePath || ''}|${t.id}`)).length
      // 静默刷新且曲目集合未变化：不更新 lastScanAt，避免已加载的分页/列表被重置或闪动
      setLocalTracks(res.tracks, silent && sameSet ? libState.lastScanAt || Date.now() : Date.now())
      if (!silent) {
        const scope = folders.length ? `所选 ${folders.length} 个文件夹中` : ''
        const delta = `${addedCount ? `，新增 ${addedCount} 首` : ''}${removedCount ? `，移除 ${removedCount} 首` : ''}`
        toast.success('扫描完成', `${scope}共找到 ${res.tracks.length} 首歌曲${delta}${res.skipped ? `，跳过 ${res.skipped} 个无效文件` : ''}`)
      }
    } catch (err) {
      if (!silent) toast.error('扫描本地音乐失败', safeError(err))
    } finally {
      scanningRef.current = false
      silentScanRef.current = false
      if (!silent) {
        setScanning(false)
        setProgress(null)
      }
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
    const off = window.pulque.local.onProgress((p) => {
      if (!silentScanRef.current) setProgress(p)
    })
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
    const timer = window.setTimeout(() => {
      if (scanningRef.current) return
      // 文件监听已负责日常即时更新；仅在首次启动或距上次扫描较久时做一次静默校准
      const lastScan = useLibraryStore.getState().lastScanAt || 0
      if (useLibraryStore.getState().localTracks.length && Date.now() - lastScan < 60_000) return
      runScanRef.current(undefined, { silent: true }).catch(() => undefined)
    }, 300)
    return () => window.clearTimeout(timer)
    // 每次进入本地音乐页自动静默刷新新歌，无需用户手动点扫描
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const checkNow = () => {
      if (scanningRef.current || document.visibilityState !== 'visible') return
      // 触发原生层轻量签名对账：只比较 MediaStore 的 _ID/路径/大小/时长，不重扫整库标签。
      try {
        Promise.resolve((window.pulque.local as any).checkChanges?.()).catch(() => undefined)
      } catch {
        // ignore
      }
    }
    // 本地页可见期间低频轮询，异步写入/外部拷贝落盘后即使广播有延迟也能在数秒内自动出现
    const timer = window.setInterval(checkNow, 3500)
    window.addEventListener('focus', checkNow)
    document.addEventListener('visibilitychange', checkNow)
    checkNow()
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', checkNow)
      document.removeEventListener('visibilitychange', checkNow)
    }
  }, [])

  useEffect(() => {
    const refreshIfStale = () => {
      if (scanningRef.current) return
      // 已有 ContentObserver 增量监听，前台恢复只做低频兜底校准，避免频繁全量扫描
      if (Date.now() - lastSilentScanRef.current < 120_000) return
      const lastScan = useLibraryStore.getState().lastScanAt || 0
      if (Date.now() - lastScan < 60_000) return
      runScanRef.current(undefined, { silent: true }).catch(() => undefined)
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refreshIfStale()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pulque:native-foreground', refreshIfStale)
    window.addEventListener('focus', refreshIfStale)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pulque:native-foreground', refreshIfStale)
      window.removeEventListener('focus', refreshIfStale)
    }
  }, [])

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
    for (const t of optimisticTracks) {
      duration += t.duration || 0
      size += t.size || 0
    }
    return { count: optimisticTracks.length, duration, size }
  }, [optimisticTracks])

  const visibleTracks = useMemo(() => {
    const q = filter.trim().toLowerCase()
    let list = optimisticTracks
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
  }, [optimisticTracks, filter, sort, playCounts])

  const selectedTracks = useMemo(() => optimisticTracks.filter((t) => selected.has(trackKey(t))), [optimisticTracks, selected])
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
    const pending = selectedTracks.filter((t) => !isFavoriteInLookup(favoriteLookup, t))
    const added = addFavorites(pending)
    toast.success(added ? `已添加 ${added} 首到我喜欢` : '选中的歌曲都已经在「我喜欢」中')
    exitSelection()
  }

  const deleteLocalFile = async (track: Track) => {
    if (!track.filePath) return
    const ok = window.confirm(`确定永久删除本地文件「${track.fileName || track.name}」吗？\n文件将从磁盘删除，无法恢复；同时会从歌单、喜欢与历史中移除。`)
    if (!ok) return
    const pendingKey = trackKey(track)
    updatePendingDelete([pendingKey], true)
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
      for (const task of useDownloadsStore.getState().tasks) {
        if (task.filePath === track.filePath) await useDownloadsStore.getState().remove(task.id, false).catch(() => undefined)
      }
      toast.success('已删除本地文件', track.name)
    } catch (err) {
      toast.error('删除本地文件失败', safeError(err))
    } finally {
      updatePendingDelete([pendingKey], false)
    }
  }

  const batchDelete = async () => {    const targets = selectedTracks.slice()
    if (!targets.length) return
    const ok = window.confirm(`确定永久删除选中的 ${targets.length} 个本地音频文件吗？\n文件将从磁盘删除，无法恢复。`)
    if (!ok) return
    const pendingKeys = targets.map(trackKey)
    updatePendingDelete(pendingKeys, true)
    try {
      const paths = targets.map((t) => t.filePath).filter(Boolean) as string[]
      const res = await window.pulque.local.deleteFiles(paths)
      if (res.needPermission) {
        toast.warning('需要授予「所有文件访问权限」', '请在系统设置中开启后重试删除')
        return
      }
      const failed = new Set(res.failed)
      const removed = targets.filter((t) => !t.filePath || !failed.has(t.filePath))
      removed.forEach((t) => removeLocalTrack(t.id, true))
      toast.success(`已删除 ${removed.length} 个本地文件`)
      exitSelection()
    } catch (err) {
      toast.error('批量删除文件失败', safeError(err))
    } finally {
      updatePendingDelete(pendingKeys, false)
    }
  }

  /** 管理员手动把本地音频加密上传到自建云端曲库（不自动触发，仅用户明确点击时执行） */
  const uploadTracksToCloud = async (tracks: Track[], options?: { exitAfter?: boolean }) => {
    const targets = tracks.filter((t) => t.source === 'local' && Boolean(t.filePath))
    if (!targets.length) {
      toast.info('没有可上传的本地歌曲', '请选择已扫描到且带有本地文件路径的歌曲')
      return
    }
    if (!cloudAvailable) {
      toast.warning('自建云端曲库不可用', '请先登录云账号并确认当前账号具备云端曲库权限')
      return
    }
    if (!cloudIsAdmin) {
      toast.warning('仅管理员可上传', '当前云账号没有自建云端曲库上传权限')
      return
    }
    if (cloudUploadActive) {
      toast.info('正在上传中', '请等待当前上传任务完成')
      return
    }
    try {
      const summary = await useCloudMusicStore.getState().uploadTracks(targets)
      const notice = formatCloudUploadSummary(summary)
      if (notice.level === 'success') toast.success(notice.title, notice.body)
      else if (notice.level === 'info') toast.info(notice.title, notice.body)
      else toast.warning(notice.title, notice.body)
      if (options?.exitAfter && summary.failed === 0 && summary.paused === 0) exitSelection()
    } catch (err) {
      toast.error('上传到云端曲库失败', safeError(err))
    }
  }

  /** 一键为本地歌曲匹配多源里评分/分辨率最高的封面，并写入可跨端同步的封面覆盖 */
  const matchBestCovers = async () => {
    if (matchingCovers) return
    if (!localTracks.length) {
      toast.info('还没有本地音乐', '请先扫描手机里的本地歌曲')
      return
    }
    const api = window.pulque.api as any
    if (typeof api.coverCandidates !== 'function') {
      toast.info('当前设备暂不支持封面匹配')
      return
    }
    setMatchingCovers(true)
    const targets = localTracks.slice()
    setMatchProgress({ done: 0, total: targets.length, matched: 0 })
    let matched = 0
    let skipped = 0
    let failed = 0
    let cursor = 0
    const resolutionScore = (c: CoverCandidate): number => {
      const text = String(c.resolution || '')
      const m = text.match(/(\d{2,4})\s*[x×*]\s*(\d{2,4})/) || text.match(/(\d{3,4})/)
      if (!m) return 0
      return Math.max(Number(m[1] || 0), Number(m[2] || m[1] || 0))
    }
    const pickBest = (list: CoverCandidate[], track: Track): CoverCandidate | null => {
      const own = track.pic || ''
      const valid = (Array.isArray(list) ? list : []).filter(
        (c) => c && c.url && c.source !== 'current' && c.url !== own && !c.url.startsWith('data:')
      )
      if (!valid.length) return null
      valid.sort((a, b) => {
        const diff = resolutionScore(b) - resolutionScore(a)
        if (Math.abs(diff) >= 100) return diff
        return (b.score || 0) - (a.score || 0)
      })
      return valid[0]
    }
    const worker = async () => {
      while (cursor < targets.length) {
        const track = targets[cursor++]
        try {
          // 已有用户手动指定的封面不覆盖
          const libState = useLibraryStore.getState()
          if (effectiveCoverOverrideForTrack(track, libState.coverOverrides, libState.sourceOverrides)?.url) {
            skipped += 1
          } else {
            const list: CoverCandidate[] = await api.coverCandidates(track, 1000)
            const best = pickBest(list, track)
            if (!best) {
              skipped += 1
            } else {
              useLibraryStore.getState().setCoverOverride(track, {
                url: best.url,
                sourceLabel: best.sourceLabel || best.source,
                manual: false
              })
              matched += 1
            }
          }
        } catch {
          failed += 1
        }
        const done = matched + skipped + failed
        if (done % 3 === 0 || done === targets.length) {
          setMatchProgress({ done, total: targets.length, matched })
        }
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(3, targets.length) }, () => worker()))
      setMatchProgress({ done: targets.length, total: targets.length, matched })
      if (matched > 0) {
        toast.success('已匹配最高质量封面', `更新 ${matched} 首 · 跳过 ${skipped} 首${failed ? ` · 失败 ${failed} 首` : ''}`)
      } else {
        toast.info('没有找到更高质量的封面', `已检查 ${targets.length} 首，跳过 ${skipped} 首${failed ? `，失败 ${failed} 首` : ''}`)
      }
    } finally {
      setMatchingCovers(false)
      window.setTimeout(() => setMatchProgress(null), 2600)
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
        ...(cloudIsAdmin && cloudAvailable
          ? [
              {
                id: 'cloud-upload',
                label: cloudIndex?.find(track) ? '检查并更新云端音源（同内容自动去重）' : '上传到自建云端曲库',
                icon: <QqCloudUpload size={16} />,
                onClick: () => uploadTracksToCloud([track]).catch(() => undefined)
              }
            ]
          : []),
        { id: 'cloud-library', label: '管理自建云端曲库', icon: <QqCloudCheck size={16} />, onClick: () => navigate({ name: 'cloud-library' }) },
        { id: 'delete', label: '删除本地文件', icon: <QqDownload size={16} />, danger: true, onClick: () => deleteLocalFile(track).catch(() => undefined) }
      ]
    })
  }

  const locateTarget = useMemo(
    () =>
      currentTrack
        ? currentTrack.source === 'local'
          ? currentTrack
          : findLocalTrackForOnline(currentTrack, optimisticTracks)
        : null,
    [currentTrack, optimisticTracks]
  )

  const locatePlaying = () => {
    if (!locateTarget) {
      toast.info('当前歌曲不在本地列表中', currentTrack?.name)
      return
    }
    const key = trackKey(locateTarget)
    const index = visibleTracks.findIndex((t) => trackKey(t) === key)
    if (index < 0) {
      toast.info('当前歌曲不在当前列表中', locateTarget.name)
      return
    }
    listRef.current?.scrollToIndex(index, { align: 'center', behavior: 'smooth' })
  }

  const handleBack = () => {
    if (historyIndex > 0) back()
    else navigate({ name: 'home' })
  }

  const manageOptions: MobileSortOption[] = [
    { key: 'scan-all', label: '扫描全部音乐', hint: '重新扫描手机里的全部音频文件' },
    { key: 'match-covers', label: '一键匹配最高质量封面', hint: '自动检索多平台高清封面并应用（保留已手动指定的封面）' },
    { key: 'pick-folder', label: '选择指定文件夹', hint: '只扫描你选择的文件夹' },
    { key: 'cleanup', label: '本地音乐体检清理', hint: '检查试听片段、低码率、小文件与重复歌曲' },
    { key: 'cloud-library', label: '自建云端曲库', hint: cloudIsAdmin ? '管理员手动上传本地音乐到云端，跨端播放优先使用云端音源' : '查看自建云端曲库与云端缓存' },
    { key: 'downloads', label: '下载管理', hint: '查看正在下载与已完成的任务' },
    ...localFolders.map((folder, idx) => ({
      key: `folder:${idx}`,
      label: `已选文件夹：${folderLabel(folder)}`,
      hint: '点击移除该文件夹并重新扫描'
    }))
  ]

  const onManageSelect = (key: string) => {
    if (key === 'scan-all') scanAllFolders().catch(() => undefined)
    else if (key === 'match-covers') setManageOpen(false), matchBestCovers().catch(() => undefined)
    else if (key === 'pick-folder') pickFolder().catch(() => undefined)
    else if (key === 'cleanup') setCleanupOpen(true)
    else if (key === 'cloud-library') {
      setManageOpen(false)
      navigate({ name: 'cloud-library' })
    }
    else if (key === 'downloads') navigate({ name: 'downloads' })
    else if (key.startsWith('folder:')) {
      const idx = Number(key.slice(7))
      const folder = localFolders[idx]
      if (folder) removeFolder(folder).catch(() => undefined)
    }
  }

  return (
    <div className="qq-subpage qq-local qq-ref-page">
      <header className="qq-ref-header qq-local-header">
        <button type="button" className="qq-ref-back" onClick={handleBack} aria-label="返回">
          <QqChevronLeft size={28} />
        </button>
        <button type="button" className="qq-ref-title-btn" onClick={() => setManageOpen(true)}>
          本地歌曲
          <i className="qq-ref-caret" />
        </button>
        <span className="qq-ref-divider" />
        <button type="button" className="qq-ref-top-tab" onClick={() => toast.info('本地视频', '当前版本暂未收录本地视频')}>视频</button>
        <button type="button" className="qq-ref-top-tab" onClick={() => toast.info('本地节目', '当前版本暂未收录本地节目')}>节目</button>
        <button type="button" className="qq-ref-more" onClick={() => setManageOpen(true)} aria-label="更多">
          <QqMore size={26} />
        </button>
      </header>

      {scanning && (
        <div className="qq-scan-bar">
          <span style={{ width: `${progressPct}%` }} />
        </div>
      )}

      <div className="qq-local-status-row">
        <div className="qq-local-status" onClick={() => (pausedCount > 0 ? navigate({ name: 'downloads' }) : undefined)}>
          {pausedCount > 0 ? <QqPauseBars size={26} /> : <QqNote size={26} />}
          <span>
            {pausedCount > 0
              ? `${pausedCount} 首歌曲暂停下载`
              : scanning
                ? progress?.total
                  ? `正在扫描 ${progress.current} / ${progress.total}`
                  : '正在准备扫描本地音乐…'
                : stats.count
                  ? `共 ${stats.count} 首本地歌曲 · ${formatDuration(stats.duration)}`
                  : '尚未扫描本地音乐'}
          </span>
        </div>
        <button
          type="button"
          className="qq-local-rescan-btn"
          onClick={() => {
            if (scanning) return
            runScan().catch(() => undefined)
          }}
          disabled={scanning}
          aria-label="重新扫描本地音乐"
        >
          {scanning ? <Loader2 size={17} className="spin" /> : <QqRefresh size={18} />}
          <span>{scanning ? '扫描中…' : '重新扫描'}</span>
        </button>
      </div>

      <div className="qq-local-tip">
        <div className="qq-local-tip-pill">
          <span className="qq-tip-ic"><QqDownload size={20} /></span>
          <span>{localFolders.length ? `仅扫描所选 ${localFolders.length} 个文件夹` : stats.count ? '本地文件太多？帮你一键管理' : '扫描手机里的本地音乐'}</span>
          <button
            type="button"
            onClick={() => {
              if (scanning) return
              if (stats.count > 0) setCleanupOpen(true)
              else runScan().catch(() => undefined)
            }}
            disabled={scanning}
          >
            {scanning ? '扫描中' : stats.count > 0 ? '去看看' : '扫描'}
          </button>
        </div>
        <button type="button" className="qq-local-search-btn" onClick={() => setFilterOpen((v) => !v)} aria-label="搜索本地歌曲">
          <QqSearch size={30} />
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

      <div className="qq-ref-toolbar">
        <button
          type="button"
          className="qq-ref-playall"
          disabled={!visibleTracks.length}
          onClick={() => playAll(visibleTracks, 0).catch(() => undefined)}
        >
          <span><QqPlay size={22} /></span>
          <strong>全部播放({visibleTracks.length})</strong>
        </button>
        <div className="qq-ref-toolbar-icons">
          <button type="button" className={filterOpen ? 'active' : ''} onClick={() => setFilterOpen((v) => !v)} aria-label="筛选"><QqFilter size={30} /></button>
          <button type="button" className={sort !== 'default' ? 'active' : ''} onClick={() => setSortOpen(true)} aria-label="排序"><QqSort size={30} /></button>
          <button
            type="button"
            className={matchingCovers ? 'active' : ''}
            disabled={matchingCovers || !localTracks.length}
            onClick={() => matchBestCovers().catch(() => undefined)}
            aria-label="一键匹配最高质量封面"
            title="一键匹配最高质量封面"
          >
            {matchingCovers ? <Loader2 size={26} className="spin" /> : <ImageIcon size={27} />}
          </button>
          <button type="button" onClick={() => setCleanupOpen(true)} aria-label="体检清理" title="体检清理"><Sparkles size={26} /></button>
          <button
            type="button"
            onClick={() => navigate({ name: 'cloud-library' })}
            aria-label="自建云端曲库"
            title="自建云端曲库"
          >
            <QqCloudCheck size={29} />
          </button>
          <button type="button" className={selectionMode ? 'active' : ''} onClick={() => (selectionMode ? exitSelection() : setSelectionMode(true))} aria-label="多选"><QqCheckList size={30} /></button>
        </div>
      </div>

      <LocalCloudUploadBar />

      {(matchingCovers || matchProgress) && (
        <div className="qq-local-cover-progress">
          <ImageIcon size={16} />
          <span>
            {matchingCovers
              ? `正在匹配最高质量封面 ${matchProgress?.done || 0} / ${matchProgress?.total || localTracks.length} · 已更新 ${matchProgress?.matched || 0} 首`
              : `封面匹配完成：更新 ${matchProgress?.matched || 0} 首 / 共 ${matchProgress?.total || 0} 首`}
          </span>
        </div>
      )}

      {selectionMode && (
        <div className="qq-select-bar">
          <span>已选 {selectedTracks.length} 首</span>
          <div>
            <button type="button" onClick={() => setSelected(new Set(visibleTracks.map(trackKey)))}>全选</button>
            <button type="button" onClick={() => setSelected(new Set())}>取消</button>
            <button type="button" onClick={batchLike} disabled={!selectedTracks.length}>喜欢</button>
            <button type="button" onClick={() => openAddToPlaylist(selectedTracks)} disabled={!selectedTracks.length}>歌单</button>
            {cloudIsAdmin && cloudAvailable && (
              <button
                type="button"
                onClick={() => uploadTracksToCloud(selectedTracks, { exitAfter: true }).catch(() => undefined)}
                disabled={!selectedTracks.length || cloudUploadActive}
              >
                {cloudUploadActive ? '上传中…' : '上传云端'}
              </button>
            )}
            <button type="button" className="danger" onClick={batchDelete} disabled={!selectedTracks.length}>删除</button>
          </div>
        </div>
      )}

      {visibleTracks.length === 0 && !scanning ? (
        <div className="qq-sub-empty">
          <QqDownload size={42} />
          <strong>{optimisticTracks.length ? '没有匹配的本地歌曲' : '还没有本地音乐'}</strong>
          <span>{optimisticTracks.length ? '换个关键词试试' : '扫描手机里的音频文件，下载完成的歌曲也会自动出现在这里'}</span>
          <button type="button" className="qq-empty-pill" onClick={() => runScan().catch(() => undefined)}>
            <QqRefresh size={16} /> 扫描手机音乐
          </button>
        </div>
      ) : (
        <VirtualList
          ref={listRef}
          items={visibleTracks}
          className="qq-local-list qq-ref-list"
          estimateRowHeight={55}
          keyOf={(track) => trackKey(track)}
          renderItem={(track) => {
            const key = trackKey(track)
            const playing = currentTrack?.source === track.source && currentTrack?.id === track.id
            const fav = isFavoriteInLookup(favoriteLookup, track)
            const checked = selected.has(key)
            const plays = playCounts.get(key) || 0
            const vip = Number(track.fee || 0) === 1 || Number(track.fee || 0) === 4
            const inCloud = Boolean(track.cloud?.entryId || cloudIndex?.find(track))
            return (
              <div
                key={key}
                data-track-key={key}
                className={`qq-local-item${playing ? ' playing' : ''}${checked ? ' selected' : ''}`}
                onClick={() => {
                  if (selectionMode) toggleSelect(key)
                  else playTrack(track, visibleTracks).catch(() => undefined)
                }}
              >
                {selectionMode && <span className={`qq-row-check${checked ? ' on' : ''}`}>{checked ? '✓' : ''}</span>}
                <div className="qq-local-item-cover">
                  <Cover src={track.pic} seed={track.name} track={track} />
                  {playing && (
                    <span className="qq-local-item-wave" aria-hidden="true">
                      <i /><i /><i />
                    </span>
                  )}
                </div>
                <div className="qq-local-item-body">
                  <div className="qq-local-item-head">
                    <span className="qq-local-item-title">{track.name}</span>
                    {inCloud && (
                      <em className="qq-local-badge cloud" title="已绑定自建云端曲库音源">
                        <QqCloudCheck size={11} /> 云端
                      </em>
                    )}
                    {vip && <em className="qq-local-badge vip">VIP</em>}
                    {track.lossless && <em className="qq-local-badge hq">SQ</em>}
                  </div>
                  <div className="qq-local-item-sub">
                    <span className="qq-local-item-artist">{track.artist.join(' / ') || '未知歌手'}</span>
                    {track.album ? <span className="qq-local-item-album">· {track.album}</span> : null}
                    {plays > 0 && (
                      <span className="qq-local-item-plays">
                        <QqHeadphones size={15} /> {plays}
                      </span>
                    )}
                    {track.duration ? <em className="qq-local-item-dur">{formatDuration(track.duration)}</em> : null}
                  </div>
                </div>
                {!selectionMode && (
                  <div className="qq-local-item-actions">
                    <button
                      type="button"
                      className={fav ? 'active like' : ''}
                      onClick={(e) => {
                        e.stopPropagation()
                        toggleFavorite(track)
                      }}
                      aria-label={fav ? '取消喜欢' : '喜欢'}
                    >
                      <QqHeart size={30} filled={fav} />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        openAddToPlaylist([track])
                      }}
                      aria-label="添加到歌单"
                    >
                      <QqAddPlaylist size={30} />
                    </button>
                    <button type="button" onClick={(e) => openTrackMenu(e, track)} aria-label="更多">
                      <QqMore size={30} />
                    </button>
                  </div>
                )}
              </div>
            )
          }}
        />
      )}

      {locateTarget && <LocatePlayingButton onClick={locatePlaying} />}
      <MobileSortSheet
        open={manageOpen}
        title="本地音乐管理"
        options={manageOptions}
        value=""
        onSelect={onManageSelect}
        onClose={() => setManageOpen(false)}
      />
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
