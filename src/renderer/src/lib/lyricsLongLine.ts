/**
 * 歌词页当前行长句横向滚动的几何计算。
 *
 * 当前行通过 transform: scale(1.14) 放大（不改布局宽度，避免折行和额外重排），
 * 因此长句滚动必须使用「放大后的视觉宽度」判断溢出并计算最大滚动距离，
 * 否则右端 14% 会被裁切；同时滚动进度也要按相同比例映射到视觉坐标。
 */
export const LYRIC_ACTIVE_SCALE = 1.14
const LONG_LINE_TOLERANCE_PX = 1
const LYRIC_SCROLL_ANCHOR_RATIO = 0.42

export interface LongLyricLayout {
  /** 放大后的视觉宽度（px） */
  scaledWidth: number
  /** 是否需要单行滚动 */
  needsSingleLine: boolean
  /** 可横向滚动的最大距离（px） */
  maxScrollX: number
}

export function measureLongLyricLayout(
  contentWidth: number,
  viewWidth: number,
  scale = LYRIC_ACTIVE_SCALE
): LongLyricLayout {
  const content = Number.isFinite(contentWidth) ? Math.max(0, contentWidth) : 0
  const view = Number.isFinite(viewWidth) ? Math.max(0, viewWidth) : 0
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : LYRIC_ACTIVE_SCALE
  const scaledWidth = content * safeScale
  const needsSingleLine = scaledWidth > view + LONG_LINE_TOLERANCE_PX
  return {
    scaledWidth,
    needsSingleLine,
    maxScrollX: needsSingleLine ? Math.max(0, scaledWidth - view) : 0
  }
}

export function longLyricScrollOffset(
  playheadWidth: number,
  clipWidth: number,
  maxScrollX: number,
  scale = LYRIC_ACTIVE_SCALE,
  anchorRatio = LYRIC_SCROLL_ANCHOR_RATIO
): number {
  if (!(maxScrollX > 1)) return 0
  const safePlayhead = Number.isFinite(playheadWidth) ? Math.max(0, playheadWidth) : 0
  const safeClip = Number.isFinite(clipWidth) ? Math.max(0, clipWidth) : 0
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : LYRIC_ACTIVE_SCALE
  const visualPlayhead = safePlayhead * safeScale
  return Math.max(0, Math.min(maxScrollX, visualPlayhead - safeClip * anchorRatio))
}
