import { useLayoutEffect, useRef } from 'react'
import { useAppStore, type Page } from '@/store/app'
import { activeDownloadCount, useDownloadsStore } from '@/store/downloads'
import { useSettingsStore } from '@/store/settings'
import { cn } from '@/lib/utils'
import { QqAi, QqHome, QqUser } from './QqIcons'

interface NavTab {
  key: string
  label: string
  icon: typeof QqHome
  page: Page
  ai?: boolean
}

const NAV_HALO_OUT = 'translate(-50%, -50%) scale(1)'
const NAV_HALO_IN = 'translate(-50%, -50%) scale(0.55)'

export function MobileNav() {
  const page = useAppStore((s) => s.page)
  const navigate = useAppStore((s) => s.navigate)
  const tasks = useDownloadsStore((s) => s.tasks)
  const aiEnabled = useSettingsStore((s) => s.settings.aiLabEnabled !== false)
  const reduceMotion = useSettingsStore((s) => s.settings.reduceMotion)
  const active = activeDownloadCount(tasks)
  const navRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const navAnimsRef = useRef<Animation[]>([])
  const pressAnimRef = useRef<{ key: string; anim: Animation } | null>(null)
  const prevActiveKeyRef = useRef<string | null>(null)

  const tabs: NavTab[] = [
    { key: 'home', label: '首页', icon: QqHome, page: { name: 'home' } },
    ...(aiEnabled ? [{ key: 'ai', label: 'AI', icon: QqAi, page: { name: 'ai-lab' } as Page, ai: true }] : []),
    { key: 'library', label: '我的', icon: QqUser, page: { name: 'library' } }
  ]

  const isActive = (key: string) => {
    if (key === 'home') return page.name === 'home' || page.name === 'search'
    if (key === 'ai') return page.name === 'ai-lab'
    if (key === 'library') {
      return ['library', 'playlists', 'user-playlist', 'liked', 'history', 'local', 'downloads', 'settings', 'charts', 'square'].includes(page.name)
    }
    return false
  }
  const activeKey = tabs.find((tab) => isActive(tab.key))?.key || ''

  // 导航图标与绿色光晕的切换反馈改用 Web Animations API：只动画 transform / opacity 合成属性，
  // 不再触发 CSS transition 的 transitionrun/start/end 事件风暴（每次切 tab 多达 20+ 个事件会被 React 根监听逐个派发）。
  useLayoutEffect(() => {
    const prev = prevActiveKeyRef.current
    prevActiveKeyRef.current = activeKey
    if (!prev || prev === activeKey) return
    if (reduceMotion) return
    if (typeof Element === 'undefined' || typeof Element.prototype.animate !== 'function') return
    for (const anim of navAnimsRef.current) {
      try { anim.cancel() } catch { /* ignore */ }
    }
    navAnimsRef.current = []
    const run = (key: string, entering: boolean) => {
      const button = navRefs.current[key]
      const icon = button?.querySelector('.mobile-nav-icon') as HTMLElement | null
      if (!icon) return
      const isAiOrb = icon.classList.contains('qq-ai-orb')
      const spring = 'cubic-bezier(0.22, 1.12, 0.36, 1)'
      const push = (anim: Animation | null) => { if (anim) navAnimsRef.current.push(anim) }
      try {
        if (entering) {
          // 与原 motionNavBounce 完全同曲线同节奏的弹跳，改由 WAAPI 在合成线程运行。
          const iconFrames = isAiOrb
            ? [
                { transform: 'scale(0.9) translateY(0)' },
                { transform: 'scale(1.2) translateY(-3px)', offset: 0.38 },
                { transform: 'scale(1.02) translateY(0)', offset: 0.7 },
                { transform: 'scale(1.08) translateY(0)' }
              ]
            : [
                { transform: 'scale(1) translateY(0)' },
                { transform: 'scale(1.14) translateY(-3px)', offset: 0.38 },
                { transform: 'scale(0.96) translateY(0)', offset: 0.7 },
                { transform: 'scale(1) translateY(-1px)' }
              ]
          push(icon.animate(iconFrames, { duration: 420, easing: spring }))
          push(icon.animate(
            [
              { opacity: 0, transform: NAV_HALO_IN },
              { opacity: 1, transform: NAV_HALO_OUT }
            ],
            { duration: 280, easing: spring, pseudoElement: '::before' } as KeyframeAnimationOptions
          ))
        } else {
          const settleFrames = isAiOrb
            ? [{ transform: 'scale(1.08)' }, { transform: 'scale(1)' }]
            : [{ transform: 'translateY(-1px)' }, { transform: 'translateY(0)' }]
          push(icon.animate(settleFrames, { duration: 180, easing: spring }))
          push(icon.animate(
            [
              { opacity: 1, transform: NAV_HALO_OUT },
              { opacity: 0, transform: NAV_HALO_IN }
            ],
            { duration: 220, easing: 'ease', pseudoElement: '::before', fill: 'forwards' } as KeyframeAnimationOptions
          ))
        }
      } catch {
        // 不支持 pseudoElement 的旧内核：直接使用 CSS 终态，功能不受影响
      }
    }
    run(prev, false)
    run(activeKey, true)
    return () => {
      for (const anim of navAnimsRef.current) {
        try { anim.cancel() } catch { /* ignore */ }
      }
      navAnimsRef.current = []
    }
  }, [activeKey, reduceMotion])

  const pressIcon = (key: string, down: boolean) => {
    const icon = navRefs.current[key]?.querySelector('.mobile-nav-icon') as HTMLElement | null
    const svg = icon?.querySelector('svg') as SVGSVGElement | null
    if (!svg) return
    if (down) {
      if (pressAnimRef.current?.key === key) return
      try { pressAnimRef.current?.anim.cancel() } catch { /* ignore */ }
      pressAnimRef.current = null
      if (reduceMotion) return
      try {
        const anim = svg.animate(
          [{ transform: 'scale(1)' }, { transform: 'scale(0.86)' }],
          { duration: 140, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' }
        )
        pressAnimRef.current = { key, anim }
      } catch { /* ignore */ }
    } else {
      if (pressAnimRef.current?.key !== key) return
      try { pressAnimRef.current.anim.cancel() } catch { /* ignore */ }
      pressAnimRef.current = null
      if (reduceMotion) return
      try {
        svg.animate(
          [{ transform: 'scale(0.86)' }, { transform: 'scale(1)' }],
          { duration: 140, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
        )
      } catch { /* ignore */ }
    }
  }

  return (
    <nav className={cn('mobile-nav', aiEnabled && 'with-ai')} aria-label="主导航">
      {tabs.map((tab) => {
        const Icon = tab.icon
        const activeTab = isActive(tab.key)
        return (
          <button
            key={tab.key}
            ref={(el) => { navRefs.current[tab.key] = el }}
            type="button"
            className={cn('mobile-nav-item', tab.ai && 'ai-tab', activeTab && 'active')}
            onPointerDown={() => pressIcon(tab.key, true)}
            onPointerUp={() => pressIcon(tab.key, false)}
            onPointerCancel={() => pressIcon(tab.key, false)}
            onPointerLeave={() => pressIcon(tab.key, false)}
            onClick={() => navigate(tab.page)}
          >
            <span className={cn('mobile-nav-icon', tab.ai && 'qq-ai-orb')}>
              <Icon size={tab.ai ? 21 : 24} />
              {tab.key === 'library' && active > 0 && <em>{active}</em>}
            </span>
            <span>{tab.label}</span>
          </button>
        )
      })}
    </nav>
  )
}
