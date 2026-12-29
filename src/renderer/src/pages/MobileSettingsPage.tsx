import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { DownloadQuality } from '@shared/types'
import { QUALITY_OPTIONS } from '@shared/quality'
import { useAppStore } from '@/store/app'
import { useSettingsStore } from '@/store/settings'
import { useSyncStore } from '@/store/sync'
import { useLyricsStore } from '@/store/lyrics'
import { toast } from '@/store/toast'
import { cn, formatDateTime, safeError } from '@/lib/utils'
import { syncProviderLabel } from '@/lib/syncProviders'
import { fileToAvatarDataUrl } from '@/lib/avatar'
import { Modal } from '@/components/Modal'
import { MobileQqHeader } from '@/components/MobileQqHeader'
import { QqCamera, QqChevronRight, QqCloud, QqRefresh } from '@/components/QqIcons'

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

export function MobileSettingsPage() {
  const settings = useSettingsStore((s) => s.settings)
  const update = useSettingsStore((s) => s.update)
  const reset = useSettingsStore((s) => s.reset)
  const openLogin = useAppStore((s) => s.openLogin)
  const syncStatus = useSyncStore((s) => s.status)
  const syncing = useSyncStore((s) => s.syncing)
  const loadSyncStatus = useSyncStore((s) => s.loadStatus)
  const syncNow = useSyncStore((s) => s.syncNow)

  const [version, setVersion] = useState('1.7.2')
  const [profileOpen, setProfileOpen] = useState(false)
  const profileAvatarRef = useRef<HTMLInputElement | null>(null)
  const lyricCacheCount = useLyricsStore((s) => Object.keys(s.cache).length)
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
  const accountName = syncStatus?.config.username || ''
  const shownName = displayName || accountName || '谱雀用户'
  const initial = shownName.slice(0, 1).toUpperCase()

  useEffect(() => {
    loadSyncStatus().catch(() => undefined)
    window.pulque.app
      .info()
      .then((info) => setVersion(String(info.version || '1.7.2')))
      .catch(() => undefined)
  }, [loadSyncStatus])

  const handleAvatarFile = (file: File | undefined) => {
    if (!file) return
    fileToAvatarDataUrl(file)
      .then((dataUrl) => {
        update({ avatar: dataUrl })
        toast.success('头像已更新', '会随云同步到其他设备')
      })
      .catch((err) => toast.error('头像处理失败', safeError(err)))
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

  const syncNowFromProfile = async () => {
    try {
      const res = await syncNow('merge')
      toast.success('云同步完成', res.message)
    } catch (err) {
      toast.error('云同步失败', safeError(err))
    }
  }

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
          sub={`${shownName}${settings.avatar ? ' · 已设置头像' : ''} · 修改头像、用户名与云账号`}
          right={<QqChevronRight size={22} />}
          onClick={() => setProfileOpen(true)}
        />
        <SetRow
          title="云同步"
          sub={
            syncStatus?.configured
              ? `已开启 · ${accountName} · 上次同步 ${syncStatus.config.lastSyncAt ? formatDateTime(syncStatus.config.lastSyncAt) : '尚未同步'}`
              : '登录云账号，跨设备同步歌单、收藏、头像与设置'
          }
          right={<QqChevronRight size={22} />}
          onClick={openLogin}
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
          onClick={() => {
            const next = window.prompt('MusicFree 插件订阅地址', settings.musicFreeUrl || 'https://moro.cn.mt/plugins/index.json')
            if (next && next.trim()) {
              update({ musicFreeUrl: next.trim() })
              toast.success('已更新 MusicFree 订阅地址', '下次搜索会加载新的插件列表')
            }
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
          sub="播放页歌词的显示大小"
          right={
            <select
              className="qq-set-select"
              value={settings.lyricsFontSize || 21}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => update({ lyricsFontSize: Number(e.target.value) || 21 })}
            >
              <option value={16}>小</option>
              <option value={21}>标准</option>
              <option value={25}>大</option>
              <option value={30}>特大</option>
            </select>
          }
        />
        <SetRow
          title="自动滚动歌词"
          sub="跟随当前播放行自动滚动，关闭后可手动滑动查看"
          right={<Switch checked={settings.lyricsAutoScroll !== false} onChange={(v) => update({ lyricsAutoScroll: v })} />}
        />
        <SetRow
          title="清除歌词缓存"
          sub={lyricCacheCount ? `已缓存 ${lyricCacheCount} 首歌词` : '暂无歌词缓存'}
          right={<QqChevronRight size={22} />}
          onClick={() => {
            useLyricsStore.setState({ cache: {}, errors: {}, loading: {} })
            toast.success('歌词缓存已清除')
          }}
        />
      </div>

      <div className="qq-set-group-label">播放与下载</div>
      <div className="qq-set-group">
        <SetRow
          title="播放音质"
          sub="无损不可用时自动回退并提示"
          right={
            <select
              className="qq-set-select"
              value={settings.playQuality}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => update({ playQuality: Number(e.target.value) as DownloadQuality })}
            >
              {QUALITY_OPTIONS.map((q) => (
                <option key={q.value} value={q.value}>{q.label}</option>
              ))}
            </select>
          }
        />
        <SetRow
          title="下载音质"
          sub="下载时默认选中的音质"
          right={
            <select
              className="qq-set-select"
              value={settings.defaultQuality}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => update({ defaultQuality: Number(e.target.value) as DownloadQuality })}
            >
              {QUALITY_OPTIONS.map((q) => (
                <option key={q.value} value={q.value}>{q.label}</option>
              ))}
            </select>
          }
        />
        <SetRow
          title="同时下载数量"
          sub="同时进行的下载任务数"
          right={
            <select
              className="qq-set-select"
              value={settings.downloadConcurrency}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => update({ downloadConcurrency: Number(e.target.value) })}
            >
              {[1, 2, 3, 4].map((n) => (
                <option key={n} value={n}>{n} 个任务</option>
              ))}
            </select>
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
          title="清除接口缓存"
          sub="清除歌单、歌词、封面与播放地址缓存"
          right={<QqChevronRight size={22} />}
          onClick={() => clearCache().catch(() => undefined)}
        />
        <SetRow
          title="恢复默认设置"
          sub="歌单、喜欢列表与本地曲库不会受影响"
          right={<QqChevronRight size={22} />}
          onClick={() => {
            if (!window.confirm('确定恢复默认设置吗？歌单、喜欢列表与本地曲库不会受影响。')) return
            reset()
            toast.success('已恢复默认设置')
          }}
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
          title="谱雀 Pulque Music"
          sub="Android 移动端 · 为音乐而生的播放器与下载器"
          right={<span className="qq-set-value">v{version}</span>}
        />
      </div>

      <div className="qq-set-footer">谱雀 Pulque Music · v{version}</div>

      <Modal
        open={profileOpen}
        onClose={() => setProfileOpen(false)}
        title="个人资料"
        subtitle={syncStatus?.configured ? '头像、用户名与云账号信息会随云同步到其他设备' : '登录云账号后可跨设备同步头像与自定义用户名'}
        width={440}
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setProfileOpen(false)}>关闭</button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setProfileOpen(false)
                openLogin()
              }}
            >
              云账号管理
            </button>
          </>
        }
      >
        <div className="qq-profile-edit">
          <div className="qq-profile-edit-head">
            <button type="button" className="qq-profile-edit-avatar" onClick={() => profileAvatarRef.current?.click()} aria-label="更换头像">
              {settings.avatar ? <img src={settings.avatar} alt="头像" /> : initial}
              <span><QqCamera size={12} /></span>
            </button>
            <div className="qq-profile-edit-info">
              <strong>{shownName}</strong>
              <span>
                <QqCloud size={13} />
                {syncStatus?.configured ? `${syncProviderLabel(syncStatus.config.provider)} · 已登录` : '尚未登录云账号'}
              </span>
            </div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => profileAvatarRef.current?.click()}>
              更换头像
            </button>
          </div>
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
          {settings.avatar && (
            <button type="button" className="btn btn-ghost btn-sm qq-profile-avatar-remove" onClick={() => update({ avatar: '' })}>
              移除头像
            </button>
          )}

          <label className="qq-profile-field">
            <span>自定义用户名</span>
            <input
              value={settings.displayName || ''}
              onChange={(e) => update({ displayName: e.target.value.slice(0, 24) })}
              placeholder={accountName || '例如：小谱'}
              maxLength={24}
            />
            <em>显示在侧边栏、登录账号与我的页面，留空则显示云账号名，最多 24 个字符</em>
          </label>

          {syncStatus?.configured && (
            <div className="qq-profile-sync-row">
              <div>
                <strong>云同步已开启</strong>
                <span>
                  {syncStatus.config.username} · 上次同步{' '}
                  {syncStatus.config.lastSyncAt ? formatDateTime(syncStatus.config.lastSyncAt) : '尚未同步'}
                </span>
              </div>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => syncNowFromProfile().catch(() => undefined)} disabled={syncing}>
                <QqRefresh size={14} />
                {syncing ? '同步中…' : '立即同步'}
              </button>
            </div>
          )}
        </div>
      </Modal>
    </div>
  )
}
