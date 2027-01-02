import { create } from 'zustand'
import type { ReactNode } from 'react'
import type { ApiSource, Track } from '@shared/types'
import { isRecentFavoriteAction } from '@/lib/favoriteGuard'

export type Page =
  | { name: 'home' }
  | { name: 'library' }
  | { name: 'ai-lab' }
  | { name: 'search'; query?: string; source?: ApiSource }
  | { name: 'playlist'; id: string; kind: 'online' | 'chart'; title?: string; cover?: string | null }
  | { name: 'charts' }
  | { name: 'square' }
  | { name: 'playlists' }
  | { name: 'user-playlist'; id: string }
  | { name: 'liked' }
  | { name: 'history' }
  | { name: 'local' }
  | { name: 'cloud-library' }
  | { name: 'downloads' }
  | { name: 'settings'; sub?: 'profile' }
  | { name: 'artist'; id: string; title?: string; artistName?: string }
  | { name: 'album'; id: string; title?: string }

export interface MenuItem {
  id?: string
  label?: string
  /** 功能分类小标题；设置后该项作为分组标签渲染，不响应点击 */
  heading?: string
  icon?: ReactNode
  danger?: boolean
  disabled?: boolean
  separator?: boolean
  right?: string
  active?: boolean
  onClick?: () => void
}

export interface ContextMenuState {
  x: number
  y: number
  items: MenuItem[]
  header?: { title: string; subtitle?: string; cover?: string | null }
}

export interface DownloadDialogState {
  tracks: Track[]
  title?: string
  /** 手动换源后选择用新音源下载并替换旧本地文件 */
  replaceLocalPath?: string
  replaceLocalName?: string
  replaceLocalTrackId?: string
}

interface AppState {
  page: Page
  history: Page[]
  historyIndex: number
  navigate: (page: Page, options?: { replace?: boolean }) => void
  back: () => void
  forward: () => void
  contextMenu: ContextMenuState | null
  openContextMenu: (menu: ContextMenuState) => void
  closeContextMenu: () => void
  downloadDialog: DownloadDialogState | null
  openDownloadDialog: (tracks: Track[], title?: string, options?: { replaceLocalPath?: string; replaceLocalName?: string; replaceLocalTrackId?: string }) => void
  closeDownloadDialog: () => void
  addToPlaylistTarget: Track[] | null
  openAddToPlaylist: (tracks: Track[]) => void
  closeAddToPlaylist: () => void
  commentsTarget: Track | null
  openComments: (track: Track) => void
  closeComments: () => void
  loginOpen: boolean
  openLogin: () => void
  closeLogin: () => void
  lyricMatchTrack: Track | null
  openLyricMatch: (track: Track) => void
  closeLyricMatch: () => void
  homeTab: string
  setHomeTab: (tab: string) => void
}

function pageKey(page: Page): string {
  return JSON.stringify(page)
}

export const useAppStore = create<AppState>((set, get) => ({
  page: { name: 'home' },
  history: [{ name: 'home' }],
  historyIndex: 0,
  navigate: (page, options) => {
    const state = get()
    const current = state.history[state.historyIndex]
    if (current && pageKey(current) === pageKey(page)) return
    if (options?.replace) {
      const history = [...state.history]
      history[state.historyIndex] = page
      set({ page, history })
      return
    }
    const history = [...state.history.slice(0, state.historyIndex + 1), page].slice(-60)
    set({ page, history, historyIndex: history.length - 1 })
  },
  back: () => {
    const state = get()
    if (state.historyIndex <= 0) return
    const idx = state.historyIndex - 1
    set({ historyIndex: idx, page: state.history[idx] })
  },
  forward: () => {
    const state = get()
    if (state.historyIndex >= state.history.length - 1) return
    const idx = state.historyIndex + 1
    set({ historyIndex: idx, page: state.history[idx] })
  },
  contextMenu: null,
  openContextMenu: (menu) => set({ contextMenu: menu }),
  closeContextMenu: () => set({ contextMenu: null }),
  downloadDialog: null,
  openDownloadDialog: (tracks, title, options) => {
    if (!tracks.length) return
    // 收藏动作后的幽灵点击不应打开下载对话框（详见 favoriteGuard.ts）
    if (isRecentFavoriteAction()) return
    set({
      downloadDialog: {
        tracks,
        title,
        ...(options?.replaceLocalPath
          ? {
              replaceLocalPath: options.replaceLocalPath,
              replaceLocalName: options.replaceLocalName,
              replaceLocalTrackId: options.replaceLocalTrackId
            }
          : {})
      }
    })
  },
  closeDownloadDialog: () => set({ downloadDialog: null }),
  addToPlaylistTarget: null,
  openAddToPlaylist: (tracks) => {
    if (!tracks.length) return
    set({ addToPlaylistTarget: tracks })
  },
  closeAddToPlaylist: () => set({ addToPlaylistTarget: null }),
  commentsTarget: null,
  openComments: (track) => set({ commentsTarget: track }),
  closeComments: () => set({ commentsTarget: null }),
  loginOpen: false,
  openLogin: () => set({ loginOpen: true }),
  closeLogin: () => set({ loginOpen: false }),
  lyricMatchTrack: null,
  openLyricMatch: (track) => set({ lyricMatchTrack: track }),
  closeLyricMatch: () => set({ lyricMatchTrack: null }),
  homeTab: '推荐',
  setHomeTab: (tab) => set({ homeTab: tab })
}))
