import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, Check, FileAudio, ShieldCheck, Sparkles, Trash2, X } from 'lucide-react'
import type { Track } from '@shared/types'
import { buildDuplicateCleanupPlan, type DuplicateCleanupPlan } from '@shared/localCleanup'
import { useLibraryStore } from '@/store/library'
import { toast } from '@/store/toast'
import { duplicateKeepPriority } from '@/lib/localSync'
import { formatDuration } from '@/lib/utils'
import { isMobileApp } from '@/lib/platform'

interface DuplicateCleanupSheetProps {
  open: boolean
  title: string
  subtitle?: string
  /** 例如「我喜欢」或 歌单「xxx」，用于说明移除范围 */
  targetLabel: string
  tracks: Track[]
  onClose: () => void
  /** 用户二次确认后回调，仅包含被勾选的重复项在 tracks 中的下标 */
  onConfirm: (selectedIndices: number[]) => void
}

const EMPTY_PLAN: DuplicateCleanupPlan = {
  keepIndices: [],
  duplicateIndices: [],
  groups: [],
  scanned: 0
}

function sourceLabel(source: string | undefined): string {
  switch (source) {
    case 'local':
      return '本地'
    case 'netease':
      return '网易云'
    case 'qq':
      return 'QQ 音乐'
    case 'kuwo':
      return '酷我'
    case 'joox':
      return 'JOOX'
    case 'flac':
      return '无损源'
    case 'musicfree':
      return 'MusicFree'
    default:
      return source || '在线'
  }
}

function trackMeta(track: Track): string {
  const artist = (track.artist || []).map((item) => item || '').filter(Boolean).join(' / ') || '未知歌手'
  const parts = [artist]
  if (track.album) parts.push(track.album)
  if (track.duration) parts.push(formatDuration(track.duration))
  parts.push(sourceLabel(track.source))
  return parts.join(' · ')
}

/**
 * 收藏 / 歌单等“清除重复歌曲”的统一确认弹层。
 * 查重规则完全复用本地音乐体检的 buildDuplicateCleanupPlan（areLocalTracksDuplicate），
 * 先展示重复分组与保留项，用户勾选并二次确认后才真正移除。
 */
export function DuplicateCleanupSheet({
  open,
  title,
  subtitle,
  targetLabel,
  tracks,
  onClose,
  onConfirm
}: DuplicateCleanupSheetProps) {
  const localTracks = useLibraryStore((s) => s.localTracks)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [confirming, setConfirming] = useState(false)

  const plan = useMemo<DuplicateCleanupPlan>(() => {
    if (!open) return EMPTY_PLAN
    return buildDuplicateCleanupPlan(tracks, {
      preferKeep: (track) => duplicateKeepPriority(track, localTracks)
    })
  }, [open, tracks, localTracks])

  useEffect(() => {
    if (!open) return
    setSelected(new Set(plan.duplicateIndices))
    setConfirming(false)
  }, [open, plan])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (confirming) setConfirming(false)
      else onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, confirming, onClose])

  useEffect(() => {
    if (!confirming) return
    const timer = window.setTimeout(() => setConfirming(false), 6000)
    return () => window.clearTimeout(timer)
  }, [confirming])

  if (!open) return null

  const allDuplicateIndices = plan.duplicateIndices
  const selectedCount = selected.size

  const toggle = (index: number) => {
    setConfirming(false)
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })
  }

  const selectAll = () => {
    setConfirming(false)
    setSelected(new Set(allDuplicateIndices))
  }

  const clearAll = () => {
    setConfirming(false)
    setSelected(new Set())
  }

  const handleConfirmClick = () => {
    if (!selectedCount) {
      toast.info('请先勾选要清除的重复歌曲')
      return
    }
    if (!confirming) {
      setConfirming(true)
      return
    }
    const targets = allDuplicateIndices.filter((index) => selected.has(index))
    setConfirming(false)
    onConfirm(targets)
    onClose()
  }

  return createPortal(
    <div
      className={`local-cleanup-backdrop${isMobileApp() ? ' mobile' : ''}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="local-cleanup-sheet duplicate-cleanup-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="local-cleanup-grabber" />
        <div className="local-cleanup-head">
          <div className="local-cleanup-head-text">
            <h3>{title}</h3>
            <p>{subtitle || '复用本地音乐体检的查重规则，勾选后二次确认清除，不会自动删除'}</p>
          </div>
          <button type="button" className="local-cleanup-close" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        {plan.groups.length === 0 ? (
          <div className="local-cleanup-empty">
            <ShieldCheck size={38} />
            <strong>没有发现重复歌曲</strong>
            <span>{targetLabel}中没有可清除的重复条目，数据很干净</span>
            <button type="button" className="local-cleanup-btn primary" onClick={onClose}>
              知道了
            </button>
          </div>
        ) : (
          <>
            <div className="local-cleanup-summary">
              <div className="local-cleanup-stat warn">
                <strong>{plan.groups.length}</strong>
                <span>重复组</span>
              </div>
              <div className="local-cleanup-stat warn">
                <strong>{allDuplicateIndices.length}</strong>
                <span>重复歌曲</span>
              </div>
              <div className="local-cleanup-stat good">
                <strong>{selectedCount}</strong>
                <span>已选清除</span>
              </div>
            </div>

            <div className="local-cleanup-toolbar">
              <span>已选 {selectedCount} 首 · 确认前不会改动任何数据</span>
              <div>
                <button type="button" onClick={selectAll} disabled={selectedCount === allDuplicateIndices.length}>
                  全选
                </button>
                <button type="button" onClick={clearAll} disabled={!selectedCount}>
                  清空
                </button>
              </div>
            </div>

            <div className="local-cleanup-list">
              {plan.groups.map((group) => (
                <div className="duplicate-cleanup-group" key={`${group.keep.index}-${group.keep.track.id}`}>
                  <div className="duplicate-cleanup-group-title">
                    <span>第 {group.keep.index + 1} 首保留 · 其余 {group.duplicates.length} 首重复</span>
                    <strong>{group.duplicates.length + 1} 首同曲</strong>
                  </div>
                  <div className="local-cleanup-item keep duplicate-cleanup-keep">
                    <span className="local-cleanup-cover">
                      <Sparkles size={18} />
                    </span>
                    <span className="local-cleanup-info">
                      <span className="local-cleanup-title">
                        <strong>{group.keep.track.name}</strong>
                        <em className="keep">
                          <Sparkles size={11} />
                          保留
                        </em>
                      </span>
                      <span className="local-cleanup-meta">{trackMeta(group.keep.track)}</span>
                    </span>
                  </div>
                  {group.duplicates.map((duplicate) => {
                    const checked = selected.has(duplicate.index)
                    return (
                      <button
                        key={`${duplicate.index}-${duplicate.track.id}`}
                        type="button"
                        className={`local-cleanup-item suggested${checked ? ' selected' : ''}`}
                        onClick={() => toggle(duplicate.index)}
                        aria-pressed={checked}
                      >
                        <span className={`local-cleanup-check${checked ? ' on' : ''}`}>
                          {checked ? <Check size={13} /> : null}
                        </span>
                        <span className="local-cleanup-cover">
                          <FileAudio size={19} />
                        </span>
                        <span className="local-cleanup-info">
                          <span className="local-cleanup-title">
                            <strong>{duplicate.track.name}</strong>
                            <em className="delete">
                              <AlertTriangle size={11} />
                              将移除
                            </em>
                          </span>
                          <span className="local-cleanup-meta">{trackMeta(duplicate.track)}</span>
                          <span className="local-cleanup-reasons">
                            <span className="local-cleanup-reason duplicate">
                              <b>同曲重复</b>
                              与「{group.keep.track.name}」被本地音乐体检规则判定为同一首歌
                            </span>
                          </span>
                        </span>
                      </button>
                    )
                  })}
                </div>
              ))}
            </div>

            <div className={`local-cleanup-footer${confirming ? ' confirming' : ''}`}>
              <div className="local-cleanup-count">
                {confirming ? (
                  <>
                    <strong className="danger">将清除 {selectedCount} 首重复歌曲</strong>
                    <span>仅从{targetLabel}移除条目，不会删除本地文件</span>
                  </>
                ) : (
                  <>
                    <strong>已选 {selectedCount} 首</strong>
                    <span>点击清除后还需再次确认</span>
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
                >
                  {confirming ? '再想想' : '取消'}
                </button>
                <button
                  type="button"
                  className={`local-cleanup-btn danger${confirming ? ' confirm' : ''}`}
                  onClick={handleConfirmClick}
                  disabled={!selectedCount}
                >
                  {confirming ? <AlertTriangle size={15} /> : <Trash2 size={15} />}
                  {confirming ? `确认清除 ${selectedCount} 首` : '清除所选'}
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
