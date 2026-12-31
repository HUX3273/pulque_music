import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, Minus, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { isMobileApp } from '@/lib/platform'

export interface BatchAction {
  key: string
  label: string
  icon?: ReactNode
  onClick: () => void
  danger?: boolean
  disabled?: boolean
  primary?: boolean
}

interface BatchBarProps {
  count: number
  total: number
  allSelected: boolean
  someSelected: boolean
  onToggleAll: () => void
  onExit: () => void
  actions: BatchAction[]
  unit?: string
}

export function BatchBar({
  count,
  total,
  allSelected,
  someSelected,
  onToggleAll,
  onExit,
  actions,
  unit = '首'
}: BatchBarProps) {
  const bar = (
    <div className="batch-bar" role="region" aria-label="批量操作">
      <div className="batch-bar-left">
        <button
          type="button"
          role="checkbox"
          aria-checked={allSelected ? true : someSelected ? 'mixed' : false}
          className={cn('select-check', allSelected && 'checked', someSelected && !allSelected && 'indeterminate')}
          onClick={onToggleAll}
          title={allSelected ? '取消全选' : '全选'}
        >
          {allSelected ? <Check size={12} /> : someSelected ? <Minus size={12} /> : null}
        </button>
        <span className="batch-count">
          已选 <strong>{count}</strong> {unit}
        </span>
        <button type="button" className="text-btn batch-select-all" onClick={onToggleAll} disabled={!total}>
          {allSelected ? '取消全选' : `全选 ${total} ${unit}`}
        </button>
      </div>
      <div className="batch-bar-actions">
        {actions.map((action) => (
          <button
            key={action.key}
            type="button"
            className={cn(
              'btn btn-sm',
              action.primary ? 'btn-primary' : action.danger ? 'btn-danger-ghost' : 'btn-secondary'
            )}
            onClick={action.onClick}
            disabled={action.disabled || count === 0}
          >
            {action.icon}
            {action.label}
          </button>
        ))}
        <button type="button" className="btn btn-ghost btn-sm batch-exit" onClick={onExit}>
          <X size={15} />
          完成
        </button>
      </div>
    </div>
  )
  if (!isMobileApp()) return bar
  const host = document.querySelector('.mobile-shell') || document.body
  return createPortal(bar, host)
}
