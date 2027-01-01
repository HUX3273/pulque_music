import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { QqClose, QqDownload, QqCamera, QqChevronRight } from './QqIcons'

export interface ImageViewerAction {
  key: string
  label: string
  icon?: ReactNode
  onClick: () => void | Promise<void>
}

interface ImageViewerModalProps {
  open: boolean
  onClose: () => void
  src?: string
  alt?: string
  shape?: 'circle' | 'square'
  title?: string
  subtitle?: string
  fallbackText?: string
  actions: ImageViewerAction[]
  /** cover：全屏歌曲封面查看模式（大图 + 下方左右双按钮）；默认保持原有纵向操作列表 */
  variant?: 'default' | 'cover'
}

/**
 * 大图预览子窗口：用于个人头像 / 歌手图片 / 歌单封面的全屏查看与保存。
 * 交互约定：
 * - 点击图片与底部操作按键以外的任意区域（背景、标题、留白）直接关闭；
 * - 屏幕任意位置（含左右屏幕边缘）水平滑动只退出本弹窗，触摸事件在弹窗层被完全消费，
 *   不会穿透到底层页面、横向分页器或全屏播放器；
 * - 水平跟手位移，达到距离/速度阈值或边缘轻扫时滑出关闭，未达阈值回弹。
 */
export function ImageViewerModal({
  open,
  onClose,
  src,
  alt = '',
  shape = 'square',
  title,
  subtitle,
  fallbackText,
  actions,
  variant = 'default'
}: ImageViewerModalProps) {
  const [busyKey, setBusyKey] = useState('')
  const [imgOk, setImgOk] = useState(true)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const sheetRef = useRef<HTMLDivElement | null>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    if (!open) {
      setBusyKey('')
      return
    }
    setImgOk(true)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, src])

  useEffect(() => {
    if (!open) return
    const root = rootRef.current
    const stage = stageRef.current
    const sheet = sheetRef.current
    if (!root) return
    let active = false
    let locked: 'h' | 'v' | null = null
    let startX = 0
    let startY = 0
    let lastX = 0
    let lastT = 0
    let startT = 0
    let dx = 0
    let closing = false
    let settleTimer = 0

    const applyDrag = (x: number) => {
      const width = window.innerWidth || 400
      const ratio = Math.min(1, Math.abs(x) / Math.max(1, width))
      if (stage) {
        stage.style.transition = 'none'
        stage.style.transform = `translate3d(${x}px, 0, 0) scale(${(1 - ratio * 0.08).toFixed(4)})`
        stage.style.opacity = String(Math.max(0.35, 1 - ratio * 0.55))
      }
      if (sheet) {
        sheet.style.transition = 'none'
        sheet.style.transform = `translate3d(${x * 0.42}px, 0, 0)`
        sheet.style.opacity = String(Math.max(0.4, 1 - ratio * 0.4))
      }
    }

    const resetVisual = (animate: boolean) => {
      if (settleTimer) window.clearTimeout(settleTimer)
      if (stage) {
        stage.style.transition = animate ? 'transform 0.28s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.22s ease' : 'none'
        stage.style.transform = 'translate3d(0, 0, 0) scale(1)'
        stage.style.opacity = '1'
      }
      if (sheet) {
        sheet.style.transition = animate ? 'transform 0.28s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.22s ease' : 'none'
        sheet.style.transform = 'translate3d(0, 0, 0)'
        sheet.style.opacity = '1'
      }
      if (animate) {
        settleTimer = window.setTimeout(() => {
          settleTimer = 0
          if (stage) stage.style.transition = ''
          if (sheet) sheet.style.transition = ''
        }, 320)
      }
    }

    const onStart = (e: TouchEvent) => {
      e.stopPropagation()
      if (closing || e.touches.length !== 1) return
      const t = e.touches[0]
      active = true
      locked = null
      startX = t.clientX
      startY = t.clientY
      lastX = t.clientX
      lastT = Date.now()
      startT = lastT
      dx = 0
      if (settleTimer) {
        window.clearTimeout(settleTimer)
        settleTimer = 0
      }
    }

    const onMove = (e: TouchEvent) => {
      e.stopPropagation()
      if (!active || closing) return
      const t = e.touches[0]
      if (!t) return
      const mx = t.clientX - startX
      const my = t.clientY - startY
      if (!locked) {
        if (Math.abs(mx) < 10 && Math.abs(my) < 10) return
        locked = Math.abs(mx) >= Math.abs(my) * 1.1 ? 'h' : 'v'
        if (locked === 'v') {
          active = false
          resetVisual(false)
          return
        }
      }
      if (locked !== 'h') return
      if (e.cancelable) e.preventDefault()
      dx = mx
      lastX = t.clientX
      lastT = Date.now()
      applyDrag(dx)
    }

    const finish = (commit: boolean) => {
      if (!active) return
      active = false
      if (locked !== 'h' || !commit) {
        locked = null
        dx = 0
        resetVisual(true)
        return
      }
      locked = null
      const width = window.innerWidth || 400
      const edgeStart = startX <= 28 || startX >= width - 28
      const elapsed = Math.max(1, Date.now() - startT)
      const velocity = Math.abs(dx) / elapsed
      const fast = Math.abs(dx) > 26 && velocity > 0.42
      const shouldClose = edgeStart ? Math.abs(dx) > 20 || fast : Math.abs(dx) > Math.min(76, width * 0.2) || fast
      if (!shouldClose) {
        dx = 0
        resetVisual(true)
        return
      }
      // 轻扫或未产生位移时，默认朝屏幕外侧滑出
      const dir = Math.abs(dx) > 8 ? Math.sign(dx) : startX > width / 2 ? 1 : -1
      const target = dir * (width * 0.52)
      closing = true
      if (stage) {
        stage.style.transition = 'transform 0.2s cubic-bezier(0.4, 0, 1, 1), opacity 0.2s ease'
        stage.style.transform = `translate3d(${target}px, 0, 0) scale(0.94)`
        stage.style.opacity = '0'
      }
      if (sheet) {
        sheet.style.transition = 'transform 0.2s cubic-bezier(0.4, 0, 1, 1), opacity 0.18s ease'
        sheet.style.transform = `translate3d(${target * 0.42}px, 0, 0)`
        sheet.style.opacity = '0'
      }
      window.setTimeout(() => closeRef.current(), 170)
    }

    const onEnd = () => finish(true)
    const onCancel = () => finish(false)
    const block = (e: TouchEvent) => e.stopPropagation()

    root.addEventListener('touchstart', onStart, { passive: true })
    root.addEventListener('touchmove', onMove, { passive: false })
    root.addEventListener('touchend', onEnd, { passive: true })
    root.addEventListener('touchcancel', onCancel, { passive: true })
    root.addEventListener('touchstart', block, { passive: true, capture: true })
    root.addEventListener('touchmove', block, { passive: true, capture: true })
    root.addEventListener('touchend', block, { passive: true, capture: true })
    return () => {
      if (settleTimer) window.clearTimeout(settleTimer)
      root.removeEventListener('touchstart', onStart)
      root.removeEventListener('touchmove', onMove)
      root.removeEventListener('touchend', onEnd)
      root.removeEventListener('touchcancel', onCancel)
      root.removeEventListener('touchstart', block, true)
      root.removeEventListener('touchmove', block, true)
      root.removeEventListener('touchend', block, true)
    }
  }, [open])

  if (!open) return null

  const runAction = async (action: ImageViewerAction) => {
    if (busyKey) return
    try {
      setBusyKey(action.key)
      await action.onClick()
    } finally {
      setBusyKey('')
    }
  }

  const handleRootClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as Element | null
    // 图片本身与所有按键（保存/更换/取消/关闭）不触发“点空白关闭”
    if (target?.closest('button, .qq-image-viewer-frame img')) return
    closeRef.current()
  }

  return createPortal(
    <div
      className={`qq-image-viewer${variant === 'cover' ? ' qq-cover-viewer' : ''}`}
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={title || '查看图片'}
      onClick={handleRootClick}
      style={
        variant === 'cover' && src
          ? ({ '--qq-viewer-cover': `url("${String(src).replace(/"/g, '%22')}")` } as CSSProperties)
          : undefined
      }
    >
      <div className="qq-image-viewer-backdrop" aria-hidden="true" />
      <button type="button" className="qq-image-viewer-close" onClick={onClose} aria-label="关闭">
        <QqClose size={24} />
      </button>
      <div className={`qq-image-viewer-stage${variant === 'cover' ? ' qq-cover-viewer-stage' : ''}`} ref={stageRef}>
        {variant !== 'cover' && title && <div className="qq-image-viewer-title">{title}</div>}
        <div className={`qq-image-viewer-frame ${shape}${variant === 'cover' ? ' is-cover' : ''}`}>
          {src && imgOk ? (
            <img src={src} alt={alt} onError={() => setImgOk(false)} draggable={false} />
          ) : (
            <span className="qq-image-viewer-fallback">{fallbackText || alt.slice(0, 1) || '♪'}</span>
          )}
        </div>
        {variant === 'cover' ? (
          (title || subtitle) && (
            <div className="qq-cover-viewer-meta">
              {title && <strong>{title}</strong>}
              {subtitle && <span>{subtitle}</span>}
            </div>
          )
        ) : (
          subtitle && <div className="qq-image-viewer-subtitle">{subtitle}</div>
        )}
      </div>
      {variant === 'cover' ? (
        <div className="qq-image-viewer-sheet qq-cover-viewer-sheet" ref={sheetRef}>
          <div className="qq-cover-viewer-actions">
            {actions.map((action, index) => (
              <button
                key={action.key}
                type="button"
                className={`qq-cover-viewer-action ${index === 0 ? 'is-secondary' : 'is-primary'}`}
                disabled={Boolean(busyKey)}
                onClick={() => {
                  runAction(action).catch(() => undefined)
                }}
              >
                <span className="qq-cover-viewer-action-icon">{action.icon || <QqChevronRight size={22} />}</span>
                <span>{busyKey === action.key ? '处理中…' : action.label}</span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="qq-image-viewer-sheet" ref={sheetRef}>
          {actions.map((action) => (
            <button
              key={action.key}
              type="button"
              className="qq-image-viewer-action"
              disabled={Boolean(busyKey)}
              onClick={() => {
                runAction(action).catch(() => undefined)
              }}
            >
              <span className="qq-image-viewer-action-icon">{action.icon || <QqChevronRight size={22} />}</span>
              <span>{busyKey === action.key ? '处理中…' : action.label}</span>
            </button>
          ))}
          <button type="button" className="qq-image-viewer-cancel" onClick={onClose}>
            取消
          </button>
        </div>
      )}
    </div>,
    document.body
  )
}

/** 便捷封装：保存头像 / 保存图片两个常用图标 */
export const IMAGE_VIEWER_ICONS = {
  save: <QqDownload size={24} />,
  replace: <QqCamera size={24} />
}
