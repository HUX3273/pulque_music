import { useEffect, useMemo, useState } from 'react'
import { Check, Download, Loader2 } from 'lucide-react'
import { QUALITY_OPTIONS } from '@shared/quality'
import type { DownloadQuality, Track } from '@shared/types'
import { useAppStore } from '@/store/app'
import { useSettingsStore } from '@/store/settings'
import { useDownloadsStore } from '@/store/downloads'
import { useLibraryStore } from '@/store/library'
import { toast } from '@/store/toast'
import { cn, safeError } from '@/lib/utils'
import { findLocalTrackByDownloadSource, findLocalTrackForOnline, findOtherSourceLocalTrack, localTrackSourceRelation } from '@/lib/localSync'
import { Modal } from './Modal'
import { Cover } from './Cover'

const BUSY_STATUSES = new Set(['queued', 'resolving', 'downloading', 'processing'])

interface TaskLookup {
  exact: Set<string>
}

function sourceTaskKey(track: Track): string {
  const source = track.source || ''
  const id = track.id === undefined || track.id === null ? '' : String(track.id)
  const mf = source === 'musicfree' ? String(track.mfPlatform || '') : ''
  return `${source}\u0000${id}\u0000${mf}`
}

function addToLookup(lookup: TaskLookup, track: Track): void {
  if (!track || !track.id) return
  lookup.exact.add(sourceTaskKey(track))
}

function lookupHas(lookup: TaskLookup, track: Track): boolean {
  return Boolean(track && track.id && lookup.exact.has(sourceTaskKey(track)))
}

/**
 * 下载任务判断严格按“实际来源”匹配：解析回退后的 resolvedTrack 优先；
 * 不再用歌名/歌手模糊匹配，避免同曲不同来源互相误判为已完成/正在下载而跳过。
 */
function buildTaskLookups(downloadTasks: { status: string; track: Track; resolvedTrack?: Track }[]) {
  const completed: TaskLookup = { exact: new Set() }
  const active: TaskLookup = { exact: new Set() }
  const resumable: TaskLookup = { exact: new Set() }
  for (const task of downloadTasks) {
    const actual = task.resolvedTrack || task.track
    if (!actual) continue
    if (task.status === 'completed') addToLookup(completed, actual)
    else if (BUSY_STATUSES.has(task.status)) addToLookup(active, actual)
    else if (task.status === 'paused' || task.status === 'error') addToLookup(resumable, actual)
  }
  return { completed, active, resumable }
}

export function DownloadQualityModal() {
  const dialog = useAppStore((s) => s.downloadDialog)
  const close = useAppStore((s) => s.closeDownloadDialog)
  const defaultQuality = useSettingsStore((s) => s.settings.defaultQuality)
  const localTracks = useLibraryStore((s) => s.localTracks)
  const downloadTasks = useDownloadsStore((s) => s.tasks)
  const [quality, setQuality] = useState<DownloadQuality>(defaultQuality)
  const [busy, setBusy] = useState(false)
  const replaceMode = Boolean(dialog?.replaceLocalPath)

  useEffect(() => {
    if (dialog) {
      setQuality(defaultQuality)
      setBusy(false)
    }
  }, [dialog, defaultQuality])

  const allTracks = useMemo(
    () => (dialog?.tracks || []).filter((t) => t.source !== 'local'),
    [dialog]
  )
  const localFlags = useMemo(
    () =>
      allTracks.map((track) => {
        const exact = findLocalTrackByDownloadSource(track, localTracks)
        const metadata = findLocalTrackForOnline(track, localTracks)
        const match = exact || metadata
        if (!match) return false
        // 同曲但已知属于其它下载来源的本地文件不跳过，允许下载用户刚换到的音源
        return localTrackSourceRelation(match, track) !== 'different'
      }),
    [allTracks, localTracks]
  )
  const { tracks, skippedLocal, skippedBusy } = useMemo(() => {
    if (replaceMode) {
      // 替换本地文件模式：当前歌曲虽然已有本地文件，但用户明确要下载新音源替换，不能跳过
      return { tracks: allTracks.slice(0, 1), skippedLocal: 0, skippedBusy: 0 }
    }
    const pending: Track[] = []
    let local = 0
    let busy = 0
    const lookups = buildTaskLookups(downloadTasks)
    for (let i = 0; i < allTracks.length; i++) {
      const track = allTracks[i]
      const hasLocal = localFlags[i]
      const completed = lookupHas(lookups.completed, track)
      const active = lookupHas(lookups.active, track)
      const hasResumable = lookupHas(lookups.resumable, track)
      if (hasLocal || completed) {
        local++
        continue
      }
      if (active && !hasResumable) {
        busy++
        continue
      }
      pending.push(track)
    }
    return { tracks: pending, skippedLocal: local, skippedBusy: busy }
  }, [allTracks, localFlags, downloadTasks, replaceMode])
  const first = tracks[0]
  const multiple = !replaceMode && allTracks.length > 1
  const skipped = skippedLocal + skippedBusy
  const skippedNote = skipped > 0
    ? `已自动跳过 ${[skippedLocal ? `${skippedLocal} 首本地已有文件` : '', skippedBusy ? `${skippedBusy} 首正在下载` : ''].filter(Boolean).join('、')}的歌曲`
    : ''
  // 同曲已有其它下载来源的本地文件时，不静默跳过也不默默新增重复文件：提示用户确认下载新来源并替换旧文件
  const otherSourceLocal = useMemo(() => {
    if (replaceMode || multiple || tracks.length !== 1) return null
    return findOtherSourceLocalTrack(tracks[0], localTracks)
  }, [replaceMode, multiple, tracks, localTracks])
  const otherSourceCount = useMemo(() => {
    if (replaceMode) return 0
    return tracks.reduce((count, track) => count + (findOtherSourceLocalTrack(track, localTracks) ? 1 : 0), 0)
  }, [replaceMode, tracks, localTracks])

  const confirm = async () => {
    if (!tracks.length || busy) return
    setBusy(true)
    try {
      const activeReplacePath =
        replaceMode && dialog?.replaceLocalPath
          ? dialog.replaceLocalPath
          : otherSourceLocal?.filePath || undefined
      const activeReplaceTrackId =
        replaceMode && dialog?.replaceLocalPath
          ? dialog.replaceLocalTrackId
          : otherSourceLocal?.id || undefined
      if (activeReplacePath) {
        const target = tracks[0]
        const task = await useDownloadsStore.getState().add(target, quality, {
          replaceLocalPath: activeReplacePath,
          replaceLocalTrackId: activeReplaceTrackId
        })
        if (task.status === 'completed') {
          toast.info('下载任务已完成', `${target.name} 已存在下载目录`)
        } else {
          toast.success('已加入下载队列', `${target.name} · 下载完成后将替换旧本地文件`)
        }
        close()
        return
      }
      if (tracks.length === 1) {
        const task = await useDownloadsStore.getState().add(tracks[0], quality)
        if (task.status === 'completed') {
          toast.info('歌曲已下载', `${tracks[0].name} 已存在于下载目录`)
        } else {
          toast.success('已加入下载队列', `${tracks[0].name} · ${QUALITY_OPTIONS.find((q) => q.value === quality)?.short}`)
        }
      } else if (otherSourceCount > 0) {
        // 批量下载中部分歌曲已有同曲其它来源本地文件：逐条传替换参数，下载新来源并替换旧本地文件
        let added = 0
        for (const target of tracks) {
          const other = findOtherSourceLocalTrack(target, localTracks)
          const task = await useDownloadsStore.getState().add(
            target,
            quality,
            other?.filePath ? { replaceLocalPath: other.filePath, replaceLocalTrackId: other.id } : undefined
          )
          if (task && task.status !== 'completed') added++
        }
        if (added > 0) {
          toast.success(`已加入 ${added} 首歌曲`, `${otherSourceCount} 首将下载新来源并替换旧本地文件`)
        } else {
          toast.info('所选歌曲均已在下载队列中')
        }
      } else {
        const count = await useDownloadsStore.getState().addMany(tracks, quality)
        if (count > 0) {
          toast.success(`已加入 ${count} 首歌曲`, `${skippedNote ? `已跳过 ${skipped} 首已有歌曲 · ` : ''}正在按所选音质下载${dialog?.title ? ` · ${dialog.title}` : ''}`)
        } else {
          toast.info('所选歌曲均已在本地或下载队列中')
        }
      }
      close()
    } catch (err) {
      toast.error('加入下载队列失败', safeError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={Boolean(dialog)}
      onClose={close}
      title={replaceMode || otherSourceLocal ? '下载新来源并替换' : '下载音乐'}
      subtitle={
        replaceMode || otherSourceLocal
          ? `当前已有本地文件「${dialog?.replaceLocalName || otherSourceLocal?.name || allTracks[0]?.name || ''}」，选择新来源下载音质`
          : multiple
            ? `共 ${allTracks.length} 首歌曲${skipped ? ` · 已有 ${skipped} 首将跳过` : ''}${otherSourceCount > 0 ? ` · ${otherSourceCount} 首将替换旧来源` : ''} · 选择下载音质`
            : '选择下载音质'
      }
      width={560}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={close} disabled={busy}>
            {replaceMode || otherSourceLocal ? '保留本地文件' : tracks.length ? '取消' : '关闭'}
          </button>
          {tracks.length > 0 && (
            <button type="button" className="btn btn-primary" onClick={confirm} disabled={busy}>
              {busy ? <Loader2 size={16} className="spin" /> : <Download size={16} />}
              {replaceMode || otherSourceLocal
                ? '下载新来源并替换'
                : otherSourceCount > 0
                  ? `下载并替换 ${tracks.length} 首`
                  : multiple
                    ? `下载其余 ${tracks.length} 首歌`
                    : '开始下载'}
            </button>
          )}
        </>
      }
    >
      {skipped > 0 && (
        <div className="dialog-note download-skip-note">
          <Check size={14} />
          <span>
            {skippedNote}，无需重复下载。
            {tracks.length === 0 ? '所选歌曲均已存在于本地或下载队列。' : `本次仅下载其余 ${tracks.length} 首。`}
          </span>
        </div>
      )}
      {(replaceMode || otherSourceLocal || otherSourceCount > 0) && (
        <div className="dialog-note download-replace-note">
          <Download size={14} />
          <span>
            {otherSourceLocal
              ? `本地已有同一首歌的其它来源文件「${otherSourceLocal.fileName || otherSourceLocal.name}」。确认后将按所选音质下载当前新来源并替换旧本地文件；取消或下载失败时旧文件完整保留。`
              : !replaceMode && otherSourceCount > 0
                ? `本地已有 ${otherSourceCount} 首同曲其它来源文件。确认后将下载当前新来源并替换对应旧本地文件；取消或下载失败时旧文件完整保留；其余 ${Math.max(0, tracks.length - otherSourceCount)} 首按普通下载处理。`
                : '将按所选音质下载当前新音源资源；下载并写入封面/歌词完成后，自动删除旧本地文件并用新文件替换。若取消或下载失败，旧文件会完整保留。'}
          </span>
        </div>
      )}
      {first && (
        <div className="download-dialog-track">
          <Cover src={first.pic} seed={first.name} size={58} radius={12} />
          <div className="download-dialog-meta">
            <div className="download-dialog-title">
              {multiple ? `${first.name} 等 ${tracks.length} 首歌曲` : first.name}
            </div>
            <div className="download-dialog-artist">
              {multiple
                ? tracks
                    .slice(0, 3)
                    .map((t) => t.name)
                    .join('、') + (tracks.length > 3 ? '…' : '')
                : `${first.artist.join(' / ') || '未知歌手'}${first.album ? ` · ${first.album}` : ''}`}
            </div>
          </div>
        </div>
      )}

      <div className="quality-options">
        {QUALITY_OPTIONS.map((opt) => {
          const active = quality === opt.value
          return (
            <button
              key={opt.value}
              type="button"
              className={cn('quality-option', active && 'active')}
              onClick={() => setQuality(opt.value)}
            >
              <span className={cn('radio-dot', active && 'active')}>{active && <span />}</span>
              <span className="quality-badge">{opt.badge}</span>
              <span className="quality-text">
                <span className="quality-label">{opt.label}</span>
                <span className="quality-desc">{opt.desc}</span>
              </span>
              {active && (
                <span className="quality-check">
                  <Check size={16} />
                </span>
              )}
            </button>
          )
        })}
      </div>

      <div className="dialog-note">
        <Download size={14} />
        <span>
          {replaceMode || otherSourceLocal
            ? '新文件写入封面/歌词并完成发布后才会删除旧本地文件；取消或下载失败时旧文件完整保留。'
            : `无损与超清母带会优先通过备用音源解析；若当前歌曲没有对应规格，会自动回退到可用音质并在下载列表中标注。封面与歌词内嵌可在「设置 → 下载」中调整。`}
        </span>
      </div>
    </Modal>
  )
}
