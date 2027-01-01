import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  AudioLines,
  Disc3,
  Download,
  FolderOpen,
  Heart,
  Info,
  ListMusic,
  Maximize2,
  MessageCircle,
  MicVocal,
  MoreVertical,
  Music2,
  PanelRightClose,
  Play,
  Trash2,
  User,
  X
} from 'lucide-react'
import { usePlayerStore } from '@/store/player'
import { useLibraryStore } from '@/store/library'
import { useAppStore } from '@/store/app'
import { isLyricLoadingState, lyricKey, useLyricsStore } from '@/store/lyrics'
import { toast } from '@/store/toast'
import { extractPalette, fallbackPalette, type Palette } from '@/lib/color'
import { useResolvedCoverUrl } from '@/lib/useCoverPlan'
import { openTrackMenu } from '@/lib/menus'
import { cn, formatDuration, formatTime, sourceLabel } from '@/lib/utils'
import { qualityLabel } from '@shared/quality'
import { Cover } from './Cover'
import { LyricsView } from './LyricsView'
import { isFavoriteTrack } from '@/lib/localSync'

export function NowPlayingPanel() {
  const open = usePlayerStore((s) => s.rightPanelOpen)
  const rightTab = usePlayerStore((s) => s.rightTab)
  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const queue = usePlayerStore((s) => s.queue)
  const currentIndex = usePlayerStore((s) => s.currentIndex)
  const isPlaying = usePlayerStore((s) => s.isPlaying)
  const currentTime = usePlayerStore((s) => s.currentTime)
  const playSource = usePlayerStore((s) => s.playSource)
  const setRightPanel = usePlayerStore((s) => s.setRightPanel)
  const setRightTab = usePlayerStore((s) => s.setRightTab)
  const setFullPlayerOpen = usePlayerStore((s) => s.setFullPlayerOpen)
  const seek = usePlayerStore((s) => s.seek)
  const jumpTo = usePlayerStore((s) => s.jumpTo)
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue)
  const clearQueue = usePlayerStore((s) => s.clearQueue)

  const favorites = useLibraryStore((s) => s.favorites)
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite)
  const navigate = useAppStore((s) => s.navigate)
  const openDownloadDialog = useAppStore((s) => s.openDownloadDialog)
  const openAddToPlaylist = useAppStore((s) => s.openAddToPlaylist)
  const openComments = useAppStore((s) => s.openComments)
  const openLyricMatch = useAppStore((s) => s.openLyricMatch)

  const [palette, setPalette] = useState<Palette>(() =>
    currentTrack ? fallbackPalette(currentTrack.name) : { primary: 'rgb(31 143 122)', secondary: 'rgb(18 60 74)', accent: 'rgb(46 230 182)' }
  )
  const resolvedCover = useResolvedCoverUrl(currentTrack, currentTrack?.pic || '')
  const queueListRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open || rightTab !== 'queue') return
    const timer = window.setTimeout(() => {
      const container = queueListRef.current
      if (!container) return
      const active = container.querySelector('.queue-row.active') as HTMLElement | null
      if (!active) return
      const cRect = container.getBoundingClientRect()
      const aRect = active.getBoundingClientRect()
      const top = container.scrollTop + (aRect.top - cRect.top) - container.clientHeight / 2 + active.clientHeight / 2
      container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
    }, 70)
    return () => window.clearTimeout(timer)
  }, [open, rightTab, currentIndex, queue.length, currentTrack?.id])

  useEffect(() => {
    if (!currentTrack) {
      setPalette({ primary: 'rgb(31 143 122)', secondary: 'rgb(18 60 74)', accent: 'rgb(46 230 182)' })
      return
    }
    let alive = true
    extractPalette(resolvedCover || currentTrack.pic, currentTrack.name || 'pulque').then((p) => {
      if (alive) setPalette(p)
    })
    return () => {
      alive = false
    }
  }, [currentTrack?.pic, currentTrack?.name, resolvedCover])

  useEffect(() => {
    if (currentTrack) useLyricsStore.getState().fetch(currentTrack).catch(() => undefined)
  }, [currentTrack?.id, currentTrack?.source])


  const parsed = useLyricsStore((s) => (currentTrack ? s.cache[lyricKey(currentTrack)] || null : null))
  const lyricLoading = useLyricsStore((s) => isLyricLoadingState(s, currentTrack))
  const lyricError = useLyricsStore((s) => (currentTrack ? s.errors[lyricKey(currentTrack)] || '' : ''))

  const isFav = currentTrack
    ? isFavoriteTrack(favorites, currentTrack)
    : false

  const style = useMemo(
    () =>
      ({
        '--np-primary': palette.primary,
        '--np-secondary': palette.secondary,
        '--np-accent': palette.accent
      }) as CSSProperties,
    [palette]
  )

  if (!open) return null

  const onMore = (e: React.MouseEvent) => {
    if (!currentTrack) return
    e.preventDefault()
    openTrackMenu(currentTrack, { x: e.clientX, y: e.clientY, list: queue })
  }

  return (
    <aside className="now-panel" style={style}>
      <div className="np-glow" />
      <div className="np-tabs">
        <div className="np-tab-group">
          <button
            type="button"
            className={cn('np-tab', rightTab === 'lyrics' && 'active')}
            onClick={() => setRightTab('lyrics')}
          >
            <MicVocal size={15} />
            歌词
          </button>
          <button
            type="button"
            className={cn('np-tab', rightTab === 'queue' && 'active')}
            onClick={() => setRightTab('queue')}
          >
            <ListMusic size={15} />
            队列
            {queue.length > 0 && <span className="np-tab-count">{queue.length}</span>}
          </button>
          <button
            type="button"
            className={cn('np-tab', rightTab === 'info' && 'active')}
            onClick={() => setRightTab('info')}
          >
            <Info size={15} />
            信息
          </button>
        </div>
        <button
          type="button"
          className="icon-btn np-collapse"
          onClick={() => setRightPanel(false)}
          title="收起播放面板"
          aria-label="收起播放面板"
        >
          <PanelRightClose size={17} />
        </button>
      </div>

      {!currentTrack ? (
        <div className="np-empty">
          <div className="np-empty-art">
            <Music2 size={34} />
          </div>
          <h3>还没有正在播放的歌曲</h3>
          <p>从发现页或搜索页挑一首喜欢的歌，让音乐填满此刻。</p>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => navigate({ name: 'home' })}>
            去发现音乐
          </button>
        </div>
      ) : (
        <>
          <div className="np-hero">
            <button
              type="button"
              className="np-cover-btn"
              onClick={() => setFullPlayerOpen(true)}
              onContextMenu={onMore}
              title="打开沉浸播放"
            >
              <Cover src={currentTrack.pic} seed={currentTrack.name} track={currentTrack} size={188} radius={20} className="np-cover" />
              <span className="np-cover-overlay">
                <Maximize2 size={20} />
              </span>
            </button>
            <div className="np-track-info">
              <div className="np-title" title={currentTrack.name}>
                {currentTrack.name}
              </div>
              <div className="np-artist" title={currentTrack.artist.join(' / ')}>
                {currentTrack.artist.join(' / ') || '未知歌手'}
              </div>
              <div className="np-album" title={currentTrack.album}>
                {currentTrack.album || '未知专辑'}
              </div>
              <div className="np-badges">
                <span className="badge badge-source">{sourceLabel(currentTrack.source)}</span>
                {playSource && <span className="badge badge-quality">{playSource.quality}</span>}
                {playSource?.source === 'local' && currentTrack.source !== 'local' && <span className="badge badge-quality">本地文件</span>}
                {currentTrack.lossless && playSource?.quality !== '无损' && <span className="badge badge-quality">无损</span>}
              </div>
            </div>
            <div className="np-actions">
              <button
                type="button"
                className={cn('icon-btn', isFav && 'active')}
                onClick={() => {
                  const added = toggleFavorite(currentTrack)
                  toast.success(added ? '已添加到我喜欢' : '已取消喜欢', currentTrack.name)
                }}
                title={isFav ? '取消喜欢' : '喜欢'}
              >
                <Heart size={18} fill={isFav ? 'currentColor' : 'none'} />
              </button>
              {currentTrack.source !== 'local' && (
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => openDownloadDialog([currentTrack])}
                  title="下载"
                >
                  <Download size={18} />
                </button>
              )}
              <button
                type="button"
                className="icon-btn"
                onClick={() => openAddToPlaylist([currentTrack])}
                title="添加到歌单"
              >
                <ListMusic size={18} />
              </button>
              {currentTrack.source === 'netease' && (
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => openComments(currentTrack)}
                  title="查看评论"
                >
                  <MessageCircle size={18} />
                </button>
              )}
              <button type="button" className="icon-btn" onClick={onMore} title="更多操作">
                <MoreVertical size={18} />
              </button>
            </div>
          </div>

          <div className="np-content">
            {rightTab === 'lyrics' && (
              <div className="np-lyrics-wrap">
                {currentTrack && (
                  <div className="np-lyrics-tools">
                    <button type="button" className="np-lyrics-match" onClick={() => openLyricMatch(currentTrack)}>
                      匹配其他歌词
                    </button>
                  </div>
                )}
                {lyricError && (
                  <div className="lyrics-error-bar">
                    <span>歌词加载失败</span>
                    <button
                      type="button"
                      onClick={() => currentTrack && useLyricsStore.getState().reload(currentTrack).catch(() => undefined)}
                    >
                      重试加载
                    </button>
                  </div>
                )}
                <LyricsView
                  parsed={parsed}
                  currentTime={currentTime}
                  onSeek={seek}
                  loading={lyricLoading}
                  emptyText={lyricError ? '歌词加载失败' : '暂无歌词'}
                  errorDetail={lyricError || undefined}
                />
              </div>
            )}

            {rightTab === 'queue' && (
              <div className="np-queue">
                <div className="np-queue-head">
                  <span>播放队列 · {queue.length} 首</span>
                  <button
                    type="button"
                    className="text-btn"
                    onClick={() => {
                      if (!queue.length) return
                      if (window.confirm('确定清空播放队列吗？当前播放会停止。')) clearQueue()
                    }}
                    disabled={!queue.length}
                  >
                    清空
                  </button>
                </div>
                <div className="np-queue-list" ref={queueListRef}>
                  {queue.map((track, index) => {
                    const active = index === currentIndex
                    return (
                      <div
                        key={`${track.source}:${track.id}:${index}`}
                        className={cn('queue-row', active && 'active')}
                        onClick={() => jumpTo(index).catch(() => undefined)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') jumpTo(index).catch(() => undefined)
                        }}
                      >
                        <div className="queue-index">
                          {active ? <AudioLines size={15} className={isPlaying ? 'eq-anim' : ''} /> : index + 1}
                        </div>
                        <Cover src={track.pic} seed={track.name} track={track} size={36} radius={8} />
                        <div className="queue-text">
                          <div className="queue-title">{track.name}</div>
                          <div className="queue-artist">{track.artist.join(' / ')}</div>
                        </div>
                        <span className="queue-duration">{formatDuration(track.duration)}</span>
                        <button
                          type="button"
                          className="queue-remove"
                          onClick={(e) => {
                            e.stopPropagation()
                            removeFromQueue(index)
                          }}
                          title="从队列移除"
                          aria-label="从队列移除"
                        >
                          <X size={14} />
                        </button>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}

            {rightTab === 'info' && (
              <div className="np-info">
                <div className="info-card">
                  <div className="info-row">
                    <span>歌曲</span>
                    <strong>{currentTrack.name}</strong>
                  </div>
                  <div className="info-row">
                    <span>歌手</span>
                    <strong>{currentTrack.artist.join(' / ') || '未知歌手'}</strong>
                  </div>
                  <div className="info-row">
                    <span>专辑</span>
                    <strong>{currentTrack.album || '未知专辑'}</strong>
                  </div>
                  <div className="info-row">
                    <span>音源</span>
                    <strong>{sourceLabel(currentTrack.source)}</strong>
                  </div>
                  <div className="info-row">
                    <span>音质</span>
                    <strong>{playSource ? `${playSource.quality}${playSource.br ? ` · ${qualityLabel(playSource.br)}` : ''}` : '—'}</strong>
                  </div>
                  <div className="info-row">
                    <span>时长</span>
                    <strong>{formatDuration(currentTrack.duration || (currentTrack.source === 'local' ? 0 : 0))}</strong>
                  </div>
                  {currentTrack.source === 'local' && (
                    <>
                      <div className="info-row">
                        <span>格式</span>
                        <strong>
                          {currentTrack.format || '—'}
                          {currentTrack.bitrate ? ` · ${Math.round(currentTrack.bitrate / 1000)} kbps` : ''}
                          {currentTrack.sampleRate ? ` · ${(currentTrack.sampleRate / 1000).toFixed(1)} kHz` : ''}
                        </strong>
                      </div>
                      <div className="info-row">
                        <span>文件</span>
                        <strong className="info-path" title={currentTrack.filePath}>
                          {currentTrack.filePath}
                        </strong>
                      </div>
                    </>
                  )}
                </div>
                <div className="info-actions">
                  {currentTrack.source !== 'local' && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => openDownloadDialog([currentTrack])}
                    >
                      <Download size={15} />
                      下载歌曲
                    </button>
                  )}
                  {currentTrack.source === 'netease' && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => openComments(currentTrack)}
                    >
                      <MessageCircle size={15} />
                      查看评论
                    </button>
                  )}
                  {currentTrack.artistIds?.[0] && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() =>
                        navigate({ name: 'artist', id: currentTrack.artistIds![0], title: currentTrack.artist[0] })
                      }
                    >
                      <User size={15} />
                      查看歌手
                    </button>
                  )}
                  {currentTrack.albumId && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => navigate({ name: 'album', id: currentTrack.albumId!, title: currentTrack.album })}
                    >
                      <Disc3 size={15} />
                      查看专辑
                    </button>
                  )}
                  {currentTrack.source === 'local' && currentTrack.filePath && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => window.pulque.local.reveal(currentTrack.filePath!)}
                    >
                      <FolderOpen size={15} />
                      在文件夹中显示
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </aside>
  )
}
