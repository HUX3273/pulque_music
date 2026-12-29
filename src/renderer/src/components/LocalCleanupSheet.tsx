import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, Check, FileAudio, Loader2, ShieldCheck, Sparkles, Trash2, X } from 'lucide-react'
import { analyzeLocalTracks, type LocalCleanupItem } from '@shared/localCleanup'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { useDownloadsStore } from '@/store/downloads'
import { toast } from '@/store/toast'
import { formatBytes, formatDuration, safeError } from '@/lib/utils'
import { isMobileApp } from '@/lib/platform'

interface LocalCleanupSheetProps {
  open: boolean
  onClose: () => void
}

export function LocalCleanupSheet({ open, onClose }: LocalCleanupSheetProps) {
  const localTracks = useLibraryStore((s) => s.localTracks)
  const removeLocalTrack = useLibraryStore((s) => s.removeLocalTrack)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [deleting, setDeleting] = useState(false)

  const report = useMemo(() => (open ? analyzeLocalTracks(localTracks) : { items: [], summary: { scanned: 0, flagged: 0, duplicates: 0, previews: 0, lowQuality: 0, reclaimable: 0 } }), [localTracks, open])

  useEffect(() => {
    if (!open) return
    setSelected(new Set(report.items.filter((i) => i.suggestedDelete && i.track.filePath).map((i) => i.key)))
  }, [open, report])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !deleting) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, deleting, onClose])

  if (!open) return null

  const selectableItems = report.items.filter((i) => Boolean(i.track.filePath))
  const selectedItems = selectableItems.filter((i) => selected.has(i.key))
  const selectedBytes = selectedItems.reduce((sum, i) => sum + (i.track.size || 0), 0)

  const toggle = (item: LocalCleanupItem) => {
    if (!item.track.filePath) return
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(item.key)) next.delete(item.key)
      else next.add(item.key)
      return next
    })
  }

  const selectSuggested = () => {
    setSelected(new Set(report.items.filter((i) => i.suggestedDelete && i.track.filePath).map((i) => i.key)))
  }

  const deleteSelected = async () => {
    if (deleting) return
    const targets = report.items.filter((i) => selected.has(i.key) && i.track.filePath)
    if (!targets.length) {
      toast.info('请先勾选要删除的文件')
      return
    }
    const ok = window.confirm(
      `确定永久删除选中的 ${targets.length} 个本地音频文件吗？\n文件将从磁盘删除，无法恢复；同时会从收藏、歌单、历史与下载记录中移除。`
    )
    if (!ok) return
    setDeleting(true)
    try {
      const paths = targets.map((i) => i.track.filePath).filter(Boolean) as string[]
      const res = await window.pulque.local.deleteFiles(paths)
      if (res.needPermission) {
        toast.warning('需要授予「所有文件访问权限」', '请在系统设置中开启后重试删除')
        return
      }
      const failed = new Set(res.failed || [])
      const removed = targets.filter((i) => !i.track.filePath || !failed.has(i.track.filePath))
      const removedIds = new Set(removed.map((i) => i.track.id))
      removed.forEach((i) => removeLocalTrack(i.track.id, true))
      const player = usePlayerStore.getState()
      if (player.currentTrack && player.currentTrack.source === 'local' && removedIds.has(player.currentTrack.id)) {
        player.stop()
      }
      const removedPaths = new Set(removed.map((i) => i.track.filePath).filter(Boolean) as string[])
      for (const task of useDownloadsStore.getState().tasks) {
        if (task.filePath && removedPaths.has(task.filePath)) {
          await useDownloadsStore.getState().remove(task.id, false).catch(() => undefined)
        }
      }
      const freed = removed.reduce((sum, i) => sum + (i.track.size || 0), 0)
      if (failed.size) {
        toast.warning(`已删除 ${removed.length} 个文件`, `${failed.size} 个文件删除失败，可能已被移动或占用`)
      } else {
        toast.success(`已清理 ${removed.length} 个文件`, `释放 ${formatBytes(freed)}`)
      }
      setSelected((prev) => {
        const next = new Set(prev)
        removed.forEach((i) => next.delete(i.key))
        return next
      })
    } catch (err) {
      toast.error('清理本地文件失败', safeError(err))
    } finally {
      setDeleting(false)
    }
  }

  const { summary } = report

  return createPortal(
    <div
      className={`local-cleanup-backdrop${isMobileApp() ? ' mobile' : ''}`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !deleting) onClose()
      }}
    >
      <div className="local-cleanup-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="local-cleanup-grabber" />
        <div className="local-cleanup-head">
          <div className="local-cleanup-head-text">
            <h3>本地音乐体检</h3>
            <p>扫描试听片段、低码率/小文件与重复歌曲，确认后手动勾选清理</p>
          </div>
          <button type="button" className="local-cleanup-close" onClick={onClose} disabled={deleting} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="local-cleanup-summary">
          <div className="local-cleanup-stat">
            <strong>{summary.scanned}</strong>
            <span>已扫描</span>
          </div>
          <div className="local-cleanup-stat warn">
            <strong>{summary.duplicates}</strong>
            <span>重复文件</span>
          </div>
          <div className="local-cleanup-stat warn">
            <strong>{summary.previews}</strong>
            <span>试听/片段</span>
          </div>
          <div className="local-cleanup-stat warn">
            <strong>{summary.lowQuality}</strong>
            <span>低质文件</span>
          </div>
          <div className="local-cleanup-stat good">
            <strong>{formatBytes(summary.reclaimable)}</strong>
            <span>可释放</span>
          </div>
        </div>

        {report.items.length === 0 ? (
          <div className="local-cleanup-empty">
            <ShieldCheck size={38} />
            <strong>本地音乐很干净</strong>
            <span>没有发现试听片段、低质量或重复文件</span>
            <button type="button" className="local-cleanup-btn primary" onClick={onClose}>知道了</button>
          </div>
        ) : (
          <>
            <div className="local-cleanup-toolbar">
              <span>发现 {report.items.length} 项需要留意，其中 {summary.flagged} 项建议清理</span>
              <div>
                <button type="button" onClick={selectSuggested} disabled={deleting}>勾选建议项</button>
                <button type="button" onClick={() => setSelected(new Set())} disabled={deleting}>清空</button>
              </div>
            </div>
            <div className="local-cleanup-list">
              {report.items.map((item) => {
                const track = item.track
                const checked = selected.has(item.key)
                const selectable = Boolean(track.filePath)
                return (
                  <button
                    key={item.key}
                    type="button"
                    className={`local-cleanup-item${checked ? ' selected' : ''}${item.suggestedDelete ? ' suggested' : ' keep'}`}
                    onClick={() => toggle(item)}
                    disabled={!selectable}
                  >
                    <span className={`local-cleanup-check${checked ? ' on' : ''}`}>{checked ? <Check size={13} /> : null}</span>
                    <span className="local-cleanup-cover">
                      <FileAudio size={20} />
                    </span>
                    <span className="local-cleanup-info">
                      <span className="local-cleanup-title">
                        <strong>{track.name}</strong>
                        <em className={item.suggestedDelete ? 'delete' : 'keep'}>
                          {item.suggestedDelete ? <><AlertTriangle size={11} />建议清理</> : <><Sparkles size={11} />建议保留</>}
                        </em>
                      </span>
                      <span className="local-cleanup-meta">
                        {(track.artist || []).join(' / ') || '未知歌手'}
                        {track.format ? ` · ${track.format}` : ''}
                        {track.bitrate ? ` · ${Math.round(track.bitrate / 1000)} kbps` : ''}
                        {track.duration ? ` · ${formatDuration(track.duration)}` : ''}
                        {track.size ? ` · ${formatBytes(track.size)}` : ''}
                      </span>
                      <span className="local-cleanup-reasons">
                        {item.reasons.map((r, idx) => (
                          <span key={`${r.code}-${idx}`} className={`local-cleanup-reason ${r.code}`}>
                            <b>{r.label}</b>
                            {r.detail}
                          </span>
                        ))}
                      </span>
                      {track.fileName ? <span className="local-cleanup-file">{track.fileName}</span> : null}
                    </span>
                  </button>
                )
              })}
            </div>
            <div className="local-cleanup-footer">
              <div className="local-cleanup-count">
                <strong>已选 {selectedItems.length} 首</strong>
                <span>可释放 {formatBytes(selectedBytes)}</span>
              </div>
              <div className="local-cleanup-actions">
                <button type="button" className="local-cleanup-btn" onClick={onClose} disabled={deleting}>取消</button>
                <button
                  type="button"
                  className="local-cleanup-btn danger"
                  onClick={() => deleteSelected().catch(() => undefined)}
                  disabled={deleting || !selectedItems.length}
                >
                  {deleting ? <Loader2 size={15} className="local-cleanup-spin" /> : <Trash2 size={15} />}
                  删除所选
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body
  )
}
