import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { MicVocal, Music2 } from 'lucide-react'
import type { LyricLine, ParsedLyrics } from '@/lib/lrc'
import { findActiveLine } from '@/lib/lrc'
import { getSmoothPlaybackTimeMs, usePlayerStore } from '@/store/player'
import { cn } from '@/lib/utils'

interface LyricsViewProps {
  parsed: ParsedLyrics | null
  /** 普通模式由父级传入当前时间；followStoreTime 模式下改为订阅 store，仅在换行时触发重渲染 */
  currentTime?: number
  followStoreTime?: boolean
  onSeek?: (seconds: number) => void
  variant?: 'panel' | 'full'
  loading?: boolean
  emptyText?: string
  emptyAction?: ReactNode
  /** 歌词头部（如播放页的歌曲标题/专辑信息），随歌词一起滚动 */
  header?: ReactNode
  className?: string
  scrollRatio?: number
  showTranslation?: boolean
  fontSize?: number
  autoScroll?: boolean
  /** 歌词时间偏移（毫秒）：正值歌词提前，负值歌词延后 */
  timeOffsetMs?: number
  /** 当前歌词视图是否可见（全屏播放器切到其他页时为 false，暂停扫色 rAF 与滚动，避免无谓合成开销） */
  active?: boolean
}

const LyricLineButton = memo(function LyricLineButton({
  line,
  active,
  past,
  showTranslation,
  onSeek
}: {
  line: LyricLine
  active: boolean
  past: boolean
  showTranslation: boolean
  onSeek?: (seconds: number) => void
}) {
  return (
    <button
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

export function LyricsView({
  parsed,
  currentTime = 0,
  followStoreTime = false,
  onSeek,
  variant = 'panel',
  loading = false,
  emptyText = '暂无歌词',
  emptyAction,
  header,
  className,
  scrollRatio = 0.5,
  showTranslation = true,
  fontSize,
  autoScroll = true,
  timeOffsetMs = 0,
  active = true
}: LyricsViewProps) {
  const rootStyle: CSSProperties | undefined = fontSize ? ({ ['--lyric-font-size' as any]: `${fontSize}px` } as CSSProperties) : undefined
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [storeActiveIndex, setStoreActiveIndex] = useState(-1)
  const scrollAnimRef = useRef(0)
  const lastParsedRef = useRef<ParsedLyrics | null>(null)

  const cancelAutoScroll = useCallback(() => {
    if (scrollAnimRef.current) {
      window.cancelAnimationFrame(scrollAnimRef.current)
      scrollAnimRef.current = 0
    }
  }, [])

  const propActiveIndex = useMemo(() => {
    if (!parsed || !parsed.synced) return -1
    return findActiveLine(parsed.lines, currentTime + timeOffsetMs)
  }, [parsed, currentTime, timeOffsetMs])

  useEffect(() => {
    if (!followStoreTime) return
    if (!parsed || !parsed.synced) {
      setStoreActiveIndex(-1)
      return
    }
    const update = (timeMs: number) => {
      const next = findActiveLine(parsed.lines, timeMs + timeOffsetMs)
      setStoreActiveIndex((prev) => (prev === next ? prev : next))
    }
    update(usePlayerStore.getState().currentTime)
    return usePlayerStore.subscribe((state, prev) => {
      if (state.currentTime !== prev.currentTime) update(state.currentTime)
    })
  }, [followStoreTime, parsed, timeOffsetMs])

  const activeIndex = followStoreTime ? storeActiveIndex : propActiveIndex

  // 只在换行/歌词或翻译开关变化时重建整页歌词节点，进度 tick 跟随父级重渲染时直接复用节点树
  const renderedLines = useMemo(() => {
    if (!parsed || !parsed.synced) return null
    return parsed.lines.map((line, i) => (
      <LyricLineButton
        key={`${line.time}-${i}`}
        line={line}
        active={i === activeIndex}
        past={activeIndex >= 0 && i < activeIndex}
        showTranslation={showTranslation}
        onSeek={onSeek}
      />
    ))
  }, [parsed, activeIndex, showTranslation, onSeek])

  useEffect(() => {
    if (!autoScroll || !active) {
      cancelAutoScroll()
      return
    }
    const container = containerRef.current
    if (!container || !parsed || !parsed.synced) {
      cancelAutoScroll()
      return
    }
    const el = container.querySelector(activeIndex >= 0 ? '.lyric-line.active' : '.lyric-line') as HTMLElement | null
    if (!el) return
    const top = el.offsetTop - container.clientHeight * scrollRatio + el.clientHeight / 2
    const target = Math.max(0, Math.min(container.scrollHeight - container.clientHeight, top))
    const parsedChanged = lastParsedRef.current !== parsed
    lastParsedRef.current = parsed
    cancelAutoScroll()
    if (parsedChanged) {
      // 切歌/首次解析时直接定位到当前行，不做长距离滚动动画
      container.scrollTop = target
      return
    }
    const startTop = container.scrollTop
    const dist = target - startTop
    if (Math.abs(dist) <= 1) return
    const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduce) {
      container.scrollTop = target
      return
    }
    // 自制动效滚动：更长的缓出时长 + 柔和的 quintOut 曲线，让上下句切换像被“托住”一样丝滑，
    // 避免原先短促的 320ms 突进造成的生硬感；只用 rAF 写 scrollTop，不触发 React 重渲染。
    const duration = Math.max(520, Math.min(780, 440 + Math.abs(dist) * 0.52))
    const startAt = performance.now()
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - startAt) / duration))
      const eased = 1 - Math.pow(1 - t, 4.2)
      container.scrollTop = startTop + dist * eased
      if (t < 1) {
        scrollAnimRef.current = window.requestAnimationFrame(step)
      } else {
        scrollAnimRef.current = 0
        container.scrollTop = target
      }
    }
    scrollAnimRef.current = window.requestAnimationFrame(step)
  }, [activeIndex, parsed, scrollRatio, autoScroll, active, cancelAutoScroll])

  useEffect(() => {
    if (!active || !parsed?.synced || activeIndex < 0) return
    const container = containerRef.current
    if (!container) return
    const lines = parsed.lines
    const start = lines[activeIndex]?.time ?? 0
    const end = activeIndex + 1 < lines.length ? lines[activeIndex + 1].time : start + 6000
    const span = Math.max(300, end - start)
    let raf = 0
    let lastPct = -1
    let lastLine: HTMLElement | null = null
    const tick = () => {
      const lineEl = container.querySelector('.lyric-line.active') as HTMLElement | null
      if (lineEl) {
        if (lastLine && lastLine !== lineEl) {
          lastLine.style.removeProperty('--lyric-progress')
          lastLine.style.removeProperty('--lyric-progress-px')
        }
        lastLine = lineEl
        const nowMs = getSmoothPlaybackTimeMs() + timeOffsetMs
        const pct = Math.max(0, Math.min(100, ((nowMs - start) / span) * 100))
        if (Math.abs(pct - lastPct) >= 0.12) {
          lineEl.style.setProperty('--lyric-progress', `${pct.toFixed(2)}%`)
          // 同时给文字宽度提供像素值，保证 background-clip 渐变在不同 WebView 上稳定渲染
          const textEl = lineEl.querySelector('.lyric-text') as HTMLElement | null
          if (textEl) {
            lineEl.style.setProperty('--lyric-progress-px', `${((textEl.clientWidth || 300) * pct) / 100}px`)
          }
          lastPct = pct
        }
      }
      raf = window.requestAnimationFrame(tick)
    }
    tick()
    return () => {
      window.cancelAnimationFrame(raf)
      if (lastLine) {
        lastLine.style.removeProperty('--lyric-progress')
        lastLine.style.removeProperty('--lyric-progress-px')
      }
    }
  }, [active, parsed, activeIndex, timeOffsetMs])

  useEffect(() => cancelAutoScroll, [cancelAutoScroll])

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
        {header}
        <div className="lyrics-empty-inner">
          <div className="lyrics-empty-icon">
            {variant === 'full' ? <MicVocal size={30} /> : <Music2 size={24} />}
          </div>
          <p>{emptyText}</p>
          <span>静下心来，享受旋律</span>
          {emptyAction}
        </div>
      </div>
    )
  }

  const onlyInstrumental =
    !parsed.synced &&
    parsed.lines.length === 1 &&
    /^纯音乐[，,]?\s*请欣赏[。.!！]?$/.test(String(parsed.lines[0]?.text || '').trim())

  if (!parsed.synced) {
    return (
      <div ref={containerRef} className={cn('lyrics-view', `lyrics-${variant}`, 'lyrics-static', className)} style={rootStyle}>
        {header}
        {onlyInstrumental ? (
          <div className="lyrics-instrumental">
            <Music2 size={variant === 'full' ? 30 : 24} />
            <p>{parsed.lines[0].text}</p>
          </div>
        ) : (
          parsed.lines.map((line, i) => (
            <div key={i} className="lyric-static-block">
              <p className="lyric-static-line">{line.text}</p>
              {showTranslation && line.translation && <p className="lyric-static-translation">{line.translation}</p>}
            </div>
          ))
        )}
      </div>
    )
  }

  return (
    <div
      ref={containerRef}
      className={cn('lyrics-view', `lyrics-${variant}`, className)}
      style={rootStyle}
      onTouchStart={cancelAutoScroll}
      onWheel={cancelAutoScroll}
    >
      <div className="lyrics-inner">
        {header}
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
