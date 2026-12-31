import { useEffect, useState, type ReactNode } from 'react'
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
}

/**
 * 移动端大图预览子窗口：用于个人头像 / 歌手图片的大屏展示与保存。
 * 视觉：暗化模糊背景 + 居中大图 + 底部圆角操作面板（符合 QQ 音乐图片查看器交互）。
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
  actions
}: ImageViewerModalProps) {
  const [busyKey, setBusyKey] = useState('')
  const [imgOk, setImgOk] = useState(true)

  useEffect(() => {
    if (!open) {
      setBusyKey('')
      setImgOk(true)
      return
    }
    setImgOk(true)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, src, onClose])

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

  return createPortal(
    <div className="qq-image-viewer" role="dialog" aria-modal="true" aria-label={title || '查看图片'}>
      <div className="qq-image-viewer-backdrop" onClick={onClose} />
      <button type="button" className="qq-image-viewer-close" onClick={onClose} aria-label="关闭">
        <QqClose size={24} />
      </button>
      <div className="qq-image-viewer-stage">
        {title && <div className="qq-image-viewer-title">{title}</div>}
        <div className={`qq-image-viewer-frame ${shape}`}>
          {src && imgOk ? (
            <img src={src} alt={alt} onError={() => setImgOk(false)} draggable={false} />
          ) : (
            <span className="qq-image-viewer-fallback">{fallbackText || alt.slice(0, 1) || '♪'}</span>
          )}
        </div>
        {subtitle && <div className="qq-image-viewer-subtitle">{subtitle}</div>}
      </div>
      <div className="qq-image-viewer-sheet">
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
    </div>,
    document.body
  )
}

/** 便捷封装：保存头像 / 保存图片两个常用图标 */
export const IMAGE_VIEWER_ICONS = {
  save: <QqDownload size={24} />,
  replace: <QqCamera size={24} />
}
