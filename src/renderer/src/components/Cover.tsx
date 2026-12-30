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

interface KeyedUrl {
  key: string
  url: string | null
}

const EMPTY_FAILED: string[] = []

/**
 * 封面组件。
 * 关键约束：多源检索结果 / 加载失败记录都必须「按曲目 key 绑定」。
 * 否则切歌当次渲染会拿旧歌的 resolved URL 当首选候选，出现「新歌先闪旧封面 / 刷歌背景闪错图，
 * 过一会儿才换成正确封面」的问题。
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
  const trackKey = track ? `${track.source}:${track.id}:${track.name}:${(track.artist || []).join('/')}` : ''
  const [resolvedState, setResolvedState] = useState<KeyedUrl>(() => ({
    key: trackKey,
    url: track ? peekBestCover(track) ?? null : null
  }))
  const [failedState, setFailedState] = useState<{ key: string; urls: string[] }>({ key: trackKey, urls: EMPTY_FAILED })

  useEffect(() => {
    if (!track) {
      setResolvedState({ key: '', url: null })
      return
    }
    let alive = true
    const hit = peekBestCover(track)
    setResolvedState((prev) => (prev.key === trackKey && prev.url === (hit ?? null) ? prev : { key: trackKey, url: hit ?? null }))
    setFailedState((prev) => (prev.key === trackKey ? prev : { key: trackKey, urls: EMPTY_FAILED }))
    resolveBestCover(track)
      .then((url) => {
        if (alive && url) setResolvedState({ key: trackKey, url })
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackKey])

  // 只有与当前曲目 key 匹配的缓存才可用；切歌当次渲染绝不使用旧歌的 URL
  const resolved = resolvedState.key === trackKey ? resolvedState.url : track ? peekBestCover(track) ?? null : null
  const failedUrls = failedState.key === trackKey ? failedState.urls : EMPTY_FAILED

  // 候选顺序：多源检索到的最佳封面 → 原封面；某张加载失败自动尝试下一张
  const candidates = useMemo(() => {
    const list: string[] = []
    for (const u of [resolved, src, track?.pic]) {
      if (u && !list.includes(u)) list.push(u)
    }
    return list.filter((u) => !failedUrls.includes(u))
  }, [resolved, src, track?.pic, failedUrls])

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
              const base = prev.key === trackKey ? prev.urls : EMPTY_FAILED
              if (base.includes(current)) return prev
              return { key: trackKey, urls: [...base, current] }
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