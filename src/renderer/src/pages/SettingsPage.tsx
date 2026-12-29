import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  CheckCircle2,
  Cloud,
  CloudDownload,
  CloudUpload,
  Database,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  Info,
  KeyRound,
  Keyboard,
  Laptop,
  Loader2,
  MonitorPlay,
  Palette,
  PlayCircle,
  RefreshCw,
  RotateCcw,
  Save,
  Settings as SettingsIcon,
  ShieldCheck,
  Wifi,
  XCircle
} from 'lucide-react'
import type { ApiTestResult, BackupData, DownloadQuality, Settings, SyncConfigInput, SyncProvider, SyncTestResult } from '@shared/types'
import { QUALITY_OPTIONS } from '@shared/quality'
import { useSettingsStore } from '@/store/settings'
import { usePlayerStore } from '@/store/player'
import { useLibraryStore } from '@/store/library'
import { useSyncStore } from '@/store/sync'
import { toast } from '@/store/toast'
import { cn, formatDateTime, safeError } from '@/lib/utils'
import { isMobileApp } from '@/lib/platform'
import { Logo } from '@/components/Logo'
import { SYNC_PROVIDERS } from '@/lib/syncProviders'
import { fileToAvatarDataUrl } from '@/lib/avatar'

function Toggle({
  checked,
  onChange,
  disabled
}: {
  checked: boolean
  onChange: (v: boolean) => void
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      className={cn('toggle', checked && 'on')}
      onClick={() => onChange(!checked)}
      disabled={disabled}
    >
      <span />
    </button>
  )
}

function SettingRow({ title, desc, children }: { title: string; desc?: string; children: ReactNode }) {
  return (
    <div className="setting-row">
      <div className="setting-row-text">
        <div className="setting-row-title">{title}</div>
        {desc && <div className="setting-row-desc">{desc}</div>}
      </div>
      <div className="setting-row-control">{children}</div>
    </div>
  )
}

function SectionCard({
  icon,
  title,
  desc,
  children
}: {
  icon: ReactNode
  title: string
  desc?: string
  children: ReactNode
}) {
  return (
    <section className="settings-card">
      <div className="settings-card-head">
        <div className="settings-card-icon">{icon}</div>
        <div>
          <h2>{title}</h2>
          {desc && <p>{desc}</p>}
        </div>
      </div>
      <div className="settings-card-body">{children}</div>
    </section>
  )
}

const ACCENTS: { value: Settings['accent']; label: string; color: string }[] = [
  { value: 'jade', label: '青黛', color: '#2ee6b6' },
  { value: 'amber', label: '琥珀', color: '#f6b545' },
  { value: 'coral', label: '珊瑚', color: '#ff7a7a' },
  { value: 'violet', label: '紫罗兰', color: '#a78bfa' }
]

const LYRIC_COLORS = ['#ffffff', '#2ee6b6', '#f6b545', '#ff8fa3', '#a78bfa', '#7dd3fc']

export function SettingsPage() {
  const settings = useSettingsStore((s) => s.settings)
  const update = useSettingsStore((s) => s.update)
  const reset = useSettingsStore((s) => s.reset)
  const avatarInputRef = useRef<HTMLInputElement | null>(null)
  const desktopLyricVisible = usePlayerStore((s) => s.desktopLyricVisible)
  const desktopLyricLocked = usePlayerStore((s) => s.desktopLyricLocked)
  const setDesktopLyricVisible = usePlayerStore((s) => s.setDesktopLyricVisible)
  const setDesktopLyricLocked = usePlayerStore((s) => s.setDesktopLyricLocked)

  const [info, setInfo] = useState<{ version: string; paths: { userData: string; downloads: string; music: string; cache: string } } | null>(null)
  const [apiBaseInput, setApiBaseInput] = useState(settings.apiBase)
  const [musicFreeUrlInput, setMusicFreeUrlInput] = useState(settings.musicFreeUrl || 'https://moro.cn.mt/plugins/index.json')
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<ApiTestResult | null>(null)
  const [backupBusy, setBackupBusy] = useState(false)
  const mobile = isMobileApp()

  const syncStatus = useSyncStore((s) => s.status)
  const syncing = useSyncStore((s) => s.syncing)
  const loadSyncStatus = useSyncStore((s) => s.loadStatus)
  const saveSyncConfig = useSyncStore((s) => s.saveConfig)
  const testSync = useSyncStore((s) => s.test)
  const syncNow = useSyncStore((s) => s.syncNow)
  const [syncProvider, setSyncProvider] = useState<SyncProvider>('jianguoyun')
  const [syncUrl, setSyncUrl] = useState('https://dav.jianguoyun.com/dav/')
  const [syncUsername, setSyncUsername] = useState('')
  const [syncRemotePath, setSyncRemotePath] = useState('Qiyin/qiyin-sync.json')
  const [syncAuto, setSyncAuto] = useState(true)
  const [syncPassword, setSyncPassword] = useState('')
  const [syncPassphrase, setSyncPassphrase] = useState('')
  const [showSyncPassword, setShowSyncPassword] = useState(false)
  const [showSyncPassphrase, setShowSyncPassphrase] = useState(false)
  const [syncTesting, setSyncTesting] = useState(false)
  const [syncTestResult, setSyncTestResult] = useState<SyncTestResult | null>(null)
  const [syncFormLoaded, setSyncFormLoaded] = useState(false)

  useEffect(() => {
    window.pulque.app.info().then(setInfo).catch(() => undefined)
  }, [])

  useEffect(() => {
    setApiBaseInput(settings.apiBase)
  }, [settings.apiBase])

  useEffect(() => {
    setMusicFreeUrlInput(settings.musicFreeUrl || 'https://moro.cn.mt/plugins/index.json')
  }, [settings.musicFreeUrl])

  useEffect(() => {
    loadSyncStatus().catch(() => undefined)
  }, [loadSyncStatus])

  useEffect(() => {
    if (!syncStatus || syncFormLoaded) return
    const c = syncStatus.config
    setSyncProvider(c.provider)
    setSyncUrl(c.url)
    setSyncUsername(c.username)
    setSyncRemotePath(c.remotePath)
    setSyncAuto(c.autoSync)
    setSyncFormLoaded(true)
  }, [syncStatus, syncFormLoaded])

  const chooseDir = async () => {
    try {
      const dir = await window.pulque.settings.chooseDownloadDir()
      if (dir) {
        update({ downloadDir: dir })
        toast.success('下载目录已更新', dir)
      }
    } catch (err) {
      toast.error('更改下载目录失败', safeError(err))
    }
  }

  const saveApiBase = () => {
    const value = apiBaseInput.trim().replace(/\/+$/, '')
    if (!/^https?:\/\//i.test(value)) {
      toast.error('API 地址无效', '请输入以 http:// 或 https:// 开头的地址')
      return
    }
    update({ apiBase: value })
    toast.success('API 代理地址已保存', value)
  }

  const resetApiBase = () => {
    const def = 'https://otter-music.pages.dev'
    setApiBaseInput(def)
    update({ apiBase: def })
    toast.success('已恢复默认 API 地址')
  }

  const enabledSources = {
    netease: true,
    joox: true,
    flac: true,
    musicfree: true,
    ...(settings.enabledSources || {})
  }
  const toggleSource = (key: 'netease' | 'joox' | 'flac' | 'musicfree', value: boolean) => {
    update({ enabledSources: { ...enabledSources, [key]: value } })
  }

  const saveMusicFreeUrl = () => {
    const value = musicFreeUrlInput.trim()
    if (!/^https?:\/\//i.test(value)) {
      toast.error('MusicFree 订阅地址无效', '请输入以 http:// 或 https:// 开头的地址')
      return
    }
    update({ musicFreeUrl: value })
    toast.success('MusicFree 订阅地址已保存', '下次搜索会加载新的插件列表')
    try {
      ;(window.pulque.api as any).warmupMusicFree?.()
    } catch {
      // best-effort
    }
  }

  const testConnection = async () => {
    if (testing) return
    setTesting(true)
    setTestResult(null)
    try {
      const res = await window.pulque.api.test()
      setTestResult(res)
      if (res.ok) toast.success('连接测试完成', res.message)
      else toast.error('连接测试失败', res.message)
    } catch (err) {
      const msg = safeError(err)
      setTestResult({ ok: false, netease: false, joox: false, flac: false, latencyMs: 0, message: msg })
      toast.error('连接测试失败', msg)
    } finally {
      setTesting(false)
    }
  }

  const clearCache = async () => {
    try {
      await window.pulque.api.clearCache()
      toast.success('接口缓存已清除', '下次请求会重新获取最新数据')
    } catch (err) {
      toast.error('清除缓存失败', safeError(err))
    }
  }

  const exportBackup = async () => {
    if (backupBusy) return
    setBackupBusy(true)
    try {
      const lib = useLibraryStore.getState()
      const pl = usePlayerStore.getState()
      const data: BackupData = {
        version: 1,
        exportedAt: Date.now(),
        settings,
        library: {
          favorites: lib.favorites,
          playlists: lib.playlists,
          history: lib.history,
          searchHistory: lib.searchHistory,
          localTracks: lib.localTracks,
          localFolders: lib.localFolders,
          localFiles: lib.localFiles,
          lastScanAt: lib.lastScanAt
        },
        player: {
          queue: pl.queue,
          index: pl.currentIndex,
          mode: pl.mode,
          volume: pl.volume,
          muted: pl.muted,
          rate: pl.rate,
          position: pl.currentTime / 1000,
          currentTrack: pl.currentTrack
        }
      }
      const res = await window.pulque.backup.export(data)
      if (res.canceled) return
      if (res.ok) toast.success('备份已导出', res.path)
      else toast.error('导出备份失败')
    } catch (err) {
      toast.error('导出备份失败', safeError(err))
    } finally {
      setBackupBusy(false)
    }
  }

  const importBackup = async () => {
    if (backupBusy) return
    setBackupBusy(true)
    try {
      const res = await window.pulque.backup.import()
      if (res.canceled) return
      if (!res.ok || !res.data) {
        toast.error('导入备份失败', res.error || '文件格式不正确')
        return
      }
      const ok = window.confirm('导入备份会覆盖当前的设置、歌单、喜欢列表与播放队列，确定继续吗？')
      if (!ok) return
      const data = res.data
      if (data.settings) {
        const nextSettings: Settings = { ...settings, ...data.settings }
        update(nextSettings)
        setApiBaseInput(nextSettings.apiBase)
      }
      if (data.library) useLibraryStore.getState().replaceAll(data.library)
      if (data.player) {
        usePlayerStore.getState().hydrate(data.player, data.settings || settings)
      }
      toast.success('备份导入成功', '设置、歌单与播放队列已恢复')
    } catch (err) {
      toast.error('导入备份失败', safeError(err))
    } finally {
      setBackupBusy(false)
    }
  }

  const buildSyncInput = (): SyncConfigInput => {
    const currentStatus = useSyncStore.getState().status || syncStatus
    const url = syncUrl.trim()
    if (!/^https?:\/\//i.test(url)) throw new Error('WebDAV 地址需要以 http:// 或 https:// 开头')
    if (!syncUsername.trim()) throw new Error('请填写 WebDAV 账号')
    if (!syncRemotePath.trim()) throw new Error('请填写云端文件路径')
    if (!currentStatus?.hasPassword && !syncPassword) throw new Error('请填写 WebDAV 应用密码')
    if (!currentStatus?.hasPassphrase && syncPassphrase.length < 6) throw new Error('请设置至少 6 位的同步密码（用于端到端加密）')
    if (syncPassphrase && syncPassphrase.length < 6) throw new Error('同步密码至少需要 6 位')
    return {
      provider: syncProvider,
      url,
      username: syncUsername.trim(),
      remotePath: syncRemotePath.trim(),
      autoSync: syncAuto,
      password: syncPassword || undefined,
      passphrase: syncPassphrase || undefined
    }
  }

  const saveSync = async (silent = false) => {
    const input = buildSyncInput()
    const status = await saveSyncConfig(input)
    setSyncPassword('')
    setSyncPassphrase('')
    if (!silent) {
      toast.success('云同步配置已保存', status.configured ? '可以点击「立即同步」开始同步' : '请补全凭据后重试')
    }
    return status
  }

  const handleTestSync = async () => {
    if (syncTesting) return
    setSyncTesting(true)
    setSyncTestResult(null)
    try {
      const res = await testSync({
        provider: syncProvider,
        url: syncUrl.trim(),
        username: syncUsername.trim(),
        remotePath: syncRemotePath.trim(),
        autoSync: syncAuto,
        password: syncPassword || undefined
      })
      setSyncTestResult(res)
      if (res.ok) toast.success('WebDAV 连接成功', res.message)
      else toast.error('WebDAV 连接失败', res.message)
    } catch (err) {
      const msg = safeError(err)
      setSyncTestResult({ ok: false, message: msg, latencyMs: 0 })
      toast.error('WebDAV 连接失败', msg)
    } finally {
      setSyncTesting(false)
    }
  }

  const handleSyncNow = async (mode: 'merge' | 'push' | 'pull') => {
    if (mode === 'push' && !window.confirm('上传会用本地数据覆盖云端数据，确定继续吗？')) return
    if (mode === 'pull' && !window.confirm('从云端恢复会覆盖本地的歌单、喜欢、最近播放与可同步设置，确定继续吗？')) return
    try {
      await saveSync(true)
      const res = await syncNow(mode)
      toast.success('云同步完成', res.message)
    } catch (err) {
      toast.error('云同步失败', safeError(err))
    }
  }

  return (
    <div className="page settings-page">
      <div className="page-head">
        <div>
          <h1 className="page-title">设置</h1>
          <p className="page-subtitle">{mobile ? '调整播放、下载、外观与云同步，让PQ音乐更符合你的习惯' : '调整播放、下载、外观与桌面歌词，让PQ音乐更符合你的习惯'}</p>
        </div>
        <div className="page-head-actions">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => window.dispatchEvent(new CustomEvent('pulque:open-update'))}
          >
            <RefreshCw size={15} />
            检查更新
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              if (!window.confirm('确定恢复默认设置吗？歌单、喜欢列表与本地曲库不会受影响。')) return
              reset()
              toast.success('已恢复默认设置')
            }}
          >
            <RotateCcw size={15} />
            恢复默认设置
          </button>
        </div>
      </div>

      <div className="settings-layout">
        <div className="settings-main">
          <SectionCard icon={<SettingsIcon size={20} />} title="常规" desc="窗口行为与播放习惯">
            {!mobile && (
              <SettingRow title="关闭窗口时最小化到托盘" desc="关闭主窗口后继续在后台播放音乐，可从系统托盘重新打开或退出">
                <Toggle checked={settings.closeToTray} onChange={(v) => update({ closeToTray: v })} />
              </SettingRow>
            )}
            <SettingRow title="播放失败时自动下一首" desc="当前歌曲无法播放且队列中还有其他歌曲时，自动尝试下一首">
              <Toggle checked={settings.autoPlayNext} onChange={(v) => update({ autoPlayNext: v })} />
            </SettingRow>
            <SettingRow title="减少界面动画" desc="关闭部分过渡与动效，适合低配置设备或远程桌面">
              <Toggle checked={settings.reduceMotion} onChange={(v) => update({ reduceMotion: v })} />
            </SettingRow>
            <SettingRow title="显示 AI 实验室入口" desc="在移动端底部导航「首页」与「我的」中间显示 AI 实验室入口；关闭后隐藏入口但保留 AI 配置">
              <Toggle checked={settings.aiLabEnabled !== false} onChange={(v) => update({ aiLabEnabled: v })} />
            </SettingRow>
          </SectionCard>

          <SectionCard icon={<PlayCircle size={20} />} title="播放与音质" desc="在线播放的默认音质与回退策略">
            <SettingRow title="优先播放已下载的本地文件" desc="播放在线歌曲时，如果本地曲库中有同名同歌手的已下载文件，会直接播放本地文件以节省流量；本地文件不可用时自动回退在线播放">
              <Toggle checked={settings.preferLocal !== false} onChange={(v) => update({ preferLocal: v })} />
            </SettingRow>
            <SettingRow title="默认播放音质" desc="播放时优先请求的音质；无损不可用时会自动回退并提示">
              <select
                className="select-control"
                value={settings.playQuality}
                onChange={(e) => update({ playQuality: Number(e.target.value) as DownloadQuality })}
              >
                {QUALITY_OPTIONS.map((q) => (
                  <option key={q.value} value={q.value}>
                    {q.label}（{q.badge}）
                  </option>
                ))}
              </select>
            </SettingRow>
            <div className="setting-info-box">
              <ShieldCheck size={16} />
              <span>
                PQ音乐会优先使用网易云直连解析播放地址；无损 / 超清母带通过 otter-music 代理与 GD 音乐台解析，失败时自动回退到 320K
                或备用音源，尽量保证每首歌都能播放。
              </span>
            </div>
          </SectionCard>

          <SectionCard icon={<Download size={20} />} title="下载" desc={mobile ? '下载音质与系统下载管理' : '下载目录、并发数量与标签内嵌'}>
            {!mobile && (
              <SettingRow title="下载目录" desc={settings.downloadDir}>
                <button type="button" className="btn btn-secondary btn-sm" onClick={chooseDir}>
                  <FolderOpen size={15} />
                  更改目录
                </button>
              </SettingRow>
            )}
            <SettingRow title="默认下载音质" desc="在下载弹窗中会默认选中该音质，仍可临时切换">
              <select
                className="select-control"
                value={settings.defaultQuality}
                onChange={(e) => update({ defaultQuality: Number(e.target.value) as DownloadQuality })}
              >
                {QUALITY_OPTIONS.map((q) => (
                  <option key={q.value} value={q.value}>
                    {q.label}（{q.badge}）
                  </option>
                ))}
              </select>
            </SettingRow>
            {!mobile && (
              <>
                <SettingRow title="同时下载数量" desc="同时进行的下载任务数，网络较慢时建议设为 1–2">
                  <select
                    className="select-control"
                    value={settings.downloadConcurrency}
                    onChange={(e) => update({ downloadConcurrency: Number(e.target.value) })}
                  >
                    {[1, 2, 3, 4].map((n) => (
                      <option key={n} value={n}>
                        {n} 个任务
                      </option>
                    ))}
                  </select>
                </SettingRow>
                <SettingRow title="内嵌专辑封面" desc="下载完成后把封面写入 MP3 / FLAC 文件标签">
                  <Toggle checked={settings.embedCover} onChange={(v) => update({ embedCover: v })} />
                </SettingRow>
                <SettingRow title="内嵌歌词" desc="把 LRC 歌词写入 MP3 / FLAC 文件标签，本地播放时自动显示">
                  <Toggle checked={settings.embedLyrics} onChange={(v) => update({ embedLyrics: v })} />
                </SettingRow>
                <SettingRow title="同时保存 .lrc 歌词文件" desc="在音频文件旁额外保存一份同名 LRC 歌词文件">
                  <Toggle checked={settings.saveLrcFile} onChange={(v) => update({ saveLrcFile: v })} />
                </SettingRow>
                <SettingRow title="启动时自动继续未完成下载" desc="上次退出时正在下载的任务会在启动后自动恢复">
                  <Toggle checked={settings.autoResumeDownloads} onChange={(v) => update({ autoResumeDownloads: v })} />
                </SettingRow>
                <div className="setting-info-box">
                  <Info size={16} />
                  <span>
                    MP3 使用 ID3v2 标签，FLAC 使用 Vorbis Comment 与 PICTURE 块内嵌封面和歌词；M4A、OGG 等格式会完整保存音频文件，但暂不内嵌标签。
                  </span>
                </div>
              </>
            )}
            {mobile && (
              <div className="setting-info-box">
                <Info size={16} />
                <span>
                  Android 版使用系统下载管理器把歌曲保存到公共目录 Music/PQ音乐，支持后台下载、通知栏进度与取消 / 重试；受系统分区存储限制，Android 版暂不内嵌封面与歌词标签，下载完成后可在「本地」中扫描并播放。
                </span>
              </div>
            )}
          </SectionCard>

          <SectionCard icon={<Palette size={20} />} title="外观" desc="主题模式、强调色与播放面板">
            <SettingRow title="主题模式" desc="深色适合夜晚沉浸聆听，浅色适合白天使用">
              <div className="segmented">
                <button
                  type="button"
                  className={cn(settings.theme === 'dark' && 'active')}
                  onClick={() => update({ theme: 'dark' })}
                >
                  深色
                </button>
                <button
                  type="button"
                  className={cn(settings.theme === 'light' && 'active')}
                  onClick={() => update({ theme: 'light' })}
                >
                  浅色
                </button>
              </div>
            </SettingRow>
            <SettingRow title="主题色" desc="影响按钮、进度条、选中状态与光晕颜色">
              <div className="accent-swatches">
                {ACCENTS.map((a) => (
                  <button
                    key={a.value}
                    type="button"
                    className={cn('accent-swatch', settings.accent === a.value && 'active')}
                    onClick={() => update({ accent: a.value })}
                    title={a.label}
                  >
                    <span style={{ background: a.color }} />
                    {a.label}
                  </button>
                ))}
              </div>
            </SettingRow>
            {!mobile && (
              <SettingRow title="显示右侧播放面板" desc="在窗口右侧常驻显示封面、歌词与播放队列">
                <Toggle
                  checked={settings.showRightPanel}
                  onChange={(v) => {
                    update({ showRightPanel: v })
                    usePlayerStore.getState().setRightPanel(v)
                  }}
                />
              </SettingRow>
            )}
          </SectionCard>

          <div className="desktop-only">
          <SectionCard icon={<MonitorPlay size={20} />} title="桌面歌词" desc="在桌面悬浮显示当前歌词，支持鼠标穿透锁定">
            <SettingRow title="显示桌面歌词" desc="也可以使用快捷键 Ctrl + Alt + L 或播放栏按钮快速开关">
              <Toggle checked={desktopLyricVisible} onChange={setDesktopLyricVisible} />
            </SettingRow>
            <SettingRow title="锁定桌面歌词（鼠标穿透）" desc="锁定后鼠标可穿透歌词窗口；可在系统托盘菜单中解锁">
              <Toggle checked={desktopLyricLocked} onChange={setDesktopLyricLocked} disabled={!desktopLyricVisible} />
            </SettingRow>
            <SettingRow title="歌词字号" desc={`当前 ${settings.desktopLyricFontSize}px`}>
              <div className="slider-control">
                <input
                  type="range"
                  className="range-slider"
                  min={24}
                  max={48}
                  step={1}
                  value={settings.desktopLyricFontSize}
                  onChange={(e) => update({ desktopLyricFontSize: Number(e.target.value) })}
                  style={{ '--progress': `${((settings.desktopLyricFontSize - 24) / 24) * 100}%` } as React.CSSProperties}
                />
                <span>{settings.desktopLyricFontSize}px</span>
              </div>
            </SettingRow>
            <SettingRow title="歌词颜色" desc="选择桌面歌词的主色调">
              <div className="color-swatches">
                {LYRIC_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={cn('color-swatch', settings.desktopLyricColor.toLowerCase() === c && 'active')}
                    style={{ background: c }}
                    onClick={() => update({ desktopLyricColor: c })}
                    aria-label={`歌词颜色 ${c}`}
                  />
                ))}
                <input
                  type="color"
                  className="color-input"
                  value={settings.desktopLyricColor}
                  onChange={(e) => update({ desktopLyricColor: e.target.value })}
                  title="自定义颜色"
                />
              </div>
            </SettingRow>
            <SettingRow title="歌词不透明度" desc={`当前 ${Math.round(settings.desktopLyricOpacity * 100)}%`}>
              <div className="slider-control">
                <input
                  type="range"
                  className="range-slider"
                  min={0.5}
                  max={1}
                  step={0.02}
                  value={settings.desktopLyricOpacity}
                  onChange={(e) => update({ desktopLyricOpacity: Number(e.target.value) })}
                  style={{ '--progress': `${((settings.desktopLyricOpacity - 0.5) / 0.5) * 100}%` } as React.CSSProperties}
                />
                <span>{Math.round(settings.desktopLyricOpacity * 100)}%</span>
              </div>
            </SettingRow>
            <SettingRow title="显示翻译歌词" desc="当歌曲有中文翻译时，在桌面歌词中一并显示">
              <Toggle
                checked={settings.desktopLyricShowTranslation}
                onChange={(v) => update({ desktopLyricShowTranslation: v })}
              />
            </SettingRow>
          </SectionCard>

          </div>

          <SectionCard icon={<Wifi size={20} />} title="音源与网络" desc="音源开关、MusicFree 插件订阅、接口代理与缓存管理">
            <SettingRow title="网易云音乐" desc="搜索、歌单、排行榜、歌词与歌曲评论">
              <Toggle checked={enabledSources.netease} onChange={(v) => toggleSource('netease', v)} />
            </SettingRow>
            <SettingRow title="Joox" desc="综合搜索会并行检索 Joox；关闭后不再请求 Joox，减少等待">
              <Toggle checked={enabledSources.joox} onChange={(v) => toggleSource('joox', v)} />
            </SettingRow>
            <SettingRow title="无损音乐" desc="无损与高音质回退音源，内置文件大小与完整性校验">
              <Toggle checked={enabledSources.flac} onChange={(v) => toggleSource('flac', v)} />
            </SettingRow>
            <SettingRow title="MusicFree 聚合音源" desc="聚合酷我、酷狗、QQ、咪咕、网易、汽水插件；播放前校验音频，过滤试听片段与广告">
              <Toggle checked={enabledSources.musicfree} onChange={(v) => toggleSource('musicfree', v)} />
            </SettingRow>
            <SettingRow title="MusicFree 订阅地址" desc="支持标准 MusicFree 插件订阅 index.json">
              <div className="api-input-row">
                <input
                  value={musicFreeUrlInput}
                  onChange={(e) => setMusicFreeUrlInput(e.target.value)}
                  placeholder="https://moro.cn.mt/plugins/index.json"
                  spellCheck={false}
                />
                <button type="button" className="btn btn-primary btn-sm" onClick={saveMusicFreeUrl}>
                  保存
                </button>
              </div>
            </SettingRow>
            <SettingRow title="API 代理地址" desc="用于 Joox 音源、无损解析与备用接口；默认使用 otter-music 公共代理">
              <div className="api-input-row">
                <input
                  value={apiBaseInput}
                  onChange={(e) => setApiBaseInput(e.target.value)}
                  placeholder="https://otter-music.pages.dev"
                  spellCheck={false}
                />
                <button type="button" className="btn btn-primary btn-sm" onClick={saveApiBase}>
                  保存
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={resetApiBase}>
                  恢复默认
                </button>
              </div>
            </SettingRow>
            <SettingRow title="连接测试" desc="检测网易云直连接口与 otter-music 代理是否可用">
              <button type="button" className="btn btn-secondary btn-sm" onClick={testConnection} disabled={testing}>
                {testing ? <Loader2 size={15} className="spin" /> : <RefreshCw size={15} />}
                {testing ? '测试中…' : '测试连接'}
              </button>
            </SettingRow>
            {testResult && (
              <div className={cn('test-result', testResult.ok ? 'ok' : 'fail')}>
                <div className="test-result-items">
                  <span className={testResult.netease ? 'ok' : 'fail'}>
                    {testResult.netease ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
                    网易云直连
                  </span>
                  <span className={testResult.joox ? 'ok' : 'fail'}>
                    {testResult.joox ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
                    Joox 代理
                  </span>
                  <span className={testResult.flac ? 'ok' : 'fail'}>
                    {testResult.flac ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
                    无损音乐接口
                  </span>
                  <span className="latency">{testResult.latencyMs} ms</span>
                </div>
                <p>{testResult.message}</p>
              </div>
            )}
            <SettingRow title="清除接口缓存" desc="清除歌单、歌词、封面地址与播放地址的本地缓存">
              <button type="button" className="btn btn-secondary btn-sm" onClick={clearCache}>
                <RotateCcw size={15} />
                清除缓存
              </button>
            </SettingRow>
            <div className="setting-info-box">
              <Info size={16} />
              <span>
                元数据来自网易云音乐公开接口；Joox 音源与备用无损解析通过 otter-music 与 GD 音乐台（music.gdstudio.xyz）代理完成；无损音乐接口（flac.music.hi.cn）用于完整版/无损回退；MusicFree 聚合音源通过标准 MusicFree 插件订阅加载，播放前探测文件头、格式、大小与时长，自动丢弃试听片段、广告音频和错误页面。接口有访问频率限制，PQ音乐已内置缓存、请求合并与自动重试。
              </span>
            </div>
          </SectionCard>

          <SectionCard
            icon={<Cloud size={20} />}
            title="云同步"
            desc="通过 WebDAV 在不同电脑间同步歌单、喜欢、最近播放与可同步设置（端到端加密）"
          >
            <div className="sync-status-card">
              <div className={cn('sync-status-dot', syncStatus?.configured && 'ok')} />
              <div className="sync-status-text">
                <div className="sync-status-title">
                  {syncStatus?.configured ? '云同步已配置' : '云同步尚未完成配置'}
                  {syncStatus?.config.lastSyncAt ? (
                    <span>上次同步：{formatDateTime(syncStatus.config.lastSyncAt)}</span>
                  ) : (
                    <span>尚未同步</span>
                  )}
                </div>
                <div className="sync-status-sub">
                  <Laptop size={13} />
                  当前设备：{syncStatus?.config.deviceName || '本机'}
                  {syncStatus?.hasPassword ? ' · WebDAV 密码已安全保存' : ' · 未保存 WebDAV 密码'}
                  {syncStatus?.hasPassphrase ? ' · 同步密码已安全保存' : ' · 未设置同步密码'}
                </div>
              </div>
            </div>

            <div className="sync-avatar-row">
              <div className="sync-avatar-preview">
                {settings.avatar ? <img src={settings.avatar} alt="头像" /> : (syncStatus?.config.username || '谱').slice(0, 1).toUpperCase()}
              </div>
              <div className="sync-avatar-text">
                <strong>账号头像</strong>
                <span>登录后上传图片，自动居中裁剪为 256×256 JPEG，并随云同步到手机与电脑</span>
              </div>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => avatarInputRef.current?.click()}>
                上传头像
              </button>
              {settings.avatar && (
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => update({ avatar: '' })}>
                  移除
                </button>
              )}
              <input
                ref={avatarInputRef}
                type="file"
                accept="image/*"
                className="sync-avatar-input"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ''
                  if (!file) return
                  fileToAvatarDataUrl(file)
                    .then((dataUrl) => {
                      update({ avatar: dataUrl })
                      toast.success('头像已更新', '会随云同步到其他设备')
                    })
                    .catch((err) => toast.error('头像处理失败', safeError(err)))
                }}
              />
            </div>

            <div className="sync-name-row">
              <div className="sync-name-text">
                <strong>自定义用户名</strong>
                <span>显示在侧边栏、登录账号与我的页面，留空则显示云账号名，并随云同步到其他设备</span>
              </div>
              <input
                className="sync-name-input"
                value={settings.displayName || ''}
                onChange={(e) => update({ displayName: e.target.value.slice(0, 24) })}
                placeholder={syncStatus?.config.username || '例如：小谱'}
                maxLength={24}
              />
            </div>

            <div className="sync-provider-grid">
              {SYNC_PROVIDERS.map((p) => (
                <button
                  key={p.value}
                  type="button"
                  className={cn('sync-provider', syncProvider === p.value && 'active')}
                  onClick={() => {
                    setSyncProvider(p.value)
                    if (p.url) setSyncUrl(p.url)
                    else if (syncUrl === 'https://dav.jianguoyun.com/dav/') setSyncUrl('')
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
                  value={syncUrl}
                  onChange={(e) => setSyncUrl(e.target.value)}
                  placeholder={SYNC_PROVIDERS.find((p) => p.value === syncProvider)?.placeholder || 'https://example.com/dav/'}
                  spellCheck={false}
                />
              </div>
              <div className="form-field">
                <label>WebDAV 账号</label>
                <input
                  value={syncUsername}
                  onChange={(e) => setSyncUsername(e.target.value)}
                  placeholder="坚果云登录邮箱 / WebDAV 用户名"
                  spellCheck={false}
                  autoComplete="off"
                />
              </div>
              <div className="form-field">
                <label>应用密码（WebDAV 密码）</label>
                <div className="password-input">
                  <input
                    type={showSyncPassword ? 'text' : 'password'}
                    value={syncPassword}
                    onChange={(e) => setSyncPassword(e.target.value)}
                    placeholder={syncStatus?.hasPassword ? '已保存，留空则保持不变' : '坚果云「安全选项 → 第三方应用管理」生成的应用密码'}
                    autoComplete="new-password"
                  />
                  <button
                    type="button"
                    className="password-eye"
                    onClick={() => setShowSyncPassword((v) => !v)}
                    aria-label="显示或隐藏 WebDAV 密码"
                  >
                    {showSyncPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>
              <div className="form-field">
                <label>云端文件路径</label>
                <input
                  value={syncRemotePath}
                  onChange={(e) => setSyncRemotePath(e.target.value)}
                  placeholder="Qiyin/qiyin-sync.json"
                  spellCheck={false}
                />
              </div>
              <div className="form-field">
                <label>同步密码（端到端加密）</label>
                <div className="password-input">
                  <input
                    type={showSyncPassphrase ? 'text' : 'password'}
                    value={syncPassphrase}
                    onChange={(e) => setSyncPassphrase(e.target.value)}
                    placeholder={syncStatus?.hasPassphrase ? '已保存，留空则保持不变' : '至少 6 位，所有客户端需填写相同密码'}
                    autoComplete="new-password"
                  />
                  <button
                    type="button"
                    className="password-eye"
                    onClick={() => setShowSyncPassphrase((v) => !v)}
                    aria-label="显示或隐藏同步密码"
                  >
                    {showSyncPassphrase ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>
            </div>

            <SettingRow title="自动同步" desc="启动时、数据变更后与每 5 分钟自动合并同步；关闭后仅手动同步">
              <Toggle checked={syncAuto} onChange={setSyncAuto} />
            </SettingRow>

            <div className="sync-actions">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => saveSync(false).catch((err) => toast.error('保存云同步配置失败', safeError(err)))}
                disabled={syncing}
              >
                <Save size={15} />
                保存配置
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={handleTestSync} disabled={syncTesting || syncing}>
                {syncTesting ? <Loader2 size={15} className="spin" /> : <KeyRound size={15} />}
                {syncTesting ? '测试中…' : '测试连接'}
              </button>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => handleSyncNow('merge')} disabled={syncing}>
                {syncing ? <Loader2 size={15} className="spin" /> : <CloudUpload size={15} />}
                {syncing ? '同步中…' : '立即同步'}
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleSyncNow('push')} disabled={syncing}>
                <CloudUpload size={15} />
                上传到云端
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleSyncNow('pull')} disabled={syncing}>
                <CloudDownload size={15} />
                从云端恢复
              </button>
            </div>

            {syncTestResult && (
              <div className={cn('test-result', syncTestResult.ok ? 'ok' : 'fail')}>
                <div className="test-result-items">
                  <span className={syncTestResult.ok ? 'ok' : 'fail'}>
                    {syncTestResult.ok ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
                    WebDAV 连接
                  </span>
                  <span className="latency">{syncTestResult.latencyMs} ms</span>
                </div>
                <p>{syncTestResult.message}</p>
              </div>
            )}

            <div className="setting-info-box">
              <ShieldCheck size={16} />
              <span>
                推荐使用「坚果云 WebDAV」：国内直连稳定、无需 VPN，免费版每月 1GB 上传流量对个人歌单与设置数据绰绰有余。在坚果云网页端「账户信息 → 安全选项 → 第三方应用管理」添加应用并生成应用密码，填入上方即可。同步数据在离开本机前会使用同步密码进行 PBKDF2 + AES-256-GCM 端到端加密，云端只保存密文；{mobile ? 'WebDAV 密码与同步密码保存在应用私有存储中，仅本应用可访问。' : 'WebDAV 密码与同步密码通过 Windows 系统安全存储（DPAPI）加密保存在本机。'}同步内容包含歌单、喜欢、最近播放、搜索历史与可同步设置，不包含本地音乐路径与下载目录。
              </span>
            </div>
          </SectionCard>

          <SectionCard icon={<Database size={20} />} title="数据与备份" desc="导出或恢复设置、歌单、喜欢列表与播放队列">
            <SettingRow title="导出备份" desc="将设置、歌单、喜欢列表、最近播放与播放队列保存为 JSON 文件">
              <button type="button" className="btn btn-secondary btn-sm" onClick={exportBackup} disabled={backupBusy}>
                <Download size={15} />
                导出备份
              </button>
            </SettingRow>
            <SettingRow title="导入备份" desc="从 JSON 备份文件恢复数据，导入前会再次确认">
              <button type="button" className="btn btn-secondary btn-sm" onClick={importBackup} disabled={backupBusy}>
                <Database size={15} />
                导入备份
              </button>
            </SettingRow>
            <SettingRow title="打开数据目录" desc={info?.paths.userData || '本地配置与缓存目录'}>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => window.pulque.app.openDataDir()}>
                <FolderOpen size={15} />
                打开目录
              </button>
            </SettingRow>
          </SectionCard>

          <SectionCard icon={<Info size={20} />} title="关于PQ音乐" desc="版本信息、快捷键与免责声明">
            <div className="about-hero">
              <Logo size={54} />
              <div>
                <div className="about-name">PQ音乐 Pulque Music</div>
                <div className="about-version">版本 {info?.version || '1.0.0'} · Windows 桌面音乐播放器与下载器</div>
              </div>
            </div>
            <p className="about-desc">
              PQ音乐是一款多音源音乐客户端：Windows 桌面版支持搜索、歌单、排行榜、歌词、评论、无损下载、标签内嵌、本地音乐扫描、桌面歌词、系统托盘与云同步；Android 版支持搜索、播放、歌词、歌单、系统下载管理、本地音乐扫描、云同步与登录。所有功能均围绕真实可用的音乐接口构建，并针对接口限流做了缓存、重试与多音源回退。
            </p>
            <div className="shortcut-grid">
              <div className="shortcut-title">
                <Keyboard size={16} />
                快捷键
              </div>
              <div className="shortcut-item">
                <kbd>空格</kbd>
                <span>播放 / 暂停</span>
              </div>
              <div className="shortcut-item">
                <kbd>Ctrl + ←</kbd>
                <span>上一首</span>
              </div>
              <div className="shortcut-item">
                <kbd>Ctrl + →</kbd>
                <span>下一首</span>
              </div>
              <div className="shortcut-item">
                <kbd>Ctrl + ↑ / ↓</kbd>
                <span>调节音量</span>
              </div>
              <div className="shortcut-item">
                <kbd>M</kbd>
                <span>静音 / 取消静音</span>
              </div>
              <div className="shortcut-item">
                <kbd>L</kbd>
                <span>喜欢当前歌曲</span>
              </div>
              <div className="shortcut-item">
                <kbd>Ctrl + F</kbd>
                <span>聚焦搜索</span>
              </div>
              <div className="shortcut-item">
                <kbd>Ctrl + Alt + L</kbd>
                <span>显示 / 隐藏桌面歌词</span>
              </div>
            </div>
            <div className="about-links">
              <button type="button" className="text-btn" onClick={() => window.pulque.app.openExternal('https://github.com/DJChanahCJD/otter-music')}>
                <ExternalLink size={14} />
                otter-music 开源项目
              </button>
              <button type="button" className="text-btn" onClick={() => window.pulque.app.openExternal('https://music.gdstudio.xyz/')}>
                <ExternalLink size={14} />
                GD 音乐台
              </button>
              <button type="button" className="text-btn" onClick={() => window.pulque.app.openExternal('https://music.163.com/')}>
                <ExternalLink size={14} />
                网易云音乐
              </button>
            </div>
            <div className="disclaimer">
              <ShieldCheck size={16} />
              <span>
                本软件仅用于个人学习与技术交流，不存储任何音频资源。音乐版权归原作者及发行平台所有，请勿将下载的内容用于商业用途或二次传播；继续使用即表示你已知悉并自行承担相关版权责任。
              </span>
            </div>
          </SectionCard>
        </div>
      </div>
    </div>
  )
}
