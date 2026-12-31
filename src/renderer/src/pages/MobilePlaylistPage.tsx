import { useEffect, useMemo, useState } from 'react'
import { Check, Play, Shuffle, Download, FolderPlus, MoreVertical, ChevronLeft, Heart, Loader2 } from 'lucide-react'
import type { OnlinePlaylist, Track } from '@shared/types'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { toast } from '@/store/toast'
import { cn, formatCount, formatDuration, safeError } from '@/lib/utils'
import { Cover } from '@/components/Cover'
import { BatchBar } from '@/components/BatchBar'
import { LocatePlayingButton } from '@/components/LocatePlayingButton'
import { InfiniteScrollTrigger } from '@/components/InfiniteScrollTrigger'
import { openTrackMenu } from '@/lib/menus'
import { recordRecentPlaylist } from '@/lib/recentPlaylists'
import { findLocalTrackForOnline, isFavoriteTrack } from '@/lib/localSync'
import { trackSelectKey } from '@/lib/selection'

export function MobilePlaylistPage({ id, title, cover, kind }: { id: string; kind?: 'online' | 'chart'; title?: string; cover?: string | null }) {
  const navigate = useAppStore((s) => s.navigate)
  const back = useAppStore((s) => s.back)
  const historyIndex = useAppStore((s) => s.historyIndex)
  const openDownloadDialog = useAppStore((s) => s.openDownloadDialog)
  const openAddToPlaylist = useAppStore((s) => s.openAddToPlaylist)
  const importPlaylist = useLibraryStore((s) => s.importPlaylist)
  const favorites = useLibraryStore((s) => s.favorites)
  const localTracks = useLibraryStore((s) => s.localTracks)
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite)
  const addFavorites = useLibraryStore((s) => s.addFavorites)
  const playAll = usePlayerStore((s) => s.playAll)
  const playTrack = usePlayerStore((s) => s.playTrack)
  const shufflePlay = usePlayerStore((s) => s.shufflePlay)
  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const isPlaying = usePlayerStore((s) => s.isPlaying)
  const [data, setData] = useState<OnlinePlaylist | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [descOpen, setDescOpen] = useState(false)
  const [visibleCount, setVisibleCount] = useState(60)
  const [selectionMode, setSelectionMode] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [locateKey, setLocateKey] = useState<string | null>(null)

  const load = async () => {
    setLoading(true)
    setError('')
    try {
      const pl = await window.pulque.api.playlist(id)
      setData(pl)
      recordRecentPlaylist({
        kind: kind === 'chart' ? 'chart' : 'online',
        id,
        title: pl.name || title || '歌单',
        cover: pl.cover || cover || null,
        subtitle: `${pl.tracks?.length || 0} 首歌曲`
      })
    } catch (err) {
      setError(safeError(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    setData(null)
    setDescOpen(false)
    setVisibleCount(60)
    setSelectionMode(false)
    setSelected(new Set())
    // 页面切换动画先落地，再异步取数渲染：下一帧才开始请求，避免阻塞切页首帧
    let cancelled = false
    const raf = window.requestAnimationFrame(() => {
      if (!cancelled) load().catch(() => undefined)
    })
    return () => {
      cancelled = true
      window.cancelAnimationFrame(raf)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  const tracks = data?.tracks || []
  const visibleTracks = useMemo(() => tracks.slice(0, visibleCount), [tracks, visibleCount])
  const selectedTracks = useMemo(() => tracks.filter((t) => selected.has(trackSelectKey(t))), [tracks, selected])
  const downloadable = useMemo(() => selectedTracks.filter((t) => t.source !== 'local'), [selectedTracks])
  const allSelected = tracks.length > 0 && tracks.every((t) => selected.has(trackSelectKey(t)))
  const someSelected = tracks.some((t) => selected.has(trackSelectKey(t)))

  const exitSelection = () => {
    setSelectionMode(false)
    setSelected(new Set())
  }

  const toggleAll = () => {
    if (allSelected) setSelected(new Set())
    else setSelected(new Set(tracks.map((t) => trackSelectKey(t))))
  }

  const batchLike = () => {
    if (!selectedTracks.length) return
    const added = addFavorites(selectedTracks)
    if (added > 0) toast.success(`已添加 ${added} 首到我喜欢`)
    else toast.info('选中的歌曲都已经在「我喜欢」中')
  }

  const locatePlaying = () => {
    if (!currentTrack) {
      toast.info('还没有正在播放的歌曲')
      return
    }
    const key = trackSelectKey(currentTrack)
    const playingLocal = currentTrack.source === 'local'
    const index = tracks.findIndex(
      (t) =>
        trackSelectKey(t) === key ||
        (playingLocal && t.source !== 'local' && findLocalTrackForOnline(t, localTracks)?.id === currentTrack.id)
    )
    if (index < 0) {
      toast.info('当前播放歌曲不在这个歌单中', currentTrack.name)
      return
    }
    const rowKey = trackSelectKey(tracks[index])
    setLocateKey(rowKey)
    setVisibleCount((count) => Math.max(count, index + 4))
    const scroll = (attempt: number) => {
      window.requestAnimationFrame(() => {
        const row = document.querySelector<HTMLElement>(`.qqp-page .qqp-row[data-track-key="${CSS.escape(rowKey)}"]`)
        if (row) row.scrollIntoView({ behavior: 'smooth', block: 'center' })
        else if (attempt < 12) scroll(attempt + 1)
      })
    }
    scroll(0)
    window.setTimeout(() => setLocateKey((cur) => (cur === rowKey ? null : cur)), 1800)
  }

  const goBack = () => {
    if (historyIndex > 0) back()
    else navigate({ name: 'square' })
  }

  const savePlaylist = () => {
    if (!data) return
    const newId = importPlaylist(data)
    toast.success('已收藏到我的歌单', `${data.name} · ${tracks.length} 首歌曲`)
    navigate({ name: 'user-playlist', id: newId })
  }

  const heroCover = data?.cover || cover || null
  const heroTitle = data?.name || title || '歌单详情'
  const heroCreator = data?.creator || 'PQ音乐精选'
  const showSkeleton = loading && !data

  return (
    <div className="qq-subpage qqp-page">
      <div className="qqp-hero">
        {heroCover ? (
          <div className="qqp-hero-bg" style={{ backgroundImage: `url("${String(heroCover).replace(/"/g, '%22')}")` }} aria-hidden="true" />
        ) : (
          <div className="qqp-hero-bg qqp-hero-bg-empty" aria-hidden="true" />
        )}
        <div className="qqp-hero-scrim" aria-hidden="true" />
        <div className="qqp-hero-grain" aria-hidden="true" />
        <div className="qqp-nav">
          <button type="button" className="qqp-nav-btn" onClick={goBack} aria-label="返回">
            <ChevronLeft size={25} strokeWidth={2.1} />
          </button>
          <span className="qqp-nav-title">{heroTitle}</span>
          <span className="qqp-nav-spacer" />
        </div>
        <div className="qqp-hero-content">
          <div className="qqp-cover-wrap">
            <Cover src={heroCover} seed={heroTitle} className="qqp-cover" radius={18} />
            <span className="qqp-cover-badge">{kind === 'chart' ? '榜单' : '歌单'}</span>
          </div>
          <h1 className="qqp-title">{heroTitle}</h1>
          <div className="qqp-meta">
            <span className="qqp-creator"><i aria-hidden="true" />{heroCreator}</span>
            <span>{data ? `${tracks.length} 首歌曲` : '加载中…'}</span>
            {data?.playCount ? <span>{formatCount(data.playCount)} 次播放</span> : null}
          </div>
          {data?.description ? (
            <p className={cn('qqp-desc', descOpen && 'expanded')} onClick={() => setDescOpen((v) => !v)}>
              {data.description}
            </p>
          ) : null}
        </div>
      </div>

      <div className="qqp-body">
        <div className="qqp-actions">
          <button type="button" className="qqp-play" onClick={() => playAll(tracks, 0).catch(() => undefined)} disabled={!tracks.length}>
            <Play size={18} fill="currentColor" strokeWidth={0} />
            <span>播放全部</span>
          </button>
          <button type="button" className="qqp-act" onClick={() => shufflePlay(tracks).catch(() => undefined)} disabled={!tracks.length} aria-label="随机播放">
            <Shuffle size={18} />
            <span>随机</span>
          </button>
          <button type="button" className="qqp-act" onClick={() => openDownloadDialog(tracks, data?.name)} disabled={!tracks.length} aria-label="下载全部">
            <Download size={18} />
            <span>下载</span>
          </button>
          <button type="button" className="qqp-act" onClick={savePlaylist} disabled={!tracks.length} aria-label="收藏到我的歌单">
            <FolderPlus size={18} />
            <span>收藏</span>
          </button>
        </div>

        {error && !data ? (
          <div className="qqp-state">
            <strong>歌单加载失败</strong>
            <span>{error}</span>
            <div className="qqp-state-actions">
              <button type="button" className="qqp-state-btn primary" onClick={() => load().catch(() => undefined)}>重试</button>
              <button type="button" className="qqp-state-btn" onClick={goBack}>返回</button>
            </div>
          </div>
        ) : showSkeleton ? (
          <div className="qqp-skeleton" aria-hidden="true">
            <div className="qqp-skeleton-head"><i /><i /></div>
            {Array.from({ length: 8 }).map((_, i) => (
              <div className="qqp-skeleton-row" key={i}>
                <i className="qqp-skeleton-cover" />
                <div>
                  <i style={{ width: `${58 + ((i * 13) % 26)}%` }} />
                  <i style={{ width: `${32 + ((i * 7) % 20)}%` }} />
                </div>
              </div>
            ))}
          </div>
        ) : tracks.length === 0 ? (
          <div className="qqp-state">
            <strong>歌单里还没有歌曲</strong>
            <span>换个歌单看看，或稍后再试</span>
          </div>
        ) : (
          <>
            <div className="qqp-list-head">
              <div>
                <strong>歌曲列表</strong>
                <span>共 {tracks.length} 首</span>
              </div>
              <button
                type="button"
                className={cn('qqp-batch-btn', selectionMode && 'active')}
                onClick={() => {
                  if (selectionMode) exitSelection()
                  else setSelectionMode(true)
                }}
              >
                {selectionMode ? '完成' : '批量'}
              </button>
            </div>
            <div className="qqp-tracks">
              {visibleTracks.map((track: Track, idx) => {
                // 先自动匹配本机曲库（索引 O(1)），命中后展示本地封面并走本地资源链路
                const localMatch = track.source !== 'local' ? findLocalTrackForOnline(track, localTracks) : null
                const isCurrent = Boolean(
                  currentTrack &&
                    ((currentTrack.id === track.id && currentTrack.source === track.source) ||
                      (localMatch &&
                        currentTrack.source === 'local' &&
                        (currentTrack.id === localMatch.id ||
                          (currentTrack.filePath && currentTrack.filePath === localMatch.filePath))))
                )
                const liked = isFavoriteTrack(favorites, track)
                const key = trackSelectKey(track)
                const checked = selected.has(key)
                return (
                  <div
                    key={`${track.source}:${track.id}:${idx}`}
                    data-track-key={key}
                    className={cn('qqp-row', isCurrent && 'playing', checked && 'selected', locateKey === key && 'locate-flash')}
                    onClick={() => {
                      if (selectionMode) {
                        setSelected((prev) => {
                          const next = new Set(prev)
                          if (next.has(key)) next.delete(key)
                          else next.add(key)
                          return next
                        })
                      } else {
                        playTrack(track, tracks).catch(() => undefined)
                      }
                    }}
                  >
                    {selectionMode ? (
                      <button
                        type="button"
                        className={cn('qqp-check', checked && 'checked')}
                        onClick={(e) => {
                          e.stopPropagation()
                          setSelected((prev) => {
                            const next = new Set(prev)
                            if (next.has(key)) next.delete(key)
                            else next.add(key)
                            return next
                          })
                        }}
                        aria-label={checked ? '取消选择' : '选择歌曲'}
                      >
                        {checked ? <Check size={14} strokeWidth={3} /> : null}
                      </button>
                    ) : (
                      <span className="qqp-index">
                        {isCurrent && isPlaying ? (
                          <span className="qqp-eq" aria-hidden="true"><i /><i /><i /></span>
                        ) : (
                          String(idx + 1).padStart(2, '0')
                        )}
                      </span>
                    )}
                    <Cover src={localMatch?.pic || track.pic} seed={track.name} track={localMatch || track} className="qqp-row-cover" radius={10} />
                    <div className="qqp-row-main">
                      <strong>{track.name}</strong>
                      <span>
                        {(track.artist || []).join(' / ') || '未知歌手'}
                        {track.album ? ` · ${track.album}` : ''}
                      </span>
                    </div>
                    {!selectionMode && track.duration ? <span className="qqp-dur">{formatDuration(track.duration)}</span> : null}
                    {!selectionMode && (
                      <>
                        <button
                          type="button"
                          className={cn('qqp-row-like', liked && 'active')}
                          onClick={(e) => {
                            e.stopPropagation()
                            const added = toggleFavorite(track)
                            toast[added ? 'success' : 'info'](added ? '已添加到我喜欢' : '已取消喜欢', track.name)
                          }}
                          aria-label={liked ? '取消喜欢' : '喜欢'}
                        >
                          <Heart size={18} fill={liked ? 'currentColor' : 'none'} />
                        </button>
                        <button
                          type="button"
                          className="qqp-row-more"
                          onClick={(e) => {
                            e.stopPropagation()
                            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
                            openTrackMenu(track, {
                              x: rect.right - 4,
                              y: rect.bottom + 4,
                              list: tracks,
                              onPlay: () => playTrack(track, tracks).catch(() => undefined)
                            })
                          }}
                          aria-label="更多操作"
                        >
                          <MoreVertical size={18} />
                        </button>
                      </>
                    )}
                  </div>
                )
              })}
            </div>
            <InfiniteScrollTrigger
              hasMore={visibleCount < tracks.length}
              onLoadMore={() => setVisibleCount((c) => Math.min(tracks.length, c + 60))}
              endText={`已经到底啦 · 共 ${tracks.length} 首歌曲`}
            />
          </>
        )}
      </div>
      {loading && data ? (
        <div className="qqp-inline-loading" aria-hidden="true"><Loader2 size={15} className="spin" />正在刷新歌单…</div>
      ) : null}
      {currentTrack && !selectionMode ? <LocatePlayingButton onClick={locatePlaying} /> : null}
      {selectionMode && (
        <BatchBar
          count={selectedTracks.length}
          total={tracks.length}
          allSelected={allSelected}
          someSelected={someSelected}
          onToggleAll={toggleAll}
          onExit={exitSelection}
          actions={[
            {
              key: 'playlist',
              label: '添加到歌单',
              icon: <FolderPlus size={15} />,
              onClick: () => openAddToPlaylist(selectedTracks)
            },
            {
              key: 'download',
              label: '下载',
              icon: <Download size={15} />,
              disabled: downloadable.length === 0,
              onClick: () => openDownloadDialog(downloadable, `${heroTitle} · 选中歌曲`)
            },
            {
              key: 'like',
              label: '喜欢',
              icon: <Heart size={15} />,
              onClick: batchLike
            }
          ]}
        />
      )}
    </div>
  )
}
