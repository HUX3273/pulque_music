import type { ReactNode } from 'react'
import { useAppStore } from '@/store/app'
import { QqChevronLeft } from './QqIcons'

export function MobileQqHeader({
  title,
  right,
  onBack
}: {
  title: ReactNode
  right?: ReactNode
  onBack?: () => void
}) {
  const back = useAppStore((s) => s.back)
  const navigate = useAppStore((s) => s.navigate)
  const historyIndex = useAppStore((s) => s.historyIndex)
  const handleBack = () => {
    if (onBack) {
      onBack()
      return
    }
    if (historyIndex > 0) back()
    else navigate({ name: 'home' })
  }
  return (
    <header className="qq-sub-header">
      <button type="button" className="qq-sub-back" onClick={handleBack} aria-label="返回">
        <QqChevronLeft size={26} />
      </button>
      <div className="qq-sub-title">{title}</div>
      <div className="qq-sub-actions">{right}</div>
    </header>
  )
}
