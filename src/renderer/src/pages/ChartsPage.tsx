import { useEffect, useState } from 'react'
import { ChevronDown, ChevronUp, Loader2, Play, RefreshCw, TrendingUp } from 'lucide-react'
import type { OnlinePlaylist } from '@shared/types'
import { useAppStore } from '@/store/app'
import { usePlayerStore } from '@/store/player'
import { toast } from '@/store/toast'
import { cn, safeError } from '@/lib/utils'
import { Cover } from '@/components/Cover'
import { CardGridSkeleton, Skeleton } from '@/components/Skeleton'
import { EmptyState } from '@/components/EmptyState'

export function ChartsPage() {
  const [charts, setCharts] = useState<OnlinePlaylist[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [showAll, setShowAll] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const navigate = useAppStore((s) => s.navigate)
  const playAll = usePlayerStore((s) => s.playAll)

  const load = async () => {
    setLoading(true)
    setError('')
    try {
      const list = await window.pulque.api.charts()
      setCharts(list || [])
    } catch (err) {
      setError(safeError(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load().catch(() => undefined)
  }, [])

  const playChart = async (chart: OnlinePlaylist) => {
    if (busyId) return
    setBusyId(chart.id)
    try {
      const pl = await window.pulque.api.playlist(chart.id)
      if (!pl.tracks?.length) {
        toast.info('榜单暂无歌曲', pl.name)
        return
      }
      await playAll(pl.tracks, 0)
      toast.success('开始播放', `${pl.name} · ${pl.tracks.length} 首`)
    } catch (err) {
      toast.error('播放榜单失败', safeError(err))
    } finally {
      setBusyId(null)
    }
  }

  const visible = showAll ? charts : charts.slice(0, 12)

  return (
    <div className="page charts-page">
      <div className="page-head">
        <div>
          <h1 className="page-title">排行榜</h1>
          <p className="page-subtitle">网易云音乐官方榜单，每日更新，发现此刻最受欢迎的声音</p>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => load().catch(() => undefined)} disabled={loading}>
          <RefreshCw size={15} className={loading ? 'spin' : ''} />
          刷新榜单
        </button>
      </div>

      {loading && (
        <div className="chart-page-grid">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="chart-page-card skeleton-card">
              <Skeleton width={104} height={104} radius={18} />
              <div style={{ flex: 1 }}>
                <Skeleton width="55%" height={18} />
                <Skeleton width="35%" height={12} style={{ marginTop: 10 }} />
                <Skeleton width="85%" height={12} style={{ marginTop: 18 }} />
                <Skeleton width="72%" height={12} style={{ marginTop: 8 }} />
              </div>
            </div>
          ))}
        </div>
      )}

      {!loading && error && (
        <EmptyState
          icon={<TrendingUp size={30} />}
          title="榜单加载失败"
          description={error}
          action={
            <button type="button" className="btn btn-primary" onClick={() => load().catch(() => undefined)}>
              <RefreshCw size={16} />
              重试
            </button>
          }
        />
      )}

      {!loading && !error && charts.length === 0 && (
        <EmptyState icon={<TrendingUp size={30} />} title="暂无榜单数据" description="请稍后再试" />
      )}

      {!loading && !error && charts.length > 0 && (
        <>
          <div className="chart-page-grid">
            {visible.map((chart, idx) => (
              <div
                key={chart.id}
                className={cn('chart-page-card', idx < 4 && 'featured')}
                role="button"
                tabIndex={0}
                onClick={() => navigate({ name: 'playlist', id: chart.id, kind: 'chart', title: chart.name, cover: chart.cover })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') navigate({ name: 'playlist', id: chart.id, kind: 'chart', title: chart.name, cover: chart.cover })
                }}
              >
                <div className="chart-page-cover">
                  <Cover src={chart.cover} seed={chart.name} size={104} radius={18} />
                  <span className="chart-rank-badge">{idx + 1}</span>
                </div>
                <div className="chart-page-info">
                  <div className="chart-page-name">{chart.name}</div>
                  <div className="chart-page-freq">{chart.updateFrequency || '持续更新'} · {chart.trackCount || 0} 首</div>
                  <div className="chart-page-tracks">
                    {(chart.topTracks || []).slice(0, 3).map((t, i) => (
                      <div key={`${t.name}-${i}`} className="chart-page-track">
                        <span>{i + 1}</span>
                        <strong>{t.name}</strong>
                        <em>{t.artist}</em>
                      </div>
                    ))}
                    {(!chart.topTracks || !chart.topTracks.length) && (
                      <div className="chart-page-track-empty">点击查看完整榜单</div>
                    )}
                  </div>
                  <button
                    type="button"
                    className="chart-page-play"
                    onClick={(e) => {
                      e.stopPropagation()
                      playChart(chart)
                    }}
                    disabled={busyId === chart.id}
                  >
                    {busyId === chart.id ? <Loader2 size={14} className="spin" /> : <Play size={14} fill="currentColor" />}
                    播放榜单
                  </button>
                </div>
              </div>
            ))}
          </div>
          {charts.length > 12 && (
            <div className="load-more-wrap">
              <button type="button" className="btn btn-secondary load-more-btn" onClick={() => setShowAll((v) => !v)}>
                {showAll ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                {showAll ? '收起更多榜单' : `展开全部 ${charts.length} 个榜单`}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
