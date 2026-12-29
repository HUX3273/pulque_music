import { useEffect, useRef, useState } from 'react'
import {
  Camera,
  CheckCircle2,
  Cloud,
  CloudUpload,
  Eye,
  EyeOff,
  KeyRound,
  Laptop,
  Loader2,
  LogIn,
  LogOut,
  RefreshCw,
  Settings,
  ShieldCheck
} from 'lucide-react'
import type { SyncConfigInput, SyncProvider } from '@shared/types'
import { useAppStore } from '@/store/app'
import { useSyncStore } from '@/store/sync'
import { useSettingsStore } from '@/store/settings'
import { toast } from '@/store/toast'
import { cn, formatDateTime, safeError } from '@/lib/utils'
import { SYNC_PROVIDERS, syncProviderLabel } from '@/lib/syncProviders'
import { isMobileApp } from '@/lib/platform'
import { fileToAvatarDataUrl } from '@/lib/avatar'
import { Modal } from './Modal'

export function LoginModal() {
  const open = useAppStore((s) => s.loginOpen)
  const close = useAppStore((s) => s.closeLogin)
  const navigate = useAppStore((s) => s.navigate)
  const status = useSyncStore((s) => s.status)
  const syncing = useSyncStore((s) => s.syncing)
  const loadStatus = useSyncStore((s) => s.loadStatus)
  const saveConfig = useSyncStore((s) => s.saveConfig)
  const syncNow = useSyncStore((s) => s.syncNow)
  const logout = useSyncStore((s) => s.logout)
  const avatar = useSettingsStore((s) => s.settings.avatar || '')
  const displayNameRaw = useSettingsStore((s) => s.settings.displayName || '')
  const updateSettings = useSettingsStore((s) => s.update)
  const avatarInputRef = useRef<HTMLInputElement | null>(null)

  const mobile = isMobileApp()
  const [view, setView] = useState<'form' | 'account'>('form')
  const [provider, setProvider] = useState<SyncProvider>('jianguoyun')
  const [url, setUrl] = useState('https://dav.jianguoyun.com/dav/')
  const [username, setUsername] = useState('')
  const [remotePath, setRemotePath] = useState('Qiyin/qiyin-sync.json')
  const [password, setPassword] = useState('')
  const [passphrase, setPassphrase] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showPassphrase, setShowPassphrase] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    setError('')
    setPassword('')
    setPassphrase('')
    setBusy(false)
    loadStatus()
      .then((s) => {
        const c = s.config
        setProvider(c.provider)
        setUrl(c.url || 'https://dav.jianguoyun.com/dav/')
        setUsername(c.username || '')
        setRemotePath(c.remotePath || 'Qiyin/qiyin-sync.json')
        setView(s.configured ? 'account' : 'form')
      })
      .catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const buildInput = (): SyncConfigInput => {
    const current = useSyncStore.getState().status
    const u = url.trim()
    if (!/^https?:\/\//i.test(u)) throw new Error('WebDAV 地址需要以 http:// 或 https:// 开头')
    if (!username.trim()) throw new Error('请填写云账号（WebDAV 用户名或邮箱）')
    if (!remotePath.trim()) throw new Error('请填写云端文件路径')
    if (!current?.hasPassword && !password) throw new Error('请填写应用密码（WebDAV 密码）')
    if (!current?.hasPassphrase && passphrase.length < 6) throw new Error('请设置至少 6 位的同步密码（用于端到端加密）')
    if (passphrase && passphrase.length < 6) throw new Error('同步密码至少需要 6 位')
    return {
      provider,
      url: u,
      username: username.trim(),
      remotePath: remotePath.trim(),
      autoSync: true,
      password: password || undefined,
      passphrase: passphrase || undefined
    }
  }

  const submitLogin = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await saveConfig(buildInput())
      setPassword('')
      setPassphrase('')
      const res = await syncNow('merge')
      toast.success('登录成功', `已自动同步该账号下的云数据 · ${res.message}`)
      close()
    } catch (err) {
      const msg = safeError(err)
      setError(msg)
      toast.error('登录失败', msg)
    } finally {
      setBusy(false)
    }
  }

  const handleSync = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const res = await syncNow('merge')
      toast.success('云同步完成', res.message)
    } catch (err) {
      const msg = safeError(err)
      setError(msg)
      toast.error('云同步失败', msg)
    } finally {
      setBusy(false)
    }
  }

  const handleLogout = async () => {
    if (!window.confirm('确定退出当前云账号吗？退出后本机将删除已保存的 WebDAV 密码与同步密码，本地歌单与音乐不会删除。')) return
    try {
      await logout()
      toast.success('已退出登录', '本机云同步凭据已清除')
      close()
    } catch (err) {
      toast.error('退出登录失败', safeError(err))
    }
  }

  const configured = Boolean(status?.configured)
  const displayName = displayNameRaw.trim()
  const accountName = displayName || status?.config.username || '云账号'
  const initial = accountName.slice(0, 1).toUpperCase()

  const handleAvatarFile = (file: File | undefined) => {
    if (!file) return
    fileToAvatarDataUrl(file)
      .then((dataUrl) => {
        updateSettings({ avatar: dataUrl })
        toast.success('头像已更新', '会随云同步到其他设备')
      })
      .catch((err) => toast.error('头像处理失败', safeError(err)))
  }

  return (
    <Modal
      open={open}
      onClose={close}
      title={view === 'account' && configured ? '云账号' : '登录谱雀音乐云账号'}
      subtitle={
        view === 'account' && configured
          ? '登录后自动同步该账号下的歌单、喜欢、最近播放与设置'
          : '使用你的 WebDAV 云账号登录，登录后自动同步对应账号下的云数据'
      }
      width={560}
      footer={
        view === 'account' && configured ? (
          <>
            <button type="button" className="btn btn-ghost" onClick={close}>
              关闭
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setView('form')} disabled={busy}>
              <Settings size={16} />
              重新配置
            </button>
            <button type="button" className="btn btn-primary" onClick={handleSync} disabled={busy || syncing}>
              {busy || syncing ? <Loader2 size={16} className="spin" /> : <RefreshCw size={16} />}
              {busy || syncing ? '同步中…' : '立即同步'}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn btn-ghost" onClick={close} disabled={busy}>
              取消
            </button>
            <button type="button" className="btn btn-primary" onClick={submitLogin} disabled={busy}>
              {busy ? <Loader2 size={16} className="spin" /> : <LogIn size={16} />}
              {busy ? '正在登录并同步…' : '登录并同步'}
            </button>
          </>
        )
      }
    >
      {view === 'account' && configured ? (
        <div className="login-account">
          <div className="login-account-head">
            <button type="button" className="login-avatar login-avatar-btn" onClick={() => avatarInputRef.current?.click()} title="更换头像">
              {avatar ? <img src={avatar} alt="头像" /> : initial}
              <span className="login-avatar-cam"><Camera size={12} /></span>
            </button>
            <input
              ref={avatarInputRef}
              type="file"
              accept="image/*"
              className="login-avatar-input"
              onChange={(e) => {
                handleAvatarFile(e.target.files?.[0])
                e.target.value = ''
              }}
            />
            <div className="login-account-text">
              <div className="login-account-name">{accountName}</div>
              <div className="login-account-sub">
                <Cloud size={14} />
                {syncProviderLabel(status!.config.provider)} · 已登录
              </div>
            </div>
            <span className="login-status-pill">
              <CheckCircle2 size={14} />
              云同步已开启
            </span>
          </div>
          <div className="login-name-row">
            <span>自定义用户名</span>
            <input
              value={displayNameRaw}
              onChange={(e) => updateSettings({ displayName: e.target.value.slice(0, 24) })}
              placeholder={status?.config.username || '例如：小谱'}
              maxLength={24}
            />
          </div>
          <div className="login-info-grid">
            <div className="login-info-row">
              <span>上次同步</span>
              <strong>{status?.config.lastSyncAt ? formatDateTime(status.config.lastSyncAt) : '尚未同步'}</strong>
            </div>
            <div className="login-info-row">
              <span>当前设备</span>
              <strong>
                <Laptop size={13} />
                {status?.config.deviceName || '本机'}
              </strong>
            </div>
            <div className="login-info-row">
              <span>云端文件</span>
              <strong title={status?.config.remotePath}>{status?.config.remotePath}</strong>
            </div>
            <div className="login-info-row">
              <span>凭据安全</span>
              <strong>
                <ShieldCheck size={13} />
                {mobile ? 'WebDAV 密码与同步密码保存在应用私有存储' : 'WebDAV 密码与同步密码已加密保存'}
              </strong>
            </div>
          </div>
          {error && <div className="login-error">{error}</div>}
          <div className="login-actions-row">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                close()
                navigate({ name: 'settings' })
              }}
            >
              <Settings size={15} />
              打开云同步设置
            </button>
            <button type="button" className="btn btn-danger-ghost btn-sm" onClick={handleLogout}>
              <LogOut size={15} />
              退出登录
            </button>
          </div>
          <div className="dialog-note">
            <ShieldCheck size={14} />
            <span>
              同步数据使用同步密码进行 AES-256-GCM 端到端加密，云端只保存密文；本地音乐文件与下载目录不会上传。退出登录只会清除本机保存的云同步凭据，不会删除本地歌单与音乐。
            </span>
          </div>
        </div>
      ) : (
        <div className="login-form">
          <div className="sync-provider-grid">
            {SYNC_PROVIDERS.map((p) => (
              <button
                key={p.value}
                type="button"
                className={cn('sync-provider', provider === p.value && 'active')}
                onClick={() => {
                  setProvider(p.value)
                  if (p.url) setUrl(p.url)
                  else if (url === 'https://dav.jianguoyun.com/dav/') setUrl('')
                }}
              >
                <strong>{p.label}</strong>
                <span>{p.desc}</span>
              </button>
            ))}
          </div>
          <div className="sync-form-grid">
            <div className="form-field sync-field-wide">
              <label>WebDAV 地址</label>
              <input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder={SYNC_PROVIDERS.find((p) => p.value === provider)?.placeholder || 'https://example.com/dav/'}
                spellCheck={false}
              />
            </div>
            <div className="form-field">
              <label>云账号（WebDAV 用户名 / 邮箱）</label>
              <input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="坚果云登录邮箱 / WebDAV 用户名"
                spellCheck={false}
                autoComplete="username"
              />
            </div>
            <div className="form-field">
              <label>应用密码（WebDAV 密码）</label>
              <div className="password-input">
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={status?.hasPassword ? '已保存，留空则保持不变' : '坚果云「安全选项 → 第三方应用管理」生成的应用密码'}
                  autoComplete="current-password"
                />
                <button type="button" className="password-eye" onClick={() => setShowPassword((v) => !v)} aria-label="显示或隐藏密码">
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>
            <div className="form-field">
              <label>同步密码（端到端加密）</label>
              <div className="password-input">
                <input
                  type={showPassphrase ? 'text' : 'password'}
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  placeholder={status?.hasPassphrase ? '已保存，留空则保持不变' : '至少 6 位，所有客户端需填写相同密码'}
                  autoComplete="new-password"
                />
                <button type="button" className="password-eye" onClick={() => setShowPassphrase((v) => !v)} aria-label="显示或隐藏同步密码">
                  {showPassphrase ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>
            <div className="form-field sync-field-wide">
              <label>云端文件路径</label>
              <input
                value={remotePath}
                onChange={(e) => setRemotePath(e.target.value)}
                placeholder="Qiyin/qiyin-sync.json"
                spellCheck={false}
              />
            </div>
          </div>
          {error && <div className="login-error">{error}</div>}
          <div className="login-feature-row">
            <span>
              <CloudUpload size={15} />
              登录后自动合并并同步
            </span>
            <span>
              <KeyRound size={15} />
              端到端加密
            </span>
            <span>
              <ShieldCheck size={15} />
              {mobile ? '凭据应用私有保存' : '凭据本机加密保存'}
            </span>
          </div>
          <div className="dialog-note">
            <ShieldCheck size={14} />
            <span>
              推荐使用坚果云 WebDAV：国内直连稳定、无需 VPN，免费版每月 1GB 上传流量足够个人歌单与设置使用。首次登录时，如果云端还没有该账号的同步文件，会自动把本地数据加密上传；如果云端已有数据，会与本地数据合并后同步。
            </span>
          </div>
        </div>
      )}
    </Modal>
  )
}
