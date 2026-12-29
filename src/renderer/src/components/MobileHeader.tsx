import { ChevronLeft, Music2, Search, Settings, UserRound } from 'lucide-react'
import { useAppStore } from '@/store/app'
import { useSyncStore } from '@/store/sync'
import { usePlayerStore } from '@/store/player'
import { Logo } from './Logo'

export function MobileHeader() {
  const page = useAppStore((s) => s.page)
  const historyIndex = useAppStore((s) => s.historyIndex)
  const back = useAppStore((s) => s.back)
  const navigate = useAppStore((s) => s.navigate)
  const openLogin = useAppStore((s) => s.openLogin)
  const status = useSyncStore((s) => s.status)
  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const setFullPlayerOpen = usePlayerStore((s) => s.setFullPlayerOpen)
  const isRoot = page.name === 'home' || page.name === 'search' || page.name === 'library'
  const canBack = !isRoot && historyIndex > 0

  const openSearch = () => {
    if (page.name !== 'search') navigate({ name: 'search' })
    window.setTimeout(() => window.dispatchEvent(new CustomEvent('pulque:focus-search')), 60)
  }

  return (
    <header className="mobile-header">
      <div className="mobile-header-left">
        {canBack ? (
          <button type="button" className="mobile-header-back" onClick={back} aria-label="返回">
            <ChevronLeft size={24} />
          </button>
        ) : (
          <div className="mobile-header-brand">
            <Logo size={28} />
            <span>谱雀</span>
          </div>
        )}
      </div>
      <button type="button" className="mobile-header-search" onClick={openSearch}>
        <Search size={16} />
        <span>搜索歌曲、歌手、歌单</span>
      </button>
      <div className="mobile-header-actions">
        {currentTrack && (
          <button
            type="button"
            className="mobile-header-icon now-playing"
            onClick={() => setFullPlayerOpen(true)}
            aria-label="正在播放"
          >
            <Music2 size={19} />
          </button>
        )}
        <button
          type="button"
          className={status?.configured ? 'mobile-header-icon logged' : 'mobile-header-icon'}
          onClick={openLogin}
          aria-label="账号"
        >
          <UserRound size={19} />
        </button>
        <button
          type="button"
          className="mobile-header-icon"
          onClick={() => navigate({ name: 'settings' })}
          aria-label="设置"
        >
          <Settings size={19} />
        </button>
      </div>
    </header>
  )
}
