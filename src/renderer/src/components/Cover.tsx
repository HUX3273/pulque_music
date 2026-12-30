import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { Music2 } from 'lucide-react'
import type { Track } from '@shared/types'
import { cn, gradientFor } from '@/lib/utils'
import { peekBestCover, resolveBestCover } from '@/lib/coverResolver'

interface CoverProps {
  src?: string | null
  /** 传入曲目后，会异步做多源高质量封面检索，拿到更清晰/可加载的封面后自动替换 */
  track?: Track | null
  alt?: string
  seed?: string
  size?: number | string
  radius?: number | string
  className?: string
  iconSize?: number
  children?: ReactNode
  style?: CSSProperties
}

export function Cover({
  src,
  track,
  alt = '',
  seed = '',
  size,
  radius,
  className,
  iconSize,
  children,
  style
}: CoverProps) {
  const trackKey = track ? `${track.source}:${track.id}:${track.name}:${(track.artist || []).join('/')}` : ''
  const [resolved, setResolved] = useState<string | null>(() => (track ? peekBestCover(track) : null))
  const [failedUrl, setFailedUrl] = useState<string | null>(null)

  useEffect(() => {
    if (!track) {
      setResolved(null)
      return
    }
    let alive = true
    const hit = peekBestCover(track)
    if (hit) setResolved(hit)
    resolveBestCover(track)
      .then((url) => {
        if (alive && url) setResolved(url)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackKey])

  // 候选顺序：多源检索到的最佳封面 → 原封面；某张加载失败自动尝试下一张
  const candidates = useMemo(() => {
    const list: string[] = []
    for (const u of [resolved, src]) {
      if (u && !list.includes(u)) list.push(u)
    }
    return list.filter((u) => u !== failedUrl)
  }, [resolved, src, failedUrl])

  const showImage = candidates.length > 0
  const current = candidates[0]
  const numericSize = typeof size === 'number' ? size : undefined
  const fallbackIcon = iconSize ?? (numericSize ? Math.max(14, Math.round(numericSize * 0.34)) : 22)
  return (
    <div
      className={cn('cover', className)}
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        background: showImage ? undefined : gradientFor(seed || alt || 'pulque'),
        ...style
      }}
    >
      {showImage ? (
        <img
          key={current}
          src={current}
          alt={alt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          draggable={false}
          onError={() => setFailedUrl(current)}
        />
      ) : (
        <div className="cover-fallback">
          <Music2 size={fallbackIcon} strokeWidth={1.6} />
        </div>
      )}
      {children}
    </div>
  )
}