import { useState } from 'react'
import { QqCalendar, QqChevronLeft, QqDownloadCircle, QqMail, QqMenu, QqNote, QqNoteRing, QqSearch, QqSettings, QqShirt, QqUser } from './QqIcons'
import { useAppStore } from '@/store/app'
import { useSyncStore } from '@/store/sync'
import { usePlayerStore } from '@/store/player'
import { useLibraryStore } from '@/store/library'
import { useDownloadsStore, activeDownloadCount } from '@/store/downloads'
import { Modal } from './Modal'

export function MobileHeader() {
  const page = useAppStore((s) => s.page)
  const historyIndex = useAppStore((s) => s.historyIndex)
  const back = useAppStore((s) => s.back)
  const navigate = useAppStore((s) => s.navigate)
  const openLogin = useAppStore((s) => s.openLogin)
  const status = useSyncStore((s) => s.status)
  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const setFullPlayerOpen = usePlayerStore((s) => s.setFullPlayerOpen)
  const history = useLibraryStore((s) => s.history)
  const tasks = useDownloadsStore((s) => s.tasks)
  const [menuOpen, setMenuOpen] = useState(false)
  const isHome = page.name === 'home'
  const isLibrary = page.name === 'library'
  const isRoot = isHome || isLibrary
  const canBack = !isRoot && historyIndex > 0
  const activeDownloads = activeDownloadCount(tasks)
  const completedDownloads = tasks.filter((t) => t.status === 'completed').length
  const downloadBadge = activeDownloads + completedDownloads

  const openSearch = () => {
    if (page.name !== 'search') navigate({ name: 'search' })
    window.setTimeout(() => window.dispatchEvent(new CustomEvent('pulque:focus-search')), 60)
  }

  if (isHome) {
    return (
      <header className="mobile-header qq-header qq-header-home">
        <button type="button" className="qq-search-pill" onClick={openSearch}>
          <span className="qq-search-avatar"><QqNote size={16} /></span>
          <span className="qq-search-text">搜索歌曲、歌手、歌单</span>
        </button>
        <div className="qq-header-actions">
          <button
            type="button"
            className="qq-head-icon qq-ring-icon"
            onClick={() => (currentTrack ? setFullPlayerOpen(true) : openSearch())}
            aria-label="正在播放"
            title={currentTrack ? '正在播放' : '搜索歌曲'}
          >
            <QqNoteRing size={22} />
            {currentTrack && <i className="qq-head-live" />}
          </button>
          <button
            type="button"
            className="qq-head-icon qq-ring-icon"
            onClick={() => navigate({ name: 'downloads' })}
            aria-label="下载管理"
            title="下载管理"
          >
            <QqDownloadCircle size={22} />
            {activeDownloads > 0 && <em className="qq-icon-badge green">{Math.min(99, activeDownloads)}</em>}
          </button>
        </div>
      </header>
    )
  }

  if (isLibrary) {
    return (
      <>
        <header className="mobile-header qq-header qq-header-mine">
          <button type="button" className="qq-search-pill" onClick={openSearch}>
            <span className="qq-search-avatar"><QqNote size={16} /></span>
            <span className="qq-search-text">搜索歌曲、歌手、歌单</span>
          </button>
          <div className="qq-header-actions">
            <button
              type="button"
              className="qq-head-icon"
              onClick={() => navigate({ name: 'history' })}
              aria-label="最近播放"
              title="最近播放"
            >
              <QqCalendar size={22} />
              {history.length > 0 && <i className="qq-red-dot" />}
            </button>
            <button
              type="button"
              className="qq-head-icon"
              onClick={() => navigate({ name: 'settings' })}
              aria-label="主题与外观"
              title="主题与外观"
            >
              <QqShirt size={21} />
            </button>
            <button
              type="button"
              className="qq-head-icon"
              onClick={() => navigate({ name: 'downloads' })}
              aria-label="下载管理"
              title="下载管理"
            >
              <QqMail size={21} />
              {downloadBadge > 0 && <em className="qq-icon-badge">{Math.min(99, downloadBadge)}</em>}
            </button>
            <button type="button" className="qq-head-icon" onClick={() => setMenuOpen(true)} aria-label="更多" title="更多">
              <QqMenu size={22} />
            </button>
          </div>
        </header>
        <Modal open={menuOpen} onClose={() => setMenuOpen(false)} title="更多" width={380}>
          <div className="qq-menu-list">
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false)
                window.setTimeout(() => window.dispatchEvent(new CustomEvent('pulque:open-update')), 60)
              }}
            >
              检查更新
            </button>
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false)
                navigate({ name: 'settings' })
              }}
            >
              设置
            </button>
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false)
                openLogin()
              }}
            >
              {status?.configured ? '云账号管理' : '登录云账号'}
            </button>
          </div>
        </Modal>
      </>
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
