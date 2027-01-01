import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  ChevronLeft,
  Download,
  FolderPlus,
  Heart,
  ListChecks,
  ListMusic,
  ListX,
  Loader2,
  Pencil,
  Play,
  Search,
  Share2,
  Shuffle,
  Trash2
} from 'lucide-react'
import type { Track } from '@shared/types'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { toast } from '@/store/toast'
import { formatDate } from '@/lib/utils'
import { recordRecentPlaylist } from '@/lib/recentPlaylists'
import { isMobileApp } from '@/lib/platform'
import { isLocalPlaceholder, isOnlineMatchCoolingDown, matchOnlineTrackDetailed, onlineRefFromTrack, isFavoriteTrack, findLocalLibraryMatch, findLocalTrackForOnline } from '@/lib/localSync'
import { useAutoEnrichLocalTracks } from '@/lib/useAutoEnrichLocalTracks'
import { trackSelectKey } from '@/lib/selection'
import { Cover } from '@/components/Cover'
import { TrackList } from '@/components/TrackList'
import { BatchBar } from '@/components/BatchBar'
import { LocatePlayingButton } from '@/components/LocatePlayingButton'
import { PlaylistCoverPicker } from '@/components/PlaylistCoverPicker'
import { EmptyState } from '@/components/EmptyState'
import { Modal } from '@/components/Modal'
import { PlaylistPlatformShareModal } from '@/components/PlaylistPlatformShareModal'
import { DuplicateCleanupSheet } from '@/components/DuplicateCleanupSheet'
import { MobileQqHeader } from '@/components/MobileQqHeader'
import { QqMore } from '@/components/QqIcons'

export function UserPlaylistPage({ id }: { id: string }) {
  const playlist = useLibraryStore((s) => s.playlists.find((p) => p.id === id))
  const renamePlaylist = useLibraryStore((s) => s.renamePlaylist)
  const deletePlaylist = useLibraryStore((s) => s.deletePlaylist)
  const removeFromPlaylist = useLibraryStore((s) => s.removeFromPlaylist)
  const removeFromPlaylistMany = useLibraryStore((s) => s.removeFromPlaylistMany)
  const dedupePlaylist = useLibraryStore((s) => s.dedupePlaylist)
  const replaceLocalTrack = useLibraryStore((s) => s.replaceLocalTrack)
  const resolveLocalPlaceholder = useLibraryStore((s) => s.resolveLocalPlaceholder)
  const enrichLocalTrack = useLibraryStore((s) => s.enrichLocalTrack)
  const localTracks = useLibraryStore((s) => s.localTracks)
  const favorites = useLibraryStore((s) => s.favorites)
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite)
  const addFavorites = useLibraryStore((s) => s.addFavorites)
  const openAddToPlaylist = useAppStore((s) => s.openAddToPlaylist)
  const navigate = useAppStore((s) => s.navigate)
  const back = useAppStore((s) => s.back)
  const historyIndex = useAppStore((s) => s.historyIndex)
  const openDownloadDialog = useAppStore((s) => s.openDownloadDialog)
  const openContextMenu = useAppStore((s) => s.openContextMenu)
  const playAll = usePlayerStore((s) => s.playAll)
  const playTrack = usePlayerStore((s) => s.playTrack)
  const shufflePlay = usePlayerStore((s) => s.shufflePlay)
  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const isPlaying = usePlayerStore((s) => s.isPlaying)

  const mobile = isMobileApp()
  useEffect(() => {
    if (!mobile || !playlist) return
    recordRecentPlaylist({
      kind: 'user',
      id: playlist.id,
      title: playlist.name,
      cover: playlist.cover || playlist.tracks.find((t) => t.pic)?.pic || null,
      subtitle: `${playlist.tracks.length} 首歌曲`
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mobile, playlist?.id, playlist?.name, playlist?.cover, playlist?.tracks.length])
  const [filter, setFilter] = useState('')
  // 切页零等待：首帧只绘制 hero/操作区，列表在下一帧后分页挂载，避免大歌单一次提交阻塞切页动画
  const [listReady, setListReady] = useState(false)
  const [visibleCount, setVisibleCount] = useState(24)
  const loadMoreRef = useRef<HTMLDivElement | null>(null)
  const [editOpen, setEditOpen] = useState(false)
  const [editName, setEditName] = useState('')
  const [editDesc, setEditDesc] = useState('')
  const [editCover, setEditCover] = useState<string | null>(null)
  const [selectionMode, setSelectionMode] = useState(false)
  const [dedupeOpen, setDedupeOpen] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [locateKey, setLocateKey] = useState<string | null>(null)
  const [matching, setMatching] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)

  const tracks = playlist?.tracks || []
  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return tracks
    return tracks.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.artist.join(' ').toLowerCase().includes(q) ||
        t.album.toLowerCase().includes(q)
    )
  }, [tracks, filter])

  useEffect(() => {
    setSelected(new Set())
  }, [filter])

  const selectedTracks = useMemo(() => filtered.filter((t) => selected.has(trackSelectKey(t))), [filtered, selected])
  const downloadable = useMemo(() => selectedTracks.filter((t) => t.source !== 'local'), [selectedTracks])
  const downloadableAll = useMemo(() => tracks.filter((t) => t.source !== 'local'), [tracks])
  const localPlaceholders = useMemo(() => tracks.filter((t) => isLocalPlaceholder(t)), [tracks])
  const localNeedsEnrich = useMemo(
    () => tracks.filter((t) => t.source === 'local' && (isLocalPlaceholder(t) || !t.pic || !t.online)),
    [tracks]
  )
  useAutoEnrichLocalTracks(tracks)
  const allSelected = filtered.length > 0 && filtered.every((t) => selected.has(trackSelectKey(t)))
  const someSelected = filtered.some((t) => selected.has(trackSelectKey(t)))

  useEffect(() => {
    setListReady(false)
    setVisibleCount(24)
    let raf2 = 0
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => setListReady(true))
    })
    return () => {
      cancelAnimationFrame(raf1)
      cancelAnimationFrame(raf2)
    }
  }, [playlist?.id])

  useEffect(() => {
    if (filter) setVisibleCount(24)
  }, [filter])

  useEffect(() => {
    if (!mobile || !listReady) return
    const node = loadMoreRef.current
    if (!node || visibleCount >= filtered.length) return
    if (typeof IntersectionObserver === 'undefined') return
    let raf = 0
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        cancelAnimationFrame(raf)
        raf = requestAnimationFrame(() => {
          setVisibleCount((count) => Math.min(filtered.length, count + 30))
        })
      },
      { rootMargin: '520px 0px' }
    )
    observer.observe(node)
    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
    }
  }, [mobile, listReady, visibleCount, filtered.length])

  const exitSelection = () => {
    setSelectionMode(false)
    setSelected(new Set())
  }

  const toggleAll = () => {
    if (allSelected) setSelected(new Set())
    else setSelected(new Set(filtered.map((t) => trackSelectKey(t))))
  }

  const batchRemove = () => {
    if (!playlist || !selectedTracks.length) return
    const ids = selectedTracks.map((t) => t.id)
    removeFromPlaylistMany(playlist.id, ids)
    toast.success(`已从歌单移除 ${ids.length} 首歌曲`, playlist.name)
    exitSelection()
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
    const inTracks = tracks.findIndex(
      (t) =>
        trackSelectKey(t) === key ||
        (playingLocal && t.source !== 'local' && findLocalTrackForOnline(t, localTracks)?.id === currentTrack.id)
    )
    if (inTracks < 0) {
      toast.info('当前播放歌曲不在这个歌单中', currentTrack.name)
      return
    }
    const rowTrack = tracks[inTracks]
    const rowKey = trackSelectKey(rowTrack)
    const inFiltered = filtered.findIndex((t) => trackSelectKey(t) === rowKey)
    if (filter && inFiltered < 0) setFilter('')
    setLocateKey(rowKey)
    setVisibleCount((count) => Math.max(count, inTracks + 4))
    const scroll = (attempt: number) => {
      window.requestAnimationFrame(() => {
        const row = document.querySelector<HTMLElement>(`.qqp-user-page .qqp-row[data-track-key="${CSS.escape(rowKey)}"]`)
        if (row) row.scrollIntoView({ behavior: 'smooth', block: 'center' })
        else if (attempt < 12) scroll(attempt + 1)
      })
    }
    scroll(0)
    window.setTimeout(() => setLocateKey((cur) => (cur === rowKey ? null : cur)), 1800)
  }

  const matchAllLocal = async () => {
    if (matching) return
    const allTargets = tracks.filter((t) => t.source === 'local' && (isLocalPlaceholder(t) || !t.pic || !t.online))
    if (!allTargets.length) return
    const targets = allTargets
    setMatching(true)
    let matched = 0
    let placeholdersLeft = 0
    try {
      for (const t of targets) {
        // 先匹配本机曲库：当前设备已经有同一首歌的文件时直接绑定本地曲目，绝不发起线上搜索。
        if (isLocalPlaceholder(t)) {
          const localMatch = findLocalLibraryMatch(t, useLibraryStore.getState().localTracks || localTracks)
          if (localMatch) {
            if (resolveLocalPlaceholder(t, localMatch)) matched++
            continue
          }
        }
        if (isOnlineMatchCoolingDown()) break
        const result = await matchOnlineTrackDetailed(t)
        if (!result) {
          if (isLocalPlaceholder(t)) placeholdersLeft++
          await new Promise((resolve) => setTimeout(resolve, 450))
          continue
        }
        const m = result.match
        if (isLocalPlaceholder(t)) {
          replaceLocalTrack(t, m)
        } else {
          const patch: Partial<Track> = { pic: t.pic || m.pic || null, online: onlineRefFromTrack(m), metaVerified: true }
          if (result.corrected) {
            patch.name = result.corrected.name
            patch.artist = result.corrected.artist
            if (result.corrected.album) patch.album = result.corrected.album
          }
          enrichLocalTrack(t, patch)
        }
        matched++
        await new Promise((resolve) => setTimeout(resolve, 450))
      }
      if (matched > 0) {
        const rest = Math.max(0, allTargets.length - matched)
        toast.success(`已补全 ${matched} 首歌曲信息`, rest > 0 ? `还有 ${rest} 首待补全，可再次点击一键匹配` : placeholdersLeft > 0 ? `还有 ${placeholdersLeft} 首仅原设备可用` : undefined)
      } else if (placeholdersLeft > 0) {
        toast.info('没有找到匹配的在线音源', '这些本地歌曲仅原设备可用')
      } else if (isOnlineMatchCoolingDown()) {
        toast.info('接口繁忙，请稍后再试', '已暂停自动匹配，避免触发限流')
      }
    } finally {
      setMatching(false)
    }
  }

  if (!playlist) {
    return (
      <div className="page user-playlist-page">
        {mobile && <MobileQqHeader title="歌单" />}
        <EmptyState
          icon={<ListMusic size={30} />}
          title="歌单不存在或已被删除"
          description="它可能已经被移除，去「我的歌单」看看其他收藏吧。"
          action={
            <button type="button" className="btn btn-primary" onClick={() => navigate({ name: 'playlists' })}>
              返回我的歌单
            </button>
          }
        />
      </div>
    )
  }

  const openEdit = () => {
    setEditName(playlist.name)
    setEditDesc(playlist.description || '')
    setEditCover(playlist.cover || null)
    setEditOpen(true)
  }

  const saveEdit = () => {
    renamePlaylist(playlist.id, editName, editDesc, editCover)
    setEditOpen(false)
    toast.success('歌单信息已更新', editName.trim() || playlist.name)
  }

  const removePlaylist = () => {
    if (!window.confirm(`确定删除歌单「${playlist.name}」吗？歌单内的歌曲不会从本地删除。`)) return
    deletePlaylist(playlist.id)
    navigate({ name: 'playlists' })
    toast.success('歌单已删除', playlist.name)
  }

  const openHeaderMenu = (e: React.MouseEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    openContextMenu({
      x: Math.max(12, rect.right - 200),
      y: rect.bottom + 6,
      items: [
        { id: 'edit', label: '编辑信息', icon: <Pencil size={16} />, onClick: openEdit },
        {
          id: 'download',
          label: '下载全部',
          icon: <Download size={16} />,
          disabled: !downloadableAll.length,
          onClick: () => openDownloadDialog(downloadableAll, playlist.name)
        },
        {
          id: 'dedupe',
          label: '清除重复歌曲',
          icon: <ListX size={16} />,
          disabled: tracks.length < 2,
          onClick: () => setDedupeOpen(true)
        },
        {
          id: 'share-platform',
          label: '转为网易云 / QQ 音乐分享链接',
          icon: <Share2 size={16} />,
          disabled: !tracks.length,
          onClick: () => setShareOpen(true)
        },
        { id: 'delete', label: '删除歌单', icon: <Trash2 size={16} />, danger: true, onClick: removePlaylist }
      ]
    })
  }

  const cover =
    playlist.cover ||
    (() => {
      for (const t of tracks) {
        const m = t.source === 'local' ? t : findLocalTrackForOnline(t, localTracks)
        const pic = m?.pic || t.pic
        if (pic) return pic
      }
      return null
    })()

  const duplicateSheet = (
    <DuplicateCleanupSheet
      open={dedupeOpen}
      title="清除重复歌曲"
      targetLabel={`歌单「${playlist.name}」`}
      tracks={tracks}
      onClose={() => setDedupeOpen(false)}
      onConfirm={(indices) => {
        const removed = dedupePlaylist(playlist.id, indices)
        if (removed > 0) toast.success(`已清除 ${removed} 首重复歌曲`, playlist.name)
        else toast.info('没有可清除的重复歌曲', playlist.name)
      }}
    />
  )

  if (mobile) {
    const goBack = () => {
      if (historyIndex > 0) back()
      else navigate({ name: 'playlists' })
    }
    const toggleRowSelect = (key: string) => {
      setSelected((prev) => {
        const next = new Set(prev)
        if (next.has(key)) next.delete(key)
        else next.add(key)
        return next
      })
    }
    return (
      <div className="qq-subpage qqp-page qqp-user-page">
        <div className="qqp-hero">
          {cover ? (
            <div className="qqp-hero-bg" style={{ backgroundImage: `url("${String(cover).replace(/"/g, '%22')}")` }} aria-hidden="true" />
          ) : (
            <div className="qqp-hero-bg qqp-hero-bg-empty" aria-hidden="true" />
          )}
          <div className="qqp-hero-scrim" aria-hidden="true" />
          <div className="qqp-hero-grain" aria-hidden="true" />
          <div className="qqp-nav">
            <button type="button" className="qqp-nav-btn" onClick={goBack} aria-label="返回">
              <ChevronLeft size={25} strokeWidth={2.1} />
            </button>
            <span className="qqp-nav-title">{playlist.name}</span>
            <button type="button" className="qqp-nav-btn" onClick={openHeaderMenu} aria-label="歌单更多操作">
              <QqMore size={24} />
            </button>
          </div>
          <div className="qqp-hero-content">
            <div className="qqp-cover-wrap">
              <Cover src={cover} seed={playlist.name} className="qqp-cover" radius={18} />
              <span className="qqp-cover-badge">我的歌单</span>
            </div>
            <h1 className="qqp-title">{playlist.name}</h1>
            <div className="qqp-meta">
              <span className="qqp-creator"><i aria-hidden="true" />{tracks.length} 首歌曲</span>
              <span>更新于 {formatDate(playlist.updatedAt)}</span>
              <span>创建于 {formatDate(playlist.createdAt)}</span>
            </div>
            {playlist.description ? <p className="qqp-desc expanded">{playlist.description}</p> : null}
          </div>
        </div>

        <div className="qqp-body">
          <div className="qqp-actions">
            <button type="button" className="qqp-play" disabled={!tracks.length} onClick={() => playAll(tracks, 0).catch(() => undefined)}>
              <Play size={18} fill="currentColor" strokeWidth={0} />
              <span>播放全部</span>
            </button>
            <button type="button" className="qqp-act" disabled={!tracks.length} onClick={() => shufflePlay(tracks).catch(() => undefined)} aria-label="随机播放">
              <Shuffle size={18} />
              <span>随机</span>
            </button>
            <button type="button" className="qqp-act" disabled={!downloadableAll.length} onClick={() => openDownloadDialog(downloadableAll, playlist.name)} aria-label="下载全部">
              <Download size={18} />
              <span>下载</span>
            </button>
            <button type="button" className="qqp-act" onClick={openEdit} aria-label="编辑歌单信息">
              <Pencil size={18} />
              <span>编辑</span>
            </button>
          </div>

          {localNeedsEnrich.length > 0 && (
            <div className="qqp-tip">
              <div className="qqp-tip-main">
                {localPlaceholders.length > 0 ? (
                  <>
                    <strong>有 {localPlaceholders.length} 首本地歌曲仅原设备可用</strong>
                    <span>{matching ? '正在自动匹配在线音源…' : '播放时自动匹配在线音源，也可一键匹配'}</span>
                  </>
                ) : (
                  <>
                    <strong>有 {localNeedsEnrich.length} 首本地歌曲缺少封面或歌词</strong>
                    <span>{matching ? '正在从线上自动补全…' : '播放时自动补全，也可一键补全'}</span>
                  </>
                )}
              </div>
              <button type="button" className="qqp-tip-btn" disabled={matching} onClick={() => matchAllLocal().catch(() => undefined)}>
                {matching ? <Loader2 size={14} className="spin" /> : null}
                {matching ? '匹配中' : '一键匹配'}
              </button>
            </div>
          )}

          {tracks.length === 0 ? (
            <div className="qqp-state">
              <strong>这个歌单还是空的</strong>
              <span>在搜索页或歌单页点击歌曲右侧「⋮」，选择「添加到歌单」即可收藏歌曲</span>
              <div className="qqp-state-actions">
                <button type="button" className="qqp-state-btn primary" onClick={() => navigate({ name: 'search' })}>去搜索音乐</button>
              </div>
            </div>
          ) : (
            <>
              <div className="qqp-list-head">
                <strong>歌曲列表</strong>
                <span>{filter.trim() ? `筛选出 ${filtered.length} 首` : `共 ${tracks.length} 首`}</span>
              </div>
              <div className="qqp-tools">
                <label className="qqp-search">
                  <Search size={16} />
                  <input
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    placeholder="在歌单中搜索歌曲"
                    aria-label="筛选歌曲"
                  />
                  {filter ? (
                    <button type="button" className="qqp-search-clear" onClick={() => setFilter('')} aria-label="清空筛选">×</button>
                  ) : null}
                </label>
                <button
                  type="button"
                  className={`qqp-batch-btn${selectionMode ? ' active' : ''}`}
                  onClick={() => {
                    if (selectionMode) exitSelection()
                    else setSelectionMode(true)
                  }}
                >
                  {selectionMode ? '完成' : '批量'}
                </button>
              </div>

              {filtered.length === 0 ? (
                <div className="qqp-state">
                  <strong>没有匹配的歌曲</strong>
                  <span>换个关键词试试</span>
                </div>
              ) : !listReady ? (
                <div className="qqp-tracks" aria-hidden="true">
                  {Array.from({ length: 6 }).map((_, i) => (
                    <div key={i} className="qqp-skeleton-row">
                      <i />
                      <div><i /><i /></div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="qqp-tracks">
                  {filtered.slice(0, visibleCount).map((track, idx) => {
                    const key = trackSelectKey(track)
                    // 歌单条目先自动匹配本地曲库（索引 O(1)，一次构建复用），命中则直接展示本地封面/资源。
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
                    const checked = selected.has(key)
                    return (
                      <div
                        key={`${track.source}:${track.id}:${idx}`}
                        data-track-key={key}
                        className={`qqp-row${isCurrent ? ' playing' : ''}${checked ? ' selected' : ''}${locateKey === key ? ' locate-flash' : ''}`}
                        onClick={() => {
                          if (selectionMode) toggleRowSelect(key)
                          else playTrack(track, tracks).catch(() => undefined)
                        }}
                      >
                        {selectionMode ? (
                          <button
                            type="button"
                            className={`qqp-check${checked ? ' checked' : ''}`}
                            onClick={(e) => {
                              e.stopPropagation()
                              toggleRowSelect(key)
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
                        {!selectionMode && (
                          <>
                            <button
                              type="button"
                              className={`qqp-row-like${liked ? ' active' : ''}`}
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
                                openContextMenu({
                                  x: Math.max(12, rect.right - 210),
                                  y: Math.max(12, rect.bottom + 6),
                                  items: [
                                    {
                                      id: 'play',
                                      label: '播放',
                                      icon: <Play size={16} />,
                                      onClick: () => playTrack(track, tracks).catch(() => undefined)
                                    },
                                    {
                                      id: 'like',
                                      label: liked ? '取消喜欢' : '添加到我喜欢',
                                      icon: <Heart size={16} />,
                                      onClick: () => {
                                        const added = toggleFavorite(track)
                                        toast[added ? 'success' : 'info'](added ? '已添加到我喜欢' : '已取消喜欢', track.name)
                                      }
                                    },
                                    {
                                      id: 'download',
                                      label: '下载',
                                      icon: <Download size={16} />,
                                      disabled: track.source === 'local',
                                      onClick: () => openDownloadDialog([track], track.name)
                                    },
                                    {
                                      id: 'remove',
                                      label: '从歌单移除',
                                      icon: <ListX size={16} />,
                                      danger: true,
                                      onClick: () => {
                                        removeFromPlaylist(playlist.id, track.id)
                                        toast.success('已从歌单移除', track.name)
                                      }
                                    }
                                  ]
                                })
                              }}
                              aria-label="更多操作"
                            >
                              <QqMore size={19} />
                            </button>
                          </>
                        )}
                      </div>
                    )
                  })}
                  {visibleCount < filtered.length ? (
                    <div ref={loadMoreRef} className="qqp-load-more" aria-hidden="true" />
                  ) : null}
                </div>
              )}
            </>
          )}
        </div>

        {selectionMode && (
          <BatchBar
            count={selectedTracks.length}
            total={filtered.length}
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
                onClick: () => openDownloadDialog(downloadable, `${playlist.name} · 选中歌曲`)
              },
              {
                key: 'like',
                label: '喜欢',
                icon: <Heart size={15} />,
                onClick: batchLike
              },
              {
                key: 'remove',
                label: '从歌单移除',
                icon: <ListX size={15} />,
                danger: true,
                onClick: batchRemove
              }
            ]}
          />
        )}

        {currentTrack && !selectionMode ? <LocatePlayingButton onClick={locatePlaying} /> : null}

        <PlaylistPlatformShareModal playlist={playlist} open={shareOpen} onClose={() => setShareOpen(false)} />
        {duplicateSheet}

        <Modal
          open={editOpen}
          onClose={() => setEditOpen(false)}
          title="编辑歌单信息"
          className="pq-acc-modal qqp-edit-modal"
          width={460}
          footer={
            <>
              <button type="button" className="btn btn-ghost" onClick={() => setEditOpen(false)}>取消</button>
              <button type="button" className="btn btn-primary" onClick={saveEdit} disabled={!editName.trim()}>保存修改</button>
            </>
          }
        >
          <div className="form-field">
            <label>歌单封面</label>
            <PlaylistCoverPicker cover={editCover} tracks={tracks} onChange={setEditCover} />
          </div>
          <div className="form-field">
            <label>歌单名称</label>
            <input value={editName} onChange={(e) => setEditName(e.target.value)} maxLength={40} autoFocus />
          </div>
          <div className="form-field">
            <label>歌单描述</label>
            <textarea value={editDesc} onChange={(e) => setEditDesc(e.target.value)} rows={3} maxLength={200} />
          </div>
        </Modal>
      </div>
    )
  }

  return (
    <div className="page user-playlist-page">
      {mobile && (
        <MobileQqHeader
          title={playlist.name}
          right={
            <button type="button" className="qq-head-btn" onClick={openHeaderMenu} aria-label="歌单更多操作">
              <QqMore size={24} />
            </button>
          }
        />
      )}
      <div className="playlist-hero">
        <div className="playlist-hero-cover">
          <Cover src={cover} seed={playlist.name} size={208} radius={22} />
        </div>
        <div className="playlist-hero-info">
          <div className="playlist-hero-badge">我的歌单</div>
          <h1>{playlist.name}</h1>
          <div className="playlist-hero-meta">
            <span>
              <ListMusic size={14} />
              {tracks.length} 首歌曲
            </span>
            <span>创建于 {formatDate(playlist.createdAt)}</span>
            <span>更新于 {formatDate(playlist.updatedAt)}</span>
          </div>
          {playlist.description && <p className="playlist-desc expanded">{playlist.description}</p>}
          <div className="playlist-actions">
            <button
              type="button"
              className="btn btn-primary btn-lg"
              disabled={!tracks.length}
              onClick={() => playAll(tracks, 0).catch(() => undefined)}
            >
              <Play size={18} fill="currentColor" />
              播放全部
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-lg"
              disabled={!tracks.length}
              onClick={() => shufflePlay(tracks).catch(() => undefined)}
            >
              <Shuffle size={17} />
              随机播放
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-lg"
              disabled={!downloadableAll.length}
              onClick={() => openDownloadDialog(downloadableAll, playlist.name)}
            >
              <Download size={17} />
              下载全部
            </button>
            <button type="button" className="btn btn-secondary btn-lg" onClick={openEdit}>
              <Pencil size={16} />
              编辑信息
            </button>
            <button type="button" className="btn btn-secondary btn-lg" disabled={!tracks.length} onClick={() => setShareOpen(true)}>
              <Share2 size={16} />
              分享到平台
            </button>
            <button type="button" className="btn btn-danger-ghost btn-lg" onClick={removePlaylist}>
              <Trash2 size={16} />
              删除歌单
            </button>
          </div>
        </div>
      </div>

      {localNeedsEnrich.length > 0 && (
        <div className="local-match-banner">
          <div className="local-match-text">
            {localPlaceholders.length > 0 ? (
              <>
                <strong>有 {localPlaceholders.length} 首本地歌曲仅原设备可用</strong>
                <span>{matching ? '正在自动匹配在线音源…' : '点击播放会自动匹配在线音源，也可以一键匹配'}</span>
              </>
            ) : (
              <>
                <strong>有 {localNeedsEnrich.length} 首本地歌曲缺少封面或歌词</strong>
                <span>{matching ? '正在从线上自动补全…' : '点击播放会自动补全，也可以一键补全'}</span>
              </>
            )}
          </div>
          <button type="button" className="btn btn-primary btn-sm" disabled={matching} onClick={() => matchAllLocal().catch(() => undefined)}>
            {matching ? <Loader2 size={15} className="spin" /> : null}
            {matching ? '匹配中…' : '一键匹配'}
          </button>
        </div>
      )}

      {tracks.length === 0 ? (
        <EmptyState
          icon={<FolderPlus size={30} />}
          title="这个歌单还是空的"
          description="在搜索页或歌单页点击歌曲右侧的「⋮」，选择「添加到歌单」即可收藏歌曲。"
          action={
            <button type="button" className="btn btn-primary" onClick={() => navigate({ name: 'search' })}>
              去搜索音乐
            </button>
          }
        />
      ) : (
        <>
          <div className="list-toolbar">
            <div className="list-toolbar-title">
              <h2>歌曲列表</h2>
              <span>{filter.trim() ? `筛选出 ${filtered.length} 首` : `共 ${tracks.length} 首`}</span>
            </div>
            <div className="list-toolbar-right">
              {!selectionMode && (
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSelectionMode(true)}>
                  <ListChecks size={15} />
                  批量管理
                </button>
              )}
              <div className="list-filter">
                <Search size={15} />
                <input
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder="在歌单中筛选歌曲"
                  aria-label="筛选歌曲"
                />
                {filter && (
                  <button type="button" className="list-filter-clear" onClick={() => setFilter('')} aria-label="清空筛选">
                    ×
                  </button>
                )}
              </div>
            </div>
          </div>
          <TrackList
            tracks={filtered}
            list={filtered}
            showAlbum
            showSource
            selectionMode={selectionMode}
            selectedKeys={selected}
            onToggleSelect={(key, isSelected) => {
              setSelected((prev) => {
                const next = new Set(prev)
                if (isSelected) next.add(key)
                else next.delete(key)
                return next
              })
            }}
            onToggleAll={toggleAll}
            onRemove={(track) => {
              removeFromPlaylist(playlist.id, track.id)
              toast.success('已从歌单移除', track.name)
            }}
            removeLabel="从歌单移除"
            emptyText="没有匹配的歌曲"
          />
          {selectionMode && (
            <BatchBar
              count={selectedTracks.length}
              total={filtered.length}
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
                  onClick: () => openDownloadDialog(downloadable, `${playlist.name} · 选中歌曲`)
                },
                {
                  key: 'like',
                  label: '喜欢',
                  icon: <Heart size={15} />,
                  onClick: batchLike
                },
                {
                  key: 'remove',
                  label: '从歌单移除',
                  icon: <ListX size={15} />,
                  danger: true,
                  onClick: batchRemove
                }
              ]}
            />
          )}
        </>
      )}

      <PlaylistPlatformShareModal playlist={playlist} open={shareOpen} onClose={() => setShareOpen(false)} />
      {duplicateSheet}

      <Modal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title="编辑歌单信息"
        width={460}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setEditOpen(false)}>
              取消
            </button>
            <button type="button" className="btn btn-primary" onClick={saveEdit} disabled={!editName.trim()}>
              保存修改
            </button>
          </>
        }
      >
        <div className="form-field">
          <label>歌单封面</label>
          <PlaylistCoverPicker cover={editCover} tracks={tracks} onChange={setEditCover} />
        </div>
        <div className="form-field">
          <label>歌单名称</label>
          <input value={editName} onChange={(e) => setEditName(e.target.value)} maxLength={40} autoFocus />
        </div>
        <div className="form-field">
          <label>歌单描述</label>
          <textarea value={editDesc} onChange={(e) => setEditDesc(e.target.value)} rows={3} maxLength={200} />
        </div>
      </Modal>
    </div>
  )
}
