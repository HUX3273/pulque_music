import { useEffect, useMemo, useRef, type CSSProperties, type ReactNode } from 'react'
import { MicVocal, Music2 } from 'lucide-react'
import type { ParsedLyrics } from '@/lib/lrc'
import { findActiveLine } from '@/lib/lrc'
import { cn } from '@/lib/utils'

interface LyricsViewProps {
  parsed: ParsedLyrics | null
  currentTime: number
  onSeek?: (seconds: number) => void
  variant?: 'panel' | 'full'
  loading?: boolean
  emptyText?: string
  emptyAction?: ReactNode
  className?: string
  scrollRatio?: number
  showTranslation?: boolean
  fontSize?: number
  autoScroll?: boolean
}

export function LyricsView({
  parsed,
  currentTime,
  onSeek,
  variant = 'panel',
  loading = false,
  emptyText = '暂无歌词',
  emptyAction,
  className,
  scrollRatio = 0.5,
  showTranslation = true,
  fontSize,
  autoScroll = true
}: LyricsViewProps) {
  const rootStyle: CSSProperties | undefined = fontSize ? ({ ['--lyric-font-size' as any]: `${fontSize}px` } as CSSProperties) : undefined
  const containerRef = useRef<HTMLDivElement | null>(null)
  const lineRefs = useRef<Array<HTMLButtonElement | null>>([])
  const activeIndex = useMemo(() => {
    if (!parsed || !parsed.synced) return -1
    return findActiveLine(parsed.lines, currentTime)
  }, [parsed, currentTime])

  // 只在换行/歌词或翻译开关变化时重建整页歌词节点，进度 tick 跟随父级重渲染时直接复用节点树
  const renderedLines = useMemo(() => {
    if (!parsed || !parsed.synced) return null
    return parsed.lines.map((line, i) => {
      const active = i === activeIndex
      const past = activeIndex >= 0 && i < activeIndex
      return (
        <button
          key={`${line.time}-${i}`}
          ref={(el) => {
            lineRefs.current[i] = el
          }}
          type="button"
          className={cn('lyric-line', active && 'active', past && 'past')}
          onClick={() => {
            if (onSeek && line.time >= 0) onSeek(line.time / 1000)
          }}
        >
          <span className="lyric-text">{line.text}</span>
          {showTranslation && line.translation && <span className="lyric-translation">{line.translation}</span>}
        </button>
      )
    })
  }, [parsed, activeIndex, showTranslation, onSeek])

  useEffect(() => {
    if (!autoScroll) return
    const container = containerRef.current
    if (!container || !parsed || !parsed.synced) return
    const el = activeIndex >= 0 ? lineRefs.current[activeIndex] : lineRefs.current[0]
    if (!el) return
    const top = el.offsetTop - container.clientHeight * scrollRatio + el.clientHeight / 2
    container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
  }, [activeIndex, parsed, scrollRatio, autoScroll])

  if (loading) {
    return (
      <div className={cn('lyrics-view', `lyrics-${variant}`, className)} style={rootStyle}>
        <div className="lyrics-skeleton">
          {[72, 54, 86, 62, 78, 48, 68].map((w, i) => (
            <div key={i} className="skeleton-line" style={{ width: `${w}%` }} />
          ))}
        </div>
      </div>
    )
  }

  if (!parsed || !parsed.lines.length) {
    return (
      <div className={cn('lyrics-view', `lyrics-${variant}`, 'lyrics-empty', className)} style={rootStyle}>
        <div className="lyrics-empty-icon">
          {variant === 'full' ? <MicVocal size={30} /> : <Music2 size={24} />}
        </div>
        <p>{emptyText}</p>
        <span>静下心来，享受旋律</span>
        {emptyAction}
      </div>
    )
  }

  if (!parsed.synced) {
    return (
      <div ref={containerRef} className={cn('lyrics-view', `lyrics-${variant}`, 'lyrics-static', className)} style={rootStyle}>
        {parsed.lines.map((line, i) => (
          <div key={i} className="lyric-static-block">
            <p className="lyric-static-line">{line.text}</p>
            {showTranslation && line.translation && <p className="lyric-static-translation">{line.translation}</p>}
          </div>
        ))}
      </div>
    )
  }

  return (
    <div ref={containerRef} className={cn('lyrics-view', `lyrics-${variant}`, className)} style={rootStyle}>
      <div className="lyrics-inner">
        {activeIndex < 0 && (
          <div className="lyric-line lyric-intro">
            <span className="lyric-text">♪ 前奏</span>
          </div>
        )}
        {renderedLines}
      </div>
    </div>
  )
}
