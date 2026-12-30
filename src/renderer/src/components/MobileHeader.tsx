import { QqChevronLeft, QqNote, QqNoteRing, QqSearch, QqSettings, QqUser } from './QqIcons'
import { useAppStore } from '@/store/app'
import { useSyncStore } from '@/store/sync'
import { usePlayerStore } from '@/store/player'

export function MobileHeader() {
  const page = useAppStore((s) => s.page)
  const historyIndex = useAppStore((s) => s.historyIndex)
  const back = useAppStore((s) => s.back)
  const navigate = useAppStore((s) => s.navigate)
  const openLogin = useAppStore((s) => s.openLogin)
  const status = useSyncStore((s) => s.status)
  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const setFullPlayerOpen = usePlayerStore((s) => s.setFullPlayerOpen)
  const homeTab = useAppStore((s) => s.homeTab)
  const isHome = page.name === 'home'
  const isLibrary = page.name === 'library'
  const isRoot = isHome || isLibrary
  const canBack = !isRoot && historyIndex > 0
  const isListenTab = isHome && homeTab === '听书'

  const openSearch = () => {
    if (page.name !== 'search') navigate({ name: 'search' })
    window.setTimeout(() => window.dispatchEvent(new CustomEvent('pulque:focus-search')), 60)
  }

  if (isHome || isLibrary) {
    return (
      <header className={`mobile-header qq-header ${isHome ? 'qq-header-home' : 'qq-header-mine'}`}>
        <button type="button" className="qq-search-pill" onClick={openSearch}>
          <span className="qq-search-avatar"><QqNote size={16} /></span>
          <span className="qq-search-text">搜索歌曲、歌手、歌单</span>
        </button>
        <div className="qq-header-actions">
          {isListenTab ? (
            <button
              type="button"
              className="qq-header-cat-pill"
              onClick={() => window.dispatchEvent(new CustomEvent('pulque:listen-category'))}
            >
              分类
            </button>
          ) : (
            <button
              type="button"
              className="qq-head-icon"
              onClick={() => navigate({ name: 'settings' })}
              aria-label="设置"
              title="设置"
            >
              <QqSettings size={23} />
            </button>
          )}
        </div>
      </header>
    )
  }

  return (
    <header className="mobile-header subpage">
      <div className="mobile-header-left">
        {canBack ? (
          <button type="button" className="mobile-header-back" onClick={back} aria-label="返回">
            <QqChevronLeft size={24} />
          </button>
        ) : (
          <button type="button" className="mobile-header-back" onClick={() => navigate({ name: 'home' })} aria-label="首页">
            <QqChevronLeft size={24} />
          </button>
        )}
      </div>
      <button type="button" className="mobile-header-search" onClick={openSearch}>
        <QqSearch size={16} />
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
            <QqNoteRing size={20} />
          </button>
        )}
        <button
          type="button"
          className={status?.configured ? 'mobile-header-icon logged' : 'mobile-header-icon'}
          onClick={openLogin}
          aria-label="账号"
        >
          <QqUser size={19} />
        </button>
        <button
          type="button"
          className="mobile-header-icon"
          onClick={() => navigate({ name: 'settings' })}
          aria-label="设置"
        >
          <QqSettings size={19} />
        </button>
      </div>
    </header>
  )
}
