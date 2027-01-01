import type { CSSProperties } from 'react'

interface QqLoadingProps {
  /** 文案，默认与 QQ 音乐一致的“正在载入…” */
  label?: string
  /** 行内紧凑样式：图标与文案横向排列，适合列表底部/小面板 */
  compact?: boolean
  /** 页面级样式：占据主要视口高度并居中 */
  page?: boolean
  /** 可选封面：作为整块模糊环境底色，加载态与氛围背景融为一体 */
  cover?: string | null
  className?: string
}

/**
 * 全站统一的加载态：五根律动均衡器小柱 + 文案，直接融入当前背景。
 * 不使用黑色/深色面板或边框，避免“大黑框显示加载中”的廉价观感。
 */
export function QqLoading({ label = '正在载入…', compact = false, page = false, cover = null, className = '' }: QqLoadingProps) {
  const classes = [
    'qq-loading',
    compact ? 'is-compact' : '',
    page ? 'is-page' : '',
    cover ? 'has-cover' : '',
    className
  ].filter(Boolean).join(' ')
  const style = cover
    ? ({ '--qq-loading-cover': `url("${String(cover).replace(/"/g, '%22')}")` } as CSSProperties)
    : undefined
  return (
    <div className={classes} style={style} role="status" aria-live="polite" aria-label={label}>
      {cover ? <div className="qq-loading-ambient" aria-hidden="true" /> : null}
      <div className="qq-loading-core">
        <span className="qq-loading-bars" aria-hidden="true">
          <i /><i /><i /><i /><i />
        </span>
        {/* Android WebView 在部分合成层（全屏播放器/歌词页）里会把普通 HTML 文本栅格横向压扁；
            SVG text 走独立矢量文字渲染，视觉尺寸稳定，同时用伪元素文本撑住与纯 HTML 完全一致的布局宽高。 */}
        <span className="qq-loading-label" data-text={label}>
          <svg className="qq-loading-label-svg" aria-hidden="true" focusable="false">
            <text x="0" y="50%" dominantBaseline="central">{label}</text>
          </svg>
        </span>
      </div>
    </div>
  )
}
