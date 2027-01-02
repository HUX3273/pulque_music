import { useAppStore } from '@/store/app'
import { useCloudMusicStore } from '@/store/cloudMusic'
import { cloudUploadPercent } from '@/lib/cloudUploadUx'
import { isMobileApp } from '@/lib/platform'
import { QqCloudSync } from '@/components/QqIcons'

/**
 * 跨页面常驻的云端上传进度条：
 * 上传在后台继续，用户可以自由切页/听歌；点击打开云端曲库，右侧可直接取消。
 */
export function CloudUploadDock() {
  const upload = useCloudMusicStore((s) => s.upload)
  const navigate = useAppStore((s) => s.navigate)
  if (!upload.active) return null
  const percent = cloudUploadPercent(upload)
  const currentNumber = Math.min(upload.done + 1, upload.total)
  return (
    <div
      className={`cloud-upload-dock ${isMobileApp() ? 'mobile' : 'desktop'}`}
      role="status"
      aria-live="polite"
      onClick={() => navigate({ name: 'cloud-library' })}
    >
      <div className="cud-main">
        <span className="cud-icon">
          <QqCloudSync size={18} className="spin" />
        </span>
        <div className="cud-text">
          <strong>
            正在上传 {currentNumber}/{upload.total} · {percent}%
          </strong>
          <span>{upload.currentName || '准备中…'}</span>
        </div>
        <button
          type="button"
          className="cud-cancel"
          disabled={upload.cancelling}
          onClick={(e) => {
            e.stopPropagation()
            useCloudMusicStore.getState().cancelUpload().catch(() => undefined)
          }}
        >
          {upload.cancelling ? '取消中…' : '取消'}
        </button>
      </div>
      <div className="cud-bar">
        <span style={{ width: `${percent}%` }} />
      </div>
    </div>
  )
}
