import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { useSettingsStore } from './store/settings'
import { useLibraryStore } from './store/library'
import { usePlayerStore } from './store/player'
import { useDownloadsStore } from './store/downloads'
import { hydrateLyricsCache } from './store/lyrics'
import { applyAppearance } from './lib/appearance'
import { initFavoriteAutoDownload } from './lib/favoriteAutoDownload'
import './styles/index.css'

async function boot(): Promise<void> {
  try {
    const [settingsData, libraryData, playerData] = await Promise.all([
      window.pulque.store.get('settings'),
      window.pulque.store.get('library'),
      window.pulque.store.get('player'),
      (window.pulque.api as any).hydrateCache?.().catch(() => undefined),
      hydrateLyricsCache().catch(() => undefined)
    ])
    useSettingsStore.getState().hydrate(settingsData)
    applyAppearance(useSettingsStore.getState().settings)
    useLibraryStore.getState().hydrate(libraryData)
    usePlayerStore.getState().hydrate(playerData, settingsData || {})
    await useDownloadsStore.getState().hydrate()
    await initFavoriteAutoDownload()
  } catch (err) {
    console.error('Boot hydration failed', err)
  }
  const container = document.getElementById('root')
  if (!container) return
  createRoot(container).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  )
}

boot()
