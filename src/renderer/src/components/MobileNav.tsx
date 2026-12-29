import { Compass, Library, Search } from 'lucide-react'
import { useAppStore, type Page } from '@/store/app'
import { activeDownloadCount, useDownloadsStore } from '@/store/downloads'
import { cn } from '@/lib/utils'

const TABS: { key: string; label: string; icon: typeof Compass; page: Page }[] = [
  { key: 'home', label: '发现', icon: Compass, page: { name: 'home' } },
  { key: 'search', label: '搜索', icon: Search, page: { name: 'search' } },
  { key: 'library', label: '我的', icon: Library, page: { name: 'library' } }
]

export function MobileNav() {
  const page = useAppStore((s) => s.page)
  const navigate = useAppStore((s) => s.navigate)
  const tasks = useDownloadsStore((s) => s.tasks)
  const active = activeDownloadCount(tasks)

  const isActive = (key: string) => {
    if (key === 'home') return page.name === 'home'
    if (key === 'search') return page.name === 'search'
    if (key === 'library') {
      return ['library', 'playlists', 'user-playlist', 'liked', 'history', 'local', 'downloads', 'settings', 'charts', 'square'].includes(page.name)
    }
    return false
  }

  return (
    <nav className="mobile-nav" aria-label="主导航">
      {TABS.map((tab) => {
        const Icon = tab.icon
        return (
          <button
            key={tab.key}
            type="button"
            className={cn('mobile-nav-item', isActive(tab.key) && 'active')}
            onClick={() => navigate(tab.page)}
          >
            <span className="mobile-nav-icon">
              <Icon size={22} strokeWidth={1.9} />
              {tab.key === 'library' && active > 0 && <em>{active}</em>}
            </span>
            <span>{tab.label}</span>
          </button>
        )
      })}
    </nav>
  )
}
