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

export function MobileNav() {
  const page = useAppStore((s) => s.page)
  const navigate = useAppStore((s) => s.navigate)
  const tasks = useDownloadsStore((s) => s.tasks)
  const aiEnabled = useSettingsStore((s) => s.settings.aiLabEnabled !== false)
  const active = activeDownloadCount(tasks)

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

  return (
    <nav className={cn('mobile-nav', aiEnabled && 'with-ai')} aria-label="主导航">
      {tabs.map((tab) => {
        const Icon = tab.icon
        const activeTab = isActive(tab.key)
        return (
          <button
            key={tab.key}
            type="button"
            className={cn('mobile-nav-item', tab.ai && 'ai-tab', activeTab && 'active')}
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
