import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  Camera,
  Eye,
  EyeOff,
  Loader2,
  RefreshCw
} from 'lucide-react'
import { useAppStore } from '@/store/app'
import { useSyncStore } from '@/store/sync'
import { useSettingsStore } from '@/store/settings'
import { toast } from '@/store/toast'
import { formatDateTime, safeError } from '@/lib/utils'
import { fileToAvatarDataUrl } from '@/lib/avatar'
import { isValidCloudPhone, maskCloudPhone, normalizeCloudPhone } from '@shared/cloudPhone'
import { Modal } from './Modal'

/**
 * PQ 云登录 / 账号管理：傻瓜式「账号 + 密码」，无注册入口、无 WebDAV 字段。
 * 账号由开发者通过 cloudAccounts.ts 手动注入；登录成功后自动合并同步该账号的云数据。
 * 1.7.22 视觉重构：去除高饱和霓虹边框/悬浮光球/卡片堆叠，采用克制的石墨黑层次、
 * 细分隔线、大留白与单一主操作，接近系统级账号中心的安静高级感。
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

  const [view, setView] = useState<'form' | 'account'>('form')
  const [account, setAccount] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirmLogout, setConfirmLogout] = useState(false)

  useEffect(() => {
    if (!open) return
    setError('')
    setPassword('')
    setShowPassword(false)
    setBusy(false)
    setConfirmLogout(false)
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
    if (!confirmLogout) {
      setConfirmLogout(true)
      return
    }
    try {
      await logout()
      toast.success('已退出登录', '本机登录凭据已清除')
      setAccount('')
      setPassword('')
      setError('')
      setConfirmLogout(false)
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
    setConfirmLogout(false)
  }

  const configured = Boolean(status?.configured)
  const displayName = displayNameRaw.trim()
  const accountName = displayName || 'PQ 云用户'
  const initial = accountName.slice(0, 1).toUpperCase()
  const maskedAccount = maskCloudPhone(status?.config.username || account)
  const lastSyncLabel = status?.config.lastSyncAt ? formatDateTime(status.config.lastSyncAt) : '尚未同步'
  const deviceName = status?.config.deviceName || '本机'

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
      className={`login-modal-panel pq-acc-modal${accountView ? ' is-account' : ''}`}
      title={accountView ? '账号管理' : '登录 PQ 云'}
      width={500}
    >
      {accountView ? (
        <div className="pq-acc pq-acc-manage login-view-enter" key="account">
          <section className="pq-acc-identity">
            <button
              type="button"
              className="pq-acc-avatar"
              onClick={() => avatarInputRef.current?.click()}
              title="更换头像"
              aria-label="更换头像"
            >
              {avatar ? <img src={avatar} alt="头像" /> : <span>{initial}</span>}
              <i className="pq-acc-avatar-cam"><Camera size={13} /></i>
            </button>
            <input
              ref={avatarInputRef}
              type="file"
              accept="image/*"
              className="pq-acc-avatar-input"
              onChange={(e) => {
                handleAvatarFile(e.target.files?.[0])
                e.target.value = ''
              }}
            />
            <h2>{accountName}</h2>
            <p className="pq-acc-phone">{maskedAccount ? `账号 ${maskedAccount}` : 'PQ 云账号'}</p>
            <div className="pq-acc-state"><i aria-hidden="true" />云同步已开启</div>
          </section>

          <section className="pq-acc-group" aria-label="账号信息">
            <label className="pq-acc-row pq-acc-row-edit">
              <span className="pq-acc-row-label">用户名</span>
              <input
                id="pq-account-name"
                value={displayNameRaw}
                onChange={(e) => updateSettings({ displayName: e.target.value.slice(0, 24) })}
                placeholder="设置用户名"
                maxLength={24}
                aria-label="用户名"
              />
            </label>
            <div className="pq-acc-row">
              <span className="pq-acc-row-label">上次同步</span>
              <span className="pq-acc-row-value">{lastSyncLabel}</span>
            </div>
            <div className="pq-acc-row">
              <span className="pq-acc-row-label">当前设备</span>
              <span className="pq-acc-row-value">{deviceName}</span>
            </div>
            <div className="pq-acc-row">
              <span className="pq-acc-row-label">专属空间</span>
              <span className="pq-acc-row-value">仅当前账号可见</span>
            </div>
            <div className="pq-acc-row">
              <span className="pq-acc-row-label">数据保护</span>
              <span className="pq-acc-row-value">AES-256-GCM 端到端加密</span>
            </div>
          </section>

          {error && <div className="pq-acc-error">{error}</div>}

          <div className="pq-acc-actions">
            <button type="button" className="pq-acc-primary" onClick={handleSync} disabled={busy || syncing}>
              {busy || syncing ? <Loader2 size={19} className="spin" /> : <RefreshCw size={18} />}
              <span>{busy || syncing ? '正在同步…' : '立即同步'}</span>
            </button>
            <div className="pq-acc-links">
              <button type="button" className="pq-acc-link" onClick={switchAccount} disabled={busy}>
                切换账号
              </button>
              <i aria-hidden="true" />
              <button
                type="button"
                className={`pq-acc-link danger${confirmLogout ? ' armed' : ''}`}
                onClick={handleLogout}
                disabled={busy}
              >
                {confirmLogout ? '再次点击确认退出' : '退出登录'}
              </button>
            </div>
          </div>

          <p className="pq-acc-footnote">
            登录密码不会上传或以明文保存，同步数据由你的密码派生密钥做端到端加密，云端只保存密文。每个账号使用独立云端空间；退出登录仅清除本机凭据，不会删除本地歌单与音乐。
          </p>
        </div>
      ) : (
        <div className="pq-acc pq-acc-login login-view-enter" key="form">
          <section className="pq-acc-welcome">
            <h2>欢迎回来</h2>
            <p>登录 PQ 云，让喜欢的音乐跨设备跟随你</p>
          </section>

          <div className="pq-acc-form">
            <label className="pq-acc-input">
              <span>账号</span>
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
            </label>
            <label className="pq-acc-input password">
              <span>密码</span>
              <input
                id="pq-login-password"
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') submitLogin() }}
                placeholder="请输入登录密码"
                autoComplete="current-password"
              />
              <button
                type="button"
                className="pq-acc-eye"
                onClick={(e) => {
                  e.preventDefault()
                  setShowPassword((v) => !v)
                }}
                aria-label={showPassword ? '隐藏密码' : '显示密码'}
              >
                {showPassword ? <EyeOff size={19} /> : <Eye size={19} />}
              </button>
            </label>
          </div>

          {error && <div className="pq-acc-error">{error}</div>}

          <div className="pq-acc-actions">
            <button type="button" className="pq-acc-primary" onClick={submitLogin} disabled={busy || syncing}>
              {busy || syncing ? <Loader2 size={19} className="spin" /> : null}
              <span>{busy || syncing ? '正在登录并同步…' : '登录并同步'}</span>
              {busy || syncing ? null : <ArrowRight size={18} />}
            </button>
            <button type="button" className="pq-acc-skip" onClick={close} disabled={busy}>
              暂不登录
            </button>
          </div>

          <p className="pq-acc-footnote">
            多端同步 · 端到端加密 · 账号独立空间。云账号由开发者手动开通，应用内不提供注册入口；登录后云端与本机数据会自动加密合并，并在后续保持同步。
          </p>
        </div>
      )}
    </Modal>
  )
}
