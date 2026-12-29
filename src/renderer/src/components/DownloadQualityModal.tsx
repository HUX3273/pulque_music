import { useEffect, useState } from 'react'
import { Check, Download, Loader2 } from 'lucide-react'
import { QUALITY_OPTIONS } from '@shared/quality'
import type { DownloadQuality } from '@shared/types'
import { useAppStore } from '@/store/app'
import { useSettingsStore } from '@/store/settings'
import { useDownloadsStore } from '@/store/downloads'
import { toast } from '@/store/toast'
import { cn, safeError } from '@/lib/utils'
import { Modal } from './Modal'
import { Cover } from './Cover'

export function DownloadQualityModal() {
  const dialog = useAppStore((s) => s.downloadDialog)
  const close = useAppStore((s) => s.closeDownloadDialog)
  const defaultQuality = useSettingsStore((s) => s.settings.defaultQuality)
  const [quality, setQuality] = useState<DownloadQuality>(defaultQuality)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (dialog) {
      setQuality(defaultQuality)
      setBusy(false)
    }
  }, [dialog, defaultQuality])

  const tracks = (dialog?.tracks || []).filter((t) => t.source !== 'local')
  const first = tracks[0]
  const multiple = tracks.length > 1

  const confirm = async () => {
    if (!tracks.length || busy) return
    setBusy(true)
    try {
      if (tracks.length === 1) {
        const task = await useDownloadsStore.getState().add(tracks[0], quality)
        if (task.status === 'completed') {
          toast.info('歌曲已下载', `${tracks[0].name} 已存在于下载目录`)
        } else {
          toast.success('已加入下载队列', `${tracks[0].name} · ${QUALITY_OPTIONS.find((q) => q.value === quality)?.short}`)
        }
      } else {
        const count = await useDownloadsStore.getState().addMany(tracks, quality)
        toast.success(`已加入 ${count} 首歌曲`, `正在按所选音质下载${dialog?.title ? ` · ${dialog.title}` : ''}`)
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
      title="下载音乐"
      subtitle={multiple ? `共 ${tracks.length} 首歌曲 · 选择下载音质` : '选择下载音质'}
      width={560}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={close} disabled={busy}>
            取消
          </button>
          <button type="button" className="btn btn-primary" onClick={confirm} disabled={busy || !tracks.length}>
            {busy ? <Loader2 size={16} className="spin" /> : <Download size={16} />}
            {multiple ? `下载这 ${tracks.length} 首歌` : '开始下载'}
          </button>
        </>
      }
    >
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
          无损与超清母带会优先通过备用音源解析；若当前歌曲没有对应规格，会自动回退到可用音质并在下载列表中标注。
          封面与歌词内嵌可在「设置 → 下载」中调整。
        </span>
      </div>
    </Modal>
  )
}
