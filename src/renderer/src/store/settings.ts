import { create } from 'zustand'
import type { Settings } from '@shared/types'
import { useLibraryStore } from './library'

export const DEFAULT_SETTINGS: Settings = {
  downloadDir: '',
  defaultQuality: 320,
  playQuality: 320,
  downloadConcurrency: 2,
  embedCover: true,
  embedLyrics: true,
  saveLrcFile: false,
  closeToTray: true,
  autoPlayNext: true,
  preferLocal: true,
  theme: 'dark',
  accent: 'jade',
  desktopLyricVisible: false,
  desktopLyricLocked: false,
  desktopLyricFontSize: 34,
  desktopLyricColor: '#ffffff',
  desktopLyricOpacity: 0.92,
  desktopLyricShowTranslation: true,
  apiBase: 'https://otter-music.pages.dev',
  showRightPanel: true,
  reduceMotion: false,
  autoResumeDownloads: true,
  downloadsShowCompleted: true,
  avatar: '',
  displayName: '',
  lyricsFontSize: 21,
  lyricsAutoScroll: true,
  lyricColor: '#ffffff',
  playerBgEffect: 'off',
  audioEffect: 'off',
  enabledSources: { netease: true, joox: true, flac: true, musicfree: true },
  musicFreeUrl: 'https://moro.cn.mt/plugins/index.json',
  aiLabEnabled: true,
  aiBaseUrl: 'https://opencode.ai/zen/v1',
  aiApiKey: 'public',
  aiModel: 'nemotron-3.5-lightning-free'
}

interface SettingsState {
  settings: Settings
  hydrated: boolean
  hydrate: (s: Partial<Settings> | null) => void
  update: (patch: Partial<Settings>) => void
  applyRemote: (patch: Partial<Settings>) => void
  reset: () => void
}

let persistTimer: ReturnType<typeof setTimeout> | null = null

function persist(settings: Settings): void {
  if (persistTimer) clearTimeout(persistTimer)
  persistTimer = setTimeout(() => {
    persistTimer = null
    window.pulque.store.set('settings', settings).catch(() => undefined)
  }, 120)
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  settings: { ...DEFAULT_SETTINGS },
  hydrated: false,
  hydrate: (s) => {
    // 背景动效候选暂时下线：旧版本本地配置或云端同步值一律归一为无特效
    set({ settings: { ...DEFAULT_SETTINGS, ...(s || {}), playerBgEffect: 'off' }, hydrated: true })
  },
  update: (patch) => {
    const next = { ...get().settings, ...patch }
    set({ settings: next })
    persist(next)
    try {
      useLibraryStore.getState().touchSettings()
    } catch {
      // ignore during early boot
    }
  },
  applyRemote: (patch) => {
    const next = { ...get().settings, ...patch, playerBgEffect: 'off' }
    set({ settings: next })
    persist(next)
  },
  reset: () => {
    const next = { ...DEFAULT_SETTINGS, downloadDir: get().settings.downloadDir }
    set({ settings: next })
    persist(next)
    try {
      useLibraryStore.getState().touchSettings()
    } catch {
      // ignore
    }
  }
}))
