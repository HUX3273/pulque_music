import { useRef, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { toast } from '@/store/toast'

/** 复制文本并给出统一 toast 反馈；WebView 不支持异步剪贴板时回退到 execCommand。 */
export async function copyTextWithFeedback(text: string, label: string): Promise<boolean> {
  const value = String(text || '').trim()
  if (!value) return false
  const done = () => toast.success(`已复制${label}`, value)
  // Android 原生剪贴板：长按 setTimeout 触发时 WebView 异步剪贴板可能因用户手势失效而拒绝，原生桥最稳定
  try {
    const pulque = (window as any).pulque
    const nativeCopy = pulque?.copyText || pulque?.app?.copyText
    if (typeof nativeCopy === 'function') {
      const ok = await nativeCopy.call(pulque?.copyText ? pulque : pulque?.app, value)
      if (ok !== false) {
        done()
        return true
      }
    }
  } catch {
    // fall through to web clipboard
  }
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value)
      done()
      return true
    }
  } catch {
    // fall through to legacy copy
  }
  try {
    const area = document.createElement('textarea')
    area.value = value
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.left = '-9999px'
    area.style.top = '0'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.focus()
    area.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    if (ok) {
      done()
      return true
    }
  } catch {
    // ignore
  }
  toast.error('复制失败', '请检查剪贴板权限后重试')
  return false
}

/**
 * 长按复制：450ms 触发；横向滑动/拖动超过 10px 立即取消，不干扰播放页左右切页。
 * 长按触发后会记录 fired，按钮 onClick 里调用 consumeLongPress() 可吞掉随后的点击。
 */
export function useLongPressCopy(delayMs = 460) {
  const stateRef = useRef<{ timer: number | null; x: number; y: number; fired: boolean }>({
    timer: null,
    x: 0,
    y: 0,
    fired: false
  })

  const clearTimer = () => {
    if (stateRef.current.timer) {
      window.clearTimeout(stateRef.current.timer)
      stateRef.current.timer = null
    }
  }

  const bind = (text: string, label: string) => {
    const value = String(text || '').trim()
    return {
      onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return
        if (!value) return
        stateRef.current.fired = false
        stateRef.current.x = e.clientX
        stateRef.current.y = e.clientY
        clearTimer()
        stateRef.current.timer = window.setTimeout(() => {
          stateRef.current.timer = null
          stateRef.current.fired = true
          copyTextWithFeedback(value, label).catch(() => undefined)
        }, delayMs)
      },
      onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
        if (!stateRef.current.timer) return
        if (Math.hypot(e.clientX - stateRef.current.x, e.clientY - stateRef.current.y) > 10) clearTimer()
      },
      onPointerUp: clearTimer,
      onPointerCancel: clearTimer,
      onPointerLeave: clearTimer,
      onContextMenu: (e: ReactMouseEvent<HTMLElement>) => {
        // 拦截 WebView 文本长按菜单，改为复制歌名/歌手名
        e.preventDefault()
      }
    }
  }

  const consumeLongPress = (): boolean => {
    if (!stateRef.current.fired) return false
    stateRef.current.fired = false
    return true
  }

  return { bind, consumeLongPress }
}
