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
  detail: CSSProperties
  cover: CSSProperties
  lyrics: CSSProperties
  /** 当前页面索引（0=歌曲详情/百科，1=封面播放页，2=歌词页） */
  index: number
}

export type FullPlayerPage = 'detail' | 'cover' | 'lyrics'

export const FULL_PLAYER_PAGES: FullPlayerPage[] = ['detail', 'cover', 'lyrics']
export const FULL_PLAYER_INDEX: Record<FullPlayerPage, number> = { detail: 0, cover: 1, lyrics: 2 }

/**
 * 播放页 详情/封面/歌词 三页拖拽视觉：
 * 顺序与 QQ 音乐一致：左=歌曲详情/百科（第 1 个指示点），中=封面（第 2 个），右=歌词（第 3 个）。
 * 当前页 scale 1 → 0.94、opacity 1 → 0.65，两侧相邻页随进度反向补间；pager 使用百分比 + px 保持 GPU 合成。
 */
export function getFullPageDragVisual(activePage: FullPlayerPage, x: number, width: number): PageDragVisual {
  const safeWidth = Math.max(1, width)
  const idx = FULL_PLAYER_INDEX[activePage] ?? 1
  const pos = clamp(idx - x / safeWidth, 0, FULL_PLAYER_PAGES.length - 1)
  const styleFor = (page: FullPlayerPage): CSSProperties => {
    const f = clamp(1 - Math.abs(pos - FULL_PLAYER_INDEX[page]), 0, 1)
    return {
      opacity: 0.65 + f * 0.35,
      transform: `scale(${0.94 + f * 0.06})`
    }
  }
  return {
    pager: `translate3d(calc(-${idx * 100}% + ${x}px), 0, 0)`,
    detail: styleFor('detail'),
    cover: styleFor('cover'),
    lyrics: styleFor('lyrics'),
    index: idx
  }
}

/** 播放页三页拖拽的越界阻尼：往不存在的一侧拖只给 0.28 倍位移，最大不超过页面宽度 0.94。 */
export function dampFullPageDrag(activePage: FullPlayerPage, dx: number, width: number): number {
  const safeWidth = Math.max(1, width)
  const idx = FULL_PLAYER_INDEX[activePage] ?? 1
  let damped = dx
  if (idx === 0 && dx > 0) damped = dx * PAGE_EDGE_RESISTANCE
  if (idx === FULL_PLAYER_PAGES.length - 1 && dx < 0) damped = dx * PAGE_EDGE_RESISTANCE
  return clamp(damped, -safeWidth * PAGE_MAX_DRAG_RATIO, safeWidth * PAGE_MAX_DRAG_RATIO)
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
