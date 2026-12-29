import type { CSSProperties } from 'react'

export function Skeleton({
  width,
  height = 16,
  radius = 8,
  className,
  style
}: {
  width?: number | string
  height?: number | string
  radius?: number | string
  className?: string
  style?: CSSProperties
}) {
  return (
    <span
      className={`skeleton ${className || ''}`}
      style={{ width, height, borderRadius: radius, display: 'block', ...style }}
    />
  )
}

export function CardGridSkeleton({ count = 10 }: { count?: number }) {
  return (
    <div className="playlist-grid">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="playlist-card skeleton-card">
          <Skeleton height="auto" radius={16} style={{ aspectRatio: '1 / 1', width: '100%' }} />
          <Skeleton width="82%" height={14} style={{ marginTop: 12 }} />
          <Skeleton width="52%" height={12} style={{ marginTop: 8 }} />
        </div>
      ))}
    </div>
  )
}

export function TrackRowsSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <div className="track-skeleton">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="track-skeleton-row">
          <Skeleton width={24} height={14} />
          <Skeleton width={40} height={40} radius={9} />
          <div className="track-skeleton-text">
            <Skeleton width={`${42 + ((i * 17) % 30)}%`} height={14} />
            <Skeleton width={`${24 + ((i * 11) % 20)}%`} height={11} />
          </div>
          <Skeleton width={90} height={12} />
          <Skeleton width={36} height={12} />
        </div>
      ))}
    </div>
  )
}
