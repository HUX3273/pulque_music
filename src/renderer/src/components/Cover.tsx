import { useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { Music2 } from 'lucide-react'
import type { Track } from '@shared/types'
import { songIdentityKey } from '@shared/cover'
import { cn, gradientFor } from '@/lib/utils'
import { useLibraryStore } from '@/store/library'

interface CoverProps {
  src?: string | null
  /**
   * 曲目信息：用于匹配用户手动指定的封面（跨端同步）与加载失败回退。
   * 默认只使用音源自带图片（src / track.pic），不再自动做多源封面换优。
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
 * 封面组件。
 * 1. 默认永远展示音源自带的音乐图片（手动换源后展示用户选定封面，跨端同步）。
 * 2. 加载失败记录按「曲目 key + 手动封面」绑定，切歌当次绝不使用旧歌 URL。
 * 3. 不再自动异步替换「更优封面」，避免列表/播放页封面被悄悄换掉或闪图。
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
    track ? s.coverOverrides?.[songIdentityKey(track)]?.url || '' : ''
  )
  const trackKey = track ? `${track.source}:${track.id}:${track.name}:${(track.artist || []).join('/')}` : ''
  const stateKey = `${trackKey}|${manualUrl}`
  const [failedState, setFailedState] = useState<{ key: string; urls: string[] }>({ key: stateKey, urls: EMPTY_FAILED })
  const failedUrls = failedState.key === stateKey ? failedState.urls : EMPTY_FAILED

  // 候选顺序：用户手动指定封面 → 音源自带图片（track.pic）→ 调用方传入的 src；某张加载失败自动尝试下一张
  const candidates = useMemo(() => {
    const list: string[] = []
    for (const u of [manualUrl || null, track?.pic, src]) {
      if (u && !list.includes(u)) list.push(u)
    }
    return list.filter((u) => !failedUrls.includes(u))
  }, [manualUrl, src, track?.pic, failedUrls])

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
          key={current}
          src={current}
          alt={alt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          draggable={false}
          onError={() =>
            setFailedState((prev) => {
              const base = prev.key === stateKey ? prev.urls : EMPTY_FAILED
              if (base.includes(current)) return prev
              return { key: stateKey, urls: [...base, current] }
            })
          }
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
