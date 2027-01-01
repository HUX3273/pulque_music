import { useEffect, useState } from 'react'
import { CheckCircle2, Download, Loader2, RefreshCw, ShieldAlert } from 'lucide-react'
import { Modal } from './Modal'
import { QqLoading } from './QqLoading'
import { compareVersions, formatBytes } from '@/lib/utils'

interface UpdateInfo {
  versionCode: number
  versionName: string
  size?: number
  notes?: string
  apkPath: string
}

export function MobileUpdateModal({
  open,
  onClose,
  initialInfo
}: {
  open: boolean
  onClose: () => void
  initialInfo?: UpdateInfo | null
}) {
  const [loading, setLoading] = useState(false)
  const [info, setInfo] = useState<UpdateInfo | null>(null)
  const [error, setError] = useState('')
  const [currentVersion, setCurrentVersion] = useState(() => (typeof __APP_VERSION__ !== 'undefined' ? String(__APP_VERSION__) : ''))
  const [downloading, setDownloading] = useState(false)
  const [downloadedPath, setDownloadedPath] = useState('')
  const [installError, setInstallError] = useState('')
  const [installing, setInstalling] = useState(false)

  const check = async () => {
    setLoading(true)
    setError('')
    setDownloadedPath('')
    setInstallError('')
    try {
      const appInfo: any = await window.pulque.app.info()
      const version = String(appInfo?.version || (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : ''))
      setCurrentVersion(version)
      const mobile = appInfo?.platform === 'android'
      let result: any = await window.pulque.update.check(mobile ? Number(appInfo?.versionCode || 0) : version)
      if (result) {
        if (mobile) {
          if (Number(result.versionCode || 0) <= Number(appInfo?.versionCode || 0)) result = null
        } else if (compareVersions(String(result.version || result.versionName || ''), version) <= 0) {
          result = null
        }
      }
      setInfo(result)
    } catch (err: any) {
      setError(String(err?.message || err || '检查更新失败'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!open) return
    if (initialInfo) {
      setLoading(false)
      setError('')
      setInfo(initialInfo)
      setDownloadedPath('')
      setInstallError('')
      window.pulque.app
        .info()
        .then((appInfo: any) => setCurrentVersion(String(appInfo?.version || (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : ''))))
        .catch(() => undefined)
      return
    }
    setInfo(null)
    check().catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialInfo])

  const install = async (path: string) => {
    setInstalling(true)
    setInstallError('')
    try {
      await window.pulque.update.install(path)
    } catch (err: any) {
      setInstallError(String(err?.message || err || '打开安装器失败'))
    } finally {
      setInstalling(false)
    }
  }

  const downloadAndInstall = async () => {
    if (!info || downloading) return
    setDownloading(true)
    setError('')
    setInstallError('')
    try {
      const res = await window.pulque.update.download(info)
      setDownloadedPath(res.path)
      await install(res.path)
    } catch (err: any) {
      setError(String(err?.message || err || '下载更新失败'))
    } finally {
      setDownloading(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={initialInfo ? '发现新版本' : '检查更新'} subtitle={`当前版本 v${currentVersion}`} width={440}>
      <div className="mobile-update-body">
        {loading && (
          <div className="mobile-update-state">
            <QqLoading compact label="正在检查更新…" />
            <span>从云账号的 WebDAV 读取更新清单</span>
          </div>
        )}

        {!loading && error && (
          <div className="mobile-update-state error">
            <ShieldAlert size={26} />
            <strong>检查更新失败</strong>
            <span>{error}</span>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => check().catch(() => undefined)}>
              <RefreshCw size={14} />重试
            </button>
          </div>
        )}

        {!loading && !error && !info && (
          <div className="mobile-update-state ok">
            <CheckCircle2 size={28} />
            <strong>当前已是最新版本</strong>
            <span>v{currentVersion} · 没有发现新的安装包</span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => check().catch(() => undefined)}>
              <RefreshCw size={14} />重新检查
            </button>
          </div>
        )}

        {!loading && !error && info && (
          <div className="mobile-update-info">
            <div className="mobile-update-version">
              <span>发现新版本</span>
              <strong>v{info.versionName || info.versionCode}</strong>
            </div>
            {info.size ? <div className="mobile-update-size">安装包大小：{formatBytes(info.size)}</div> : null}
            {info.notes && <div className="mobile-update-notes">{info.notes}</div>}
            {downloadedPath && !installError && (
              <div className="mobile-update-hint">已下载，正在打开系统安装器…</div>
            )}
            {installError && (
              <div className="mobile-update-error">
                <span>{installError}</span>
                <button type="button" className="btn btn-secondary btn-sm" disabled={installing} onClick={() => install(downloadedPath).catch(() => undefined)}>
                  {installing ? <Loader2 size={14} className="spin" /> : null}
                  重试安装
                </button>
              </div>
            )}
            <div className="mobile-update-actions">
              <button type="button" className="btn btn-secondary" onClick={onClose}>稍后</button>
              <button type="button" className="btn btn-primary" disabled={downloading} onClick={() => downloadAndInstall().catch(() => undefined)}>
                {downloading ? <Loader2 size={15} className="spin" /> : <Download size={15} />}
                {downloading ? '正在下载…' : '立即更新'}
              </button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}
