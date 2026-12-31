import { describe, expect, it } from 'vitest'
import {
  dampFullPageDrag,
  getFullPageDragVisual,
  resolvePagerTarget,
  swipeCommitDirection
} from '../../src/renderer/src/lib/motion'

describe('移动端横向滑动动效内核', () => {
  it('播放页拖拽越界阻尼：封面左滑 1:1，右滑只给 0.28 倍', () => {
    expect(dampFullPageDrag('cover', -100, 400)).toBe(-100)
    expect(dampFullPageDrag('cover', 100, 400)).toBeCloseTo(28, 5)
    expect(dampFullPageDrag('lyrics', 100, 400)).toBe(100)
    expect(dampFullPageDrag('lyrics', -100, 400)).toBeCloseTo(-28, 5)
  })

  it('拖拽最大位移被限制在页面宽度的 0.94 内', () => {
    expect(dampFullPageDrag('cover', -1000, 400)).toBeCloseTo(-376, 5)
    expect(dampFullPageDrag('lyrics', 1000, 400)).toBeCloseTo(376, 5)
  })

  it('双页视差视觉：拖动进度 50% 时两页 scale/opacity 对称', () => {
    const visual = getFullPageDragVisual('cover', -200, 400)
    expect(visual.pager).toContain('translate3d')
    expect(visual.cover.transform).toBe('scale(0.97)')
    expect(visual.cover.opacity).toBeCloseTo(0.825, 5)
    expect(visual.lyrics.transform).toBe('scale(0.97)')
    expect(visual.lyrics.opacity).toBeCloseTo(0.825, 5)
  })

  it('松手翻页判定：慢速小位移回弹，超过距离阈值或快速甩动翻页', () => {
    expect(swipeCommitDirection(20, 0.4, { farDistance: 70, fastVelocity: 0.45, fastMinDistance: 36 })).toBe(0)
    expect(swipeCommitDirection(-80, 0.5, { farDistance: 70 })).toBe(1)
    expect(swipeCommitDirection(90, 0.5, { farDistance: 70 })).toBe(-1)
    expect(swipeCommitDirection(-45, 60, { farDistance: 70, fastVelocity: 0.45, fastMinDistance: 36 })).toBe(1)
  })

  it('SwipePager 目标页码夹在有效范围内且按方向切换', () => {
    expect(resolvePagerTarget(0, 3, -120, 300, 400)).toBe(1)
    expect(resolvePagerTarget(0, 3, 120, 300, 400)).toBe(0)
    expect(resolvePagerTarget(2, 3, -200, 300, 400)).toBe(2)
    expect(resolvePagerTarget(1, 3, 200, 300, 400)).toBe(0)
  })
})
