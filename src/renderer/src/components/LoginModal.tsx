import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeftRight,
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
  Phone,
  RefreshCw,
  ShieldCheck,
  UserCheck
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
 * PQ 云登录：傻瓜式手机号 + 密码，无注册入口，无 WebDAV 字段。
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
  const [phone, setPhone] = useState('')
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
        const savedPhone = s.config.provider === 'qiyin' ? s.config.username || '' : ''
        setPhone(savedPhone)
      })
      .catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const submitLogin = async () => {
    if (busy || syncing) return
    const normalizedPhone = normalizeCloudPhone(phone)
    if (!isValidCloudPhone(normalizedPhone)) {
      setError('请输入 11 位手机号')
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
      result = await login({ phone: normalizedPhone, password })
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
      setPhone('')
      setPassword('')
      setError('')
      setView('form')
      close()
    } catch (err) {
      toast.error('退出登录失败', safeError(err))
    }
  }

  const configured = Boolean(status?.configured)
  const displayName = displayNameRaw.trim()
  const accountName = displayName || 'PQ 云用户'
  const initial = accountName.slice(0, 1).toUpperCase()
  const maskedPhone = maskCloudPhone(status?.config.username || phone)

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
      title={accountView ? 'PQ 云账号' : '登录 PQ 音乐云'}
      subtitle={accountView ? '登录后自动同步该账号下的歌单、喜欢、最近播放与设置' : '只需手机号和密码，登录后自动同步你的歌单、喜欢与设置'}
      width={540}
      footer={
        accountView ? (
          <>
            <button type="button" className="btn btn-ghost" onClick={close}>
              关闭
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => { setView('form'); setError(''); setPassword('') }} disabled={busy}>
              <ArrowLeftRight size={16} />
              切换账号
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
            <button type="button" className="btn btn-primary" onClick={submitLogin} disabled={busy || syncing}>
              {busy || syncing ? <Loader2 size={16} className="spin" /> : <LogIn size={16} />}
              {busy || syncing ? '正在登录并同步…' : '登录并同步'}
            </button>
          </>
        )
      }
    >
      {accountView ? (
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
                <Phone size={14} />
                {maskedPhone} · 已登录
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
              placeholder="例如：小谱"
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
              <span>数据隔离</span>
              <strong>
                <UserCheck size={13} />
                仅同步当前账号专属云端空间
              </strong>
            </div>
            <div className="login-info-row">
              <span>加密方式</span>
              <strong>
                <ShieldCheck size={13} />
                {mobile ? '端到端加密 · 凭据应用私有保存' : '端到端加密 · 凭据系统加密保存'}
              </strong>
            </div>
          </div>
          {error && <div className="login-error">{error}</div>}
          <div className="login-actions-row">
            <button type="button" className="btn btn-danger-ghost btn-sm" onClick={handleLogout}>
              <LogOut size={15} />
              退出登录
            </button>
          </div>
          <div className="dialog-note">
            <ShieldCheck size={14} />
            <span>
              登录密码不会上传到云端，也不会以明文保存；同步数据由你的密码派生密钥做 AES-256-GCM 端到端加密，云端只保存密文。每个账号使用独立云端空间，互不混淆。退出登录只会清除本机登录凭据，不会删除本地歌单与音乐。
            </span>
          </div>
        </div>
      ) : (
        <div className="login-form">
          <div className="login-cloud-hero">
            <span className="login-cloud-hero-icon"><Cloud size={22} /></span>
            <div>
              <strong>一个账号，多端同步</strong>
              <p>歌单、收藏、最近播放、封面/音源/歌词手动选择与设置，登录后自动同步到你的所有设备。</p>
            </div>
          </div>
          <div className="login-quick-form">
            <div className="form-field">
              <label htmlFor="pq-login-phone">手机号</label>
              <input
                id="pq-login-phone"
                className="pq-login-input"
                value={phone}
                onChange={(e) => setPhone(e.target.value.replace(/[^\d]/g, '').slice(0, 11))}
                onKeyDown={(e) => { if (e.key === 'Enter') submitLogin() }}
                placeholder="请输入 11 位手机号"
                inputMode="numeric"
                autoComplete="username"
                spellCheck={false}
                autoFocus
              />
            </div>
            <div className="form-field">
              <label htmlFor="pq-login-password">密码</label>
              <div className="password-input">
                <input
                  id="pq-login-password"
                  className="pq-login-input"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') submitLogin() }}
                  placeholder="请输入登录密码"
                  autoComplete="current-password"
                />
                <button
                  type="button"
                  className="password-eye"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>
          </div>
          {error && <div className="login-error">{error}</div>}
          <div className="login-feature-row">
            <span>
              <CloudUpload size={15} />
              登录后自动同步
            </span>
            <span>
              <KeyRound size={14} />
              端到端加密
            </span>
            <span>
              <ShieldCheck size={15} />
              账号数据互相独立
            </span>
          </div>
          <div className="dialog-note">
            <ShieldCheck size={14} />
            <span>
              云账号由开发者手动开通，应用内不提供注册入口。如果你还没有账号或忘记密码，请联系开发者处理。登录后，云端数据与本机数据会自动加密合并，并在后续自动保持同步。
            </span>
          </div>
        </div>
      )}
    </Modal>
  )
}
