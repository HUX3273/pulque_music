import { describe, expect, it } from 'vitest'
import {
  LYRIC_ACTIVE_SCALE,
  longLyricScrollOffset,
  measureLongLyricLayout
} from '@/lib/lyricsLongLine'

describe('歌词页长句横向滚动几何', () => {
  it('按当前行 1.14 倍放大后的视觉宽度判断溢出并保留右端可滚动距离', () => {
    // 原始 330px，在 412px 视口里放得下；放大后 376.2px 仍未超出
    expect(measureLongLyricLayout(330, 412)).toMatchObject({
      scaledWidth: 376.2,
      needsSingleLine: false,
      maxScrollX: 0
    })

    // 原始 380px 放大后 433.2px，超过可视宽度时右端也必须能滚到
    const long = measureLongLyricLayout(380, 412)
    expect(long.needsSingleLine).toBe(true)
    expect(long.scaledWidth).toBeCloseTo(433.2)
    expect(long.maxScrollX).toBeCloseTo(433.2 - 412)
  })

  it('滚动偏移按放大后的演唱位置映射，并限制在 0..maxScrollX', () => {
    const maxScrollX = 120
    expect(longLyricScrollOffset(0, 400, maxScrollX)).toBe(0)
    // 200px 处演唱位置 × 1.14 - 400 × 0.42 = 228 - 168 = 60
    expect(longLyricScrollOffset(200, 400, maxScrollX)).toBeCloseTo(200 * LYRIC_ACTIVE_SCALE - 400 * 0.42)
    expect(longLyricScrollOffset(9999, 400, maxScrollX)).toBe(maxScrollX)
    expect(longLyricScrollOffset(120, 400, 0)).toBe(0)
  })
})
