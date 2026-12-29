import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'

interface SectionHeaderProps {
  title: string
  subtitle?: string
  actionLabel?: string
  onAction?: () => void
  icon?: ReactNode
}

export function SectionHeader({ title, subtitle, actionLabel, onAction, icon }: SectionHeaderProps) {
  return (
    <div className="section-header">
      <div className="section-heading">
        <h2>
          {icon}
          {title}
        </h2>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {actionLabel && onAction && (
        <button type="button" className="section-more" onClick={onAction}>
          {actionLabel}
          <ChevronRight size={15} />
        </button>
      )}
    </div>
  )
}
