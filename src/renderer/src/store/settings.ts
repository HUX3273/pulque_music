import { create } from 'zustand'
import type { Settings } from '@shared/types'
import { DEFAULT_AI_MODEL, normalizeAiModelSelection } from '@shared/aiModels'
import { useLibraryStore } from './library'
import { DEFAULT_PLAYER_BG_EFFECT, normalizePlayerBgEffect } from '@/lib/playerBgEffects'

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
  playerBgEffect: DEFAULT_PLAYER_BG_EFFECT,
  audioEffect: 'off',
  enabledSources: { netease: true, joox: true, flac: true, musicfree: true },
  musicFreeUrl: 'https://moro.cn.mt/plugins/index.json',
  aiLabEnabled: true,
  aiBaseUrl: 'https://opencode.ai/zen/v1',
  aiApiKey: 'public',
  aiModel: DEFAULT_AI_MODEL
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
const BG_FX_MIGRATION_KEY = 'pulque.player_bg_fx.v180'

/** 1.7.23–1.7.24 曾强制把所有用户归一为 off；升级 1.8.0 后首次启动恢复默认流光极光，之后尊重用户选择。 */
function migrateStoredBgEffect(value?: string | null): Settings['playerBgEffect'] {
  try {
    if (typeof localStorage !== 'undefined' && !localStorage.getItem(BG_FX_MIGRATION_KEY)) {
      localStorage.setItem(BG_FX_MIGRATION_KEY, '1')
      if (!value || value === 'off') return DEFAULT_PLAYER_BG_EFFECT
    }
  } catch {
    // 存储不可用时按传入值归一
  }
  return normalizePlayerBgEffect(value)
}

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
    const merged = { ...DEFAULT_SETTINGS, ...(s || {}) }
    set({
      settings: {
        ...merged,
        aiModel: normalizeAiModelSelection(merged.aiModel),
        playerBgEffect: migrateStoredBgEffect(merged.playerBgEffect)
      },
      hydrated: true
    })
  },
  update: (patch) => {
    const next = { ...get().settings, ...patch }
    if (patch.playerBgEffect !== undefined) next.playerBgEffect = normalizePlayerBgEffect(patch.playerBgEffect)
    if (patch.aiModel !== undefined) next.aiModel = normalizeAiModelSelection(patch.aiModel)
    set({ settings: next })
    persist(next)
    try {
      useLibraryStore.getState().touchSettings()
    } catch {
      // ignore during early boot
    }
  },
  applyRemote: (patch) => {
    const next = { ...get().settings, ...patch }
    if (patch.playerBgEffect !== undefined) next.playerBgEffect = normalizePlayerBgEffect(patch.playerBgEffect)
    if (patch.aiModel !== undefined) next.aiModel = normalizeAiModelSelection(patch.aiModel)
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
