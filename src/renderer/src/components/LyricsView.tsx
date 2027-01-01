import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { MicVocal, Music2 } from 'lucide-react'
import type { LyricLine, ParsedLyrics } from '@/lib/lrc'
import { findActiveLine } from '@/lib/lrc'
import { getPlaybackSeekRevision, getSmoothPlaybackTimeMs, usePlayerStore } from '@/store/player'
import { cn } from '@/lib/utils'
import { longLyricScrollOffset, measureLongLyricLayout } from '@/lib/lyricsLongLine'
import { useDelayedFlag } from '@/lib/useDelayedLoading'
import { QqLoading } from './QqLoading'
import { KaraokeTokens, tokenizeLyricText } from './KaraokeText'

interface LyricsViewProps {
  parsed: ParsedLyrics | null
  /** 普通模式由父级传入当前时间；followStoreTime 模式下改为订阅 store，仅在换行时触发重渲染 */
  currentTime?: number
  followStoreTime?: boolean
  onSeek?: (seconds: number) => void
  variant?: 'panel' | 'full'
  loading?: boolean
  /** 加载动效延迟显示阈值（毫秒）：本地歌词快速加载完成时不闪烁加载态 */
  loadingDelayMs?: number
  emptyText?: string
  /** 加载失败时的具体原因（与「暂无歌词」空态彻底区分） */
  errorDetail?: string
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

/**
 * 把歌词拆成可独立着色的最小单元（与刷歌页共用同一套分词/扫色 DOM 结构）。
 */
const LyricLineButton = memo(function LyricLineButton({
  line,
  active,
  past,
  showTranslation,
  onSeek,
  timeOffsetMs
}: {
  line: LyricLine
  active: boolean
  past: boolean
  showTranslation: boolean
  onSeek?: (seconds: number) => void
  timeOffsetMs: number
}) {
  const tokens = useMemo(
    () => (active && line.time >= 0 ? tokenizeLyricText(line.text) : null),
    [active, line.time, line.text]
  )
  return (
    <button
      type="button"
      className={cn('lyric-line', active && 'active', past && 'past')}
      onClick={() => {
        if (onSeek && line.time >= 0) {
          // 点击歌词跳转按歌词偏移校准，确保点击的这句会恰好成为当前行与扫色起点
          onSeek(Math.max(0, (line.time - timeOffsetMs) / 1000))
        }
      }}
    >
      <span className="lyric-text-clip">
        <span className="lyric-text-scroll">
          <span className="lyric-text">
            {tokens ? (
              <KaraokeTokens tokens={tokens} />
            ) : (
              line.text
            )}
          </span>
        </span>
      </span>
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
  loadingDelayMs = 150,
  emptyText = '暂无歌词',
  errorDetail,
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
  const lastShowTranslationRef = useRef(showTranslation)
  const showLoading = useDelayedFlag(loading, loadingDelayMs)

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
    const update = () => {
      const state = usePlayerStore.getState()
      const time = state.isPlaying ? getSmoothPlaybackTimeMs() : state.currentTime
      const next = findActiveLine(parsed.lines, time + timeOffsetMs)
      setStoreActiveIndex((prev) => (prev === next ? prev : next))
    }
    update()
    return usePlayerStore.subscribe((state, prev) => {
      if (state.currentTime !== prev.currentTime || state.isPlaying !== prev.isPlaying) update()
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
        timeOffsetMs={timeOffsetMs}
      />
    ))
  }, [parsed, activeIndex, showTranslation, onSeek, timeOffsetMs])

  // 翻译开关会增删每行译文，导致整列歌词高度瞬间变化；必须在浏览器绘制前同步重算滚动位置，
  // 让当前高亮行始终保持在页面中心（不能等下一句换行才重新定位，也不能执行滚动动画造成漂移）。
  useLayoutEffect(() => {
    const prev = lastShowTranslationRef.current
    lastShowTranslationRef.current = showTranslation
    if (prev === showTranslation) return
    if (!autoScroll || !active || !parsed?.synced) return
    const container = containerRef.current
    if (!container) return
    cancelAutoScroll()
    const lineEl = container.querySelector(activeIndex >= 0 ? '.lyric-line.active' : '.lyric-line') as HTMLElement | null
    if (!lineEl) return
    const top = lineEl.offsetTop - container.clientHeight * scrollRatio + lineEl.clientHeight / 2
    const target = Math.max(0, Math.min(container.scrollHeight - container.clientHeight, top))
    container.scrollTop = target
    // 记录为当前已定位的解析结果，避免后续其它依赖变化误判为切歌并重复滚动
    lastParsedRef.current = parsed
  }, [showTranslation, activeIndex, parsed, autoScroll, active, scrollRatio, cancelAutoScroll])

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
    const playerEl = container.closest('.mobile-full-player') as HTMLElement | null
    const performScroll = () => {
      if (!container.isConnected) return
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
    }
    // 三页横滑吸附过渡期间不滚动歌词：把主线程布局/绘制完整让给切页动画，落页后再定位当前行
    let delayTimer = 0
    if (playerEl && (playerEl.classList.contains('dragging') || playerEl.classList.contains('settling'))) {
      delayTimer = window.setTimeout(performScroll, 460)
    } else {
      performScroll()
    }
    return () => {
      if (delayTimer) window.clearTimeout(delayTimer)
    }
  }, [activeIndex, parsed, scrollRatio, autoScroll, active, cancelAutoScroll, fontSize])

  useEffect(() => {
    if (!active || !parsed?.synced || activeIndex < 0) return
    const container = containerRef.current
    if (!container) return
    const lines = parsed.lines
    const start = lines[activeIndex]?.time ?? 0
    const end = activeIndex + 1 < lines.length ? lines[activeIndex + 1].time : start + 6000
    const span = Math.max(300, end - start)
    // 当前行节点在整个生效周期内不变：不要每帧 querySelector 遍历上百行歌词节点
    const activeLineEl = container.querySelector('.lyric-line.active') as HTMLElement | null
    const fullPlayerEl = container.closest('.mobile-full-player') as HTMLElement | null
    let raf = 0
    let lastLine: HTMLElement | null = null
    let sweepingToken: HTMLElement | null = null
    let tokens: HTMLElement[] = []
    let widths: number[] = []
    let totalWidth = 0
    let measuredFor: HTMLElement | null = null
    let lastBoundary = -2
    let lastBoundaryPct = -1
    let lastLegacyPct = -1
    // 长歌词横向滚动：只在当前高亮行内做单行滚动，读完整句的同时保持逐字扫色连贯
    let scrollEl: HTMLElement | null = null
    let clipWidth = 0
    let maxScrollX = 0
    let lastScrollX = -1
    let scrollLineEl: HTMLElement | null = null
    // 当前句的扫色比例单调递增：只有真实 seek（修订号变化）才允许重置回 0，
    // 避免 timeupdate 校准或 seek 边界抖动导致左侧几个字反复回闪
    let lastSeekRev = getPlaybackSeekRevision()
    let lastRatio = -1

    const resetTokens = () => {
      for (const token of tokens) {
        token.classList.remove('is-sung', 'is-sweeping')
        token.style.removeProperty('--lyric-char-progress')
      }
      sweepingToken = null
    }

    const resetScroll = () => {
      if (scrollEl) scrollEl.style.transform = ''
      scrollEl = null
      clipWidth = 0
      maxScrollX = 0
      lastScrollX = -1
      if (scrollLineEl) scrollLineEl.classList.remove('is-long')
      scrollLineEl = null
    }

    const measure = (lineEl: HTMLElement) => {
      if (scrollEl && scrollLineEl !== lineEl) resetScroll()
      tokens = Array.from(lineEl.querySelectorAll('.lyric-token')) as HTMLElement[]
      // 用布局宽度而不是 getBoundingClientRect，避免当前行放大/滚动变换影响扫色进度计算
      widths = tokens.map((token) => token.offsetWidth)
      totalWidth = widths.reduce((sum, width) => sum + width, 0)
      measuredFor = lineEl
      lastBoundary = -2
      lastBoundaryPct = -1
      lastLegacyPct = -1
      const scroller = lineEl.querySelector('.lyric-text-scroll') as HTMLElement | null
      const clip = lineEl.querySelector('.lyric-text-clip') as HTMLElement | null
      const textEl = lineEl.querySelector('.lyric-text') as HTMLElement | null
      if (scroller && clip && textEl) {
        const contentWidth = textEl.offsetWidth
        const viewWidth = clip.clientWidth
        // 当前行会用 scale(1.14) 放大；必须按放大后的视觉宽度判断是否需要横向滚动并计算滚动距离，
        // 长句也保持与其他当前行一致的放大字号，不能为了单行滚动而取消放大。
        const layout = measureLongLyricLayout(contentWidth, viewWidth)
        const needsSingleLine = layout.needsSingleLine
        lineEl.classList.toggle('is-long', needsSingleLine)
        scrollEl = scroller
        scrollLineEl = lineEl
        clipWidth = viewWidth
        maxScrollX = layout.maxScrollX
        lastScrollX = -1
        scroller.style.transform = ''
      } else {
        scrollEl = null
        clipWidth = 0
        maxScrollX = 0
        scrollLineEl = null
      }
    }

    const applyScroll = (playhead: number) => {
      if (!scrollEl || maxScrollX <= 1) return
      // playhead 是未放大的布局坐标，需要按当前行 1.14 倍视觉缩放映射后再算滚动位置
      const next = longLyricScrollOffset(playhead, clipWidth, maxScrollX)
      if (lastScrollX >= 0 && Math.abs(next - lastScrollX) < 0.4) return
      lastScrollX = next
      scrollEl.style.transform = `translate3d(${(-next).toFixed(2)}px, 0, 0)`
    }

    /** 只在跨过 token 边界时增量更新相邻 token 状态，避免整行几十个节点同时触发样式重算 */
    const applyBoundary = (next: number) => {
      const prev = lastBoundary
      if (next === prev) return
      if (prev < 0) {
        for (let i = 0; i < Math.min(next, tokens.length); i++) tokens[i].classList.add('is-sung')
      } else if (next > prev) {
        for (let i = prev; i < Math.min(next, tokens.length); i++) {
          tokens[i].classList.add('is-sung')
          tokens[i].classList.remove('is-sweeping')
          tokens[i].style.removeProperty('--lyric-char-progress')
        }
      } else {
        for (let i = next; i < Math.min(prev, tokens.length); i++) {
          tokens[i].classList.remove('is-sung', 'is-sweeping')
          tokens[i].style.removeProperty('--lyric-char-progress')
        }
      }
      lastBoundary = next
      lastBoundaryPct = -1
    }

    const paint = (lineEl: HTMLElement, ratio: number) => {
      if (lineEl !== measuredFor) {
        resetTokens()
        measure(lineEl)
      }
      if (!tokens.length || totalWidth <= 0) {
        // 兼容没有分词节点的旧结构：退回整行渐变
        const pct = Math.max(0, Math.min(100, ratio * 100))
        if (Math.abs(pct - lastLegacyPct) >= 0.12) {
          lineEl.style.setProperty('--lyric-progress', `${pct.toFixed(2)}%`)
          const textEl = lineEl.querySelector('.lyric-text') as HTMLElement | null
          if (textEl) {
            lineEl.style.setProperty('--lyric-progress-px', `${((textEl.clientWidth || 300) * pct) / 100}px`)
          }
          lastLegacyPct = pct
        }
        return
      }
      lineEl.style.removeProperty('--lyric-progress')
      lineEl.style.removeProperty('--lyric-progress-px')
      const target = Math.max(0, Math.min(1, ratio)) * totalWidth
      let acc = 0
      let boundary = widths.length
      for (let i = 0; i < widths.length; i++) {
        const width = widths[i]
        if (width <= 0) continue
        if (target < acc + width) {
          boundary = i
          break
        }
        acc += width
      }
      applyBoundary(boundary)
      // 读取进度时同步横向滚动当前行，让正在唱的字始终留在可视区域
      applyScroll(target)
      const current = boundary < tokens.length ? tokens[boundary] : null
      if (sweepingToken && sweepingToken !== current) {
        sweepingToken.classList.remove('is-sweeping')
        sweepingToken.style.removeProperty('--lyric-char-progress')
      }
      if (current) {
        if (!current.classList.contains('is-sweeping')) current.classList.add('is-sweeping')
        sweepingToken = current
        const width = widths[boundary]
        const pct = width > 0 ? Math.max(0, Math.min(100, ((target - acc) / width) * 100)) : 100
        if (Math.abs(pct - lastBoundaryPct) >= 0.35) {
          current.style.setProperty('--lyric-char-progress', `${pct.toFixed(2)}%`)
          lastBoundaryPct = pct
        }
      } else {
        sweepingToken = null
      }
    }

    const tick = () => {
      if (!activeLineEl) return
      // 切到后台时暂停扫色写入；回前台后由单调时钟平滑追平，避免后台空转抢占恢复首帧
      if (document.documentElement.classList.contains('app-background')) {
        raf = window.requestAnimationFrame(tick)
        return
      }
      // 横滑切换三页及落页吸附期间暂停扫色写入，把主线程/合成器让给切页手势
      if (fullPlayerEl?.classList.contains('dragging') || fullPlayerEl?.classList.contains('settling')) {
        raf = window.requestAnimationFrame(tick)
        return
      }
      if (lastLine && lastLine !== activeLineEl) {
        lastLine.style.removeProperty('--lyric-progress')
        lastLine.style.removeProperty('--lyric-progress-px')
      }
      lastLine = activeLineEl
      const nowMs = getSmoothPlaybackTimeMs() + timeOffsetMs
      const seekRev = getPlaybackSeekRevision()
      if (seekRev !== lastSeekRev) {
        lastSeekRev = seekRev
        lastRatio = -1
      }
      let ratio = Math.max(0, Math.min(1, (nowMs - start) / span))
      if (lastRatio >= 0 && ratio < lastRatio) ratio = lastRatio
      lastRatio = ratio
      paint(activeLineEl, ratio)
      // 跟随 store 模式下用同一平滑时钟判定换行：不再等 4Hz timeupdate，换行瞬间也不会因为晚到而“跳一截”
      if (followStoreTime) {
        const nextIndex = findActiveLine(lines, nowMs)
        if (nextIndex !== activeIndex) {
          setStoreActiveIndex((prev) => (prev === nextIndex ? prev : nextIndex))
        }
      }
      raf = window.requestAnimationFrame(tick)
    }

    let resizeObserver: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined' && activeLineEl) {
      resizeObserver = new ResizeObserver(() => {
        // 视口旋转/字号变化引起折行时重新测量 token 宽度
        measuredFor = null
      })
      resizeObserver.observe(activeLineEl)
    }

    tick()
    return () => {
      window.cancelAnimationFrame(raf)
      resizeObserver?.disconnect()
      resetTokens()
      resetScroll()
      if (lastLine) {
        lastLine.style.removeProperty('--lyric-progress')
        lastLine.style.removeProperty('--lyric-progress-px')
        lastLine.classList.remove('is-long')
      }
    }
  }, [active, parsed, activeIndex, timeOffsetMs, fontSize, followStoreTime, showTranslation])

  useEffect(() => cancelAutoScroll, [cancelAutoScroll])

  if (loading) {
    return (
      <div className={cn('lyrics-view', 'lyrics-loading', `lyrics-${variant}`, !showLoading && 'is-pending', className)} style={rootStyle}>
        <div className="lyrics-loading-wrap">
          {showLoading ? (
            <QqLoading compact label="歌词加载中…" />
          ) : (
            <span className="lyrics-loading-hold" aria-hidden="true" />
          )}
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
          {errorDetail ? <span className="lyrics-empty-error-detail">{errorDetail}</span> : <span>静下心来，享受旋律</span>}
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
