import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check } from 'lucide-react'
import type { DownloadQuality } from '@shared/types'
import { QUALITY_OPTIONS } from '@shared/quality'
import { useLibraryStore } from '@/store/library'
import { useAppStore } from '@/store/app'
import { usePlayerStore } from '@/store/player'
import { useSettingsStore } from '@/store/settings'
import { useSyncStore } from '@/store/sync'
import { clearLyricsCache, getLyricsCacheStats, useLyricsStore } from '@/store/lyrics'
import { toast } from '@/store/toast'
import { isMobileApp } from '@/lib/platform'
import { cn, formatBytes, formatDateTime, safeError } from '@/lib/utils'
import { maskCloudPhone } from '@shared/cloudPhone'
import { clearAllCoverCache, getCoverCacheStats, getCoverCacheStatsAsync, useCoverCacheVersion } from '@/lib/coverCache'
import { getLastAutoCleanResult, runAutoCleanup, type AutoCleanResult } from '@/lib/autoClean'
import { useBackLayer } from '@/lib/backLayers'
import { useHorizontalSwipe } from '@/lib/useHorizontalSwipe'
import { getLyricDebugMode, LYRIC_DEBUG_MODES, setLyricDebugMode, type LyricDebugMode } from '@/lib/lyricDebug'
import { MobileQqHeader } from '@/components/MobileQqHeader'
import { CloudSyncSettingsSubpage, ProfileSettingsSubpage } from '@/components/MobileSettingsSubpage'
import { QqChevronRight, QqClose } from '@/components/QqIcons'

const DESKTOP_LYRIC_COLORS: { value: string; label: string; desc: string }[] = [
  { value: '#ffffff', label: '经典白', desc: '百搭清晰，默认配色' },
  { value: '#ffd36b', label: '流光金', desc: 'KTV 级逐字流光感' },
  { value: '#f6b545', label: '暖阳金', desc: '温暖醒目，夜间舒适' },
  { value: '#ff9f5a', label: '落日橙', desc: '元气明亮' },
  { value: '#ff8fa3', label: '樱粉', desc: '柔和浪漫' },
  { value: '#ff6b81', label: '玫瑰红', desc: '热烈鲜艳' },
  { value: '#2ee6b6', label: '薄荷绿', desc: '清爽通透' },
  { value: '#9be564', label: '青柠绿', desc: '轻快有活力' },
  { value: '#7dd3fc', label: '天空蓝', desc: '轻盈明亮' },
  { value: '#67e8f9', label: '冰晶青', desc: '冷冽通透' },
  { value: '#a78bfa', label: '星河紫', desc: '静谧高级' },
  { value: '#f0abfc', label: '霓虹粉紫', desc: '舞台氛围感' }
]
const DESKTOP_LYRIC_COLOR_NAMES: Record<string, string> = Object.fromEntries(
  DESKTOP_LYRIC_COLORS.map((c) => [c.value, c.label])
)

function normalizeHexColor(value: string | undefined): string {
  const v = String(value || '').trim().toLowerCase()
  return /^#[0-9a-f]{6}$/.test(v) ? v : '#ffffff'
}

function BottomSheet({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer
}: {
  open: boolean
  onClose: () => void
  title: string
  subtitle?: ReactNode
  children: ReactNode
  footer?: ReactNode
}) {
  if (!open) return null
  return (
    <BottomSheetPanel onClose={onClose} title={title} subtitle={subtitle} footer={footer}>
      {children}
    </BottomSheetPanel>
  )
}

function BottomSheetPanel({
  onClose,
  title,
  subtitle,
  children,
  footer
}: {
  onClose: () => void
  title: string
  subtitle?: ReactNode
  children: ReactNode
  footer?: ReactNode
}) {
  const sheetRef = useRef<HTMLDivElement | null>(null)
  useBackLayer(true, onClose)
  useHorizontalSwipe(sheetRef, {
    canNext: false,
    canPrev: true,
    onNext: () => undefined,
    onPrev: onClose,
    ignoreSelector: 'input, textarea, select'
  })
  return createPortal(
    <div
      className="qq-sheet-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="qq-sheet" ref={sheetRef} role="dialog" aria-modal="true" aria-label={title}>
        <div className="qq-sheet-grabber" />
        <div className="qq-sheet-head">
          <div className="qq-sheet-head-text">
            <h3>{title}</h3>
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
          <button type="button" className="qq-sheet-close" onClick={onClose} aria-label="关闭">
            <QqClose size={18} />
          </button>
        </div>
        <div className="qq-sheet-body">{children}</div>
        {footer ? <div className="qq-sheet-footer">{footer}</div> : null}
      </div>
    </div>,
    document.body
  )
}

interface PickSheetOption {
  value: string
  label: string
  desc?: string
}

interface PickSheetState {
  title: string
  subtitle?: string
  value: string
  options: PickSheetOption[]
  onPick: (value: string) => void
}

interface ConfirmSheetState {
  title: string
  message: string
  confirmText?: string
  danger?: boolean
  onConfirm: () => void | Promise<void>
}

function Switch({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      className={cn('qq-switch', checked && 'on')}
      onClick={(e) => {
        e.stopPropagation()
        onChange(!checked)
      }}
    >
      <span />
    </button>
  )
}

function SetRow({
  title,
  sub,
  right,
  onClick,
  className
}: {
  title: string
  sub?: ReactNode
  right?: ReactNode
  onClick?: () => void
  className?: string
}) {
  const Tag = onClick ? 'button' : 'div'
  return (
    <Tag
      type={onClick ? 'button' : undefined}
      className={cn('qq-set-row', onClick && 'clickable', className)}
      onClick={onClick}
    >
      <div className="qq-set-row-text">
        <strong>{title}</strong>
        {sub ? <span>{sub}</span> : null}
      </div>
      <div className="qq-set-row-right">{right}</div>
    </Tag>
  )
}

export function MobileSettingsPage({ initialSub }: { initialSub?: 'profile' } = {}) {
  const settings = useSettingsStore((s) => s.settings)
  const update = useSettingsStore((s) => s.update)
  const reset = useSettingsStore((s) => s.reset)
  const favorites = useLibraryStore((s) => s.favorites)
  const playlists = useLibraryStore((s) => s.playlists)
  const localTracks = useLibraryStore((s) => s.localTracks)
  const desktopLyricVisible = usePlayerStore((s) => s.desktopLyricVisible)
  const desktopLyricLocked = usePlayerStore((s) => s.desktopLyricLocked)
  const setDesktopLyricVisible = usePlayerStore((s) => s.setDesktopLyricVisible)
  const setDesktopLyricLocked = usePlayerStore((s) => s.setDesktopLyricLocked)
  const syncStatus = useSyncStore((s) => s.status)
  const loadSyncStatus = useSyncStore((s) => s.loadStatus)

  const [version, setVersion] = useState(() => (typeof __APP_VERSION__ !== 'undefined' ? String(__APP_VERSION__) : ''))
  const [qaDebugOpen, setQaDebugOpen] = useState(false)
  const [qaMode, setQaMode] = useState<LyricDebugMode>(() => getLyricDebugMode())
  const qaUnlockTapsRef = useRef(0)
  const [profileOpen, setProfileOpen] = useState(initialSub === 'profile')
  const [cloudOpen, setCloudOpen] = useState(false)
  const [picker, setPicker] = useState<PickSheetState | null>(null)
  const [lyricColorOpen, setLyricColorOpen] = useState(false)
  const [confirmSheet, setConfirmSheet] = useState<ConfirmSheetState | null>(null)
  const [mfUrlOpen, setMfUrlOpen] = useState(false)
  const [mfUrlValue, setMfUrlValue] = useState('')
  const [mfUrlError, setMfUrlError] = useState('')
  const coverCacheVersion = useCoverCacheVersion()
  const [coverStats, setCoverStats] = useState(() => getCoverCacheStats())
  useEffect(() => {
    let alive = true
    setCoverStats(getCoverCacheStats())
    getCoverCacheStatsAsync()
      .then((next) => {
        if (alive) setCoverStats(next)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [coverCacheVersion])
  const [lastClean, setLastClean] = useState<AutoCleanResult | null>(() => getLastAutoCleanResult())
  const [batteryState, setBatteryState] = useState<{ ignoring: boolean; powerSaveMode?: boolean } | null>(null)
  const refreshBatteryState = () => {
    if (!isMobileApp()) {
      setBatteryState({ ignoring: true })
      return
    }
    const app = (window.pulque?.app as any) || {}
    if (typeof app.isIgnoringBatteryOptimizations !== 'function') {
      setBatteryState({ ignoring: true })
      return
    }
    Promise.resolve(app.isIgnoringBatteryOptimizations())
      .then((res: any) => setBatteryState({ ignoring: Boolean(res?.ignoring), powerSaveMode: Boolean(res?.powerSaveMode) }))
      .catch(() => undefined)
  }
  useEffect(() => {
    refreshBatteryState()
    const onBack = () => refreshBatteryState()
    document.addEventListener('visibilitychange', onBack)
    window.addEventListener('pulque:native-foreground', onBack)
    return () => {
      document.removeEventListener('visibilitychange', onBack)
      window.removeEventListener('pulque:native-foreground', onBack)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const [cleaningNow, setCleaningNow] = useState(false)
  const lastCleanSummary = (() => {
    if (!lastClean) return ''
    const parts: string[] = []
    const totalBytes = lastClean.freedTotalBytes || 0
    if (totalBytes > 0) parts.push(`释放 ${formatBytes(totalBytes)}`)
    if (lastClean.removedApiEntries > 0) parts.push(`接口缓存 ${lastClean.removedApiEntries} 条`)
    if (lastClean.removedCoverFiles > 0) parts.push(`封面缓存 ${lastClean.removedCoverFiles} 张`)
    return parts.length ? parts.join(' · ') : '没有发现可清理项，数据已很干净'
  })()
  // 歌词加载/清除会更新 store，用它驱动持久化缓存统计重新读取
  const lyricRuntimeCount = useLyricsStore((s) => Object.keys(s.cache).length)
  const lyricStats = useMemo(() => getLyricsCacheStats(), [lyricRuntimeCount])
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

  const displayName = (settings.displayName || '').trim()
  const accountName = syncStatus?.configured ? maskCloudPhone(syncStatus.config.username) : ''
  const shownName = displayName || accountName || 'PQ音乐用户'

  useEffect(() => {
    loadSyncStatus().catch(() => undefined)
    window.pulque.app
      .info()
      .then((info) => setVersion(String(info?.version || (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : ''))))
      .catch(() => undefined)
  }, [loadSyncStatus])

  useEffect(() => {
    const onClean = (e: Event) => {
      const detail = (e as CustomEvent<AutoCleanResult>).detail
      if (detail) setLastClean(detail)
    }
    window.addEventListener('pulque:auto-clean-done', onClean)
    return () => window.removeEventListener('pulque:auto-clean-done', onClean)
  }, [])

  const cleanNow = async () => {
    if (cleaningNow) return
    setCleaningNow(true)
    try {
      const res = await runAutoCleanup()
      setLastClean(res)
      window.dispatchEvent(new CustomEvent('pulque:auto-clean-done', { detail: res }))
      const freed = formatBytes(res.freedTotalBytes || 0)
      toast.success(
        '缓存清洗完成',
        `释放 ${freed}${res.removedApiEntries ? ` · 接口缓存 ${res.removedApiEntries} 条` : ''}${
          res.removedCoverFiles ? ` · 封面缓存 ${res.removedCoverFiles} 张` : ''
        }`,
        2400
      )
    } catch (err) {
      toast.error('自动清洗失败', safeError(err))
    } finally {
      setCleaningNow(false)
    }
  }

  const checkUpdate = () => {
    window.dispatchEvent(new CustomEvent('pulque:open-update'))
  }

  const clearCache = async () => {
    try {
      await window.pulque.api.clearCache()
      toast.success('接口缓存已清除', '下次请求会重新获取最新数据')
    } catch (err) {
      toast.error('清除缓存失败', safeError(err))
    }
  }

  const clearCoverCache = async () => {
    const before = coverStats.bytes
    try {
      await clearAllCoverCache()
      const next = await getCoverCacheStatsAsync()
      setCoverStats(next)
      toast.success('封面缓存已清除', before > 0 ? `已释放 ${formatBytes(before)}，手动封面设置保留` : '下次显示封面时会自动重新缓存')
    } catch (err) {
      toast.error('清除封面缓存失败', safeError(err))
    }
  }

  const clearLyricCache = async () => {
    try {
      await clearLyricsCache()
      toast.success('歌词缓存已清除', '下次播放时会重新匹配并缓存歌词')
    } catch (err) {
      toast.error('清除歌词缓存失败', safeError(err))
    }
  }

  const openMusicFreeUrl = () => {
    setMfUrlValue(settings.musicFreeUrl || 'https://moro.cn.mt/plugins/index.json')
    setMfUrlError('')
    setMfUrlOpen(true)
  }

  const saveMusicFreeUrl = () => {
    const value = mfUrlValue.trim()
    if (!/^https?:\/\//i.test(value)) {
      setMfUrlError('请输入以 http:// 或 https:// 开头的订阅地址')
      return
    }
    update({ musicFreeUrl: value })
    setMfUrlOpen(false)
    setMfUrlError('')
    toast.success('已更新 MusicFree 订阅地址', '下次搜索会加载新的插件列表')
    try {
      ;(window.pulque.api as any).warmupMusicFree?.()
    } catch {
      // best-effort
    }
  }

  const qualityOptions: PickSheetOption[] = QUALITY_OPTIONS.map((q) => ({
    value: String(q.value),
    label: q.label,
    desc: q.desc
  }))
  const qualityLabelOf = (value: number) => QUALITY_OPTIONS.find((q) => q.value === value)?.short || QUALITY_OPTIONS[0].short

  const requestFileAccess = () => {
    const fn = (window.pulque.local as any)?.requestAllFilesAccess
    if (typeof fn === 'function') {
      fn()
        .then(() => toast.info('写入封面与歌词需要「所有文件访问权限」', '未授权时下载仍可完成，但不会写入标签'))
        .catch(() => undefined)
    }
  }

  return (
    <div className="qq-subpage qq-setpage">
      <MobileQqHeader title="设置" />

      <div className="qq-set-group-label">账号</div>
      <div className="qq-set-group">
        <SetRow
          title="个人资料"
          sub={`${shownName} · ${settings.avatar ? '已设置头像' : '默认头像'} · ${syncStatus?.configured ? `云账号 ${accountName}` : '未登录云账号'}`}
          right={<><span className="qq-set-value">{favorites.length} 喜欢</span><QqChevronRight size={22} /></>}
          onClick={() => setProfileOpen(true)}
        />
        <SetRow
          title="云同步"
          sub={
            syncStatus?.configured
              ? `${accountName} · ${playlists.length} 个歌单 / ${favorites.length} 首喜欢 · 上次同步 ${syncStatus.config.lastSyncAt ? formatDateTime(syncStatus.config.lastSyncAt) : '尚未同步'}`
              : '未登录 · 账号 + 密码一键登录，跨设备同步歌单、收藏、封面与设置'
          }
          right={<><span className={cn('qq-set-status-pill', syncStatus?.configured && 'online')}>{syncStatus?.configured ? '已开启' : '未登录'}</span><QqChevronRight size={22} /></>}
          onClick={() => setCloudOpen(true)}
        />
      </div>

      <div className="qq-set-group-label">音乐源</div>
      <div className="qq-set-group">
        <SetRow
          title="网易云音乐"
          sub="搜索、歌单、排行榜、歌词与歌曲评论"
          right={<Switch checked={enabledSources.netease} onChange={(v) => toggleSource('netease', v)} />}
        />
        <SetRow
          title="Joox"
          sub="综合搜索会并行检索 Joox；关闭后不再请求 Joox，减少等待"
          right={<Switch checked={enabledSources.joox} onChange={(v) => toggleSource('joox', v)} />}
        />
        <SetRow
          title="无损音乐"
          sub="无损与高音质回退音源，内置文件大小与完整性校验"
          right={<Switch checked={enabledSources.flac} onChange={(v) => toggleSource('flac', v)} />}
        />
        <SetRow
          title="MusicFree 聚合音源"
          sub="聚合酷我、酷狗、QQ、咪咕、网易、汽水插件；播放前自动校验音频，过滤试听片段与广告"
          right={<Switch checked={enabledSources.musicfree} onChange={(v) => toggleSource('musicfree', v)} />}
        />
        <SetRow
          title="MusicFree 订阅地址"
          sub={settings.musicFreeUrl || 'https://moro.cn.mt/plugins/index.json'}
          right={<QqChevronRight size={22} />}
          onClick={openMusicFreeUrl}
        />
      </div>

      <div className="qq-set-group-label">播放与后台</div>
      <div className="qq-set-group">
        <SetRow
          title="锁屏后台播放保护"
          sub={
            batteryState?.ignoring
              ? '已加入系统电池优化白名单 · 长时间熄屏也能保持稳定在线播放'
              : '未加入白名单 · 长时间熄屏可能被系统限制网络或 CPU 导致卡顿，点击允许后台运行'
          }
          right={
            <>
              <span className={cn('qq-set-status-pill', batteryState?.ignoring && 'online')}>
                {batteryState === null ? '检测中' : batteryState.ignoring ? '已开启' : '去开启'}
              </span>
              <QqChevronRight size={22} />
            </>
          }
          onClick={() => {
            if (batteryState?.ignoring) {
              toast.info('后台播放保护已开启', '系统已允许 PQ音乐 在锁屏和后台持续稳定运行')
              return
            }
            const fn = (window.pulque.app as any)?.requestIgnoreBatteryOptimizations
            if (typeof fn !== 'function') return
            Promise.resolve(fn())
              .then(() => {
                toast.info('请在系统弹窗中点击「允许」', '允许后返回 PQ音乐 即自动生效')
                window.setTimeout(refreshBatteryState, 1500)
              })
              .catch(() => undefined)
          }}
        />
        <SetRow
          title="省电策略与自启动"
          sub="部分机型需在应用详情中把省电策略设为「无限制」，并允许自启动 / 后台运行"
          right={<QqChevronRight size={22} />}
          onClick={() => {
            const fn = (window.pulque.app as any)?.openApplicationDetailsSettings
            if (typeof fn === 'function') Promise.resolve(fn()).catch(() => undefined)
          }}
        />
      </div>

      <div className="qq-set-group-label">歌词</div>
      <div className="qq-set-group">
        <SetRow
          title="歌词翻译"
          sub="在播放页歌词中显示双语翻译"
          right={<Switch checked={settings.desktopLyricShowTranslation !== false} onChange={(v) => update({ desktopLyricShowTranslation: v })} />}
        />
        <SetRow
          title="歌词字号"
          sub={`当前「${({ 16: '小', 21: '标准', 25: '大', 30: '特大' } as Record<number, string>)[settings.lyricsFontSize || 21] || '标准'}」 · 调整播放页歌词的显示大小`}
          right={<><span className="qq-set-value">{({ 16: '小', 21: '标准', 25: '大', 30: '特大' } as Record<number, string>)[settings.lyricsFontSize || 21] || '标准'}</span><QqChevronRight size={22} /></>}
          onClick={() =>
            setPicker({
              title: '歌词字号',
              subtitle: '调整播放页歌词的显示大小',
              value: String(settings.lyricsFontSize || 21),
              options: [
                { value: '16', label: '小', desc: '适合小屏幕或显示更多歌词行' },
                { value: '21', label: '标准', desc: '默认字号，清晰易读' },
                { value: '25', label: '大', desc: '更醒目的歌词显示' },
                { value: '30', label: '特大', desc: '适合大屏或视力辅助' }
              ],
              onPick: (value) => update({ lyricsFontSize: Number(value) || 21 })
            })
          }
        />
        <SetRow
          title="自动滚动歌词"
          sub="跟随当前播放行自动滚动，关闭后可手动滑动查看"
          right={<Switch checked={settings.lyricsAutoScroll !== false} onChange={(v) => update({ lyricsAutoScroll: v })} />}
        />
      </div>

      <div className="qq-set-group-label">缓存与存储</div>
      <div className="qq-set-group">
        <SetRow
          title="自动清洗接口与封面缓存"
          sub={
            cleaningNow
              ? '正在清理过期接口缓存与超量封面缓存…'
              : lastClean
                ? `上次清洗 ${formatDateTime(lastClean.at)} · ${lastCleanSummary}`
                : '启动、回到前台及定时清理过期接口缓存与超量封面缓存；不会自动删除收藏、歌单或本地歌曲'
          }
          right={
            <>
              <span className="qq-set-value">{cleaningNow ? '清洗中…' : '立即清洗'}</span>
              <QqChevronRight size={22} />
            </>
          }
          onClick={() => {
            cleanNow().catch(() => undefined)
          }}
        />
        <SetRow
          title="封面缓存"
          sub={
            coverStats.files
              ? `已缓存 ${coverStats.files} 张封面 · 占用 ${formatBytes(coverStats.bytes)} · 离线也能直接显示`
              : '暂无封面缓存 · 播放与浏览时自动缓存，离线也能直接显示'
          }
          right={<><span className="qq-set-value">{coverStats.bytes ? formatBytes(coverStats.bytes) : '0 KB'}</span><QqChevronRight size={22} /></>}
          onClick={() =>
            setConfirmSheet({
              title: '清除封面缓存？',
              message: coverStats.files
                ? `将删除 ${coverStats.files} 张已缓存封面（占用 ${formatBytes(coverStats.bytes)}），下次显示时会重新缓存；手动封面设置与本地内嵌封面不受影响。`
                : '当前暂无封面缓存；清除不会影响手动封面设置与本地内嵌封面。',
              confirmText: '清除缓存',
              onConfirm: clearCoverCache
            })
          }
        />
        <SetRow
          title="歌词缓存"
          sub={
            lyricStats.count
              ? `已缓存 ${lyricStats.count} 首歌词 · 占用 ${formatBytes(lyricStats.bytes)}`
              : '暂无歌词缓存 · 播放时会自动匹配并缓存歌词'
          }
          right={<><span className="qq-set-value">{lyricStats.bytes ? formatBytes(lyricStats.bytes) : '0 KB'}</span><QqChevronRight size={22} /></>}
          onClick={() =>
            setConfirmSheet({
              title: '清除歌词缓存？',
              message: lyricStats.count
                ? `将清除已缓存的 ${lyricStats.count} 首歌词（占用 ${formatBytes(lyricStats.bytes)}），下次播放时会重新匹配歌词；手动匹配歌词不受影响。`
                : '当前暂无歌词缓存，清除后下次播放会重新匹配歌词。',
              confirmText: '清除缓存',
              onConfirm: clearLyricCache
            })
          }
        />
        <SetRow
          title="清除接口缓存"
          sub="歌单、搜索、榜单与播放地址等接口数据，下次请求会自动刷新"
          right={<QqChevronRight size={22} />}
          onClick={() =>
            setConfirmSheet({
              title: '清除接口缓存？',
              message: '将清除歌单、搜索、榜单与播放地址等接口缓存，下次请求会重新获取最新数据；不会影响歌词缓存、封面缓存、歌单、收藏与本地文件。',
              confirmText: '清除缓存',
              onConfirm: clearCache
            })
          }
        />
      </div>

      <div className="qq-set-group-label">桌面歌词</div>
      <div className="qq-set-group">
        <SetRow
          title="开启桌面歌词"
          sub="在其他应用上层悬浮显示同步歌词，支持拖动、锁定、字号与翻译控制"
          right={<Switch checked={desktopLyricVisible} onChange={(v) => setDesktopLyricVisible(v)} />}
        />
        <SetRow
          title="锁定桌面歌词"
          sub="锁定后点击穿透、不可拖动与显示控制栏；可在播放页、通知栏或此处解锁"
          right={<Switch checked={desktopLyricLocked} onChange={(v) => setDesktopLyricLocked(v)} />}
        />
        <SetRow
          title="桌面歌词字号"
          sub="也可在悬浮歌词控制栏中用 A− / A+ 实时调整"
          right={
            <>
              <span className="qq-set-value">
                {(() => {
                  const fs = Number(settings.desktopLyricFontSize) || 34
                  return `${fs <= 28 ? '小' : fs <= 34 ? '标准' : fs <= 40 ? '大' : '特大'} · ${Math.round(fs)}`
                })()}
              </span>
              <QqChevronRight size={22} />
            </>
          }
          onClick={() =>
            setPicker({
              title: '桌面歌词字号',
              subtitle: '悬浮歌词的显示大小（24–48）',
              value: String(Math.round(Number(settings.desktopLyricFontSize) || 34)),
              options: [
                { value: '24', label: '小', desc: '适合小屏或减少遮挡' },
                { value: '32', label: '标准', desc: '默认字号，清晰易读' },
                { value: '38', label: '大', desc: '更醒目的悬浮歌词' },
                { value: '44', label: '特大', desc: '适合大屏或视力辅助' }
              ],
              onPick: (value) => update({ desktopLyricFontSize: Math.max(24, Math.min(48, Number(value) || 34)) })
            })
          }
        />
        <SetRow
          title="桌面歌词颜色"
          sub="已播放部分的逐字高亮颜色，预设 12 款精选配色"
          right={
            <>
              <span className="qq-lyric-color-dots" aria-hidden="true">
                {['#ffffff', '#ffd36b', '#ff8fa3', '#2ee6b6', '#7dd3fc'].map((c) => (
                  <i key={c} style={{ background: c }} />
                ))}
              </span>
              <span className="qq-set-value">{DESKTOP_LYRIC_COLOR_NAMES[normalizeHexColor(settings.desktopLyricColor)] || '自定义'}</span>
              <QqChevronRight size={22} />
            </>
          }
          onClick={() => setLyricColorOpen(true)}
        />
        <SetRow
          title="显示翻译"
          sub="在悬浮歌词中显示当前行的双语翻译"
          right={<Switch checked={settings.desktopLyricShowTranslation !== false} onChange={(v) => update({ desktopLyricShowTranslation: v })} />}
        />
        <SetRow
          title="悬浮窗权限"
          sub="桌面歌词需要「显示在其他应用上层」权限，开启时会自动引导授权"
          right={<QqChevronRight size={22} />}
          onClick={() => {
            const api = window.pulque.lyrics as any
            Promise.resolve(api.hasPermission?.())
              .then((ok: boolean) => {
                if (ok) {
                  toast.success('已获得悬浮窗权限')
                  return
                }
                return Promise.resolve(api.requestPermission?.()).then(() => {
                  toast.info('请在系统设置中开启「显示在其他应用上层」', '授权后返回 PQ音乐 即自动生效')
                })
              })
              .catch(() => undefined)
          }}
        />
      </div>

      <div className="qq-set-group-label">播放与下载</div>
      <div className="qq-set-group">
        <SetRow
          title="播放音质"
          sub={`当前：${qualityLabelOf(settings.playQuality)} · 无损不可用时自动回退并提示`}
          right={<><span className="qq-set-value">{qualityLabelOf(settings.playQuality)}</span><QqChevronRight size={22} /></>}
          onClick={() =>
            setPicker({
              title: '播放音质',
              subtitle: '播放时优先请求的音质，不可用时自动回退',
              value: String(settings.playQuality),
              options: qualityOptions,
              onPick: (value) => update({ playQuality: Number(value) as DownloadQuality })
            })
          }
        />
        <SetRow
          title="下载音质"
          sub={`当前：${qualityLabelOf(settings.defaultQuality)} · 新下载任务默认使用`}
          right={<><span className="qq-set-value">{qualityLabelOf(settings.defaultQuality)}</span><QqChevronRight size={22} /></>}
          onClick={() =>
            setPicker({
              title: '下载音质',
              subtitle: '选择下载歌曲时默认使用的音质',
              value: String(settings.defaultQuality),
              options: qualityOptions,
              onPick: (value) => update({ defaultQuality: Number(value) as DownloadQuality })
            })
          }
        />
        <SetRow
          title="同时下载数量"
          sub={`当前最多同时进行 ${settings.downloadConcurrency} 个下载任务`}
          right={<><span className="qq-set-value">{settings.downloadConcurrency} 个任务</span><QqChevronRight size={22} /></>}
          onClick={() =>
            setPicker({
              title: '同时下载数量',
              subtitle: '同时进行的下载任务数，网络较慢时建议降低',
              value: String(settings.downloadConcurrency),
              options: [1, 2, 3, 4, 5].map((n) => ({
                value: String(n),
                label: `${n} 个任务`,
                desc: n === 1 ? '逐首下载，最省流量' : n === 2 ? '均衡模式' : n === 3 ? '快速下载' : n === 4 ? '更快，适合稳定网络' : 'QQ音乐默认并发，最快'
              })),
              onPick: (value) => update({ downloadConcurrency: Number(value) || 5 })
            })
          }
        />
        <SetRow
          title="优先播放本地文件"
          sub="本地曲库中有已下载文件时直接播放本地文件"
          right={<Switch checked={settings.preferLocal !== false} onChange={(v) => update({ preferLocal: v })} />}
        />
        <SetRow
          title="播放失败自动下一首"
          sub="当前歌曲无法播放时自动尝试队列下一首"
          right={<Switch checked={settings.autoPlayNext} onChange={(v) => update({ autoPlayNext: v })} />}
        />
        <SetRow
          title="内嵌专辑封面"
          sub="下载完成后把封面写入 MP3 标签（需文件权限）"
          right={
            <Switch
              checked={settings.embedCover}
              onChange={(v) => {
                update({ embedCover: v })
                if (v) requestFileAccess()
              }}
            />
          }
        />
        <SetRow
          title="内嵌歌词"
          sub="把 LRC 歌词写入 MP3 标签（需文件权限）"
          right={
            <Switch
              checked={settings.embedLyrics}
              onChange={(v) => {
                update({ embedLyrics: v })
                if (v) requestFileAccess()
              }}
            />
          }
        />
      </div>

      <div className="qq-set-group-label">通用与外观</div>
      <div className="qq-set-group">
        <SetRow
          title="显示 AI 实验室入口"
          sub="在底部导航「首页」与「我的」中间显示 AI 实验室"
          right={<Switch checked={settings.aiLabEnabled !== false} onChange={(v) => update({ aiLabEnabled: v })} />}
        />
        <SetRow
          title="减少界面动画"
          sub="关闭部分过渡与动效，适合低配置设备"
          right={<Switch checked={settings.reduceMotion} onChange={(v) => update({ reduceMotion: v })} />}
        />
        <SetRow
          title="恢复默认设置"
          sub="歌单、喜欢列表与本地曲库不会受影响"
          right={<QqChevronRight size={22} />}
          onClick={() =>
            setConfirmSheet({
              title: '恢复默认设置？',
              message: '所有设置将恢复为默认值；歌单、喜欢列表、最近播放与本地曲库不会受影响。',
              confirmText: '恢复默认',
              danger: true,
              onConfirm: () => {
                reset()
                toast.success('已恢复默认设置')
              }
            })
          }
        />
      </div>

      <div className="qq-set-group-label">关于与更新</div>
      <div className="qq-set-group">
        <SetRow
          title="检查更新"
          sub={`当前版本 v${version} · 打开应用会自动检测新版本`}
          right={<QqChevronRight size={22} />}
          onClick={checkUpdate}
        />
        <SetRow
          title="PQ音乐 Pulque Music"
          sub="Android 移动端 · 为音乐而生的播放器与下载器"
          right={<span className="qq-set-value">v{version}</span>}
          onClick={() => {
            qaUnlockTapsRef.current += 1
            if (qaUnlockTapsRef.current >= 7 && !qaDebugOpen) {
              setQaDebugOpen(true)
              setQaMode(getLyricDebugMode())
              toast.success('已开启 QA 调试工具', '仅用于加载动效与异常态验收')
            }
          }}
        />
      </div>

      {qaDebugOpen && (
        <>
          <div className="qq-set-group-label">QA 调试工具</div>
          <div className="qq-set-group qq-qa-debug-group">
            <div className="qq-qa-debug-head">
              <strong>模拟歌词加载状态</strong>
              <em>切换后立即对当前歌曲重新加载，用于验收加载动效、无歌词与失败重试</em>
            </div>
            {LYRIC_DEBUG_MODES.map((mode) => {
              const active = qaMode === mode.value
              return (
                <button
                  key={mode.value}
                  type="button"
                  className={cn('qq-qa-mode-row', active && 'active')}
                  onClick={() => {
                    setLyricDebugMode(mode.value)
                    setQaMode(mode.value)
                    const track = usePlayerStore.getState().currentTrack
                    if (track) useLyricsStore.getState().reload(track).catch(() => undefined)
                    toast.info(`歌词调试：${mode.label}`, mode.desc)
                  }}
                >
                  <span>
                    <strong>{mode.label}</strong>
                    <em>{mode.desc}</em>
                  </span>
                  {active && <Check size={16} />}
                </button>
              )
            })}
          </div>
        </>
      )}

      <div className="qq-set-footer">PQ音乐 Pulque Music · v{version}</div>

      <ProfileSettingsSubpage
        open={profileOpen}
        onClose={() => {
          setProfileOpen(false)
          if (initialSub === 'profile') useAppStore.getState().back()
        }}
        onOpenCloud={() => {
          setProfileOpen(false)
          setCloudOpen(true)
        }}
      />
      <CloudSyncSettingsSubpage open={cloudOpen} onClose={() => setCloudOpen(false)} />

      <BottomSheet
        open={lyricColorOpen}
        onClose={() => setLyricColorOpen(false)}
        title="桌面歌词颜色"
        subtitle="点选即可实时应用到悬浮歌词，已播放部分会按所选颜色逐字点亮"
        footer={
          <button type="button" className="qq-sheet-btn primary qq-lyric-color-done" onClick={() => setLyricColorOpen(false)}>
            完成 · 使用「{DESKTOP_LYRIC_COLOR_NAMES[normalizeHexColor(settings.desktopLyricColor)] || '自定义'}」
          </button>
        }
      >
        <div
          className="qq-lyric-color-preview"
          style={{ ['--lc' as any]: normalizeHexColor(settings.desktopLyricColor) }}
        >
          <div className="qq-lyric-color-preview-glow" />
          <div className="qq-lyric-color-preview-line">
            <span className="qq-lyric-color-preview-sung">夜空中最亮的星</span>
            <span className="qq-lyric-color-preview-rest">能否听清</span>
          </div>
          <div className="qq-lyric-color-preview-sub">桌面歌词 · 逐字高亮预览</div>
        </div>
        <div className="qq-lyric-color-grid" role="radiogroup" aria-label="桌面歌词预设颜色">
          {DESKTOP_LYRIC_COLORS.map((c) => {
            const active = normalizeHexColor(settings.desktopLyricColor) === c.value
            return (
              <button
                key={c.value}
                type="button"
                role="radio"
                aria-checked={active}
                aria-label={`${c.label} ${c.desc}`}
                className={cn('qq-lyric-color-cell', active && 'active')}
                onClick={() => {
                  update({ desktopLyricColor: c.value })
                }}
              >
                <span className="qq-lyric-color-swatch" style={{ background: c.value, boxShadow: `0 6px 18px ${c.value}55` }}>
                  {active ? <Check size={22} strokeWidth={3} /> : null}
                </span>
                <strong>{c.label}</strong>
              </button>
            )
          })}
        </div>
        <label className="qq-lyric-color-custom">
          <span>
            <strong>自定义颜色</strong>
            <em>支持任意 HEX 颜色，精准匹配你的壁纸风格</em>
          </span>
          <span className="qq-lyric-color-custom-right">
            <code>{normalizeHexColor(settings.desktopLyricColor).toUpperCase()}</code>
            <input
              type="color"
              aria-label="自定义桌面歌词颜色"
              value={normalizeHexColor(settings.desktopLyricColor)}
              onChange={(e) => update({ desktopLyricColor: e.target.value })}
            />
          </span>
        </label>
      </BottomSheet>

      <BottomSheet
        open={Boolean(picker)}
        onClose={() => setPicker(null)}
        title={picker?.title || ''}
        subtitle={picker?.subtitle}
      >
        {picker && (
          <div className="qq-sheet-options">
            {picker.options.map((opt) => {
              const active = picker.value === opt.value
              return (
                <button
                  key={opt.value}
                  type="button"
                  className={cn('qq-sheet-option', active && 'active')}
                  onClick={() => {
                    picker.onPick(opt.value)
                    setPicker(null)
                  }}
                >
                  <span className="qq-sheet-option-text">
                    <strong>{opt.label}</strong>
                    {opt.desc ? <em>{opt.desc}</em> : null}
                  </span>
                  {active && <Check size={20} />}
                </button>
              )
            })}
          </div>
        )}
      </BottomSheet>

      <BottomSheet
        open={Boolean(confirmSheet)}
        onClose={() => setConfirmSheet(null)}
        title={confirmSheet?.title || ''}
        footer={
          <>
            <button type="button" className="qq-sheet-btn secondary" onClick={() => setConfirmSheet(null)}>取消</button>
            <button
              type="button"
              className={cn('qq-sheet-btn', confirmSheet?.danger ? 'danger' : 'primary')}
              onClick={() => {
                const action = confirmSheet?.onConfirm
                setConfirmSheet(null)
                Promise.resolve(action?.()).catch(() => undefined)
              }}
            >
              {confirmSheet?.confirmText || '确定'}
            </button>
          </>
        }
      >
        <p className="qq-sheet-message">{confirmSheet?.message}</p>
      </BottomSheet>

      <BottomSheet
        open={mfUrlOpen}
        onClose={() => {
          setMfUrlOpen(false)
          setMfUrlError('')
        }}
        title="MusicFree 订阅地址"
        subtitle="支持标准 MusicFree 插件订阅 index.json"
        footer={
          <>
            <button
              type="button"
              className="qq-sheet-btn secondary"
              onClick={() => {
                setMfUrlOpen(false)
                setMfUrlError('')
              }}
            >
              取消
            </button>
            <button type="button" className="qq-sheet-btn primary" onClick={saveMusicFreeUrl}>
              保存并加载
            </button>
          </>
        }
      >
        <label className="qq-sheet-field">
          <span>订阅地址</span>
          <input
            value={mfUrlValue}
            onChange={(e) => {
              setMfUrlValue(e.target.value)
              if (mfUrlError) setMfUrlError('')
            }}
            placeholder="https://moro.cn.mt/plugins/index.json"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
          />
          {mfUrlError ? <em className="qq-sheet-error">{mfUrlError}</em> : null}
        </label>
      </BottomSheet>
    </div>
  )
}
