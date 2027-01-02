import {
  Fragment,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'

export interface VirtualListHandle {
  scrollToIndex: (index: number, opts?: { align?: 'start' | 'center' | 'end'; behavior?: 'auto' | 'smooth' }) => void
  refresh: () => void
}

interface VirtualListProps<T> {
  items: T[]
  renderItem: (item: T, index: number) => ReactNode
  keyOf?: (item: T, index: number) => string | number
  /** 首帧未测量前的行高估算值，挂载后会按真实渲染行高校准 */
  estimateRowHeight: number
  className?: string
  overscan?: number
  /** 自定义滚动容器；默认使用最近的 .mobile-main */
  scroller?: () => HTMLElement | null
}

interface Range {
  start: number
  end: number
}

function sameRange(a: Range, b: Range) {
  return a.start === b.start && a.end === b.end
}

/** 窗口按 CHUNK 行对齐后再更新：一次多渲染几行，换取滚动跨过 CHUNK 行才触发一次 React 更新 */
const CHUNK = 8

/**
 * 轻量定高窗口列表：只渲染滚动容器视口内及少量缓冲行。
 * 针对旧内核 WebView（Chrome 83）做了规避：不依赖 content-visibility / CSS contain，
 * 用首尾高度占位节点撑开滚动高度，保留列表容器原有的左右/上下 padding 样式。
 * 性能要点：
 * - 列表顶部偏移与视口高度在布局/尺寸变化时缓存，滚动事件里不触发 getBoundingClientRect 布局回读；
 * - 滚动窗口按 CHUNK 行分块更新，避免每滚过一行就整窗 React 重渲染与 DOM 增删；
 * - 滚动监听 passive，并用 ref 比较范围，只有窗口真正越界时才 setState。
 */
export const VirtualList = forwardRef(function VirtualListInner<T>(
  { items, renderItem, keyOf, estimateRowHeight, className, overscan = 8, scroller }: VirtualListProps<T>,
  ref: React.Ref<VirtualListHandle>
) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [rowHeight, setRowHeight] = useState(estimateRowHeight)
  const rowHeightRef = useRef(estimateRowHeight)
  rowHeightRef.current = rowHeight
  const [range, setRange] = useState<Range>(() => ({
    start: 0,
    end: Math.min(items.length, Math.max(16, CHUNK * 4))
  }))
  const rangeRef = useRef(range)
  const itemsRef = useRef(items)
  itemsRef.current = items
  /** 缓存的布局参数：listTop = 列表容器顶部在滚动内容中的绝对偏移；viewH = 滚动视口高度 */
  const metricsRef = useRef({ listTop: 0, viewH: 0, valid: false })

  const getScroller = useCallback(() => {
    if (scroller) return scroller()
    const el = containerRef.current
    if (!el) return null
    return el.closest('.mobile-main') as HTMLElement | null
  }, [scroller])

  const syncMetrics = useCallback(() => {
    const el = containerRef.current
    const sc = getScroller()
    if (!el || !sc) {
      metricsRef.current.valid = false
      return
    }
    const scRect = sc.getBoundingClientRect()
    const elRect = el.getBoundingClientRect()
    metricsRef.current.listTop = elRect.top - scRect.top + sc.scrollTop
    metricsRef.current.viewH = sc.clientHeight
    metricsRef.current.valid = true
  }, [getScroller])

  const computeRange = useCallback((force = false) => {
    const el = containerRef.current
    const sc = getScroller()
    const list = itemsRef.current
    if (!el) return
    if (!sc) {
      const next = { start: 0, end: Math.min(list.length, Math.max(16, CHUNK * 4)) }
      if (force || !sameRange(rangeRef.current, next)) {
        rangeRef.current = next
        setRange(next)
      }
      return
    }
    if (!metricsRef.current.valid) syncMetrics()
    const h = Math.max(1, rowHeightRef.current)
    const { listTop, viewH } = metricsRef.current
    const viewTop = sc.scrollTop
    const viewBottom = viewTop + viewH
    const rawFirst = Math.floor((viewTop - listTop) / h)
    const rawLast = Math.ceil((viewBottom - listTop) / h)
    const first = Math.max(0, rawFirst - overscan)
    const last = Math.min(list.length, rawLast + overscan)
    // 按块对齐起止行：滚动多行才更新一次范围，同时保证实际渲染覆盖 [first,last]
    const start = Math.min(list.length, Math.floor(first / CHUNK) * CHUNK)
    const end = Math.min(list.length, Math.ceil(last / CHUNK) * CHUNK)
    const next = { start: Math.max(0, start), end: Math.max(Math.max(0, start), end) }
    if (force || !sameRange(rangeRef.current, next)) {
      rangeRef.current = next
      setRange(next)
    }
  }, [getScroller, overscan, syncMetrics])

  const measureRow = useCallback(() => {
    const el = containerRef.current
    if (!el) return
    // 第 0 个是顶部高度占位，最后一个是底部占位
    const first = el.children[1] as HTMLElement | undefined
    const second = el.children[2] as HTMLElement | undefined
    if (!first) return
    let measured = first.offsetHeight
    if (second) {
      const stride = second.getBoundingClientRect().top - first.getBoundingClientRect().top
      if (stride > 1) measured = stride
    }
    if (measured > 1 && Math.abs(measured - rowHeightRef.current) > 0.5) {
      rowHeightRef.current = measured
      setRowHeight(measured)
    }
  }, [])

  useLayoutEffect(() => {
    syncMetrics()
    measureRow()
    computeRange(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items.length, items])

  useEffect(() => {
    const el = containerRef.current
    const sc = getScroller()
    if (!el) return
    let raf = 0
    const isHidden = () => {
      const cur = containerRef.current
      if (!cur || !cur.isConnected) return true
      return Boolean(cur.closest('[aria-hidden="true"]'))
    }
    const schedule = () => {
      if (raf) return
      raf = window.requestAnimationFrame(() => {
        raf = 0
        // 离屏常驻根页（首页/我的）里的窗口列表也会收到共享滚动容器的 scroll 事件；
        // 离屏时不计算窗口/不触发 React 更新，避免切到子页面滚动时后台仍在渲染另一张列表。
        if (isHidden()) return
        computeRange()
      })
    }
    const remeasure = () => {
      if (isHidden()) return
      syncMetrics()
      schedule()
    }
    sc?.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', remeasure)
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(remeasure) : null
    ro?.observe(el)
    if (sc) ro?.observe(sc)
    // 页面入场动画结束/字体就绪后再校准一次
    const settleTimer = window.setTimeout(() => {
      syncMetrics()
      measureRow()
      computeRange(true)
    }, 420)
    return () => {
      if (raf) window.cancelAnimationFrame(raf)
      window.clearTimeout(settleTimer)
      sc?.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', remeasure)
      ro?.disconnect()
    }
  }, [computeRange, getScroller, measureRow, syncMetrics])

  useImperativeHandle(ref, () => ({
    refresh: () => {
      syncMetrics()
      measureRow()
      computeRange(true)
    },
    scrollToIndex: (index, opts) => {
      const list = itemsRef.current
      const sc = getScroller()
      if (!sc || !list.length) return
      const safeIndex = Math.max(0, Math.min(list.length - 1, index))
      const el = containerRef.current
      if (!el) return
      if (!metricsRef.current.valid) syncMetrics()
      const h = Math.max(1, rowHeightRef.current)
      const { listTop, viewH } = metricsRef.current
      const rowTop = listTop + safeIndex * h
      const align = opts?.align || 'center'
      let target = rowTop - (viewH - h) / 2
      if (align === 'start') target = rowTop - 8
      else if (align === 'end') target = rowTop - viewH + h + 8
      const maxTop = Math.max(0, sc.scrollHeight - viewH)
      target = Math.max(0, Math.min(maxTop, target))
      if (opts?.behavior === 'smooth' && typeof sc.scrollTo === 'function') {
        try {
          sc.scrollTo({ top: target, behavior: 'smooth' })
          return
        } catch {
          // fall through
        }
      }
      sc.scrollTop = target
      computeRange(true)
    }
  }), [computeRange, getScroller, measureRow, syncMetrics])

  const slice = useMemo(() => items.slice(range.start, range.end), [items, range.start, range.end])
  const topPad = range.start * rowHeight
  const bottomPad = Math.max(0, (items.length - range.end) * rowHeight)

  // 滚动只改变内部 window，父级不会重渲染；缓存已渲染的行元素，跨块滚动时复用未变化的行，
  // 每次窗口推进只需真正渲染新进入的几行，同时相同元素引用可让 React 跳过整行 diff。
  // 父级因收藏/选中/播放态等变化重渲染时 renderItem/items 引用会变化，缓存自动失效重建。
  const rowCacheRef = useRef<{
    renderItem: typeof renderItem
    keyOf?: typeof keyOf
    items: T[]
    nodes: Map<string | number, ReactNode>
  }>({ renderItem, keyOf, items, nodes: new Map() })
  if (
    rowCacheRef.current.renderItem !== renderItem ||
    rowCacheRef.current.items !== items ||
    rowCacheRef.current.keyOf !== keyOf
  ) {
    rowCacheRef.current = { renderItem, keyOf, items, nodes: new Map() }
  }
  const nodes = rowCacheRef.current.nodes
  if (nodes.size > 360) nodes.clear()
  const renderedRows = slice.map((item, i) => {
    const index = range.start + i
    const key = keyOf ? keyOf(item, index) : index
    let node = nodes.get(key)
    if (!node) {
      node = <Fragment key={key}>{renderItem(item, index)}</Fragment>
      nodes.set(key, node)
    }
    return node
  })

  return (
    <div ref={containerRef} className={`pq-vlist${className ? ` ${className}` : ''}`}>
      <div className="pq-vlist-spacer" aria-hidden="true" style={{ height: topPad }} />
      {renderedRows}
      <div className="pq-vlist-spacer" aria-hidden="true" style={{ height: bottomPad }} />
    </div>
  )
}) as <T>(
  props: VirtualListProps<T> & { ref?: React.Ref<VirtualListHandle> }
) => React.ReactElement | null
