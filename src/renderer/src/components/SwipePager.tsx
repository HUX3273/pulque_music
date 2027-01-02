import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { MOTION_EASE, MOTION_SETTLE_MS, clamp } from '@/lib/motion'

/**
 * 通用横向分页器：复用播放页封面/歌词切换的动效语言
 * - 1:1 跟手拖动，越界 0.28 阻尼，松手弹性吸附（cubic-bezier(0.22, 1, 0.36, 1) 0.36s）
 * - 当前页/相邻页按进度做 scale(0.94→1) 与 opacity(0.65→1) 视差过渡
 * - 纵向手势完全放行给子页面滚动
 * - 手势在文档级命中：autoHeight 子页内容很少时，空白区域/页内任意位置也可左右滑
 * - 兼容只派发 touchstart + touchend（无 touchmove）的 WebView/输入注入
 */
interface SwipePagerProps {
  index: number
  count: number
  onIndexChange: (index: number, meta?: { fromSwipe?: boolean }) => void
  /** 拖动进度：0=第一页，1.5=第一与第二页中间，可用于 tab 高亮插值 */
  onProgress?: (pos: number) => void
  ignoreSelector?: string
  className?: string
  /** 自适应内容高度（用于页面内嵌的 tab 子页）：容器高度跟随当前页内容，其余页仍可跟手露出 */
  autoHeight?: boolean
  children: ReactNode
}

const SETTLE_RESET_MS = MOTION_SETTLE_MS + 60
const DEFAULT_IGNORE =
  "input, textarea, select, [contenteditable='true'], .range-slider, .mobile-sheet, .mobile-sheet-backdrop, .mobile-full-player, .mobile-mini-player, .qq-mini, [data-swipe-ignore]"

export function SwipePager({ index, count, onIndexChange, onProgress, ignoreSelector, className, autoHeight, children }: SwipePagerProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const trackRef = useRef<HTMLDivElement | null>(null)
  const indexRef = useRef(index)
  indexRef.current = index
  const posRef = useRef(index)
  const widthRef = useRef(0)
  const liveRef = useRef({ count, onIndexChange, onProgress, ignoreSelector, autoHeight })
  liveRef.current = { count, onIndexChange, onProgress, ignoreSelector, autoHeight }
  const settleTimerRef = useRef<number | null>(null)
  const heightRafRef = useRef(0)
  const draggingRef = useRef(false)
  const lastPaintPosRef = useRef(-1)

  const measure = () => {
    const viewport = viewportRef.current
    widthRef.current = viewport?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 400) || 400
    return widthRef.current
  }

  /**
   * 结束横滑状态：只去掉“只绘制屏幕可视条带”的裁剪。
   * 不在落页这一拍把远端面板重新设为可见：歌手页百科/歌曲面板很大，落页瞬间把
   * visibility:hidden 改回 visible 会强制 WebView 重新栅格化整个 track 图层，
   * 表现为落到专辑/视频页后画面左右抖一下。远端面板保持隐藏直到下一次拖动/切页前再按需恢复。
   */
  const endSlide = () => {
    const viewport = viewportRef.current
    if (viewport) {
      viewport.style.clipPath = ''
      viewport.classList.remove('is-sliding')
    }
  }

  /**
   * 静止时只保留当前面板参与绘制，其余面板 visibility:hidden（仍保留布局高度）：
   * 之前初始挂载从未调用可见性同步，收藏页 778 首/512 专辑/325 歌手三个大列表全部 visible，
   * 即使只显示歌曲页，滚动时浏览器仍会为另外两个面板 rasterize，帧率直接腰斩。
   * 横滑/切页时才临时放开当前页与目标页（拖动时含左右相邻页），落定后重新收起。
   */
  const setPanelsVisible = (keep: number[]) => {
    const track = trackRef.current
    if (!track) return
    const total = track.children.length
    for (let i = 0; i < total; i++) {
      const child = track.children[i] as HTMLElement
      if (keep.indexOf(i) === -1) child.classList.add('swipe-pager-away')
      else child.classList.remove('swipe-pager-away')
    }
  }

  const syncPanelVisibility = (idx: number) => {
    setPanelsVisible([idx])
  }

  const clearClip = () => {
    const viewport = viewportRef.current
    if (viewport) viewport.style.clipPath = ''
  }

  /**
   * 横滑性能关键：旧内核 WebView 会对整条 track 的完整高度（歌手页歌曲面板 2000+px、
   * 收藏页 15000+px）逐帧录制绘制指令。拖动开始时：
   * 1) 把分页器裁剪到当前屏幕真正可见的纵向条带，屏幕外内容不再参与绘制；
   * 2) 只保留当前页与左右相邻页可见，其余远端面板 visibility:hidden（保留布局高度）。
   */
  const beginSlide = (idx: number) => {
    const viewport = viewportRef.current
    const track = trackRef.current
    if (!viewport || !track) return
    // 上一次吸附的收尾定时器若还没触发，必须先取消，否则会在新一次拖动中途清掉裁剪/面板隐藏状态
    if (settleTimerRef.current) {
      window.clearTimeout(settleTimerRef.current)
      settleTimerRef.current = null
    }
    const rect = viewport.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) {
      const root = (viewport.closest('.mobile-main') || viewport.closest('.mobile-page-wrap')) as Element | null
      const winH = window.innerHeight || document.documentElement.clientHeight
      let topInset = 0
      let bottomInset = 0
      if (root) {
        const rr = root.getBoundingClientRect()
        topInset = Math.max(0, rr.top - rect.top)
        bottomInset = Math.max(0, rect.bottom - rr.bottom)
      } else {
        topInset = Math.max(0, -rect.top)
        bottomInset = Math.max(0, rect.bottom - winH)
      }
      topInset = Math.min(rect.height, topInset)
      bottomInset = Math.min(rect.height - topInset, bottomInset)
      viewport.style.clipPath = `inset(${topInset.toFixed(1)}px 0px ${bottomInset.toFixed(1)}px 0px)`
    }
    viewport.classList.add('is-sliding')
    setPanelsVisible([idx - 1, idx, idx + 1])
  }

  /**
   * 只移动 track 合成层：平移阶段不再逐页写 transform/opacity。
   * 旧实现每帧遍历所有子页并改写 scale/opacity，搜索页 7 个面板、收藏页数百行列表时
   * 会触发大量样式重算与整页栅格缩放，造成肉眼可见的小卡顿；现在跟手阶段仅一次
   * track.style.transform 写入（translate3d 走 GPU 合成）。
   */
  const paint = (pos: number, dx: number, withTransition: boolean) => {
    const track = trackRef.current
    if (!track) return
    const width = widthRef.current || measure()
    const offset = (-pos * width + dx).toFixed(2)
    if (withTransition) {
      // 仅在真正做切页位移时提升为合成层；静止态用普通 2D 偏移，避免首次挂载就为
      // 整条 track 建 GPU 图层（旧版 WebView 软件光栅下会让整页首次绘制卡住数秒）
      const viewport = viewportRef.current
      if (viewport) viewport.classList.add('is-sliding')
      track.style.transition = `transform ${MOTION_SETTLE_MS}ms ${MOTION_EASE}`
      if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current)
      settleTimerRef.current = window.setTimeout(() => {
        settleTimerRef.current = null
        // 过渡结束后清掉 inline transition/合成层提示，避免后续外部布局/缩放变更被误过渡
        const tr = trackRef.current
        if (tr) {
          tr.style.transition = ''
          const w = widthRef.current || measure()
          tr.style.transform = `translateX(${(-indexRef.current * w).toFixed(2)}px)`
        }
        endSlide()
        // 吸附动画完全结束后再同步自适应高度：避免横滑 360ms 期间同时做高度过渡导致
        // WebView 逐帧重排，落页瞬间出现左右弹闪或掉帧
        syncAutoHeight(indexRef.current)
        // 落定后收起非当前面板，静止滚动时只绘制当前面板
        syncPanelVisibility(indexRef.current)
      }, SETTLE_RESET_MS)
      track.style.transform = `translate3d(${offset}px, 0, 0)`
    } else {
      track.style.transition = 'none'
      track.style.transform = `translateX(${offset}px)`
    }
    lastPaintPosRef.current = pos - dx / Math.max(1, width)
  }

  /** 跟手帧专用：只改 transform，零样式读取、零子页遍历 */
  const paintDrag = (dx: number) => {
    const track = trackRef.current
    if (!track) return
    const width = widthRef.current || measure()
    const idx = indexRef.current
    track.style.transform = `translate3d(${(-idx * width + dx).toFixed(2)}px, 0, 0)`
  }

  /**
   * 读取真实布局高度（offsetHeight 不受页面拖动时 scale(0.94) 的 transform 影响）。
   * 旧实现用 getBoundingClientRect().height，切换页/拖拽瞬间会把容器高度测成 94%，
   * 造成页面“异常回缩”。
   */
  const syncAutoHeight = (targetIndex = indexRef.current) => {
    if (!liveRef.current.autoHeight) return
    if (draggingRef.current) return
    const viewport = viewportRef.current
    const track = trackRef.current
    if (!viewport || !track) return
    const active = track.children[targetIndex] as HTMLElement | undefined
    if (!active) return
    const h = Math.max(active.offsetHeight || 0, Math.ceil(active.scrollHeight || 0))
    if (h <= 0) return
    const current = viewport.offsetHeight
    if (Math.abs(current - h) > 0.5) {
      // 收藏页这类几千行、几万像素高的分页器：切换前后高度都远超屏幕下方可见区域时，
      // 高度过渡的底边始终在屏幕外，肉眼完全看不到动画，却会每帧修改 30000+px 的容器高度并触发
      // 重排/滚动高度更新，造成横滑松手后明显卡顿。此时直接一步到位设置高度。
      const root = viewport.closest('.mobile-main') || viewport.closest('.mobile-page-wrap')
      const winH = window.innerHeight || document.documentElement.clientHeight
      const visibleH = root ? Math.max(0, root.getBoundingClientRect().bottom - viewport.getBoundingClientRect().top) : Math.max(0, winH - viewport.getBoundingClientRect().top)
      if (current > visibleH + 1 && h > visibleH + 1) {
        viewport.style.transition = 'none'
        viewport.style.height = `${h}px`
        void viewport.offsetHeight
        viewport.style.transition = ''
      } else {
        viewport.style.height = `${h}px`
      }
    }
  }

  const scheduleAutoHeight = () => {
    if (!liveRef.current.autoHeight || draggingRef.current) return
    if (heightRafRef.current) return
    heightRafRef.current = window.requestAnimationFrame(() => {
      heightRafRef.current = 0
      syncAutoHeight()
    })
  }

  useLayoutEffect(() => {
    measure()
    posRef.current = index
    paint(index, 0, false)
    syncPanelVisibility(index)
    if (autoHeight) syncAutoHeight(index)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 仅在切换页/页数变化时同步高度；拖动过程中不修改，避免跟手过程高度跳动
  useLayoutEffect(() => {
    if (autoHeight) syncAutoHeight(index)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, count, autoHeight])

  useEffect(() => {
    if (!autoHeight) return
    const track = trackRef.current
    const viewport = viewportRef.current
    if (!track || !viewport) return
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => scheduleAutoHeight()) : null
    const observeChildren = () => {
      if (!ro) return
      for (let i = 0; i < track.children.length; i++) ro.observe(track.children[i] as HTMLElement)
    }
    observeChildren()
    const onResize = () => scheduleAutoHeight()
    window.addEventListener('resize', onResize)
    return () => {
      if (heightRafRef.current) {
        window.cancelAnimationFrame(heightRafRef.current)
        heightRafRef.current = 0
      }
      ro?.disconnect()
      window.removeEventListener('resize', onResize)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoHeight, count])

  // 外部切换（点击 tab 等）
  useEffect(() => {
    if (Math.abs(posRef.current - index) < 0.001) return
    const prev = Math.round(posRef.current)
    posRef.current = index
    // 动画期间旧面板与新面板都要保持可见，否则跨多页切换时旧页面会瞬间消失留下空底
    setPanelsVisible([prev, index])
    paint(index, 0, true)
    syncAutoHeight(index)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, count])

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    let resizeTimer = 0
    let lastWidth = viewport.clientWidth

    const onResize = () => {
      const nextWidth = viewport.clientWidth
      // 高度变化（autoHeight 过渡）不能触发重新 paint，否则会打断 360ms 吸附过渡导致视觉回缩
      if (Math.abs(nextWidth - lastWidth) < 1) return
      lastWidth = nextWidth
      if (resizeTimer) window.clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(() => {
        if (draggingRef.current) return
        measure()
        paint(indexRef.current, 0, false)
        if (autoHeight) syncAutoHeight()
      }, 80)
    }
    window.addEventListener('resize', onResize)
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null
    ro?.observe(viewport)

    let start: { x: number; y: number; t: number } | null = null
    let locked: 'h' | 'v' | null = null
    let pendingDx = 0
    let suppressClick = false
    let clickResetTimer = 0
    let recentDx = 0
    let recentAt = 0
    let samples: { dx: number; t: number }[] = []

    const onClickCapture = (e: MouseEvent) => {
      if (!suppressClick) return
      suppressClick = false
      e.preventDefault()
      e.stopPropagation()
    }

    const armClickSuppress = () => {
      suppressClick = true
      if (clickResetTimer) window.clearTimeout(clickResetTimer)
      clickResetTimer = window.setTimeout(() => {
        suppressClick = false
      }, 360)
    }

    const finishDrag = (target: number, changed: boolean) => {
      draggingRef.current = false
      viewport.classList.remove('is-dragging')
      posRef.current = target
      if (changed) liveRef.current.onIndexChange(target, { fromSwipe: true })
    }

    const commit = (allow: boolean) => {
      const { count: total } = liveRef.current
      const idx = indexRef.current
      const width = widthRef.current || measure()
      const farDistance = Math.max(64, width * 0.18)
      const finalDx = pendingDx
      const velocityDx = recentDx
      const velocityDt = Math.max(16, Date.now() - recentAt)
      const far = Math.abs(finalDx) > farDistance
      const fast = Math.abs(velocityDx) / velocityDt > 0.45 && Math.abs(finalDx) > 36
      let target = idx
      if (allow && (far || fast) && finalDx !== 0) {
        target = clamp(idx + (finalDx < 0 ? 1 : -1), 0, Math.max(0, total - 1))
      }
      // autoHeight 分页器在提交后开始高度过渡（如 2379px→262px），裁剪值按旧高度计算会瞬间把内容裁空；
      // 固定高度分页器则可以一直保留裁剪到吸附动画结束。
      if (liveRef.current.autoHeight) clearClip()
      paint(target, 0, true)
      liveRef.current.onProgress?.(target)
      finishDrag(target, target !== idx)
      // 高度与横滑位移动画在同一拍开始、同时结束：把目标页高度直接设给视口，
      // 不再等 transform 落定后再二次改高度，彻底消除落页后的纵向回缩/弹闪。
      if (liveRef.current.autoHeight) syncAutoHeight(target)
    }

    const isHorizontallyScrollable = (node: Element, root: Element) => {
      let cur: Element | null = node
      let depth = 0
      while (cur && cur !== root && cur !== viewport && depth < 12) {
        // 先做一次廉价的溢出判断，绝大多数祖先不会溢出，省去逐个 getComputedStyle 的样式查询开销
        if (cur.scrollWidth > cur.clientWidth + 4) {
          const ox = window.getComputedStyle(cur).overflowX
          if (ox === 'auto' || ox === 'scroll') return true
        }
        cur = cur.parentElement
        depth++
      }
      return false
    }

    const acceptableStart = (t: { clientX: number; clientY: number }): Element | null => {
      if (!viewport.isConnected) return null
      const rect = viewport.getBoundingClientRect()
      if (rect.width < 20 || rect.height < 1) return null
      const x = t.clientX
      const y = t.clientY
      if (x < rect.left || x > rect.right) return null
      if (y < rect.top) return null
      const root = (viewport.closest('.mobile-main') || viewport.closest('.mobile-page-wrap') || document.body) as Element
      const rootRect = root === document.body ? { bottom: window.innerHeight } : root.getBoundingClientRect()
      if (liveRef.current.autoHeight) {
        // 自适应高度：从分页器顶部到整页滚动视口底部（含内容很少时的空白区域）都接收手势
        if (y > rootRect.bottom + 0.5) return null
      } else if (y > rect.bottom + 0.5) {
        return null
      }
      const hit = document.elementFromPoint(x, y) as Element | null
      if (!hit) return null
      if (root !== document.body && !root.contains(hit)) return null
      const ignore = [DEFAULT_IGNORE, liveRef.current.ignoreSelector || ''].filter(Boolean).join(', ')
      const hitTarget = hit.closest(ignore)
      if (hitTarget) return null
      const hitPager = hit.closest('.swipe-pager')
      if (hitPager && hitPager !== viewport) return null
      if (isHorizontallyScrollable(hit, root)) return null
      return hit
    }

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return
      // 离屏/被覆盖的根页分页器仍有文档级监听，先做零布局的 aria-hidden 快速剪枝；
      // 命中测试（getBoundingClientRect / elementFromPoint / 滚动祖先探测）延迟到确认横向滑动后再做，
      // 让上下滚动列表时每次触摸都不再触发同步布局计算。
      if (!viewport.isConnected || viewport.closest('[aria-hidden="true"]')) return
      const t = e.touches[0]
      start = { x: t.clientX, y: t.clientY, t: Date.now() }
      locked = null
      pendingDx = 0
      recentDx = 0
      recentAt = start.t
      samples = [{ dx: 0, t: start.t }]
      suppressClick = false
    }

    const onMove = (e: TouchEvent) => {
      if (!start) return
      const t = e.touches[0]
      if (!t) return
      const st = start
      const mx = t.clientX - st.x
      const my = t.clientY - st.y
      if (!locked) {
        if (Math.abs(mx) < 8 && Math.abs(my) < 8) return
        locked = Math.abs(mx) >= Math.abs(my) * 1.15 ? 'h' : 'v'
        if (locked === 'v') {
          start = null
          return
        }
        if (locked === 'h') {
          const hit = acceptableStart({ clientX: st.x, clientY: st.y })
          if (!hit) {
            start = null
            locked = null
            return
          }
          draggingRef.current = true
          viewport.classList.add('is-dragging')
          beginSlide(indexRef.current)
          if (trackRef.current) trackRef.current.style.transition = 'none'
        }
      }
      if (locked !== 'h') return
      if (e.cancelable) e.preventDefault()
      const idx = indexRef.current
      const width = widthRef.current || measure()
      let nx = mx
      if ((idx === 0 && nx > 0) || (idx === liveRef.current.count - 1 && nx < 0)) nx *= 0.28
      const max = width * 0.94
      const nextDx = clamp(nx, -max, max)
      if (nextDx === pendingDx) return
      pendingDx = nextDx
      const now = Date.now()
      samples.push({ dx: pendingDx, t: now })
      while (samples.length > 2 && now - samples[0].t > 120) samples.shift()
      recentDx = pendingDx - samples[0].dx
      recentAt = samples[0].t
      // 直接在 touchmove 内写 transform，不再绕一层 requestAnimationFrame：
      // 触摸事件本身已按帧对齐，省掉这一层可以消除约一帧的跟手延迟。
      paintDrag(pendingDx)
      if (liveRef.current.onProgress) {
        const pos = clamp(idx - pendingDx / Math.max(1, width), 0, Math.max(0, liveRef.current.count - 1))
        liveRef.current.onProgress(pos)
      }
    }

    const onEnd = (e: TouchEvent) => {
      if (!start) return
      const st = start
      start = null
      const dt = Math.max(1, Date.now() - st.t)
      if (locked === 'h') {
        const delta = pendingDx
        locked = null
        if (Math.abs(delta) > 6) armClickSuppress()
        commit(true)
        return
      }
      // 兜底：无 touchmove 时用起止坐标判断横向滑动
      const ct = e.changedTouches?.[0]
      if (ct && !locked) {
        const mx = ct.clientX - st.x
        const my = ct.clientY - st.y
        if (dt < 1500 && Math.abs(mx) >= 48 && Math.abs(mx) > Math.abs(my) * 1.35) {
          armClickSuppress()
          pendingDx = mx
          recentDx = mx
          recentAt = Date.now() - Math.max(16, dt)
          commit(true)
          return
        }
      }
      locked = null
      pendingDx = 0
    }

    const onCancel = () => {
      if (!start) {
        if (draggingRef.current) {
          draggingRef.current = false
          viewport.classList.remove('is-dragging')
          if (liveRef.current.autoHeight) clearClip()
          paint(indexRef.current, 0, true)
          liveRef.current.onProgress?.(indexRef.current)
        }
        return
      }
      start = null
      locked = null
      pendingDx = 0
      draggingRef.current = false
      viewport.classList.remove('is-dragging')
      if (liveRef.current.autoHeight) clearClip()
      paint(indexRef.current, 0, true)
      liveRef.current.onProgress?.(indexRef.current)
      if (liveRef.current.autoHeight) syncAutoHeight(indexRef.current)
    }

    // 文档级监听：autohEight 页面内容很少时，空白区域及页面任意位置都能触发行滑
    document.addEventListener('touchstart', onStart, { passive: true, capture: true })
    document.addEventListener('touchmove', onMove, { passive: false, capture: true })
    document.addEventListener('touchend', onEnd, { passive: true, capture: true })
    document.addEventListener('touchcancel', onCancel, { passive: true, capture: true })
    document.addEventListener('click', onClickCapture, true)
    return () => {
      if (resizeTimer) window.clearTimeout(resizeTimer)
      if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current)
      if (clickResetTimer) window.clearTimeout(clickResetTimer)
      if (heightRafRef.current) {
        window.cancelAnimationFrame(heightRafRef.current)
        heightRafRef.current = 0
      }
      ro?.disconnect()
      window.removeEventListener('resize', onResize)
      document.removeEventListener('touchstart', onStart, true)
      document.removeEventListener('touchmove', onMove, true)
      document.removeEventListener('touchend', onEnd, true)
      document.removeEventListener('touchcancel', onCancel, true)
      document.removeEventListener('click', onClickCapture, true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className={`swipe-pager${autoHeight ? ' swipe-pager-auto' : ''}${className ? ` ${className}` : ''}`} ref={viewportRef} data-swipe-pager="true">
      <div className="swipe-pager-track" ref={trackRef}>
        {children}
      </div>
    </div>
  )
}
