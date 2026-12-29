import { create } from 'zustand'
import { uid } from '@/lib/utils'

export type ToastType = 'success' | 'error' | 'info' | 'warning'

export interface ToastItem {
  id: string
  type: ToastType
  title: string
  message?: string
  duration: number
}

interface ToastState {
  toasts: ToastItem[]
  push: (type: ToastType, title: string, message?: string, duration?: number) => string
  dismiss: (id: string) => void
}

export const useToastStore = create<ToastState>((set, get) => ({
  toasts: [],
  push: (type, title, message, duration = 3200) => {
    const id = uid('toast')
    const item: ToastItem = { id, type, title, message, duration }
    const next = [...get().toasts, item].slice(-4)
    set({ toasts: next })
    window.setTimeout(() => {
      get().dismiss(id)
    }, duration)
    return id
  },
  dismiss: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) })
}))

function push(type: ToastType, title: string, message?: string, duration?: number): string {
  return useToastStore.getState().push(type, title, message, duration)
}

export const toast = {
  success: (title: string, message?: string, duration?: number) => push('success', title, message, duration),
  error: (title: string, message?: string, duration?: number) => push('error', title, message, duration ?? 4200),
  info: (title: string, message?: string, duration?: number) => push('info', title, message, duration),
  warning: (title: string, message?: string, duration?: number) => push('warning', title, message, duration ?? 3800)
}
