import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CloudMusicEntry, Track } from '@shared/types'
import { CLOUD_MUSIC_CAPACITY_BYTES } from '@shared/cloudMusic'
import { useAppStore } from '@/store/app'
import { useCloudMusicStore } from '@/store/cloudMusic'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { useSettingsStore } from '@/store/settings'
import { useSyncStore } from '@/store/sync'
import { toast } from '@/store/toast'
import { formatBytes, formatDateTime, formatDuration, safeError } from '@/lib/utils'
import { cloudUploadPercent, formatCloudUploadSummary } from '@/lib/cloudUploadUx'
import { Cover } from '@/components/Cover'
import { VirtualList } from '@/components/VirtualList'
import {
  QqCloud,
  QqCloudCache,
  QqCloudCheck,
  QqCloudSync,
  QqCloudUpload,
  QqPlay,
  QqRefresh,
  QqSearch,
  QqTrash
} from '@/components/QqIcons'

export function buildCloudSeedTrack(entry: CloudMusicEntry): Track {
  return {
    id: entry.syncId,
    name: entry.name,
    artist: [...(entry.artist || [])],
    album: entry.album || '',
    duration: entry.duration || 0,
    source: 'local',
    pic: entry.pic || null,
    format: entry.format,
    bitrate: entry.bitrate,
    sampleRate: entry.sampleRate,
    lossless: entry.lossless,
    size: entry.size,
    fileName: entry.fileName,
    cloud: { entryId: entry.id, contentHash: entry.contentHash, syncId: entry.syncId }
  }
}

function uploadTimeLabel(entry: CloudMusicEntry): string {
  const at = Number(entry.uploadedAt || entry.updatedAt || 0)
  if (!at) return ''
  return formatDateTime(at)
}

function CloudEntryRow({
  entry,
  variant,
  busy,
  onPlay,
  onDelete
}: {
  entry: CloudMusicEntry
  variant: 'mobile' | 'desktop'
  busy: boolean
  onPlay: () => void
  onDelete: () => void
}) {
  const seed = useMemo(() => buildCloudSeedTrack(entry), [entry])
  const isAdmin = useCloudMusicStore((s) => s.isAdmin)
  useEffect(() => {
    // 上传时保存到云端封面 blob 的歌曲在清单里没有远程 pic，进入列表后按需拉取一次并回填展示
    if (!entry.pic && entry.cover) {
      void useCloudMusicStore.getState().ensureCover(entry.id).catch(() => undefined)
    }
  }, [entry.id, entry.pic, entry.cover])
  return (
    <div className={`cl-row cl-row-${variant}`} onClick={onPlay} role="button" tabIndex={0}>
      <div className="cl-row-cover">
        <Cover src={entry.pic || null} seed={entry.name} track={seed} />
        <span className="cl-row-cloud-dot" aria-hidden="true">
          <QqCloudCheck size={12} />
        </span>
      </div>
      <div className="cl-row-main">
        <div className="cl-row-title">
          <strong>{entry.name || '未知歌曲'}</strong>
          {entry.lossless && <em className="cl-chip sq">SQ</em>}
          {entry.format && <em className="cl-chip">{String(entry.format).toUpperCase()}</em>}
        </div>
        <div className="cl-row-sub">
          <span>{(entry.artist || []).join(' / ') || '未知歌手'}</span>
          {entry.album ? <span>· {entry.album}</span> : null}
        </div>
        <div className="cl-row-meta">
          <span className="cl-source-pill">
            <QqCloudCheck size={12} /> 自建云端
          </span>
          {entry.duration ? <span>{formatDuration(entry.duration)}</span> : null}
          {entry.size ? <span>{formatBytes(entry.size)}</span> : null}
          {entry.bitrate ? <span>{Math.round(entry.bitrate / 1000)}kbps</span> : null}
          {uploadTimeLabel(entry) ? <span>{uploadTimeLabel(entry)}</span> : null}
        </div>
      </div>
      <div className="cl-row-actions" onClick={(e) => e.stopPropagation()}>
        <button type="button" className="cl-icon-btn play" onClick={onPlay} aria-label="播放云端音源" title="播放云端音源">
          <QqPlay size={18} />
        </button>
        {isAdmin && (
          <button
            type="button"
            className="cl-icon-btn danger"
            disabled={busy}
            onClick={onDelete}
            aria-label="从云端曲库删除"
            title="从云端曲库删除"
          >
            <QqTrash size={18} />
          </button>
        )}
      </div>
    </div>
  )
}

/** 单独订阅上传进度，避免每 180ms 的字节进度让整个云端曲库列表重渲染 */
function CloudUploadProgressPanel() {
  const upload = useCloudMusicStore((s) => s.upload)
  if (!(upload.active || upload.done > 0 || upload.paused > 0)) return null
  const uploadPct = cloudUploadPercent(upload)
  return (
    <div className={`cl-upload-progress${upload.active ? ' active' : ''}`}>
      <div className="cl-upload-progress-head">
        <span>
          {upload.active
            ? `正在上传 ${Math.min(upload.done + 1, upload.total)} / ${upload.total} · ${upload.currentName || '准备中'}`
            : upload.paused > 0
              ? `上传已暂停：成功 ${Math.max(0, upload.done - upload.failed)} 首 · 剩余 ${upload.paused} 首未上传`
              : `上传完成：成功 ${Math.max(0, upload.done - upload.failed)} 首${upload.failed ? ` · 失败 ${upload.failed} 首` : ''}`}
        </span>
        <div className="cl-upload-head-right">
          <strong>{uploadPct}%</strong>
          {upload.active && (
            <button
              type="button"
              className="cl-upload-cancel"
              disabled={upload.cancelling}
              onClick={() => useCloudMusicStore.getState().cancelUpload().catch(() => undefined)}
            >
              {upload.cancelling ? '取消中…' : '取消上传'}
            </button>
          )}
        </div>
      </div>
      <div className="cl-progress-bar">
        <span style={{ width: `${uploadPct}%` }} />
      </div>
      <div className="cl-upload-progress-sub">
        {upload.active && upload.currentTotalBytes > 0 ? (
          <span>
            当前 {formatBytes(upload.currentUploadedBytes)} / {formatBytes(upload.currentTotalBytes)}
            {upload.uploadedBytes > 0 ? ` · 已上传 ${formatBytes(upload.uploadedBytes)}` : ''}
          </span>
        ) : (
          <span>已上传 {formatBytes(upload.uploadedBytes)}</span>
        )}
        {upload.errors.length > 0 && <span className="err">{upload.errors[upload.errors.length - 1]}</span>}
      </div>
    </div>
  )
}

export function CloudLibraryPanel({ variant = 'desktop' }: { variant?: 'mobile' | 'desktop' }) {
  const navigate = useAppStore((s) => s.navigate)
  const openLogin = useAppStore((s) => s.openLogin)
  const status = useSyncStore((s) => s.status)
  const localTracks = useLibraryStore((s) => s.localTracks)
  const playTrack = usePlayerStore((s) => s.playTrack)
  const playAll = usePlayerStore((s) => s.playAll)

  const ready = useCloudMusicStore((s) => s.ready)
  const loading = useCloudMusicStore((s) => s.loading)
  const available = useCloudMusicStore((s) => s.available)
  const isAdmin = useCloudMusicStore((s) => s.isAdmin)
  const revision = useCloudMusicStore((s) => s.revision)
  const updatedAt = useCloudMusicStore((s) => s.updatedAt)
  const entries = useCloudMusicStore((s) => s.entries)
  const totalBytes = useCloudMusicStore((s) => s.totalBytes)
  const source = useCloudMusicStore((s) => s.source)
  const error = useCloudMusicStore((s) => s.error)
  const cacheStats = useCloudMusicStore((s) => s.cacheStats)
  const uploadActive = useCloudMusicStore((s) => s.upload.active)
  const index = useCloudMusicStore((s) => s.index)
  const wifiOnly = useSettingsStore((s) => s.settings.cloudUploadWifiOnly !== false)
  const updateSettings = useSettingsStore((s) => s.update)

  const [query, setQuery] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerQuery, setPickerQuery] = useState('')
  const [selectedLocal, setSelectedLocal] = useState<Set<string>>(() => new Set())
  const [busyEntry, setBusyEntry] = useState('')
  const [clearingCache, setClearingCache] = useState(false)
  const mountedRef = useRef(true)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const pickerListRef = useRef<HTMLDivElement | null>(null)
  const cloudListScroller = useCallback(() => {
    return panelRef.current?.closest('.mobile-main, .main-area, .page-wrap') as HTMLElement | null
  }, [])
  const pickerScroller = useCallback(() => pickerListRef.current, [])

  useEffect(() => {
    mountedRef.current = true
    const store = useCloudMusicStore.getState()
    if (!store.ready) store.init().catch(() => undefined)
    else store.refresh({ revalidate: true }).catch(() => undefined)
    void store.refreshCacheStats()
    return () => {
      mountedRef.current = false
    }
  }, [])

  const filteredEntries = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = [...entries].sort((a, b) => (b.uploadedAt || 0) - (a.uploadedAt || 0))
    if (!q) return list
    return list.filter((e) => {
      const hay = `${e.name} ${(e.artist || []).join(' ')} ${e.album || ''} ${e.fileName || ''}`.toLowerCase()
      return hay.includes(q)
    })
  }, [entries, query])

  const localCandidates = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase()
    const withPath = localTracks.filter((t) => Boolean(t.filePath))
    const list = q
      ? withPath.filter((t) => {
          const hay = `${t.name} ${(t.artist || []).join(' ')} ${t.album || ''} ${t.fileName || ''}`.toLowerCase()
          return hay.includes(q)
        })
      : withPath
    return [...list].sort((a, b) => {
      const ac = index?.find(a) ? 1 : 0
      const bc = index?.find(b) ? 1 : 0
      if (ac !== bc) return ac - bc
      return (b.size || 0) - (a.size || 0)
    })
  }, [localTracks, pickerQuery, index, entries])

  const visibleCandidates = useMemo(() => localCandidates.slice(0, 160), [localCandidates])
  const selectedTracks = useMemo(() => {
    if (!selectedLocal.size) return []
    return localTracks.filter((t) => {
      const key = `${t.source}:${t.id}`
      return selectedLocal.has(key) && Boolean(t.filePath)
    })
  }, [localTracks, selectedLocal])

  const capacityBytes = CLOUD_MUSIC_CAPACITY_BYTES
  const capacityPct = Math.min(100, capacityBytes > 0 ? (totalBytes / capacityBytes) * 100 : 0)
  const isUploaded = (track: Track) => Boolean(track.cloud?.entryId || index?.find(track))
  const unuploadedVisible = useMemo(
    () => visibleCandidates.filter((t) => !Boolean(t.cloud?.entryId || index?.find(t))),
    [visibleCandidates, index]
  )

  const refreshAll = async () => {
    await useCloudMusicStore.getState().refresh({ revalidate: true }).catch(() => undefined)
    await useCloudMusicStore.getState().refreshCacheStats()
  }

  const toggleLocal = (track: Track) => {
    const key = `${track.source}:${track.id}`
    setSelectedLocal((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const selectAllVisible = () => {
    const selectableKeys = unuploadedVisible.map((t) => `${t.source}:${t.id}`)
    setSelectedLocal((prev) => {
      const next = new Set(prev)
      const allSelected = selectableKeys.length > 0 && selectableKeys.every((key) => next.has(key))
      selectableKeys.forEach((key) => {
        if (allSelected) next.delete(key)
        else next.add(key)
      })
      return next
    })
  }

  const startUpload = async () => {
    if (!selectedTracks.length || uploadActive) return
    if (!isAdmin) {
      toast.warning('仅管理员可上传', '当前云账号没有云端曲库上传权限')
      return
    }
    try {
      const summary = await useCloudMusicStore.getState().uploadTracks(selectedTracks)
      const notice = formatCloudUploadSummary(summary)
      if (notice.level === 'success') toast.success(notice.title, notice.body)
      else if (notice.level === 'info') toast.info(notice.title, notice.body)
      else toast.warning(notice.title, notice.body)
      if (summary.uploaded + summary.deduped + summary.paused + summary.failed > 0 && summary.failed === 0 && summary.paused === 0) {
        if (mountedRef.current) setSelectedLocal(new Set())
      }
      await useCloudMusicStore.getState().refreshCacheStats()
    } catch (err) {
      toast.error('上传到云端曲库失败', safeError(err))
    }
  }

  const playEntry = (entry: CloudMusicEntry) => {
    const seed = buildCloudSeedTrack(entry)
    playTrack(seed).catch(() => undefined)
    toast.info('正在播放自建云端音源', `${entry.name} · ${(entry.artist || []).join(' / ') || '未知歌手'}`)
  }

  const playAllEntries = () => {
    if (!filteredEntries.length) return
    const seeds = filteredEntries.map(buildCloudSeedTrack)
    playAll(seeds, 0).catch(() => undefined)
  }

  const deleteEntry = async (entry: CloudMusicEntry) => {
    if (!isAdmin) return
    const ok = window.confirm(
      `确定从自建云端曲库删除「${entry.name}」吗？\n删除后其他设备将无法再从云端曲库匹配到这首歌的音频文件。`
    )
    if (!ok) return
    setBusyEntry(entry.id)
    try {
      await useCloudMusicStore.getState().deleteEntry(entry.id)
      toast.success('已从云端曲库删除', entry.name)
      await useCloudMusicStore.getState().refreshCacheStats()
    } catch (err) {
      toast.error('删除云端曲目失败', safeError(err))
    } finally {
      if (mountedRef.current) setBusyEntry('')
    }
  }

  const clearCache = async () => {
    if (clearingCache) return
    if (useCloudMusicStore.getState().upload.active) {
      toast.info('上传进行中', '请等待上传完成后再清理缓存')
      return
    }
    const ok = window.confirm('确定清理本机已缓存的云端音频吗？\n仅清理缓存文件，不影响云端曲库；下次播放会重新下载解密。')
    if (!ok) return
    setClearingCache(true)
    try {
      await useCloudMusicStore.getState().clearAudioCache()
      toast.success('已清理云端音频缓存')
    } catch (err) {
      toast.error('清理云端缓存失败', safeError(err))
    } finally {
      if (mountedRef.current) setClearingCache(false)
    }
  }

  const loginHint = !status?.configured
  const customAccountHint = Boolean(status?.configured && status.config?.provider !== 'qiyin' && !status.config?.accountId)
  const needQiyinLogin = loginHint || customAccountHint
  const sourceLabel =
    source === 'cache' ? '本地缓存' : source === 'remote' ? '云端最新' : source === 'empty' ? '空曲库' : ''

  return (
    <div ref={panelRef} className={`cl-panel cl-${variant}`}>
      {!available && !loading ? (
        <section className="cl-card cl-unavailable">
          <div className="cl-unavailable-ic">
            <QqCloud size={34} />
          </div>
          <strong>{needQiyinLogin ? '登录后使用自建云端曲库' : '自建云端曲库暂不可用'}</strong>
          <p>
            {loginHint
              ? '自建云端曲库与 PQ 云账号绑定：管理员可手动上传本地音乐，任何已登录设备收藏同一首歌时都会优先匹配并播放自建云端音源。'
              : customAccountHint
                ? '当前登录的是自定义 WebDAV 同步账号；自建云端曲库与云端音源匹配仅支持 PQ 云账号，请切换到 PQ 云账号后使用。'
                : error || '当前账号尚未开通自建云端曲库，或网络暂时不可用。'}
          </p>
          {needQiyinLogin ? (
            <button type="button" className="cl-btn primary" onClick={openLogin}>
              <QqCloud size={16} /> {customAccountHint ? '切换 PQ 云账号' : '登录云账号'}
            </button>
          ) : (
            <button type="button" className="cl-btn" onClick={() => refreshAll().catch(() => undefined)}>
              <QqRefresh size={16} /> 重新校准
            </button>
          )}
        </section>
      ) : (
        <>
          <section className="cl-hero">
            <div className="cl-hero-top">
              <div className="cl-hero-title">
                <span className="cl-hero-ic">
                  <QqCloudCheck size={26} />
                </span>
                <div>
                  <strong>自建云端曲库</strong>
                  <p>收藏与歌单跨端默认优先匹配自建云端音源</p>
                </div>
              </div>
              <div className="cl-hero-actions">
                <span className={`cl-role ${isAdmin ? 'admin' : 'readonly'}`}>
                  {isAdmin ? '管理员' : '只读成员'}
                </span>
                <button
                  type="button"
                  className="cl-icon-btn"
                  onClick={() => refreshAll().catch(() => undefined)}
                  disabled={loading}
                  aria-label="刷新云端曲库"
                  title="刷新云端曲库"
                >
                  <QqRefresh size={18} className={loading ? 'spin' : ''} />
                </button>
              </div>
            </div>
            <div className="cl-stats">
              <div className="cl-stat">
                <span>云端曲目</span>
                <strong>{entries.length} 首</strong>
                <em>{revision ? `清单 r${revision}${sourceLabel ? ` · ${sourceLabel}` : ''}` : '等待首次上传'}</em>
              </div>
              <div className="cl-stat">
                <span>云端占用</span>
                <strong>{formatBytes(totalBytes)}</strong>
                <em>已用 {capacityPct.toFixed(1)}% · 共 80GB</em>
              </div>
              <div className="cl-stat">
                <span>本机音频缓存</span>
                <strong>{formatBytes(cacheStats.bytes)}</strong>
                <em>{cacheStats.count} 个缓存文件</em>
              </div>
            </div>
            <div className="cl-capacity" aria-hidden="true">
              <span style={{ width: `${Math.max(capacityPct, totalBytes > 0 ? 1.5 : 0)}%` }} />
            </div>
            <div className="cl-hero-foot">
              <span>
                {updatedAt ? `清单更新于 ${formatDateTime(updatedAt)}` : '尚未同步过云端清单'}
                {error ? ` · ${error}` : ''}
              </span>
              <button type="button" className="cl-text-btn" onClick={clearCache} disabled={clearingCache || !cacheStats.bytes}>
                <QqCloudCache size={15} />
                {clearingCache ? '清理中…' : '清理本机缓存'}
              </button>
            </div>
          </section>

          {!isAdmin && (
            <div className="cl-notice">
              <QqCloudSync size={17} />
              <span>当前云账号为只读成员：可播放与自动匹配自建云端音源；上传、删除仅管理员可用。</span>
            </div>
          )}

          {isAdmin && (
            <section className="cl-upload-card">
              <div className="cl-section-head">
                <div>
                  <strong>
                    <QqCloudUpload size={19} /> 手动上传本地音乐
                  </strong>
                  <p>只在你点击上传时执行，不会自动上传；相同音频会去重并直接绑定云端条目。</p>
                </div>
                <button
                  type="button"
                  className="cl-btn"
                  onClick={() => setPickerOpen((v) => !v)}
                  disabled={uploadActive}
                >
                  {pickerOpen ? '收起歌曲选择' : selectedTracks.length ? `继续选择（已选 ${selectedTracks.length}）` : '选择本地歌曲'}
                </button>
              </div>

              <div className="cl-upload-policy">
                <div>
                  <strong>仅 Wi-Fi 上传</strong>
                  <span>{wifiOnly ? '默认开启 · 移动网络下自动暂停，不消耗流量' : '已关闭 · 移动网络下也会继续上传，请注意流量消耗'}</span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={wifiOnly}
                  aria-label="仅 Wi-Fi 上传"
                  className={`cl-switch${wifiOnly ? ' on' : ''}`}
                  onClick={() => updateSettings({ cloudUploadWifiOnly: !wifiOnly })}
                >
                  <span />
                </button>
              </div>

              <CloudUploadProgressPanel />

              {pickerOpen && (
                <div className="cl-picker">
                  <div className="cl-picker-bar">
                    <div className="cl-search">
                      <QqSearch size={17} />
                      <input
                        value={pickerQuery}
                        onChange={(e) => setPickerQuery(e.target.value)}
                        placeholder="搜索本地歌曲、歌手或文件名"
                      />
                      {pickerQuery && (
                        <button type="button" onClick={() => setPickerQuery('')}>
                          清除
                        </button>
                      )}
                    </div>
                    <button type="button" className="cl-text-btn" onClick={selectAllVisible} disabled={!unuploadedVisible.length}>
                      {unuploadedVisible.length === 0
                        ? '当前列表已全部上传'
                        : unuploadedVisible.every((t) => selectedLocal.has(`${t.source}:${t.id}`))
                          ? '取消全选'
                          : `全选未上传（${unuploadedVisible.length}）`}
                    </button>
                  </div>
                  {localTracks.length === 0 ? (
                    <div className="cl-picker-empty">
                      <QqCloud size={26} />
                      <span>还没有本地音乐，请先到本地音乐页扫描</span>
                      <button type="button" className="cl-text-btn" onClick={() => navigate({ name: 'local' })}>
                        去本地音乐
                      </button>
                    </div>
                  ) : visibleCandidates.length === 0 ? (
                    <div className="cl-picker-empty">
                      <QqSearch size={24} />
                      <span>没有匹配的本地歌曲</span>
                    </div>
                  ) : (
                    <div className="cl-picker-list" ref={pickerListRef}>
                      <VirtualList
                        items={visibleCandidates}
                        estimateRowHeight={57}
                        overscan={3}
                        scroller={pickerScroller}
                        keyOf={(track) => `${track.source}:${track.id}`}
                        renderItem={(track) => {
                          const key = `${track.source}:${track.id}`
                          const checked = selectedLocal.has(key)
                          const uploaded = isUploaded(track)
                          return (
                            <button
                              type="button"
                              key={key}
                              className={`cl-pick-row${checked ? ' checked' : ''}`}
                              onClick={() => toggleLocal(track)}
                            >
                              <span className={`cl-check${checked ? ' on' : ''}`}>{checked ? '✓' : ''}</span>
                              <div className="cl-pick-cover">
                                <Cover src={track.pic} seed={track.name} track={track} />
                              </div>
                              <div className="cl-pick-main">
                                <strong>{track.name}</strong>
                                <span>
                                  {(track.artist || []).join(' / ') || '未知歌手'}
                                  {track.size ? ` · ${formatBytes(track.size)}` : ''}
                                </span>
                              </div>
                              {uploaded && (
                                <em className="cl-uploaded-tag">
                                  <QqCloudCheck size={13} /> 已上传
                                </em>
                              )}
                            </button>
                          )
                        }}
                      />
                      {localCandidates.length > visibleCandidates.length && (
                        <div className="cl-picker-more">
                          还有 {localCandidates.length - visibleCandidates.length} 首，请输入关键词缩小范围
                        </div>
                      )}
                    </div>
                  )}
                  <div className="cl-picker-foot">
                    <span>
                      已选 {selectedTracks.length} 首
                      {selectedTracks.reduce((sum, t) => sum + Number(t.size || 0), 0) > 0
                        ? ` · 约 ${formatBytes(selectedTracks.reduce((sum, t) => sum + Number(t.size || 0), 0))}`
                        : ''}
                    </span>
                    <button
                      type="button"
                      className="cl-btn primary"
                      disabled={!selectedTracks.length || uploadActive}
                      onClick={startUpload}
                    >
                      {uploadActive ? (
                        <>
                          <QqCloudSync size={16} className="spin" /> 正在上传…
                        </>
                      ) : (
                        <>
                          <QqCloudUpload size={16} /> 上传到云端曲库
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}

          <section className="cl-list-section">
            <div className="cl-section-head">
              <div>
                <strong>云端曲目（{entries.length}）</strong>
                <p>任何设备播放云端曲目或收藏匹配时，都会默认使用这里的加密音频。</p>
              </div>
              <div className="cl-list-tools">
                <div className="cl-search">
                  <QqSearch size={17} />
                  <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索云端曲库" />
                  {query && (
                    <button type="button" onClick={() => setQuery('')}>
                      清除
                    </button>
                  )}
                </div>
                {filteredEntries.length > 0 && (
                  <button type="button" className="cl-btn" onClick={playAllEntries}>
                    <QqPlay size={16} /> 全部播放
                  </button>
                )}
              </div>
            </div>

            {!ready && loading ? (
              <div className="cl-empty">
                <QqCloudSync size={34} className="spin" />
                <strong>正在读取云端曲库清单…</strong>
              </div>
            ) : filteredEntries.length === 0 ? (
              <div className="cl-empty">
                <QqCloud size={38} />
                <strong>{entries.length ? '没有匹配的云端曲目' : '云端曲库还是空的'}</strong>
                <span>
                  {entries.length
                    ? '换个关键词试试'
                    : isAdmin
                      ? '展开上方「手动上传本地音乐」选择歌曲上传，跨端收藏播放即可自动走云端音源。'
                      : '管理员上传歌曲后，这里会显示云端曲库；收藏同一首歌会自动匹配云端音源。'}
                </span>
              </div>
            ) : (
              <VirtualList
                items={filteredEntries}
                className="cl-list"
                estimateRowHeight={variant === 'mobile' ? 88 : 76}
                overscan={4}
                scroller={cloudListScroller}
                keyOf={(entry) => entry.id}
                renderItem={(entry) => (
                  <CloudEntryRow
                    key={entry.id}
                    entry={entry}
                    variant={variant}
                    busy={busyEntry === entry.id}
                    onPlay={() => playEntry(entry)}
                    onDelete={() => deleteEntry(entry).catch(() => undefined)}
                  />
                )}
              />
            )}
          </section>
        </>
      )}
    </div>
  )
}
