import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, Check, FileAudio, Loader2, ShieldCheck, Sparkles, Trash2, X } from 'lucide-react'
import {
  analyzeLocalTracks,
  buildLocalCleanupWhitelistSet,
  isLocalCleanupWhitelisted,
  localTrackQualityGrade,
  type LocalCleanupItem,
  type LocalCleanupReport
} from '@shared/localCleanup'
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

type CleanupFilter = 'all' | 'duplicate' | 'preview' | 'low' | 'keep' | 'whitelist'

const EMPTY_REPORT: LocalCleanupReport = {
  items: [],
  summary: {
    scanned: 0,
    flagged: 0,
    duplicates: 0,
    previews: 0,
    lowQuality: 0,
    reclaimable: 0,
    cleanScore: 100,
    totalBytes: 0
  }
}

const FILTER_LABELS: Record<CleanupFilter, string> = {
  all: '全部',
  duplicate: '重复',
  preview: '片段',
  low: '低质',
  keep: '保留',
  whitelist: '白名单'
}

function itemMatchesFilter(item: LocalCleanupItem, filter: CleanupFilter): boolean {
  const codes = new Set(item.reasons.map((r) => r.code))
  if (filter === 'all') return true
  if (filter === 'duplicate') return codes.has('duplicate') || codes.has('duplicate-keep')
  if (filter === 'preview') return codes.has('preview') || codes.has('corrupt')
  if (filter === 'low') return codes.has('low-bitrate') || codes.has('small-file') || codes.has('low-sample-rate')
  return !item.suggestedDelete
}

export function LocalCleanupSheet({ open, onClose }: LocalCleanupSheetProps) {
  const localTracks = useLibraryStore((s) => s.localTracks)
  const localCleanupWhitelist = useLibraryStore((s) => s.localCleanupWhitelist)
  const setLocalCleanupWhitelisted = useLibraryStore((s) => s.setLocalCleanupWhitelisted)
  const removeLocalTrack = useLibraryStore((s) => s.removeLocalTrack)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [deleting, setDeleting] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [filter, setFilter] = useState<CleanupFilter>('all')
  const [rescanTick, setRescanTick] = useState(0)

  const whitelistSet = useMemo(
    () => buildLocalCleanupWhitelistSet(localCleanupWhitelist),
    [localCleanupWhitelist]
  )

  const report = useMemo<LocalCleanupReport>(
    () => (open ? analyzeLocalTracks(localTracks, { whitelist: localCleanupWhitelist }) : EMPTY_REPORT),
    [localTracks, localCleanupWhitelist, open, rescanTick]
  )

  const whitelistedItems = useMemo<LocalCleanupItem[]>(() => {
    if (!open) return []
    const reportByTrackId = new Map(report.items.map((item) => [item.track.id, item]))
    return localTracks
      .filter((track) => track.source === 'local' && isLocalCleanupWhitelisted(track, whitelistSet))
      .map((track) => {
        const existing = reportByTrackId.get(track.id)
        const base: LocalCleanupItem =
          existing || {
            key: `${track.source}:${track.id}`,
            track,
            reasons: [],
            suggestedDelete: false,
            qualityScore: 0
          }
        return {
          ...base,
          reasons: [
            ...base.reasons,
            {
              code: 'whitelist' as const,
              label: '白名单',
              detail: '已跳过低质/片段/损坏检测，仍参与查重'
            }
          ]
        }
      })
  }, [open, localTracks, whitelistSet, report])

  const counts = useMemo(() => {
    const result: Record<CleanupFilter, number> = { all: 0, duplicate: 0, preview: 0, low: 0, keep: 0, whitelist: 0 }
    for (const item of report.items) {
      result.all++
      for (const key of Object.keys(result) as CleanupFilter[]) {
        if (key !== 'all' && key !== 'whitelist' && itemMatchesFilter(item, key)) result[key]++
      }
    }
    result.whitelist = whitelistedItems.length
    return result
  }, [report, whitelistedItems])

  useEffect(() => {
    if (!open) return
    setConfirming(false)
    setFilter('all')
  }, [open])

  useEffect(() => {
    if (!open) return
    setSelected(new Set(report.items.filter((i) => i.suggestedDelete && i.track.filePath).map((i) => i.key)))
  }, [open, report])

  useEffect(() => {
    if (!open) return
    if (report.items.length === 0 && whitelistedItems.length > 0) setFilter('whitelist')
  }, [open, report.items.length, whitelistedItems.length])

  useEffect(() => {
    if (!confirming) return
    const timer = window.setTimeout(() => setConfirming(false), 6000)
    return () => window.clearTimeout(timer)
  }, [confirming])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !deleting) {
        if (confirming) setConfirming(false)
        else onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, deleting, confirming, onClose])

  if (!open) return null

  const selectableItems = report.items.filter((i) => Boolean(i.track.filePath))
  const selectedItems = selectableItems.filter((i) => selected.has(i.key))
  const selectedBytes = selectedItems.reduce((sum, i) => sum + (i.track.size || 0), 0)

  const visibleItems =
    filter === 'whitelist' ? whitelistedItems : report.items.filter((item) => itemMatchesFilter(item, filter))

  const toggle = (item: LocalCleanupItem) => {
    if (filter === 'whitelist') return
    if (!item.track.filePath) return
    if (!report.items.some((reportItem) => reportItem.key === item.key)) return
    setConfirming(false)
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(item.key)) next.delete(item.key)
      else next.add(item.key)
      return next
    })
  }

  const selectSuggested = () => {
    setConfirming(false)
    setSelected(new Set(report.items.filter((i) => i.suggestedDelete && i.track.filePath).map((i) => i.key)))
  }

  const selectVisible = () => {
    setConfirming(false)
    setSelected((prev) => {
      const next = new Set(prev)
      for (const item of visibleItems) {
        if (item.track.filePath && item.suggestedDelete) next.add(item.key)
      }
      return next
    })
  }

  const executeDelete = async () => {
    if (deleting) return
    const targets = report.items.filter((i) => selected.has(i.key) && i.track.filePath)
    if (!targets.length) {
      toast.info('请先勾选要删除的文件')
      return
    }
    setDeleting(true)
    setConfirming(false)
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

  const handleDeleteClick = () => {
    if (!selectedItems.length) {
      toast.info('请先勾选要删除的文件')
      return
    }
    if (!confirming) {
      setConfirming(true)
      return
    }
    void executeDelete()
  }

  const { summary } = report
  const scoreTone = summary.cleanScore >= 90 ? 'great' : summary.cleanScore >= 70 ? 'good' : 'warn'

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
            <p>同文件/同版本查重、试听片段、低码率/小体积与损坏文件，确认后手动勾选清理；白名单仅跳过质量检测，仍参与查重</p>
          </div>
          <button type="button" className="local-cleanup-close" onClick={onClose} disabled={deleting} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="local-cleanup-hero">
          <div className={`local-cleanup-score ${scoreTone}`} aria-label={`曲库健康度 ${summary.cleanScore}`}>
            <div
              className="local-cleanup-score-ring"
              style={{ background: `conic-gradient(currentColor ${summary.cleanScore * 3.6}deg, rgba(255, 255, 255, 0.1) 0deg)` }}
            >
              <div className="local-cleanup-score-inner">
                <strong>{summary.cleanScore}</strong>
                <span>健康度</span>
              </div>
            </div>
            <p>
              {summary.flagged
                ? `发现 ${summary.flagged} 个建议清理文件，共可释放 ${formatBytes(summary.reclaimable)}`
                : summary.scanned
                  ? '曲库音质状态良好，没有需要清理的文件'
                  : '还没有扫描到本地歌曲'}
            </p>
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
        </div>

        {report.items.length === 0 && whitelistedItems.length === 0 ? (
          <div className="local-cleanup-empty">
            <ShieldCheck size={38} />
            <strong>本地音乐很干净</strong>
            <span>没有发现试听片段、低质量或重复文件</span>
            <button type="button" className="local-cleanup-btn primary" onClick={onClose}>知道了</button>
          </div>
        ) : (
          <>
            <div className="local-cleanup-filters" role="tablist" aria-label="清理分类">
              {(Object.keys(FILTER_LABELS) as CleanupFilter[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={filter === key}
                  className={`local-cleanup-filter${filter === key ? ' active' : ''}`}
                  onClick={() => {
                    setConfirming(false)
                    if (key === 'whitelist') setSelected(new Set())
                    setFilter(key)
                  }}
                >
                  {FILTER_LABELS[key]}
                  <em>{counts[key]}</em>
                </button>
              ))}
            </div>

            <div className="local-cleanup-toolbar">
              <span>
                {filter === 'whitelist'
                  ? `白名单 ${whitelistedItems.length} 首 · 跳过低质/片段/损坏检测，仍参与查重`
                  : filter === 'all'
                    ? `发现 ${report.items.length} 项需要留意，其中 ${summary.flagged} 项建议清理`
                    : `${FILTER_LABELS[filter]}分类下 ${visibleItems.length} 项`}
              </span>
              <div>
                <button type="button" onClick={selectSuggested} disabled={deleting || filter === 'whitelist'}>勾选建议项</button>
                <button type="button" onClick={selectVisible} disabled={deleting || filter === 'keep' || filter === 'whitelist'}>勾选本类</button>
                <button type="button" onClick={() => { setConfirming(false); setSelected(new Set()) }} disabled={deleting}>清空</button>
              </div>
            </div>

            {visibleItems.length === 0 ? (
              <div className="local-cleanup-empty compact">
                <Sparkles size={26} />
                <strong>{filter === 'whitelist' ? '还没有白名单歌曲' : '这个分类很干净'}</strong>
                <span>{filter === 'whitelist' ? '在全部列表里点击「加入白名单」即可跳过质量检测' : '切换到其他分类看看'}</span>
                <button type="button" className="local-cleanup-btn" onClick={() => setFilter('all')}>查看全部</button>
              </div>
            ) : (
              <div className="local-cleanup-list">
                {visibleItems.map((item) => {
                  const track = item.track
                  const checked = selected.has(item.key)
                  const selectable = filter !== 'whitelist' && Boolean(track.filePath)
                  const grade = localTrackQualityGrade(track)
                  const isWhitelisted = isLocalCleanupWhitelisted(track, whitelistSet)
                  return (
                    <div
                      key={item.key}
                      role="button"
                      tabIndex={selectable ? 0 : -1}
                      aria-disabled={!selectable}
                      className={`local-cleanup-item${checked ? ' selected' : ''}${item.suggestedDelete ? ' suggested' : ' keep'}${isWhitelisted ? ' whitelisted' : ''}${filter === 'whitelist' ? ' whitelist-manage' : ''}`}
                      onClick={() => {
                        if (selectable) toggle(item)
                      }}
                      onKeyDown={(e) => {
                        if (!selectable) return
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          toggle(item)
                        }
                      }}
                    >
                      <span
                        className={`local-cleanup-check${checked ? ' on' : ''}`}
                        style={filter === 'whitelist' ? { visibility: 'hidden' } : undefined}
                      >
                        {checked ? <Check size={13} /> : null}
                      </span>
                      <span className="local-cleanup-cover">
                        <FileAudio size={20} />
                      </span>
                      <span className="local-cleanup-info">
                        <span className="local-cleanup-title">
                          <strong>{track.name}</strong>
                          <span className={`local-cleanup-grade ${grade.level}`}>{grade.label}</span>
                          {isWhitelisted ? (
                            <em className="whitelist"><ShieldCheck size={11} />白名单</em>
                          ) : null}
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
                      <button
                        type="button"
                        className={`local-cleanup-whitelist-toggle${isWhitelisted ? ' on' : ''}`}
                        title={isWhitelisted ? '移出白名单后将恢复全部体检项目' : '加入白名单：跳过低质/片段/损坏检测，但仍参与查重'}
                        onClick={(e) => {
                          e.stopPropagation()
                          setConfirming(false)
                          setLocalCleanupWhitelisted(track, !isWhitelisted)
                          if (isWhitelisted) {
                            toast.info('已移出白名单', '将恢复低质/片段/损坏检测')
                          } else {
                            toast.success('已加入白名单', '不再参与低质/片段/损坏检测，仍参与查重')
                          }
                        }}
                      >
                        <ShieldCheck size={12} />
                        {isWhitelisted ? '移出白名单' : '加白名单'}
                      </button>
                    </div>
                  )
                })}
              </div>
            )}

            <div className={`local-cleanup-footer${confirming ? ' confirming' : ''}`}>
              <div className="local-cleanup-count">
                {confirming ? (
                  <>
                    <strong className="danger">将永久删除 {selectedItems.length} 首</strong>
                    <span>文件无法恢复，确认后立即删除</span>
                  </>
                ) : (
                  <>
                    <strong>已选 {selectedItems.length} 首</strong>
                    <span>可释放 {formatBytes(selectedBytes)}</span>
                  </>
                )}
              </div>
              <div className="local-cleanup-actions">
                <button
                  type="button"
                  className="local-cleanup-btn"
                  onClick={() => {
                    if (confirming) setConfirming(false)
                    else onClose()
                  }}
                  disabled={deleting}
                >
                  {confirming ? '再想想' : '取消'}
                </button>
                <button
                  type="button"
                  className={`local-cleanup-btn danger${confirming ? ' confirm' : ''}`}
                  onClick={handleDeleteClick}
                  disabled={deleting || !selectedItems.length}
                >
                  {deleting ? <Loader2 size={15} className="local-cleanup-spin" /> : confirming ? <AlertTriangle size={15} /> : <Trash2 size={15} />}
                  {confirming ? `确认删除 ${selectedItems.length} 首` : '删除所选'}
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
