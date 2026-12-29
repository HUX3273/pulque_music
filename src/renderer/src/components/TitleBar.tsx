import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, Copy, Minus, Music2, Search, Settings, Square, UserRound, X } from 'lucide-react'
import { useAppStore } from '@/store/app'
import { usePlayerStore } from '@/store/player'
import { toast } from '@/store/toast'
import { Logo } from './Logo'

export function TitleBar() {
  const page = useAppStore((s) => s.page)
  const historyIndex = useAppStore((s) => s.historyIndex)
  const historyLength = useAppStore((s) => s.history.length)
  const back = useAppStore((s) => s.back)
  const forward = useAppStore((s) => s.forward)
  const navigate = useAppStore((s) => s.navigate)
  const openLogin = useAppStore((s) => s.openLogin)
  const currentTrack = usePlayerStore((s) => s.currentTrack)
  const setFullPlayerOpen = usePlayerStore((s) => s.setFullPlayerOpen)
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    window.pulque.window.isMaximized().then(setMaximized).catch(() => undefined)
    return window.pulque.window.onMaximized((v) => setMaximized(v))
  }, [])

  const openSearch = () => {
    if (page.name !== 'search') navigate({ name: 'search' })
    window.setTimeout(() => window.dispatchEvent(new CustomEvent('pulque:focus-search')), 60)
  }

  return (
    <header className="titlebar">
      <div className="titlebar-brand">
        <Logo size={24} />
        <span className="brand-name">谱雀音乐</span>
        <span className="brand-sub">QIYIN MUSIC</span>
      </div>
      <div className="titlebar-nav no-drag">
        <button
          type="button"
          className="titlebar-icon-btn"
          disabled={historyIndex <= 0}
          onClick={back}
          title="后退"
          aria-label="后退"
        >
          <ChevronLeft size={18} />
        </button>
        <button
          type="button"
          className="titlebar-icon-btn"
          disabled={historyIndex >= historyLength - 1}
          onClick={forward}
          title="前进"
          aria-label="前进"
        >
          <ChevronRight size={18} />
        </button>
      </div>
      <div className="titlebar-drag" onDoubleClick={() => window.pulque.window.toggleMaximize()}>
        <button type="button" className="titlebar-search no-drag" onClick={openSearch}>
          <Search size={14} />
          <span>搜索歌曲、歌手、专辑或歌单</span>
          <kbd>Ctrl F</kbd>
        </button>
      </div>
      <div className="titlebar-actions no-drag">
        <button
          type="button"
          className="titlebar-icon-btn"
          onClick={() => {
            if (currentTrack) setFullPlayerOpen(true)
            else toast.info('还没有正在播放的歌曲', '去发现一首好歌吧')
          }}
          title="正在播放"
          aria-label="正在播放"
        >
          <Music2 size={16} />
        </button>
        <button
          type="button"
          className="titlebar-icon-btn titlebar-account-btn"
          onClick={openLogin}
          title="云账号登录"
          aria-label="云账号登录"
        >
          <UserRound size={16} />
        </button>
        <button
          type="button"
          className="titlebar-icon-btn"
          onClick={() => navigate({ name: 'settings' })}
          title="设置"
          aria-label="设置"
        >
          <Settings size={16} />
        </button>
        <div className="window-controls">
          <button
            type="button"
            className="window-btn"
            onClick={() => window.pulque.window.minimize()}
            title="最小化"
            aria-label="最小化"
          >
            <Minus size={16} />
          </button>
          <button
            type="button"
            className="window-btn"
            onClick={() => window.pulque.window.toggleMaximize()}
            title={maximized ? '还原' : '最大化'}
            aria-label={maximized ? '还原' : '最大化'}
          >
            {maximized ? <Copy size={13} /> : <Square size={13} />}
          </button>
          <button
            type="button"
            className="window-btn window-close"
            onClick={() => window.pulque.window.close()}
            title="关闭"
            aria-label="关闭"
          >
            <X size={17} />
          </button>
        </div>
      </div>
    </header>
  )
}
