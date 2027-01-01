import { useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { Music2 } from 'lucide-react'
import type { Track } from '@shared/types'
import { effectiveCoverOverrideForTrack } from '@shared/songOverrides'
import { cn, gradientFor } from '@/lib/utils'
import { useLibraryStore } from '@/store/library'
import { useCoverPlan } from '@/lib/useCoverPlan'
import { reportBrokenCoverUrl } from '@/lib/coverCache'

interface CoverProps {
  src?: string | null
  /**
   * 曲目信息：用于匹配用户手动指定的封面（跨端同步）与封面离线缓存。
   * 默认优先本地内嵌/已缓存封面，其次音源自带图片（src / track.pic），不再自动做多源封面换优。
   */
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

const EMPTY_FAILED: string[] = []

/**
 * 封面组件（1.7.19 起接入持久化封面缓存）。
 * 候选优先级：手动封面 → 本地歌曲内嵌封面 → 本地已缓存封面 → 在线音源封面 → 备用地址；
 * 某张加载失败自动尝试下一张，并清理损坏的本地缓存索引后回源。
 */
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
  const manualUrl = useLibraryStore((s) =>
    track ? effectiveCoverOverrideForTrack(track, s.coverOverrides, s.sourceOverrides)?.url || '' : ''
  )
  const plan = useCoverPlan(track, src)
  const trackKey = track ? `${track.source}:${track.id}:${track.name}:${(track.artist || []).join('/')}` : ''
  const stateKey = `${trackKey}|${manualUrl}`
  const [failedState, setFailedState] = useState<{ key: string; urls: string[] }>({ key: stateKey, urls: EMPTY_FAILED })
  const failedUrls = failedState.key === stateKey ? failedState.urls : EMPTY_FAILED

  const candidates = useMemo(
    () => plan.items.map((item) => item.url).filter((u) => !failedUrls.includes(u)),
    [plan.items, failedUrls]
  )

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
        background: gradientFor(seed || alt || track?.name || 'pulque'),
        ...style
      }}
    >
      {showImage ? (
        <img
          src={current}
          alt={alt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          draggable={false}
          onError={() => {
            const matched = plan.items.find((item) => item.url === current)
            if (matched?.cached) reportBrokenCoverUrl(track, current)
            setFailedState((prev) => {
              const base = prev.key === stateKey ? prev.urls : EMPTY_FAILED
              if (base.includes(current)) return prev
              return { key: stateKey, urls: [...base, current] }
            })
          }}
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
