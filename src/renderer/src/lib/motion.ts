import type { CSSProperties } from 'react'

/**
 * PQ 移动端动效内核（所有横向跟手滑动 / 分页 / 视差过渡统一从这里取参数与判定）。
 * 改动这里的曲线或阈值会同步影响播放页、歌词页、SwipePager、useHorizontalSwipe。
 */
export const MOTION_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'
export const MOTION_SETTLE_MS = 360
export const PAGE_EDGE_RESISTANCE = 0.28
export const PAGE_MAX_DRAG_RATIO = 0.94

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

export interface PageDragVisual {
  pager: string
  cover: CSSProperties
  lyrics: CSSProperties
}

export type FullPlayerPage = 'cover' | 'lyrics'

/**
 * 播放页封面/歌词双页拖拽视觉：
 * 当前页 scale 1 → 0.94、opacity 1 → 0.65，相邻页反向补间；pager 使用 translate3d + calc 保持 GPU 合成。
 */
export function getFullPageDragVisual(activePage: FullPlayerPage, x: number, width: number): PageDragVisual {
  const safeWidth = Math.max(1, width)
  const progress =
    activePage === 'cover'
      ? clamp(-x / safeWidth, 0, 1)
      : clamp(x / safeWidth, 0, 1)
  return {
    pager: `translate3d(calc(${activePage === 'cover' ? '0%' : '-100%'} + ${x}px), 0, 0)`,
    cover: {
      opacity: activePage === 'cover' ? 1 - progress * 0.35 : 0.65 + progress * 0.35,
      transform: `scale(${activePage === 'cover' ? 1 - progress * 0.06 : 0.94 + progress * 0.06})`
    },
    lyrics: {
      opacity: activePage === 'lyrics' ? 1 - progress * 0.35 : 0.65 + progress * 0.35,
      transform: `scale(${activePage === 'lyrics' ? 1 - progress * 0.06 : 0.94 + progress * 0.06})`
    }
  }
}

/** 播放页双页拖拽的越界阻尼：往不存在的一侧拖只给 0.28 倍位移，最大不超过页面宽度 0.94。 */
export function dampFullPageDrag(activePage: FullPlayerPage, dx: number, width: number): number {
  const safeWidth = Math.max(1, width)
  const damped = activePage === 'cover' ? (dx > 0 ? dx * PAGE_EDGE_RESISTANCE : dx) : dx < 0 ? dx * PAGE_EDGE_RESISTANCE : dx
  if (activePage === 'cover') {
    return clamp(damped, -safeWidth * PAGE_MAX_DRAG_RATIO, safeWidth * PAGE_EDGE_RESISTANCE)
  }
  return clamp(damped, -safeWidth * PAGE_EDGE_RESISTANCE, safeWidth * PAGE_MAX_DRAG_RATIO)
}

export interface SwipeCommitOptions {
  /** 距离阈值（px） */
  farDistance: number
  /** 快速甩动速度阈值（px/ms） */
  fastVelocity?: number
  /** 快速甩动至少需要移动的距离（px） */
  fastMinDistance?: number
}

/**
 * 根据位移与耗时判断松手是否翻页。
 * 返回 1 表示向后一页（手指向左），-1 表示向前一页（手指向右），0 表示回弹。
 */
export function swipeCommitDirection(dx: number, dt: number, opts: SwipeCommitOptions): -1 | 0 | 1 {
  if (!dx) return 0
  const far = Math.abs(dx) > opts.farDistance
  const fastVelocity = opts.fastVelocity ?? 0.45
  const fastMinDistance = opts.fastMinDistance ?? 36
  const fast = Math.abs(dx) / Math.max(1, dt) > fastVelocity && Math.abs(dx) > fastMinDistance
  if (!far && !fast) return 0
  return dx < 0 ? 1 : -1
}

/** 计算分页器松手后的目标页码（自动夹在 0..count-1）。 */
export function resolvePagerTarget(index: number, count: number, dx: number, dt: number, width: number): number {
  const dir = swipeCommitDirection(dx, dt, {
    farDistance: Math.max(64, Math.max(1, width) * 0.18),
    fastVelocity: 0.45,
    fastMinDistance: 36
  })
  if (!dir) return index
  return clamp(index + dir, 0, Math.max(0, count - 1))
}

/** 生成带过渡的 transform/opacity 样式串，供 DOM 直接写入合成层。 */
export function transitionStyle(properties: string[], durationMs = MOTION_SETTLE_MS, ease = MOTION_EASE): string {
  return properties.map((prop) => `${prop} ${durationMs}ms ${ease}`).join(', ')
}
