import { useMemo, useRef, useState } from 'react'
import type { Track } from '@shared/types'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { useSyncStore } from '@/store/sync'
import { toast } from '@/store/toast'
import { shareText } from '@/lib/share'
import { Search as SearchIcon } from 'lucide-react'
import { Cover } from '@/components/Cover'
import { CloudTrackBadge } from '@/components/CloudTrackBadge'
import { MobileQqHeader } from '@/components/MobileQqHeader'
import { LocatePlayingButton } from '@/components/LocatePlayingButton'
import { MobileSortSheet, type MobileSortOption } from '@/components/MobileSortSheet'
import { DuplicateCleanupSheet } from '@/components/DuplicateCleanupSheet'
import { SwipePager } from '@/components/SwipePager'
import { VirtualList, type VirtualListHandle } from '@/components/VirtualList'
import { favoriteKey, findLocalTrackForOnline, isSameTrack } from '@/lib/localSync'
import {
  QqAddPlaylist,
  QqBell,
  QqChevronLeft,
  QqChevronRight,
  QqDownload,
  QqFilter,
  QqHeadphones,
  QqHeart,
  QqMore,
  QqPlay,
  QqShare,
  QqSort,
  QqStack
} from '@/components/QqIcons'

type LikedTab = 'songs' | 'albums' | 'artists' | 'playlists' | 'videos'
type SortKey = 'default' | 'title' | 'artist' | 'album' | 'plays' | 'recent' | 'mtime'

const LIKED_SORT_OPTIONS: MobileSortOption[] = [
  { key: 'default', label: '默认排序', hint: '按收藏列表当前顺序显示' },
  { key: 'recent', label: '最近收藏', hint: '最新收藏的歌曲排在前面' },
  { key: 'mtime', label: '下载 / 编辑时间', hint: '按本地文件修改时间（下载完成时间）排序' },
  { key: 'title', label: '按歌名排序', hint: 'A → Z / 拼音顺序' },
  { key: 'artist', label: '按歌手排序', hint: '同一歌手的歌曲排在一起' },
  { key: 'album', label: '按专辑排序', hint: '按专辑名称归类排序' },
  { key: 'plays', label: '按播放次数', hint: '播放次数最多的歌曲排在前面' }
]

function trackKey(t: Track): string {
  return `${t.source}:${t.id}`
}

function norm(v: string): string {
  return (v || '').toLowerCase()
}

export function MobileLikedPage() {
  const navigate = useAppStore((s) => s.navigate)
  const back = useAppStore((s) => s.back)
  const historyIndex = useAppStore((s) => s.historyIndex)
  const openDownloadDialog = useAppStore((s) => s.openDownloadDialog)
  const openAddToPlaylist = useAppStore((s) => s.openAddToPlaylist)
  const openContextMenu = useAppStore((s) => s.openContextMenu)
  const favorites = useLibraryStore((s) => s.favorites)
  const localTracks = useLibraryStore((s) => s.localTracks)
  const playlists = useLibraryStore((s) => s.playlists)
  const history = useLibraryStore((s) => s.history)
  const syncMeta = useLibraryStore((s) => s.syncMeta)
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite)
  const removeFavorites = useLibraryStore((s) => s.removeFavorites)
  const dedupeFavorites = useLibraryStore((s) => s.dedupeFavorites)
  const playAll = usePlayerStore((s) => s.playAll)
  const playTrack = usePlayerStore((s) => s.playTrack)
  const shufflePlay = usePlayerStore((s) => s.shufflePlay)
  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const syncConfigured = useSyncStore((s) => Boolean(s.status?.configured))

  const [tab, setTab] = useState<LikedTab>('songs')
  const [sort, setSort] = useState<SortKey>('default')
  const [sortOpen, setSortOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const searchRef = useRef<HTMLInputElement | null>(null)
  const [selectionMode, setSelectionMode] = useState(false)
  const [dedupeOpen, setDedupeOpen] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const songListRef = useRef<VirtualListHandle | null>(null)

  const playCounts = useMemo(() => {
    const map = new Map<string, number>()
    for (const h of history) {
      const key = trackKey(h.track)
      map.set(key, (map.get(key) || 0) + (h.playCount || 1))
    }
    return map
  }, [history])

  const albums = useMemo(() => {
    const map = new Map<string, Track[]>()
    for (const t of favorites) {
      const key = t.album || '未知专辑'
      const list = map.get(key) || []
      list.push(t)
      map.set(key, list)
    }
    return [...map.entries()]
      .map(([name, tracks]) => ({ name, tracks, cover: tracks.find((t) => t.pic)?.pic }))
      .sort((a, b) => b.tracks.length - a.tracks.length)
  }, [favorites])

  const artists = useMemo(() => {
    const map = new Map<string, Track[]>()
    for (const t of favorites) {
      const key = t.artist[0] || '未知歌手'
      const list = map.get(key) || []
      list.push(t)
      map.set(key, list)
    }
    return [...map.entries()]
      .map(([name, tracks]) => ({ name, tracks, cover: tracks.find((t) => t.pic)?.pic }))
      .sort((a, b) => b.tracks.length - a.tracks.length)
  }, [favorites])

  const favoriteAddedAt = useMemo(() => {
    const map = new Map<string, number>()
    const meta = syncMeta?.favoriteMeta || {}
    for (const t of favorites) {
      const key = favoriteKey(t)
      map.set(key, meta[key]?.addedAt || 0)
    }
    return map
  }, [favorites, syncMeta])

  const visibleTracks = useMemo(() => {
    const q = norm(filter.trim())
    let list = favorites.filter((t) => {
      if (!q) return true
      return norm(t.name).includes(q) || norm(t.artist.join(' ')).includes(q) || norm(t.album).includes(q)
    })
    const addedAt = (t: Track) => favoriteAddedAt.get(favoriteKey(t)) || 0
    const editTime = (t: Track) => t.mtimeMs || addedAt(t)
    list = [...list]
    if (sort === 'title') list.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    else if (sort === 'artist') list.sort((a, b) => a.artist.join('/').localeCompare(b.artist.join('/'), 'zh-CN'))
    else if (sort === 'album') list.sort((a, b) => (a.album || '').localeCompare(b.album || '', 'zh-CN'))
    else if (sort === 'plays') list.sort((a, b) => (playCounts.get(trackKey(b)) || 0) - (playCounts.get(trackKey(a)) || 0))
    else if (sort === 'recent') list.sort((a, b) => addedAt(b) - addedAt(a))
    else if (sort === 'mtime') list.sort((a, b) => editTime(b) - editTime(a))
    return list
  }, [favorites, filter, sort, favoriteAddedAt, playCounts])

  const downloadable = useMemo(() => favorites.filter((t) => t.source !== 'local'), [favorites])
  const selectedTracks = useMemo(() => favorites.filter((t) => selected.has(trackKey(t))), [favorites, selected])

  const toggleSelect = (key: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const exitSelection = () => {
    setSelectionMode(false)
    setSelected(new Set())
  }

  const batchUnlike = () => {
    if (!selectedTracks.length) return
    const removed = removeFavorites(selectedTracks)
    toast.success(`已取消喜欢 ${removed} 首歌曲`)
    exitSelection()
  }

  const openMore = (e: React.MouseEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    openContextMenu({
      x: rect.right - 8,
      y: rect.bottom + 6,
      items: [
        { id: 'play', label: '全部播放', icon: <QqPlay size={16} />, disabled: !favorites.length, onClick: () => playAll(favorites, 0).catch(() => undefined) },
        { id: 'shuffle', label: '随机播放', icon: <QqPlay size={16} />, disabled: !favorites.length, onClick: () => shufflePlay(favorites).catch(() => undefined) },
        { id: 'download', label: '下载全部', icon: <QqDownload size={16} />, disabled: !downloadable.length, onClick: () => openDownloadDialog(downloadable, '我喜欢') },
        {
          id: 'dedupe',
          label: '清除重复歌曲',
          icon: <QqFilter size={16} />,
          disabled: favorites.length < 2,
          onClick: () => setDedupeOpen(true)
        },
        { id: 'select', label: '批量管理', icon: <QqStack size={16} />, disabled: !favorites.length, onClick: () => setSelectionMode(true) }
      ]
    })
  }

  const openTrackMenu = (e: React.MouseEvent, track: Track) => {
    e.stopPropagation()
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    openContextMenu({
      x: rect.right - 8,
      y: rect.bottom + 4,
      header: { title: track.name, subtitle: track.artist.join(' / '), cover: track.pic },
      items: [
        { id: 'play', label: '播放', icon: <QqPlay size={16} />, onClick: () => playTrack(track, visibleTracks).catch(() => undefined) },
        { id: 'add', label: '添加到歌单', icon: <QqAddPlaylist size={16} />, onClick: () => openAddToPlaylist([track]) },
        { id: 'download', label: '下载', icon: <QqDownload size={16} />, disabled: track.source === 'local', onClick: () => openDownloadDialog([track], track.name) },
        {
          id: 'unlike',
          label: '取消喜欢',
          icon: <QqHeart size={16} />,
          danger: true,
          onClick: () => {
            toggleFavorite(track)
            toast.success('已取消喜欢', track.name)
          }
        }
      ]
    })
  }

  const shareFavorites = async () => {
    if (!favorites.length) return
    const text = favorites
      .slice(0, 20)
      .map((t, i) => `${i + 1}. ${t.name} - ${t.artist.join(' / ') || '未知歌手'}`)
      .join('\n')
    const result = await shareText('我的收藏', text)
    if (result === 'shared') toast.success('已分享我的收藏', `${favorites.length} 首歌曲`)
    else if (result === 'copied') toast.success('已复制收藏列表', `${favorites.length} 首歌曲`)
    else toast.info('分享我的收藏', `${favorites.length} 首歌曲`)
  }

  const tabs: { key: LikedTab; label: string; count: number }[] = [
    { key: 'songs', label: '歌曲', count: favorites.length },
    { key: 'albums', label: '专辑', count: albums.length },
    { key: 'artists', label: '歌手', count: artists.length },
    { key: 'playlists', label: '歌单', count: playlists.length },
    { key: 'videos', label: '视频', count: 0 }
  ]

  const locatePlaying = () => {
    if (!currentTrack) {
      toast.info('还没有正在播放的歌曲')
      return
    }
    const targetIndex = visibleTracks.findIndex((t) => isSameTrack(t, currentTrack))
    if (targetIndex < 0) {
      toast.info('当前歌曲不在收藏列表中', currentTrack.name)
      return
    }
    const target = visibleTracks[targetIndex]
    if (tab !== 'songs') setTab('songs')
    window.setTimeout(() => {
      songListRef.current?.scrollToIndex(targetIndex, { align: 'center', behavior: 'smooth' })
    }, tab !== 'songs' ? 80 : 0)
    void target
  }

  const handleBack = () => {
    if (historyIndex > 0) back()
    else navigate({ name: 'home' })
  }

  return (
    <div className="qq-subpage qq-liked qq-ref-page">
      <header className="qq-ref-header qq-liked-header">
        <button type="button" className="qq-ref-back" onClick={handleBack} aria-label="返回">
          <QqChevronLeft size={28} />
        </button>
        <div className="qq-ref-title-center">我的收藏</div>
        <div className="qq-ref-header-actions">
          <button type="button" onClick={() => (selectionMode ? exitSelection() : setSelectionMode(true))} aria-label="批量管理">
            <QqStack size={27} />
          </button>
          <button type="button" onClick={() => shareFavorites().catch(() => undefined)} disabled={!favorites.length} aria-label="分享我的收藏">
            <QqShare size={27} />
          </button>
          <button type="button" onClick={openMore} aria-label="更多">
            <QqMore size={27} />
          </button>
        </div>
      </header>

      <div className="qq-liked-tabs qq-ref-tabs">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            className={`qq-liked-tab${tab === t.key ? ' active' : ''}`}
            onClick={() => setTab(t.key)}
          >
            {t.label} {t.count}
          </button>
        ))}
      </div>

      <div className="qq-liked-search">
        <SearchIcon size={20} />
        <input
          ref={searchRef}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="搜索我收藏的歌曲"
          aria-label="搜索我收藏的歌曲"
        />
        {filter && (
          <button type="button" onClick={() => setFilter('')} aria-label="清空搜索">
            ×
          </button>
        )}
      </div>

      {selectionMode && (
        <div className="qq-select-bar">
          <span>已选 {selectedTracks.length} 首</span>
          <div>
            <button type="button" onClick={() => setSelected(new Set(favorites.map(trackKey)))}>全选</button>
            <button type="button" onClick={() => setSelected(new Set())}>取消</button>
            <button type="button" onClick={() => openDownloadDialog(selectedTracks.filter((t) => t.source !== 'local'), '我喜欢 · 选中歌曲')} disabled={!selectedTracks.some((t) => t.source !== 'local')}>下载</button>
            <button type="button" className="danger" onClick={batchUnlike} disabled={!selectedTracks.length}>取消喜欢</button>
          </div>
        </div>
      )}

      <SwipePager
        autoHeight
        index={Math.max(0, tabs.findIndex((t) => t.key === tab))}
        count={tabs.length}
        onIndexChange={(i) => {
          const next = tabs[i]
          if (next && next.key !== tab) setTab(next.key)
        }}
        ignoreSelector="input, textarea"
        className="qq-liked-pager"
      >
      <div className="qq-liked-pane" role="tabpanel" aria-label="歌曲">
        <>
          <div className="qq-ref-toolbar">
            <button
              type="button"
              className="qq-ref-playall"
              disabled={!favorites.length}
              onClick={() => playAll(visibleTracks, 0).catch(() => undefined)}
            >
              <span><QqPlay size={22} /></span>
              <strong>全部播放({visibleTracks.length})</strong>
            </button>
            <div className="qq-ref-toolbar-icons">
              <button type="button" className={filter ? 'active' : ''} onClick={() => searchRef.current?.focus()} aria-label="筛选"><QqFilter size={30} /></button>
              <button type="button" className={sort !== 'default' ? 'active' : ''} onClick={() => setSortOpen(true)} aria-label="排序"><QqSort size={30} /></button>
              <button type="button" onClick={() => openDownloadDialog(downloadable, '我喜欢')} disabled={!downloadable.length} aria-label="下载全部"><QqDownload size={30} /></button>
              <button type="button" className={selectionMode ? 'active' : ''} onClick={() => (selectionMode ? exitSelection() : setSelectionMode(true))} aria-label="多选"><QqStack size={30} /></button>
            </div>
          </div>
          <div className="qq-info-strip">
            {favorites.length
              ? syncConfigured
                ? '新增歌曲将自动同步到云端'
                : `已收藏 ${favorites.length} 首歌曲 · 登录云账号后可跨设备同步`
              : '还没有收藏的歌曲'}
          </div>

          {visibleTracks.length === 0 ? (
            <div className="qq-sub-empty">
              <QqHeart size={42} />
              <strong>{favorites.length ? '没有匹配的歌曲' : '还没有喜欢的歌曲'}</strong>
              <span>{favorites.length ? '换个关键词试试' : '在歌曲右侧点击红心，收藏你喜欢的音乐'}</span>
              {!favorites.length && (
                <button type="button" className="qq-empty-pill" onClick={() => navigate({ name: 'search' })}>去发现音乐</button>
              )}
            </div>
          ) : (
            <VirtualList
              ref={songListRef}
              items={visibleTracks}
              className="qq-liked-list qq-ref-list"
              estimateRowHeight={Math.max(44, (typeof window !== 'undefined' ? window.innerWidth : 412) * 0.122)}
              keyOf={(track) => trackKey(track)}
              renderItem={(track, idx) => {
                const key = trackKey(track)
                const localMatch = track.source !== 'local' ? findLocalTrackForOnline(track, localTracks) : null
                const playing = Boolean(
                  currentTrack &&
                    ((currentTrack.source === track.source && currentTrack.id === track.id) ||
                      (localMatch &&
                        currentTrack.source === 'local' &&
                        (currentTrack.id === localMatch.id ||
                          (currentTrack.filePath && currentTrack.filePath === localMatch.filePath))))
                )
                const vip = Number(track.fee || 0) === 1 || Number(track.fee || 0) === 4
                const plays = playCounts.get(key) || 0
                const checked = selected.has(key)
                const fav = true
                return (
                  <div
                    key={key}
                    data-track-key={key}
                    className={`qq-ref-row qq-liked-row${playing ? ' playing' : ''}${checked ? ' selected' : ''}`}
                    onClick={() => {
                      if (selectionMode) toggleSelect(key)
                      else playTrack(track, visibleTracks).catch(() => undefined)
                    }}
                  >
                    {selectionMode ? (
                      <span className={`qq-row-check${checked ? ' on' : ''}`}>{checked ? '✓' : ''}</span>
                    ) : (
                      <span className="qq-ref-index">{idx + 1}</span>
                    )}
                    <div className="qq-ref-row-body">
                      <div className="qq-ref-row-title">{track.name}<CloudTrackBadge track={track} /></div>
                      <div className="qq-ref-row-sub">
                        <span className="qq-ref-row-artist">{track.artist.join(' / ') || '未知歌手'}</span>
                        {vip && <em className="qq-mini-badge vip">VIP</em>}
                        {(track.lossless || localMatch?.lossless) && <em className="qq-mini-badge hq">HQ</em>}
                        {plays > 0 && (
                          <span className="qq-ref-plays">
                            <QqHeadphones size={15} /> {plays}
                          </span>
                        )}
                      </div>
                    </div>
                    {!selectionMode && (
                      <div className="qq-ref-row-actions">
                        <button
                          type="button"
                          className={fav ? 'active like' : ''}
                          onClick={(e) => {
                            e.stopPropagation()
                            toggleFavorite(track)
                          }}
                          aria-label="取消喜欢"
                        >
                          <QqHeart size={30} filled />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            openAddToPlaylist([track])
                          }}
                          aria-label="添加到歌单"
                        >
                          <QqAddPlaylist size={30} />
                        </button>
                        <button type="button" onClick={(e) => openTrackMenu(e, track)} aria-label="更多">
                          <QqMore size={30} />
                        </button>
                      </div>
                    )}
                  </div>
                )
              }}
            />
          )}
        </>
      </div>

      <div className="qq-liked-pane" role="tabpanel" aria-label="专辑">
        {albums.length === 0 ? (
          <div className="qq-group-list">
            <div className="qq-sub-empty"><strong>暂无收藏专辑</strong><span>收藏歌曲后会自动按专辑归类</span></div>
          </div>
        ) : (
          <VirtualList
            items={albums}
            className="qq-group-list"
            estimateRowHeight={Math.max(72, (typeof window !== 'undefined' ? window.innerWidth : 412) * 0.21)}
            overscan={6}
            keyOf={(al) => al.name}
            renderItem={(al) => (
              <button
                key={al.name}
                type="button"
                className="qq-group-row"
                onClick={() => playAll(al.tracks, 0).catch(() => undefined)}
              >
                <div className="qq-group-cover"><Cover src={al.cover} seed={al.name} /></div>
                <div className="qq-group-info">
                  <strong>{al.name}</strong>
                  <span>{al.tracks[0]?.artist.join(' / ') || '未知歌手'} · {al.tracks.length} 首</span>
                </div>
                <QqChevronRight size={22} />
              </button>
            )}
          />
        )}
      </div>

      <div className="qq-liked-pane" role="tabpanel" aria-label="歌手">
        {artists.length === 0 ? (
          <div className="qq-group-list">
            <div className="qq-sub-empty"><strong>暂无收藏歌手</strong><span>收藏歌曲后会自动按歌手归类</span></div>
          </div>
        ) : (
          <VirtualList
            items={artists}
            className="qq-group-list"
            estimateRowHeight={Math.max(72, (typeof window !== 'undefined' ? window.innerWidth : 412) * 0.21)}
            overscan={6}
            keyOf={(ar) => ar.name}
            renderItem={(ar) => (
              <button
                key={ar.name}
                type="button"
                className="qq-group-row"
                onClick={() => playAll(ar.tracks, 0).catch(() => undefined)}
              >
                <div className="qq-group-cover round"><Cover src={ar.cover} seed={ar.name} /></div>
                <div className="qq-group-info">
                  <strong>{ar.name}</strong>
                  <span>{ar.tracks.length} 首收藏歌曲</span>
                </div>
                <QqChevronRight size={22} />
              </button>
            )}
          />
        )}
      </div>

      <div className="qq-liked-pane" role="tabpanel" aria-label="歌单">
        <div className="qq-group-list">
          {playlists.length === 0 && (
            <div className="qq-sub-empty">
              <strong>暂无歌单</strong>
              <span>在「我的」页面创建或管理歌单</span>
              <button type="button" className="qq-empty-pill" onClick={() => navigate({ name: 'playlists' })}>管理歌单</button>
            </div>
          )}
          {playlists.map((pl) => (
            <button
              key={pl.id}
              type="button"
              className="qq-group-row"
              onClick={() => navigate({ name: 'user-playlist', id: pl.id })}
            >
              <div className="qq-group-cover"><Cover src={pl.cover || pl.tracks.find((t) => t.pic)?.pic} seed={pl.name} /></div>
              <div className="qq-group-info">
                <strong>{pl.name}</strong>
                <span>{pl.tracks.length} 首歌曲</span>
              </div>
              <QqChevronRight size={22} />
            </button>
          ))}
        </div>
      </div>

      <div className="qq-liked-pane" role="tabpanel" aria-label="视频">
        <div className="qq-sub-empty">
          <QqPlay size={42} />
          <strong>暂无收藏视频</strong>
          <span>收藏的 MV 与视频会出现在这里</span>
        </div>
      </div>
      </SwipePager>

      {currentTrack && <LocatePlayingButton onClick={locatePlaying} />}
      <DuplicateCleanupSheet
        open={dedupeOpen}
        title="清除重复歌曲"
        targetLabel="「我喜欢」"
        tracks={favorites}
        onClose={() => setDedupeOpen(false)}
        onConfirm={(indices) => {
          const removed = dedupeFavorites(indices)
          if (removed > 0) toast.success(`已清除 ${removed} 首重复歌曲`)
          else toast.info('没有可清除的重复歌曲')
        }}
      />
      <MobileSortSheet
        open={sortOpen}
        title="收藏排序方式"
        options={LIKED_SORT_OPTIONS}
        value={sort}
        onSelect={(key) => setSort(key as SortKey)}
        onClose={() => setSortOpen(false)}
      />
    </div>
  )
}
