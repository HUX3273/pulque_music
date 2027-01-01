import { useEffect, useMemo, useState } from 'react'
import { Download, FolderPlus, Heart, HeartOff, ListChecks, ListX, Play, Search, Shuffle } from 'lucide-react'
import { useAppStore } from '@/store/app'
import { useLibraryStore } from '@/store/library'
import { usePlayerStore } from '@/store/player'
import { toast } from '@/store/toast'
import { trackSelectKey } from '@/lib/selection'
import { TrackList } from '@/components/TrackList'
import { BatchBar } from '@/components/BatchBar'
import { EmptyState } from '@/components/EmptyState'
import { DuplicateCleanupSheet } from '@/components/DuplicateCleanupSheet'

export function LikedPage() {
  const favorites = useLibraryStore((s) => s.favorites)
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite)
  const removeFavorites = useLibraryStore((s) => s.removeFavorites)
  const dedupeFavorites = useLibraryStore((s) => s.dedupeFavorites)
  const navigate = useAppStore((s) => s.navigate)
  const openDownloadDialog = useAppStore((s) => s.openDownloadDialog)
  const openAddToPlaylist = useAppStore((s) => s.openAddToPlaylist)
  const playAll = usePlayerStore((s) => s.playAll)
  const shufflePlay = usePlayerStore((s) => s.shufflePlay)
  const [filter, setFilter] = useState('')
  const [selectionMode, setSelectionMode] = useState(false)
  const [dedupeOpen, setDedupeOpen] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return favorites
    return favorites.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.artist.join(' ').toLowerCase().includes(q) ||
        t.album.toLowerCase().includes(q)
    )
  }, [favorites, filter])

  useEffect(() => {
    setSelected(new Set())
  }, [filter])

  const selectedTracks = useMemo(() => filtered.filter((t) => selected.has(trackSelectKey(t))), [filtered, selected])
  const downloadable = useMemo(() => selectedTracks.filter((t) => t.source !== 'local'), [selectedTracks])
  const downloadableAll = useMemo(() => favorites.filter((t) => t.source !== 'local'), [favorites])
  const allSelected = filtered.length > 0 && filtered.every((t) => selected.has(trackSelectKey(t)))
  const someSelected = filtered.some((t) => selected.has(trackSelectKey(t)))

  const exitSelection = () => {
    setSelectionMode(false)
    setSelected(new Set())
  }

  const toggleAll = () => {
    if (allSelected) {
      setSelected(new Set())
    } else {
      setSelected(new Set(filtered.map((t) => trackSelectKey(t))))
    }
  }

  const batchUnlike = () => {
    if (!selectedTracks.length) return
    const removed = removeFavorites(selectedTracks)
    toast.success(`已取消喜欢 ${removed} 首歌曲`)
    exitSelection()
  }

  return (
    <div className="page liked-page">
      <div className="playlist-hero liked-hero">
        <div className="playlist-hero-cover">
          <div className="liked-big-cover">
            <span className="liked-big-glow" />
            <Heart size={82} fill="currentColor" />
          </div>
        </div>
        <div className="playlist-hero-info">
          <div className="playlist-hero-badge">我的收藏</div>
          <h1>我喜欢</h1>
          <div className="playlist-hero-meta">
            <span>
              <Heart size={14} />
              {favorites.length} 首歌曲
            </span>
            <span>把心动的旋律都留在这里</span>
          </div>
          <div className="playlist-actions">
            <button
              type="button"
              className="btn btn-primary btn-lg"
              disabled={!favorites.length}
              onClick={() => playAll(favorites, 0).catch(() => undefined)}
            >
              <Play size={18} fill="currentColor" />
              播放全部
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-lg"
              disabled={!favorites.length}
              onClick={() => shufflePlay(favorites).catch(() => undefined)}
            >
              <Shuffle size={17} />
              随机播放
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-lg"
              disabled={!downloadableAll.length}
              onClick={() => openDownloadDialog(downloadableAll, '我喜欢')}
            >
              <Download size={17} />
              下载全部
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-lg"
              disabled={favorites.length < 2}
              onClick={() => setDedupeOpen(true)}
            >
              <ListX size={17} />
              清除重复歌曲
            </button>
          </div>
        </div>
      </div>

      {favorites.length === 0 ? (
        <EmptyState
          icon={<Heart size={30} />}
          title="还没有喜欢的歌曲"
          description="在歌曲右侧点击心形图标，或在播放栏点亮爱心，把喜欢的歌收藏到这里。"
          action={
            <button type="button" className="btn btn-primary" onClick={() => navigate({ name: 'search' })}>
              去发现音乐
            </button>
          }
        />
      ) : (
        <>
          <div className="list-toolbar">
            <div className="list-toolbar-title">
              <h2>歌曲列表</h2>
              <span>{filter.trim() ? `筛选出 ${filtered.length} 首` : `共 ${favorites.length} 首`}</span>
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
                  placeholder="在喜欢的歌曲中筛选"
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
              toggleFavorite(track)
              toast.success('已取消喜欢', track.name)
            }}
            removeLabel="取消喜欢"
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
                  onClick: () => openDownloadDialog(downloadable, '我喜欢 · 选中歌曲')
                },
                {
                  key: 'unlike',
                  label: '取消喜欢',
                  icon: <HeartOff size={15} />,
                  danger: true,
                  onClick: batchUnlike
                }
              ]}
            />
          )}
        </>
      )}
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
    </div>
  )
}
