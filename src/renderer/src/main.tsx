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

/**
 * 秒开策略：
 * 1. 先把 React 壳渲染出来（安卓端 shim 用 localStorage 镜像同步返回 store 数据，hydrate 只需一个微任务）；
 * 2. 设置/曲库/播放状态立即恢复；
 * 3. 歌词缓存、接口缓存、下载列表和 WiFi 收藏自动下载等重型初始化推迟到首帧之后，不再阻塞首屏。
 */
function scheduleAfterPaint(task: () => void): void {
  const w = window as any
  if (typeof w.requestIdleCallback === 'function') {
    w.requestIdleCallback(task, { timeout: 600 })
  } else {
    window.setTimeout(task, 0)
  }
}

// 歌词缓存恢复尽早启动（不阻塞首屏渲染），确保用户点开播放页/桌面歌词之前持久化歌词已就绪，
// 不会因为首帧后才读缓存而误判未命中并重新联网拉取。
void hydrateLyricsCache().catch(() => undefined)

const container = document.getElementById('root')
if (container) {
  createRoot(container).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  )

  void (async () => {
    try {
      const [settingsData, libraryData, playerData] = await Promise.all([
        window.pulque.store.get('settings'),
        window.pulque.store.get('library'),
        window.pulque.store.get('player')
      ])
      useSettingsStore.getState().hydrate(settingsData)
      applyAppearance(useSettingsStore.getState().settings)
      useLibraryStore.getState().hydrate(libraryData)
      usePlayerStore.getState().hydrate(playerData, settingsData || {})
    } catch (err) {
      console.error('Boot hydration failed', err)
    }

    scheduleAfterPaint(() => {
      ;(window.pulque.api as any).hydrateCache?.().catch(() => undefined)
      useDownloadsStore
        .getState()
        .hydrate()
        .catch(() => undefined)
        .then(() => initFavoriteAutoDownload())
        .catch(() => undefined)
    })
  })()
}
