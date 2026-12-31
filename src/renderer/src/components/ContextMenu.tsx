import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useAppStore } from '@/store/app'
import { Cover } from './Cover'
import { cn } from '@/lib/utils'

export function ContextMenu() {
  const menu = useAppStore((s) => s.contextMenu)
  const close = useAppStore((s) => s.closeContextMenu)
  const ref = useRef<HTMLDivElement | null>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)

  useLayoutEffect(() => {
    if (!menu) {
      setPos(null)
      return
    }
    const el = ref.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const pad = 8
    const left = Math.min(Math.max(pad, menu.x), Math.max(pad, window.innerWidth - rect.width - pad))
    const top = Math.min(Math.max(pad, menu.y), Math.max(pad, window.innerHeight - rect.height - pad))
    setPos({ left, top })
  }, [menu])

  useEffect(() => {
    if (!menu) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    const onResize = () => close()
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onResize)
    }
  }, [menu, close])

  if (!menu) return null

  return createPortal(
    <div
      className="context-layer"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
      onContextMenu={(e) => {
        if (e.target === e.currentTarget) {
          e.preventDefault()
          close()
        }
      }}
    >
      <div
        ref={ref}
        className="context-menu"
        style={{
          left: pos?.left ?? menu.x,
          top: pos?.top ?? menu.y,
          visibility: pos ? 'visible' : 'hidden'
        }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {menu.header && (
          <div className="context-header">
            <Cover src={menu.header.cover} seed={menu.header.title} size={42} radius={9} />
            <div className="context-header-text">
              <div className="context-header-title">{menu.header.title}</div>
              {menu.header.subtitle && <div className="context-header-subtitle">{menu.header.subtitle}</div>}
            </div>
          </div>
        )}
        <div className="context-items">
          {menu.items.map((item, i) =>
            item.separator ? (
              <div key={`sep-${i}`} className="context-separator" />
            ) : item.heading ? (
              <div key={`heading-${i}`} className="context-section-label">{item.heading}</div>
            ) : (
              <button
                key={item.id || `${item.label}-${i}`}
                type="button"
                className={cn('context-item', item.danger && 'danger', item.active && 'active')}
                disabled={item.disabled}
                onClick={() => {
                  close()
                  item.onClick?.()
                }}
              >
                {item.icon && <span className="context-item-icon">{item.icon}</span>}
                <span className="context-item-label">{item.label}</span>
                {item.right && <span className="context-item-right">{item.right}</span>}
              </button>
            )
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}
