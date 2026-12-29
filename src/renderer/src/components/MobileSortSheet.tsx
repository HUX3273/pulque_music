import { createPortal } from 'react-dom'
import { Check, X } from 'lucide-react'

export interface MobileSortOption {
  key: string
  label: string
  hint?: string
}

interface MobileSortSheetProps {
  open: boolean
  title?: string
  options: MobileSortOption[]
  value: string
  onSelect: (key: string) => void
  onClose: () => void
}

export function MobileSortSheet({ open, title = '排序方式', options, value, onSelect, onClose }: MobileSortSheetProps) {
  if (!open || typeof document === 'undefined') return null
  return createPortal(
    <div
      className="qq-sort-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="qq-sort-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="qq-sort-grabber" />
        <div className="qq-sort-head">
          <h3>{title}</h3>
          <button type="button" className="qq-sort-close" onClick={onClose} aria-label="关闭">
            <X size={20} />
          </button>
        </div>
        <div className="qq-sort-list">
          {options.map((opt) => {
            const active = opt.key === value
            return (
              <button
                key={opt.key}
                type="button"
                className={`qq-sort-option${active ? ' active' : ''}`}
                onClick={() => {
                  onSelect(opt.key)
                  onClose()
                }}
              >
                <span className="qq-sort-option-text">
                  <strong>{opt.label}</strong>
                  {opt.hint ? <em>{opt.hint}</em> : null}
                </span>
                {active ? <Check size={26} /> : null}
              </button>
            )
          })}
        </div>
      </div>
    </div>,
    document.body
  )
}
