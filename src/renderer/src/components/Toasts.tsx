import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react'
import { useToastStore, type ToastType } from '@/store/toast'

const ICONS: Record<ToastType, typeof CheckCircle2> = {
  success: CheckCircle2,
  error: AlertCircle,
  info: Info,
  warning: AlertTriangle
}

export function Toasts() {
  const toasts = useToastStore((s) => s.toasts)
  const dismiss = useToastStore((s) => s.dismiss)
  if (!toasts.length) return null
  return (
    <div className="toast-stack" role="status" aria-live="polite">
      {toasts.map((t) => {
        const Icon = ICONS[t.type]
        return (
          <div key={t.id} className={`toast toast-${t.type}`}>
            <div className="toast-icon">
              <Icon size={18} />
            </div>
            <div className="toast-body">
              <div className="toast-title">{t.title}</div>
              {t.message && <div className="toast-message">{t.message}</div>}
            </div>
            <button type="button" className="toast-close" onClick={() => dismiss(t.id)} aria-label="关闭提示">
              <X size={14} />
            </button>
            <span className="toast-progress" style={{ animationDuration: `${t.duration}ms` }} />
          </div>
        )
      })}
    </div>
  )
}
