import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  Check,
  Clock3,
  Cloud,
  Eye,
  EyeOff,
  Image as ImageIcon,
  ListMusic,
  Loader2,
  LockKeyhole,
  LogOut,
  Music2,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  UserRound
} from 'lucide-react'
import { normalizeCloudPhone, isValidCloudPhone, maskCloudPhone } from '@shared/cloudPhone'
import { useSettingsStore } from '@/store/settings'
import { useSyncStore } from '@/store/sync'
import { useLibraryStore } from '@/store/library'
import { toast } from '@/store/toast'
import { cn, formatDateTime, safeError } from '@/lib/utils'
import { fileToAvatarDataUrl } from '@/lib/avatar'
import { useBackLayer } from '@/lib/backLayers'
import { useHorizontalSwipe } from '@/lib/useHorizontalSwipe'
import { QqCamera, QqChevronLeft, QqChevronRight, QqCloud, QqRefresh } from './QqIcons'
import { ImageViewerModal, IMAGE_VIEWER_ICONS } from './ImageViewerModal'
import { saveImageToDevice } from '@/lib/saveImage'

interface SettingsSubpageProps {
  open: boolean
  title: string
  subtitle?: string
  onClose: () => void
  right?: ReactNode
  children: ReactNode
}

function SettingsSubpagePanel({ title, subtitle, onClose, right, children }: Omit<SettingsSubpageProps, 'open'>) {
  const pageRef = useRef<HTMLDivElement | null>(null)
  useBackLayer(true, onClose)
  useHorizontalSwipe(pageRef, {
    canNext: false,
    canPrev: true,
    onNext: () => undefined,
    onPrev: onClose,
    ignoreSelector: 'input, textarea, select'
  })

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return createPortal(
    <div className="qq-settings-subpage" role="dialog" aria-modal="true" aria-label={title}>
      <div className="qq-settings-subpage-scrim" />
      <div className="qq-settings-subpage-panel" ref={pageRef}>
        <div className="qq-settings-subpage-ambient" aria-hidden="true" />
        <header className="qq-settings-subpage-head">
          <button type="button" className="qq-settings-subpage-back" onClick={onClose} aria-label="返回">
            <QqChevronLeft size={27} />
          </button>
          <div className="qq-settings-subpage-heading">
            <h2>{title}</h2>
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
          <div className="qq-settings-subpage-head-right">{right}</div>
        </header>
        <div className="qq-settings-subpage-scroll">{children}</div>
      </div>
    </div>,
    document.body
  )
}

/** 设置页全屏子页面：支持右滑返回、系统返回键优先关闭当前子页面。 */
export function SettingsSubpage({ open, ...rest }: SettingsSubpageProps) {
  if (!open) return null
  return <SettingsSubpagePanel {...rest} />
}

/* ------------------------------------------------------------------ */
/* 个人资料子页面                                                       */
/* ------------------------------------------------------------------ */

export function ProfileSettingsSubpage({
  open,
  onClose,
  onOpenCloud
}: {
  open: boolean
  onClose: () => void
  onOpenCloud: () => void
}) {
  const settings = useSettingsStore((s) => s.settings)
  const update = useSettingsStore((s) => s.update)
  const syncStatus = useSyncStore((s) => s.status)
  const favorites = useLibraryStore((s) => s.favorites)
  const playlists = useLibraryStore((s) => s.playlists)
  const localTracks = useLibraryStore((s) => s.localTracks)
  const profileAvatarRef = useRef<HTMLInputElement | null>(null)
  const [avatarViewerOpen, setAvatarViewerOpen] = useState(false)

  const displayName = (settings.displayName || '').trim()
  const configured = Boolean(syncStatus?.configured)
  const accountName = configured ? maskCloudPhone(syncStatus?.config.username || '') : ''
  const shownName = displayName || accountName || 'PQ音乐用户'
  const initial = shownName.slice(0, 1).toUpperCase()

  const handleAvatarFile = (file: File | undefined) => {
    if (!file) return
    fileToAvatarDataUrl(file)
      .then((dataUrl) => {
        update({ avatar: dataUrl })
        toast.success('头像已更新', '会随云同步到其他设备')
      })
      .catch((err) => toast.error('头像处理失败', safeError(err)))
  }

  return (
    <>
    <SettingsSubpage
      open={open}
      title="个人资料"
      onClose={onClose}
      right={
        <span className="qq-settings-subpage-saved">
          <Check size={13} strokeWidth={2.6} />
          自动保存
        </span>
      }
    >
      <section className="qq-profile-hero">
        <div className="qq-profile-hero-glow" aria-hidden="true" />
        <button
          type="button"
          className="qq-profile-hero-avatar"
          onClick={() => setAvatarViewerOpen(true)}
          aria-label="查看头像大图"
        >
          <span className="qq-profile-hero-avatar-ring" aria-hidden="true" />
          {settings.avatar ? (
            <img src={settings.avatar} alt="头像" />
          ) : (
            <span className="qq-profile-hero-initial">{initial}</span>
          )}
          <span className="qq-profile-hero-camera">
            <QqCamera size={13} />
          </span>
        </button>
        <input
          ref={profileAvatarRef}
          type="file"
          accept="image/*"
          className="qq-avatar-input"
          onChange={(e) => {
            handleAvatarFile(e.target.files?.[0])
            e.target.value = ''
          }}
        />
        <h3>{shownName}</h3>
        <button
          type="button"
          className={cn('qq-profile-hero-pill', configured && 'online')}
          onClick={onOpenCloud}
        >
          <QqCloud size={13} />
          {configured ? `PQ 云 · ${accountName}` : '尚未登录 PQ 云账号'}
        </button>
        <div className="qq-profile-hero-avatar-actions">
          <button type="button" className="qq-profile-mini-btn" onClick={() => setAvatarViewerOpen(true)}>
            查看 / 更换头像
          </button>
          {settings.avatar ? (
            <button
              type="button"
              className="qq-profile-mini-btn ghost"
              onClick={() => {
                update({ avatar: '' })
                toast.success('已移除头像', '已恢复默认头像样式')
              }}
            >
              移除
            </button>
          ) : null}
        </div>
      </section>

      <div className="qq-profile-stats">
        <div>
          <strong>{playlists.length}</strong>
          <span>歌单</span>
        </div>
        <div>
          <strong>{favorites.length}</strong>
          <span>喜欢</span>
        </div>
        <div>
          <strong>{localTracks.length}</strong>
          <span>本地音乐</span>
        </div>
      </div>

      <div className="qq-settings-section-label">显示名称</div>
      <div className="qq-settings-field-card">
        <label className="qq-settings-field">
          <span>昵称</span>
          <div className="qq-settings-field-input-row">
            <input
              value={settings.displayName || ''}
              onChange={(e) => update({ displayName: e.target.value.slice(0, 24) })}
              placeholder={accountName || '例如：小谱'}
              maxLength={24}
              spellCheck={false}
              autoComplete="nickname"
            />
            <em>{(settings.displayName || '').length}/24</em>
          </div>
        </label>
        <p className="qq-settings-field-hint">显示在「我的」、账号与侧边栏；留空时自动使用云账号名，最多 24 个字符。</p>
      </div>

      <div className="qq-settings-section-label">云端</div>
      <button type="button" className="qq-settings-link-card" onClick={onOpenCloud}>
        <div className="qq-set-art qq-set-art-blue" aria-hidden="true">
          <Cloud size={22} />
        </div>
        <div className="qq-settings-link-text">
          <strong>PQ 云同步</strong>
          <span>
            {configured
              ? `${accountName} · 上次同步 ${syncStatus?.config.lastSyncAt ? formatDateTime(syncStatus.config.lastSyncAt) : '尚未同步'}`
              : '登录后同步头像、昵称、歌单、收藏、封面与设置'}
          </span>
        </div>
        <span className={cn('qq-settings-status-dot', configured && 'online')} />
        <QqChevronRight size={18} className="qq-settings-link-arrow" />
      </button>

      <p className="qq-settings-footnote">资料修改会自动保存，并随 PQ 云同步到其他设备。</p>
    </SettingsSubpage>
    <ImageViewerModal
      open={avatarViewerOpen && open}
      onClose={() => setAvatarViewerOpen(false)}
      src={settings.avatar || ''}
      alt={`${shownName} 的头像`}
      shape="circle"
      title={shownName}
      subtitle={settings.avatar ? '个人头像 · 高清大图' : '尚未设置头像，点击下方更换头像'}
      fallbackText={initial}
      actions={[
        {
          key: 'save',
          label: '保存头像',
          icon: IMAGE_VIEWER_ICONS.save,
          onClick: async () => {
            if (!settings.avatar) {
              toast.info('暂无头像可保存', '请先更换头像')
              return
            }
            try {
              const path = await saveImageToDevice(settings.avatar, `${shownName} - 头像`)
              toast.success('头像已保存到相册', path)
            } catch (err) {
              toast.error('保存头像失败', safeError(err))
            }
          }
        },
        {
          key: 'replace',
          label: '更换头像',
          icon: IMAGE_VIEWER_ICONS.replace,
          onClick: () => {
            setAvatarViewerOpen(false)
            window.setTimeout(() => profileAvatarRef.current?.click(), 80)
          }
        }
      ]}
    />
    </>
  )
}

/* ------------------------------------------------------------------ */
/* 云同步子页面                                                         */
/* ------------------------------------------------------------------ */

export function CloudSyncSettingsSubpage({ open, onClose }: { open: boolean; onClose: () => void }) {
  const status = useSyncStore((s) => s.status)
  const syncing = useSyncStore((s) => s.syncing)
  const loadStatus = useSyncStore((s) => s.loadStatus)
  const login = useSyncStore((s) => s.login)
  const syncNow = useSyncStore((s) => s.syncNow)
  const logout = useSyncStore((s) => s.logout)
  const favorites = useLibraryStore((s) => s.favorites)
  const playlists = useLibraryStore((s) => s.playlists)

  const [account, setAccount] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [confirmAction, setConfirmAction] = useState<'' | 'logout' | 'switch'>('')
  const [syncNote, setSyncNote] = useState('')

  useEffect(() => {
    if (!open) return
    setError('')
    setSyncNote('')
    setPassword('')
    setShowPassword(false)
    setBusy(false)
    setConfirmAction('')
    loadStatus()
      .then((s) => {
        const saved = s.config.provider === 'qiyin' ? s.config.username || '' : ''
        setAccount(saved)
        setLoaded(true)
      })
      .catch(() => setLoaded(true))
  }, [open, loadStatus])

  const configured = Boolean(status?.configured)
  const maskedAccount = configured ? maskCloudPhone(status?.config.username || '') : ''
  const accountLabel = status?.config?.username || ''
  const displayAccount = maskedAccount || (accountLabel ? maskCloudPhone(accountLabel) : '')
  const rawDeviceName = status?.config?.deviceName || ''
  const deviceName = rawDeviceName ? rawDeviceName.replace(/^unknown\s+/i, '') : '本机'

  const submitLogin = async () => {
    if (busy || syncing) return
    const normalized = normalizeCloudPhone(account)
    if (!isValidCloudPhone(normalized)) {
      setError('请输入正确的 PQ 云账号')
      return
    }
    if (!password) {
      setError('请输入登录密码')
      return
    }
    setBusy(true)
    setError('')
    let switched = false
    try {
      const result = await login({ phone: normalized, password })
      switched = Boolean(result.switched)
      setAccount(normalized)
      setPassword('')
    } catch (err) {
      const msg = safeError(err)
      setError(msg)
      toast.error('登录失败', msg)
      setBusy(false)
      return
    }
    try {
      const res = await syncNow('merge')
      setSyncNote(res.message || '同步完成')
      toast.success(switched ? '已切换账号' : '登录成功', `已同步该账号下的云数据 · ${res.message}`)
    } catch (err) {
      const msg = safeError(err)
      setError(`登录成功，但首次云端同步失败：${msg}。可点击「立即同步」重试。`)
      toast.error('云同步失败', msg)
    } finally {
      setBusy(false)
    }
  }

  const handleSync = async () => {
    if (busy || syncing) return
    setBusy(true)
    setError('')
    setSyncNote('')
    try {
      const res = await syncNow('merge')
      setSyncNote(res.message || '同步完成')
      toast.success('云同步完成', res.message)
    } catch (err) {
      const msg = safeError(err)
      setError(msg)
      toast.error('云同步失败', msg)
    } finally {
      setBusy(false)
    }
  }

  const performLogout = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await logout()
      setAccount('')
      setPassword('')
      setError('')
      setSyncNote('')
      setConfirmAction('')
      toast.success('已退出登录', '本机登录凭据已清除，本地歌单与音乐不受影响')
    } catch (err) {
      const msg = safeError(err)
      setError(msg)
      toast.error('退出登录失败', msg)
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingsSubpage
      open={open}
      title="云同步"
      subtitle={configured ? 'PQ 云 · 跨设备同步已开启' : 'PQ 云 · 账号由开发者分配'}
      onClose={onClose}
      right={
        configured ? (
          <span className="qq-cloud-head-pill online">
            <span />
            已连接
          </span>
        ) : (
          <span className="qq-cloud-head-pill">
            <span />
            未登录
          </span>
        )
      }
    >
      {!status && !loaded ? (
        <div className="qq-cloud-loading">
          <Loader2 size={22} className="qq-spin" />
          <span>正在读取云账号状态…</span>
        </div>
      ) : configured ? (
        <>
          <section className="qq-cloud-hero">
            <div className="qq-cloud-hero-glow" aria-hidden="true" />
            <div className="qq-cloud-hero-orb">
              <QqCloud size={34} />
            </div>
            <div className="qq-cloud-hero-text">
              <span className="qq-cloud-hero-kicker">PQ CLOUD SYNC</span>
              <h3>{displayAccount || 'PQ 云账号'}</h3>
              <p>
                <span className="qq-cloud-live-dot" />
                {status?.config.autoSync ? '自动同步运行中' : '云同步已连接'}
              </p>
            </div>
          </section>

          <button
            type="button"
            className={cn('qq-cloud-primary-btn', (busy || syncing) && 'busy')}
            onClick={handleSync}
            disabled={busy || syncing}
          >
            {busy || syncing ? <Loader2 size={20} className="qq-spin" /> : <QqRefresh size={20} />}
            <span>
              <strong>{busy || syncing ? '正在同步…' : '立即同步'}</strong>
              <em>{syncNote || '合并云端与本地数据，双端保持一致'}</em>
            </span>
          </button>

          {error ? (
            <div className="qq-cloud-error" role="alert">
              {error}
            </div>
          ) : null}

          <div className="qq-cloud-metrics">
            <div className="qq-cloud-metric">
              <span className="qq-cloud-metric-icon"><Clock3 size={16} /></span>
              <div>
                <span>上次同步</span>
                <strong>{status?.config.lastSyncAt ? formatDateTime(status.config.lastSyncAt) : '尚未同步'}</strong>
              </div>
            </div>
            <div className="qq-cloud-metric">
              <span className="qq-cloud-metric-icon"><Smartphone size={16} /></span>
              <div>
                <span>当前设备</span>
                <strong>{deviceName}</strong>
              </div>
            </div>
            <div className="qq-cloud-metric">
              <span className="qq-cloud-metric-icon"><ListMusic size={16} /></span>
              <div>
                <span>本地数据</span>
                <strong>{playlists.length} 歌单 · {favorites.length} 喜欢</strong>
              </div>
            </div>
            <div className="qq-cloud-metric">
              <span className="qq-cloud-metric-icon"><ShieldCheck size={16} /></span>
              <div>
                <span>云端空间</span>
                <strong>独立隔离 · 加密存储</strong>
              </div>
            </div>
          </div>

          <div className="qq-settings-section-label">同步内容</div>
          <div className="qq-cloud-chips">
            {['歌单', '喜欢', '最近播放', '头像与昵称', '手动封面', '歌词匹配', '播放设置', '下载设置'].map((item) => (
              <span key={item} className="qq-cloud-chip">
                <Check size={13} strokeWidth={2.6} />
                {item}
              </span>
            ))}
          </div>

          <div className="qq-settings-section-label">账号与设备</div>
          <div className="qq-settings-link-card static">
            <div className="qq-set-art qq-set-art-blue" aria-hidden="true">
              <UserRound size={22} />
            </div>
            <div className="qq-settings-link-text">
              <strong>{displayAccount || 'PQ 云账号'}</strong>
              <span>登录凭据仅保存在本机加密存储中，账号之间数据完全隔离</span>
            </div>
          </div>

          <div className="qq-cloud-actions">
            <button
              type="button"
              className="qq-cloud-action-btn"
              disabled={busy}
              onClick={() => setConfirmAction('switch')}
            >
              切换账号
            </button>
            <button
              type="button"
              className="qq-cloud-action-btn danger"
              disabled={busy}
              onClick={() => setConfirmAction('logout')}
            >
              <LogOut size={16} />
              退出当前账号
            </button>
          </div>

          {confirmAction ? (
            <div className="qq-cloud-confirm">
              <div>
                <strong>{confirmAction === 'switch' ? '切换云账号？' : '退出当前云账号？'}</strong>
                <span>仅清除本机保存的登录凭据，本地歌单、收藏与音乐文件不会删除。</span>
              </div>
              <div className="qq-cloud-confirm-actions">
                <button type="button" className="qq-cloud-confirm-cancel" onClick={() => setConfirmAction('')}>
                  取消
                </button>
                <button type="button" className="qq-cloud-confirm-ok" onClick={performLogout}>
                  {confirmAction === 'switch' ? '退出并切换' : '确认退出'}
                </button>
              </div>
            </div>
          ) : null}

          <p className="qq-settings-footnote">
            <LockKeyhole size={12} /> 云同步采用账号专属隔离空间，退出账号不会影响本地曲库。
          </p>
        </>
      ) : (
        <>
          <section className="qq-cloud-login-hero">
            <div className="qq-cloud-login-orb" aria-hidden="true">
              <span className="qq-cloud-login-ring" />
              <QqCloud size={38} />
            </div>
            <h3>登录 PQ 云</h3>
            <p>一个账号，同步你在所有设备上的歌单、收藏、封面与设置。</p>
          </section>

          <div className="qq-cloud-form">
            <label className="qq-cloud-field">
              <span>PQ 云账号</span>
              <div className="qq-cloud-field-box">
                <UserRound size={18} />
                <input
                  value={account}
                  onChange={(e) => {
                    setAccount(e.target.value)
                    if (error) setError('')
                  }}
                  placeholder="请输入手机号 / 云账号"
                  autoComplete="username"
                  inputMode="text"
                  spellCheck={false}
                  autoCapitalize="off"
                  disabled={busy || syncing}
                />
              </div>
            </label>
            <label className="qq-cloud-field">
              <span>登录密码</span>
              <div className="qq-cloud-field-box">
                <LockKeyhole size={18} />
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value)
                    if (error) setError('')
                  }}
                  placeholder="请输入登录密码"
                  autoComplete="current-password"
                  disabled={busy || syncing}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') submitLogin().catch(() => undefined)
                  }}
                />
                <button
                  type="button"
                  className="qq-cloud-eye"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                >
                  {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
            </label>

            {error ? (
              <div className="qq-cloud-error" role="alert">
                {error}
              </div>
            ) : null}

            <button
              type="button"
              className={cn('qq-cloud-submit-btn', (busy || syncing) && 'busy')}
              onClick={submitLogin}
              disabled={busy || syncing}
            >
              {busy || syncing ? <Loader2 size={20} className="qq-spin" /> : null}
              {busy || syncing ? '登录并同步中…' : '登录并同步'}
            </button>
          </div>

          <div className="qq-cloud-security-card">
            <span className="qq-cloud-security-icon"><ShieldCheck size={20} /></span>
            <div>
              <strong>专属空间 · 安全隔离</strong>
              <p>账号仅由开发者手动分配，不提供公开注册入口。登录凭据保存在本机安全存储，每个账号的云端数据独立隔离。</p>
            </div>
          </div>

          <div className="qq-cloud-feature-list">
            {[
              { icon: <Music2 size={18} />, title: '歌单与喜欢', desc: '多端合并去重，修改自动同步' },
              { icon: <ImageIcon size={18} />, title: '封面与头像', desc: '手动封面与个性资料跨端保留' },
              { icon: <RefreshCw size={18} />, title: '后台自动同步', desc: '本地改动在后台增量合并' }
            ].map((item) => (
              <div key={item.title} className="qq-cloud-feature-item">
                <span>{item.icon}</span>
                <div>
                  <strong>{item.title}</strong>
                  <em>{item.desc}</em>
                </div>
              </div>
            ))}
          </div>

          <p className="qq-settings-footnote">
            <LockKeyhole size={12} /> 登录即开始首次合并同步，本地已有数据不会丢失。
          </p>
        </>
      )}
    </SettingsSubpage>
  )
}
