import { Check, Image as ImageIcon, RefreshCw, RotateCcw, Sparkles } from 'lucide-react'
import type { CoverCandidate, Track } from '@shared/types'
import { cn } from '@/lib/utils'
import { Cover } from './Cover'
import { QqLoading } from './QqLoading'
import { QqClose } from './QqIcons'

interface CoverPickerSheetProps {
  track: Track | null
  currentCover: string
  overrideUrl?: string
  overrideLabel?: string
  candidates: CoverCandidate[]
  loading: boolean
  error: string
  onClose: () => void
  onReload: () => void
  onReset: () => void
  onSelect: (candidate: CoverCandidate) => void
}

/**
 * 更换歌曲封面子窗口（1.8.5 重构）：
 * 沉浸暗色玻璃面板 + 当前封面卡片 + 多源高清封面瀑布网格。
 * 点选候选后立即应用并返回大图封面查看；支持恢复音源默认封面、失败重试与无黑框加载动效。
 */
export function CoverPickerSheet({
  track,
  currentCover,
  overrideUrl,
  overrideLabel,
  candidates,
  loading,
  error,
  onClose,
  onReload,
  onReset,
  onSelect
}: CoverPickerSheetProps) {
  const hasOverride = Boolean(overrideUrl)
  const artistText = track ? track.artist.join(' / ') || '未知歌手' : ''
  const albumText = track?.album && track.album !== '未知专辑' ? ` · ${track.album}` : ''

  return (
    <div className="mobile-sheet-backdrop cover-picker-backdrop" onClick={onClose}>
      <div
        className="cover-picker-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="更换歌曲封面"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="cover-picker-grabber" aria-hidden="true" />
        <div className="cover-picker-head">
          <div className="cover-picker-head-text">
            <h2>更换歌曲封面</h2>
            <p>为当前歌曲挑选更合心意的封面</p>
          </div>
          <button type="button" className="cover-picker-close" onClick={onClose} aria-label="关闭">
            <QqClose size={20} />
          </button>
        </div>

        <div className="cover-picker-scroll">
          <div className="cover-picker-current-card">
            <div className="cover-picker-current-cover">
              <Cover
                src={currentCover || track?.pic || ''}
                seed={track?.name || 'cover'}
                size="100%"
                radius={17}
                className="cover-picker-current-img"
              />
              <span className="cover-picker-current-tag">
                <Sparkles size={10} />
                当前封面
              </span>
            </div>
            <div className="cover-picker-current-meta">
              <div className="cover-picker-current-kicker">{hasOverride ? '自定义封面' : '音源默认封面'}</div>
              <strong>{track?.name || '未在播放'}</strong>
              <span>{track ? `${artistText}${albumText}` : '暂无可更换的歌曲'}</span>
              <div className="cover-picker-current-foot">
                {hasOverride ? (
                  <>
                    <button type="button" className="cover-picker-reset" onClick={onReset} disabled={!track}>
                      <RotateCcw size={13} />
                      恢复音源默认
                    </button>
                    {overrideLabel && <em>{overrideLabel}</em>}
                  </>
                ) : (
                  <span className="cover-picker-default-chip">
                    <Check size={12} />
                    正在使用音源封面
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="cover-picker-section-head">
            <div>
              <h3>更多封面</h3>
              <p>来自多平台的同曲封面，点选后立即应用并同步到其他设备</p>
            </div>
            {!loading && !error && candidates.length > 0 && (
              <span className="cover-picker-count">{candidates.length} 张</span>
            )}
          </div>

          {loading ? (
            <div className="cover-picker-state is-loading">
              <QqLoading compact label="正在检索多源高清封面…" />
              <div className="cover-picker-skeleton-grid" aria-hidden="true">
                {Array.from({ length: 6 }).map((_, index) => (
                  <span key={index} className="cover-picker-skeleton" style={{ animationDelay: `${index * 0.09}s` }} />
                ))}
              </div>
            </div>
          ) : error ? (
            <div className="cover-picker-state">
              <span className="cover-picker-state-icon">
                <ImageIcon size={24} />
              </span>
              <strong>封面检索失败</strong>
              <em>{error}</em>
              <button type="button" className="cover-picker-retry" onClick={onReload}>
                <RefreshCw size={14} />
                重新检索
              </button>
            </div>
          ) : candidates.length === 0 ? (
            <div className="cover-picker-state">
              <span className="cover-picker-state-icon">
                <ImageIcon size={24} />
              </span>
              <strong>暂未找到其他音源封面</strong>
              <em>可以稍后重试，或继续使用音源自带封面</em>
              <button type="button" className="cover-picker-retry" onClick={onReload}>
                <RefreshCw size={14} />
                重新搜索
              </button>
            </div>
          ) : (
            <div className="cover-picker-grid">
              {candidates.map((candidate) => {
                const active = Boolean(overrideUrl && overrideUrl === candidate.url)
                const sourceName = candidate.sourceLabel || candidate.source || '其他音源'
                const resolution =
                  candidate.resolution || (candidate.source === 'netease' ? '高清封面' : '同曲封面')
                return (
                  <button
                    key={candidate.url}
                    type="button"
                    className={cn('cover-picker-tile', active && 'active')}
                    onClick={() => onSelect(candidate)}
                    aria-label={`使用${sourceName}封面`}
                  >
                    <span className="cover-picker-tile-img">
                      <Cover src={candidate.url} seed={track?.name || 'cover'} radius={14} />
                      <span className="cover-picker-tile-shine" aria-hidden="true" />
                      {active && (
                        <em className="cover-picker-tile-check">
                          <Check size={14} />
                        </em>
                      )}
                    </span>
                    <span className="cover-picker-tile-meta">
                      <strong>{sourceName}</strong>
                      <em>{resolution}</em>
                    </span>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
