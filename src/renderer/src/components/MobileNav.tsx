import { Home, UserRound } from 'lucide-react'
import { useAppStore, type Page } from '@/store/app'
import { activeDownloadCount, useDownloadsStore } from '@/store/downloads'
import { cn } from '@/lib/utils'

const TABS: { key: string; label: string; icon: typeof Home; page: Page }[] = [
  { key: 'home', label: '首页', icon: Home, page: { name: 'home' } },
  { key: 'library', label: '我的', icon: UserRound, page: { name: 'library' } }
]

export function MobileNav() {
  const page = useAppStore((s) => s.page)
  const navigate = useAppStore((s) => s.navigate)
  const tasks = useDownloadsStore((s) => s.tasks)
  const active = activeDownloadCount(tasks)

  const isActive = (key: string) => {
    if (key === 'home') return page.name === 'home' || page.name === 'search'
    if (key === 'library') {
      return ['library', 'playlists', 'user-playlist', 'liked', 'history', 'local', 'downloads', 'settings', 'charts', 'square'].includes(page.name)
    }
    return false
  }

  return (
    <nav className="mobile-nav" aria-label="主导航">
      {TABS.map((tab) => {
        const Icon = tab.icon
        const activeTab = isActive(tab.key)
        return (
          <button
            key={tab.key}
            type="button"
            className={cn('mobile-nav-item', activeTab && 'active')}
            onClick={() => navigate(tab.page)}
          >
            <span className="mobile-nav-icon">
              <Icon size={24} strokeWidth={activeTab ? 2.4 : 1.8} fill={activeTab && tab.key === 'home' ? 'currentColor' : 'none'} />
              {tab.key === 'library' && active > 0 && <em>{active}</em>}
            </span>
            <span>{tab.label}</span>
          </button>
        )
      })}
    </nav>
  )
}
