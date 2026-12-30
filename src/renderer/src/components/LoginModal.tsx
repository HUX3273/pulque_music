import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeftRight,
  ArrowRight,
  Camera,
  CheckCircle2,
  CloudUpload,
  Eye,
  EyeOff,
  KeyRound,
  Laptop,
  Loader2,
  LockKeyhole,
  LogOut,
  Music2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  UserCheck,
  UserRound
} from 'lucide-react'
import { useAppStore } from '@/store/app'
import { useSyncStore } from '@/store/sync'
import { useSettingsStore } from '@/store/settings'
import { toast } from '@/store/toast'
import { formatDateTime, safeError } from '@/lib/utils'
import { isMobileApp } from '@/lib/platform'
import { fileToAvatarDataUrl } from '@/lib/avatar'
import { isValidCloudPhone, maskCloudPhone, normalizeCloudPhone } from '@shared/cloudPhone'
import { Modal } from './Modal'

/**
 * PQ 云登录 / 账号管理：傻瓜式「账号 + 密码」，无注册入口、无 WebDAV 字段。
 * 账号由开发者通过 cloudAccounts.ts 手动注入；登录成功后自动合并同步该账号的云数据。
 */
export function LoginModal() {
  const open = useAppStore((s) => s.loginOpen)
  const close = useAppStore((s) => s.closeLogin)
  const status = useSyncStore((s) => s.status)
  const syncing = useSyncStore((s) => s.syncing)
  const loadStatus = useSyncStore((s) => s.loadStatus)
  const login = useSyncStore((s) => s.login)
  const syncNow = useSyncStore((s) => s.syncNow)
  const logout = useSyncStore((s) => s.logout)
  const avatar = useSettingsStore((s) => s.settings.avatar || '')
  const displayNameRaw = useSettingsStore((s) => s.settings.displayName || '')
  const updateSettings = useSettingsStore((s) => s.update)
  const avatarInputRef = useRef<HTMLInputElement | null>(null)

  const mobile = isMobileApp()
  const [view, setView] = useState<'form' | 'account'>('form')
  const [account, setAccount] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    setError('')
    setPassword('')
    setShowPassword(false)
    setBusy(false)
    loadStatus()
      .then((s) => {
        setView(s.configured ? 'account' : 'form')
        const savedAccount = s.config.provider === 'qiyin' ? s.config.username || '' : ''
        setAccount(savedAccount)
      })
      .catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const submitLogin = async () => {
    if (busy || syncing) return
    const normalizedAccount = normalizeCloudPhone(account)
    if (!isValidCloudPhone(normalizedAccount)) {
      setError('请输入正确的账号')
      return
    }
    if (!password) {
      setError('请输入登录密码')
      return
    }
    setBusy(true)
    setError('')
    let result: { switched: boolean }
    try {
      result = await login({ phone: normalizedAccount, password })
      setAccount(normalizedAccount)
      setPassword('')
      setView('account')
    } catch (err) {
      const msg = safeError(err)
      setError(msg)
      toast.error('登录失败', msg)
      setBusy(false)
      return
    }
    try {
      const res = await syncNow('merge')
      toast.success(result.switched ? '已切换账号' : '登录成功', `已自动同步该账号下的云数据 · ${res.message}`)
      close()
    } catch (err) {
      const msg = safeError(err)
      setError(`登录成功，但首次云端同步失败：${msg}。可在账号页点击「立即同步」重试。`)
      toast.error('云同步失败', msg)
    } finally {
      setBusy(false)
    }
  }

  const handleSync = async () => {
    if (busy || syncing) return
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
    if (!window.confirm('确定退出当前云账号吗？退出后本机将清除已保存的登录凭据，本地歌单与音乐不会删除。')) return
    try {
      await logout()
      toast.success('已退出登录', '本机登录凭据已清除')
      setAccount('')
      setPassword('')
      setError('')
      setView('form')
      close()
    } catch (err) {
      toast.error('退出登录失败', safeError(err))
    }
  }

  const switchAccount = () => {
    setView('form')
    setError('')
    setPassword('')
    setShowPassword(false)
  }

  const configured = Boolean(status?.configured)
  const displayName = displayNameRaw.trim()
  const accountName = displayName || 'PQ 云用户'
  const initial = accountName.slice(0, 1).toUpperCase()
  const maskedAccount = maskCloudPhone(status?.config.username || account)
  const lastSyncLabel = status?.config.lastSyncAt ? formatDateTime(status.config.lastSyncAt) : '尚未同步'

  const handleAvatarFile = (file: File | undefined) => {
    if (!file) return
    fileToAvatarDataUrl(file)
      .then((dataUrl) => {
        updateSettings({ avatar: dataUrl })
        toast.success('头像已更新', '会随云同步到其他设备')
      })
      .catch((err) => toast.error('头像处理失败', safeError(err)))
  }

  const accountView = view === 'account' && configured

  return (
    <Modal
      open={open}
      onClose={close}
      className={`login-modal-panel${accountView ? ' is-account' : ''}`}
      title={
        <div className="login-topbar">
          <span className="login-topbar-mark"><Music2 size={16} /></span>
          <span>{accountView ? '账号管理' : 'PQ 音乐登录'}</span>
        </div>
      }
      width={560}
      footer={
        accountView ? (
          <div className="login-account-footer">
            <button type="button" className="login-secondary-btn" onClick={switchAccount} disabled={busy}>
              <ArrowLeftRight size={18} />
              切换账号
            </button>
            <button type="button" className="login-primary-btn" onClick={handleSync} disabled={busy || syncing}>
              {busy || syncing ? <Loader2 size={19} className="spin" /> : <RefreshCw size={18} />}
              <span>{busy || syncing ? '同步中…' : '立即同步'}</span>
            </button>
          </div>
        ) : (
          <div className="login-footer-stack">
            <button type="button" className="login-primary-btn" onClick={submitLogin} disabled={busy || syncing}>
              {busy || syncing ? <Loader2 size={19} className="spin" /> : null}
              <span>{busy || syncing ? '正在登录并同步…' : '登录并同步'}</span>
              {busy || syncing ? null : <ArrowRight size={19} />}
            </button>
            <button type="button" className="login-cancel-link" onClick={close} disabled={busy}>
              暂不登录
            </button>
          </div>
        )
      }
    >
      {accountView ? (
        <div className="login-account login-view-enter" key="account">
          <div className="login-account-hero">
            <span className="login-account-aurora" aria-hidden="true" />
            <button
              type="button"
              className="login-avatar login-avatar-btn"
              onClick={() => avatarInputRef.current?.click()}
              title="更换头像"
              aria-label="更换头像"
            >
              {avatar ? <img src={avatar} alt="头像" /> : initial}
              <span className="login-avatar-cam"><Camera size={13} /></span>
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
            <div className="login-account-copy">
              <span className="login-account-eyebrow">PQ CLOUD</span>
              <h2 className="login-account-name">{accountName}</h2>
              <div className="login-account-sub">
                <UserRound size={15} />
                <span>账号 {maskedAccount}</span>
              </div>
            </div>
            <span className="login-status-pill">
              <CheckCircle2 size={15} />
              云同步已开启
            </span>
          </div>

          <div className="login-name-row login-field">
            <span className="login-field-icon"><Sparkles size={19} /></span>
            <div className="login-field-main">
              <label className="login-field-label" htmlFor="pq-account-name">用户名</label>
              <input
                id="pq-account-name"
                value={displayNameRaw}
                onChange={(e) => updateSettings({ displayName: e.target.value.slice(0, 24) })}
                placeholder="例如：小谱"
                maxLength={24}
              />
            </div>
          </div>

          <div className="login-info-grid">
            <div className="login-info-card">
              <span className="login-info-icon"><RefreshCw size={18} /></span>
              <div>
                <span className="login-info-label">上次同步</span>
                <strong>{lastSyncLabel}</strong>
              </div>
            </div>
            <div className="login-info-card">
              <span className="login-info-icon"><Laptop size={18} /></span>
              <div>
                <span className="login-info-label">当前设备</span>
                <strong>{status?.config.deviceName || '本机'}</strong>
              </div>
            </div>
            <div className="login-info-card">
              <span className="login-info-icon"><UserCheck size={18} /></span>
              <div>
                <span className="login-info-label">专属空间</span>
                <strong>仅当前账号可见</strong>
              </div>
            </div>
            <div className="login-info-card">
              <span className="login-info-icon"><ShieldCheck size={18} /></span>
              <div>
                <span className="login-info-label">加密保护</span>
                <strong>{mobile ? '端到端加密 · 应用私有保存' : '端到端加密 · 系统加密保存'}</strong>
              </div>
            </div>
          </div>

          {error && <div className="login-error">{error}</div>}

          <button type="button" className="login-logout-btn" onClick={handleLogout}>
            <LogOut size={17} />
            退出当前账号
          </button>

          <div className="login-security-note">
            <span className="login-security-icon"><ShieldCheck size={18} /></span>
            <span>
              登录密码不会上传到云端，也不会以明文保存；同步数据由你的密码派生密钥做 AES-256-GCM 端到端加密，云端只保存密文。每个账号使用独立云端空间，互不混淆。退出登录只会清除本机登录凭据，不会删除本地歌单与音乐。
            </span>
          </div>
        </div>
      ) : (
        <div className="login-form login-view-enter" key="form">
          <div className="login-hero">
            <div className="login-hero-orb" aria-hidden="true">
              <span className="login-hero-ring ring-a" />
              <span className="login-hero-ring ring-b" />
              <span className="login-hero-logo"><Music2 size={30} /></span>
            </div>
            <h2>欢迎回来</h2>
            <p>登录 PQ 云，让喜欢的歌跨设备跟着你走</p>
          </div>

          <div className="login-quick-form">
            <div className="login-field">
              <span className="login-field-icon"><UserRound size={21} /></span>
              <div className="login-field-main">
                <label htmlFor="pq-login-account">账号</label>
                <input
                  id="pq-login-account"
                  value={account}
                  onChange={(e) => setAccount(e.target.value.replace(/[^\d]/g, '').slice(0, 11))}
                  onKeyDown={(e) => { if (e.key === 'Enter') submitLogin() }}
                  placeholder="请输入账号"
                  inputMode="numeric"
                  autoComplete="username"
                  spellCheck={false}
                />
              </div>
            </div>
            <div className="login-field">
              <span className="login-field-icon"><LockKeyhole size={21} /></span>
              <div className="login-field-main">
                <label htmlFor="pq-login-password">密码</label>
                <input
                  id="pq-login-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') submitLogin() }}
                  placeholder="请输入登录密码"
                  autoComplete="current-password"
                />
              </div>
              <button
                type="button"
                className="login-eye-btn"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? '隐藏密码' : '显示密码'}
              >
                {showPassword ? <EyeOff size={20} /> : <Eye size={20} />}
              </button>
            </div>
          </div>

          {error && <div className="login-error">{error}</div>}

          <div className="login-feature-row">
            <span><CloudUpload size={16} />多端同步</span>
            <span><KeyRound size={15} />端到端加密</span>
            <span><ShieldCheck size={16} />账号独立空间</span>
          </div>

          <div className="login-security-note">
            <span className="login-security-icon"><ShieldCheck size={18} /></span>
            <span>
              云账号由开发者手动开通，应用内不提供注册入口；如忘记账号或密码，请联系开发者处理。登录后云端与本机数据会自动加密合并，并在后续保持同步。
            </span>
          </div>
        </div>
      )}
    </Modal>
  )
}
