import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  protocol,
  screen,
  shell,
  Tray
} from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import type {
  BackupData,
  DesktopLyricPayload,
  DownloadQuality,
  PlayerSyncPayload,
  Settings,
  Track
} from '@shared/types'
import { JsonStore } from './store'
import { MusicApi } from './api'
import { DEFAULT_AI_MODEL } from '@shared/aiModels'
import { DownloadManager } from './downloader'
import { LocalLibrary } from './local'
import { registerPulqueProtocol } from './media'
import { SyncService } from './sync'
import { CloudMusicService } from './cloudMusic'
import { CoverDiskCache } from './coverCache'

if (process.env.QIYIN_USER_DATA) {
  try {
    app.setPath('userData', path.resolve(process.env.QIYIN_USER_DATA))
  } catch {
    // ignore
  }
} else {
  try {
    const newDir = app.getPath('userData')
    const oldDir = path.join(app.getPath('appData'), 'qiyin-music')
    const marker = path.join(newDir, '.migrated-from-qiyin')
    const oldHasData = fs.existsSync(path.join(oldDir, 'settings.json')) || fs.existsSync(path.join(oldDir, 'library.json'))
    const newHasData = fs.existsSync(path.join(newDir, 'library.json')) || fs.existsSync(path.join(newDir, 'syncSecrets.json'))
    if (!fs.existsSync(marker) && oldHasData && !newHasData) {
      fs.mkdirSync(newDir, { recursive: true })
      fs.cpSync(oldDir, newDir, { recursive: true, force: true })
      fs.writeFileSync(marker, new Date().toISOString())
    }
  } catch {
    // ignore
  }
}

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
app.commandLine.appendSwitch('disable-features', 'HardwareMediaKeyHandling')

const protocolPrivileges = {
  standard: true,
  secure: true,
  supportFetchAPI: true,
  corsEnabled: true,
  stream: true,
  bypassCSP: true
}
protocol.registerSchemesAsPrivileged([
  { scheme: 'pulque', privileges: protocolPrivileges },
  { scheme: 'qiyin', privileges: protocolPrivileges }
])

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
}

let mainWindow: BrowserWindow | null = null
let lyricWindow: BrowserWindow | null = null
let tray: Tray | null = null
let store: JsonStore
let api: MusicApi
let downloads: DownloadManager
let localLib: LocalLibrary
let coverCache: CoverDiskCache
let syncService: SyncService
let cloudMusicService: CloudMusicService
let settings: Settings
let isQuitting = false
let windowSaveTimer: NodeJS.Timeout | null = null
let lyricSaveTimer: NodeJS.Timeout | null = null

let playerSync: PlayerSyncPayload = { isPlaying: false, canNext: false, canPrev: false }
let lyricState: DesktopLyricPayload = {
  visible: false,
  locked: false,
  playing: false,
  current: 'PQ音乐 · 让每一首歌都有归处',
  next: '在搜索页找到喜欢的歌，点击播放',
  translation: '',
  fontSize: 34,
  color: '#ffffff',
  opacity: 0.92,
  showTranslation: true
}

function defaultSettings(): Settings {
  return {
    downloadDir: path.join(app.getPath('music'), 'PQ音乐'),
    defaultQuality: 320,
    playQuality: 320,
    downloadConcurrency: 5,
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
    lyricsFontSize: 21,
    lyricsAutoScroll: true,
    lyricColor: '#ffffff',
    playerBgEffect: 'aurora'
  }
}

function loadSettings(): Settings {
  const defaults = defaultSettings()
  const saved = store.get<Partial<Settings>>('settings', {})
  const merged: Settings = { ...defaults, ...(saved || {}) }
  if (!merged.downloadDir) merged.downloadDir = defaults.downloadDir
  try {
    fs.mkdirSync(merged.downloadDir, { recursive: true })
  } catch {
    merged.downloadDir = defaults.downloadDir
    try {
      fs.mkdirSync(merged.downloadDir, { recursive: true })
    } catch {
      // ignore
    }
  }
  return merged
}

function resourcePath(...parts: string[]): string {
  return path.join(app.getAppPath(), 'resources', ...parts)
}

function preloadPath(): string {
  return path.join(__dirname, '../preload/index.js')
}

function rendererUrl(page: 'index' | 'desktop-lyric'): string {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    return page === 'index' ? devUrl : `${devUrl}/desktop-lyric.html`
  }
  return path.join(__dirname, `../renderer/${page}.html`)
}

function loadPage(win: BrowserWindow, page: 'index' | 'desktop-lyric'): void {
  const target = rendererUrl(page)
  if (target.startsWith('http')) {
    win.loadURL(target)
  } else {
    win.loadFile(target)
  }
}

function loadWindowState(): { x?: number; y?: number; width: number; height: number; maximized?: boolean } {
  const fallback = { width: 1440, height: 900 }
  try {
    const saved = store.get<any>('window', null)
    if (!saved || typeof saved.width !== 'number' || typeof saved.height !== 'number') return fallback
    const width = Math.max(1120, Math.min(3200, saved.width))
    const height = Math.max(720, Math.min(2000, saved.height))
    const displays = screen.getAllDisplays()
    const visible = displays.some((d) => {
      const a = d.workArea
      return (
        typeof saved.x === 'number' &&
        typeof saved.y === 'number' &&
        saved.x + width > a.x + 80 &&
        saved.x < a.x + a.width - 80 &&
        saved.y + height > a.y + 40 &&
        saved.y < a.y + a.height - 40
      )
    })
    return visible
      ? { x: saved.x, y: saved.y, width, height, maximized: Boolean(saved.maximized) }
      : { width, height, maximized: Boolean(saved.maximized) }
  } catch {
    return fallback
  }
}

function saveWindowState(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  try {
    const maximized = mainWindow.isMaximized()
    const bounds = maximized ? mainWindow.getNormalBounds() : mainWindow.getBounds()
    store.set('window', { ...bounds, maximized })
  } catch {
    // ignore
  }
}

function scheduleWindowSave(): void {
  if (windowSaveTimer) clearTimeout(windowSaveTimer)
  windowSaveTimer = setTimeout(() => {
    windowSaveTimer = null
    saveWindowState()
  }, 400)
}

function appIconPath(): string {
  if (nativeTheme.shouldUseDarkColors) {
    const dark = resourcePath('icon-dark.png')
    if (fs.existsSync(dark)) return dark
  }
  return resourcePath('icon.png')
}

function createMainWindow(): void {
  const state = loadWindowState()
  mainWindow = new BrowserWindow({
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    minWidth: 1120,
    minHeight: 720,
    frame: false,
    show: false,
    backgroundColor: '#0a0d12',
    title: 'PQ音乐',
    icon: appIconPath(),
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: false,
      webSecurity: true
    }
  })
  mainWindow.setMenuBarVisibility(false)
  if (state.maximized) mainWindow.maximize()

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show()
    updateThumbar()
  })
  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send('window:maximized', true)
    scheduleWindowSave()
  })
  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send('window:maximized', false)
    scheduleWindowSave()
  })
  mainWindow.on('resize', scheduleWindowSave)
  mainWindow.on('move', scheduleWindowSave)
  mainWindow.on('close', (event) => {
    saveWindowState()
    if (!isQuitting && settings.closeToTray) {
      event.preventDefault()
      mainWindow?.hide()
      return
    }
    if (!isQuitting) {
      isQuitting = true
      app.quit()
    }
  })
  mainWindow.on('closed', () => {
    mainWindow = null
  })
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => undefined)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    if (devUrl && url.startsWith(devUrl)) return
    if (url.startsWith('file://')) return
    event.preventDefault()
  })
  loadPage(mainWindow, 'index')
}

function defaultLyricBounds(): { x: number; y: number; width: number; height: number } {
  const display = screen.getPrimaryDisplay()
  const area = display.workArea
  const width = 920
  const height = 170
  return {
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + area.height - height - 110),
    width,
    height
  }
}

function createLyricWindow(): BrowserWindow {
  if (lyricWindow && !lyricWindow.isDestroyed()) return lyricWindow
  let bounds = defaultLyricBounds()
  try {
    const saved = store.get<any>('lyricWindow', null)
    if (saved && typeof saved.x === 'number' && typeof saved.y === 'number') {
      bounds = { ...bounds, x: saved.x, y: saved.y }
    }
  } catch {
    // ignore
  }
  lyricWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    show: false,
    focusable: true,
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false
    }
  })
  lyricWindow.setAlwaysOnTop(true, 'screen-saver')
  try {
    lyricWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  } catch {
    // ignore
  }
  lyricWindow.on('move', () => {
    if (lyricSaveTimer) clearTimeout(lyricSaveTimer)
    lyricSaveTimer = setTimeout(() => {
      lyricSaveTimer = null
      if (lyricWindow && !lyricWindow.isDestroyed()) {
        const b = lyricWindow.getBounds()
        store.set('lyricWindow', { x: b.x, y: b.y, width: b.width, height: b.height })
      }
    }, 400)
  })
  lyricWindow.on('closed', () => {
    lyricWindow = null
    if (lyricState.visible) {
      lyricState.visible = false
      mainWindow?.webContents.send('lyrics:visible-changed', false)
      rebuildTrayMenu()
    }
  })
  lyricWindow.webContents.on('did-finish-load', () => {
    sendLyricState()
    applyLyricLock(lyricState.locked, false)
  })
  lyricWindow.once('ready-to-show', () => {
    if (lyricState.visible) lyricWindow?.showInactive()
  })
  loadPage(lyricWindow, 'desktop-lyric')
  return lyricWindow
}

function sendLyricState(): void {
  if (lyricWindow && !lyricWindow.isDestroyed()) {
    lyricWindow.webContents.send('desktop-lyric:state', lyricState)
  }
}

function applyLyricVisibility(visible: boolean): void {
  lyricState.visible = visible
  if (visible) {
    const win = createLyricWindow()
    win.showInactive()
    win.setAlwaysOnTop(true, 'screen-saver')
    sendLyricState()
  } else {
    lyricWindow?.hide()
  }
  mainWindow?.webContents.send('lyrics:visible-changed', visible)
  rebuildTrayMenu()
}

function applyLyricLock(locked: boolean, notifyMain = true): void {
  lyricState.locked = locked
  if (lyricWindow && !lyricWindow.isDestroyed()) {
    try {
      lyricWindow.setIgnoreMouseEvents(locked, { forward: true })
    } catch {
      // ignore
    }
  }
  sendLyricState()
  if (notifyMain) mainWindow?.webContents.send('lyrics:lock-changed', locked)
  rebuildTrayMenu()
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function toggleMainWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused()) {
    mainWindow.hide()
  } else {
    showMainWindow()
  }
}

function sendPlayerCommand(command: string): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('player:command', command)
  }
}

function thumbIcon(name: string): Electron.NativeImage {
  const file = resourcePath(name)
  try {
    if (fs.existsSync(file)) {
      return nativeImage.createFromPath(file).resize({ width: 16, height: 16 })
    }
  } catch {
    // ignore
  }
  return nativeImage.createEmpty()
}

function updateThumbar(): void {
  if (!mainWindow || mainWindow.isDestroyed() || process.platform !== 'win32') return
  try {
    const playIcon = thumbIcon(playerSync.isPlaying ? 'thumb-pause.png' : 'thumb-play.png')
    const prevIcon = thumbIcon('thumb-prev.png')
    const nextIcon = thumbIcon('thumb-next.png')
    if (playIcon.isEmpty() || prevIcon.isEmpty() || nextIcon.isEmpty()) return
    mainWindow.setThumbarButtons([
      { tooltip: '上一首', icon: prevIcon, click: () => sendPlayerCommand('prev') },
      {
        tooltip: playerSync.isPlaying ? '暂停' : '播放',
        icon: playIcon,
        click: () => sendPlayerCommand('play-pause')
      },
      { tooltip: '下一首', icon: nextIcon, click: () => sendPlayerCommand('next') }
    ])
  } catch {
    // ignore
  }
}

function rebuildTrayMenu(): void {
  if (!tray) return
  const menu = Menu.buildFromTemplate([
    {
      label: mainWindow?.isVisible() ? '隐藏主窗口' : '显示主窗口',
      click: () => toggleMainWindow()
    },
    { type: 'separator' },
    {
      label: playerSync.isPlaying ? '暂停' : '播放',
      click: () => sendPlayerCommand('play-pause')
    },
    { label: '上一首', click: () => sendPlayerCommand('prev') },
    { label: '下一首', click: () => sendPlayerCommand('next') },
    { type: 'separator' },
    {
      label: '桌面歌词',
      type: 'checkbox',
      checked: lyricState.visible,
      click: (item) => applyLyricVisibility(item.checked)
    },
    {
      label: '锁定桌面歌词',
      type: 'checkbox',
      checked: lyricState.locked,
      enabled: lyricState.visible,
      click: (item) => applyLyricLock(item.checked)
    },
    { type: 'separator' },
    {
      label: '退出PQ音乐',
      click: () => quitApp()
    }
  ])
  tray.setContextMenu(menu)
  const tip = playerSync.trackName
    ? `PQ音乐 · ${playerSync.trackName}${playerSync.artist ? ` - ${playerSync.artist}` : ''}`
    : 'PQ音乐 · 让每一首歌都有归处'
  tray.setToolTip(tip)
}

function createTray(): void {
  try {
    const iconFile = fs.existsSync(resourcePath('tray.png')) ? resourcePath('tray.png') : resourcePath('icon.png')
    const image = nativeImage.createFromPath(iconFile).resize({ width: 16, height: 16 })
    tray = new Tray(image)
    tray.on('click', () => toggleMainWindow())
    tray.on('double-click', () => showMainWindow())
    rebuildTrayMenu()
  } catch (err) {
    console.error('Tray creation failed', err)
  }
}

function registerShortcuts(): void {
  const bind = (accelerator: string, handler: () => void) => {
    try {
      globalShortcut.register(accelerator, handler)
    } catch {
      // ignore
    }
  }
  bind('MediaPlayPause', () => sendPlayerCommand('play-pause'))
  bind('MediaNextTrack', () => sendPlayerCommand('next'))
  bind('MediaPreviousTrack', () => sendPlayerCommand('prev'))
  bind('MediaStop', () => sendPlayerCommand('stop'))
  bind('CommandOrControl+Alt+L', () => applyLyricVisibility(!lyricState.visible))
}

function quitApp(): void {
  isQuitting = true
  try {
    downloads?.shutdown()
  } catch {
    // ignore
  }
  saveWindowState()
  app.quit()
}

function openDialog(options: Electron.OpenDialogOptions) {
  return mainWindow ? dialog.showOpenDialog(mainWindow, options) : dialog.showOpenDialog(options)
}

function saveDialog(options: Electron.SaveDialogOptions) {
  return mainWindow ? dialog.showSaveDialog(mainWindow, options) : dialog.showSaveDialog(options)
}

function registerIpc(): void {
  ipcMain.handle('window:minimize', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize()
  })
  ipcMain.handle('window:toggleMaximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
  })
  ipcMain.handle('window:close', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close()
  })
  ipcMain.handle('window:isMaximized', (event) => {
    return BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false
  })

  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    paths: {
      userData: app.getPath('userData'),
      downloads: settings.downloadDir,
      music: app.getPath('music'),
      cache: path.join(app.getPath('userData'), 'cache')
    }
  }))
  ipcMain.handle('app:openExternal', async (_event, url: string) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
      await shell.openExternal(url)
    }
  })
  ipcMain.handle('app:showItemInFolder', (_event, filePath: string) => {
    if (typeof filePath === 'string' && filePath) shell.showItemInFolder(filePath)
  })
  ipcMain.handle('app:openPath', async (_event, target: string) => {
    if (typeof target === 'string' && target) return shell.openPath(target)
    return ''
  })
  ipcMain.handle('app:openDataDir', async () => {
    await shell.openPath(app.getPath('userData'))
  })
  ipcMain.handle('app:quit', () => quitApp())

  ipcMain.handle('store:get', (_event, ns: string) => {
    if (!['settings', 'library', 'player', 'window', 'lyricWindow'].includes(ns)) return null
    if (ns === 'settings') return settings
    return store.get(ns, null)
  })
  ipcMain.handle('store:set', (_event, ns: string, value: unknown) => {
    if (ns === 'settings') {
      const next: Settings = { ...defaultSettings(), ...(value as Partial<Settings>) }
      if (!next.downloadDir) next.downloadDir = defaultSettings().downloadDir
      try {
        fs.mkdirSync(next.downloadDir, { recursive: true })
      } catch {
        // ignore
      }
      settings = next
      store.set('settings', settings)
      downloads?.notifySettingsChanged()
      return true
    }
    if (ns === 'library' || ns === 'player') {
      store.set(ns, value)
      return true
    }
    return false
  })

  ipcMain.handle('api:search', (_event, keyword: string, source: any, page: number, limit: number) =>
    api.search(String(keyword || ''), source, Number(page) || 1, Number(limit) || 20)
  )
  ipcMain.handle('api:searchPlaylists', (_event, keyword: string, page: number, limit: number) =>
    api.searchPlaylists(String(keyword || ''), Number(page) || 1, Number(limit) || 20)
  )
  ipcMain.handle('api:searchAlbums', (_event, keyword: string, page: number, limit: number) =>
    api.searchAlbums(String(keyword || ''), Number(page) || 1, Number(limit) || 20)
  )
  ipcMain.handle('api:searchArtists', (_event, keyword: string, page: number, limit: number) =>
    api.searchArtists(String(keyword || ''), Number(page) || 1, Number(limit) || 20)
  )
  ipcMain.handle('api:searchPrograms', (_event, keyword: string, page: number, limit: number) =>
    api.searchPrograms(String(keyword || ''), Number(page) || 1, Number(limit) || 20)
  )
  ipcMain.handle('api:searchVideos', (_event, keyword: string, page: number, limit: number) =>
    api.searchVideos(String(keyword || ''), Number(page) || 1, Number(limit) || 20)
  )
  ipcMain.handle('api:warmupMusicFree', () => {
    api.warmupMusicFree()
    return true
  })
  ipcMain.handle('api:suggest', (_event, keyword: string) => api.suggest(String(keyword || '')))
  ipcMain.handle('api:home', (_event, force: boolean) => api.getHome(Boolean(force)))
  ipcMain.handle('api:charts', () => api.getCharts())
  ipcMain.handle('api:playlist', (_event, id: string) => api.getPlaylist(String(id)))
  ipcMain.handle(
    'api:playlistSquare',
    (_event, cat: string, order: string, limit: number, offset: number) =>
      api.getPlaylistSquare(String(cat || '全部'), String(order || 'hot'), Number(limit) || 24, Number(offset) || 0)
  )
  ipcMain.handle('api:artist', (_event, id: string) => api.getArtist(String(id)))
  ipcMain.handle('api:album', (_event, id: string) => api.getAlbum(String(id)))
  ipcMain.handle('api:comments', (_event, id: string, limit: number, offset: number) =>
    api.getComments(String(id), Number(limit) || 20, Number(offset) || 0)
  )
  ipcMain.handle('api:lyric', (_event, track: Track, force?: boolean) => api.getLyric(track, Boolean(force)))
  ipcMain.handle('api:pic', async (_event, track: Track, size: number) => {
    if (track?.cloud && !track.pic) {
      try {
        const cover = await cloudMusicService.cover(track.cloud.entryId)
        if (cover?.dataUrl) return cover.dataUrl
      } catch {
        // fall through
      }
    }
    return api.getPic(track, Number(size) || 500)
  })
  ipcMain.handle('api:bestCover', (_event, track: Track, size: number) => api.bestCover(track, Number(size) || 1000))
  ipcMain.handle('api:coverCandidates', (_event, track: Track, size: number) =>
    api.coverCandidates(track, Number(size) || 1000)
  )
  ipcMain.handle('api:playUrl', (_event, track: Track, br: number, forceRefresh: boolean) =>
    api.getPlayUrl(track, Number(br) || 320, { forceRefresh: Boolean(forceRefresh) })
  )
  ipcMain.handle('api:prefetch', (_event, track: Track, br: number) => {
    api.prefetchUrl(track, Number(br) || 320).catch(() => undefined)
    return true
  })
  ipcMain.handle('api:test', () => api.testConnection())
  ipcMain.handle('api:clearCache', () => {
    api.clearCache()
    return true
  })
  ipcMain.handle('api:sourceHealth', () => api.sourceHealthSnapshot())
  ipcMain.handle('coverCache:cache', (_event, options: { key: string; url?: string; dataBase64?: string; mime?: string }) =>
    coverCache.cache(options)
  )
  ipcMain.handle('coverCache:delete', (_event, options: { key?: string; filePath?: string }) =>
    coverCache.delete(options || {})
  )
  ipcMain.handle('coverCache:stats', () => coverCache.stats())
  ipcMain.handle('coverCache:clear', () => coverCache.clear())
  ipcMain.handle(
    'api:fetchJson',
    (_event, url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }, timeoutMs?: number) =>
      api.fetchExternalJson(String(url || ''), init, Number(timeoutMs) || 12_000)
  )

  ipcMain.handle('downloads:list', () => downloads.getTasks())
  ipcMain.handle(
    'downloads:add',
    (_event, track: Track, quality: DownloadQuality, options?: { replaceLocalPath?: string; replaceLocalTrackId?: string }) =>
      downloads.add(track, quality, options)
  )
  ipcMain.handle('downloads:addMany', (_event, tracks: Track[], quality: DownloadQuality) =>
    downloads.addMany(tracks, quality)
  )
  ipcMain.handle('downloads:pause', (_event, id: string) => downloads.pause(String(id)))
  ipcMain.handle('downloads:pauseMany', (_event, ids: string[]) =>
    downloads.pauseMany((ids || []).map((id) => String(id)))
  )
  ipcMain.handle('downloads:resume', (_event, id: string) => downloads.resume(String(id)))
  ipcMain.handle('downloads:resumeMany', (_event, ids: string[]) =>
    downloads.resumeMany((ids || []).map((id) => String(id)))
  )
  ipcMain.handle('downloads:cancel', (_event, id: string) => downloads.cancel(String(id)))
  ipcMain.handle('downloads:remove', (_event, id: string, deleteFile: boolean) =>
    downloads.remove(String(id), Boolean(deleteFile))
  )
  ipcMain.handle('downloads:removeMany', (_event, ids: string[], deleteFile: boolean) =>
    downloads.removeMany((ids || []).map((id) => String(id)), Boolean(deleteFile))
  )
  ipcMain.handle('downloads:clearCompleted', () => downloads.clearCompleted())
  ipcMain.handle('downloads:openFolder', (_event, id: string) => {
    const task = downloads.getTasks().find((t) => t.id === id)
    if (task?.filePath && fs.existsSync(task.filePath)) {
      shell.showItemInFolder(task.filePath)
    } else {
      shell.openPath(settings.downloadDir).catch(() => undefined)
    }
  })
  ipcMain.handle('downloads:openFile', async (_event, id: string) => {
    const task = downloads.getTasks().find((t) => t.id === id)
    if (task?.filePath && fs.existsSync(task.filePath)) {
      return shell.openPath(task.filePath)
    }
    return '文件不存在'
  })

  ipcMain.handle('local:scan', (_event, folders: string[], files: string[]) =>
    localLib.scan(folders || [], files || [], (p) => {
      mainWindow?.webContents.send('local:progress', p)
    })
  )
  ipcMain.handle('local:watch', (_event, folders: string[], files: string[]) => {
    localLib.setWatchTargets(folders || [], files || [], (changeEvent) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send('local:changed', changeEvent)
      }
    })
    return { ok: true }
  })
  ipcMain.handle('local:addFolderDialog', async () => {
    const res = await openDialog({
      title: '选择音乐文件夹',
      properties: ['openDirectory', 'multiSelections']
    })
    return res.canceled ? [] : res.filePaths
  })
  ipcMain.handle('local:addFilesDialog', async () => {
    const res = await openDialog({
      title: '选择音乐文件',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: '音频文件',
          extensions: ['mp3', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'wav', 'wma', 'ape', 'aiff', 'webm']
        }
      ]
    })
    return res.canceled ? [] : res.filePaths
  })
  ipcMain.handle('local:getLyric', (_event, filePath: string) => localLib.getLyric(String(filePath || '')))
  ipcMain.handle('local:classifyPaths', (_event, paths: string[]) =>
    localLib.classifyPaths(Array.isArray(paths) ? paths : [])
  )
  ipcMain.handle('local:deleteFiles', (_event, paths: string[]) => localLib.deleteFiles(Array.isArray(paths) ? paths : []))
  ipcMain.handle('local:reveal', (_event, filePath: string) => {
    if (typeof filePath === 'string' && filePath) shell.showItemInFolder(filePath)
  })

  ipcMain.handle('lyrics:setVisible', (_event, visible: boolean) => {
    applyLyricVisibility(Boolean(visible))
    return true
  })
  ipcMain.handle('lyrics:update', (_event, payload: DesktopLyricPayload) => {
    const prevVisible = lyricState.visible
    const prevLocked = lyricState.locked
    lyricState = { ...lyricState, ...payload }
    if (lyricState.visible !== prevVisible) {
      applyLyricVisibility(lyricState.visible)
    } else if (lyricState.visible) {
      if (!lyricWindow || lyricWindow.isDestroyed()) createLyricWindow()
      sendLyricState()
    }
    if (lyricState.locked !== prevLocked) {
      applyLyricLock(lyricState.locked, false)
    }
    return true
  })
  ipcMain.handle('lyrics:setLocked', (_event, locked: boolean) => {
    applyLyricLock(Boolean(locked))
    return true
  })
  ipcMain.handle('lyrics:close', () => {
    applyLyricVisibility(false)
    return true
  })
  ipcMain.handle('lyrics:getState', () => lyricState)

  ipcMain.handle('player:sync', (_event, payload: PlayerSyncPayload) => {
    playerSync = { ...playerSync, ...payload }
    rebuildTrayMenu()
    updateThumbar()
    return true
  })

  ipcMain.handle('ai:chat', async (_event, options: any) => {
    try {
      const base = String(options?.baseUrl || 'https://opencode.ai/zen/v1').replace(/\/+$/, '')
      const url = `${base}/chat/completions`
      const temperatureRaw = Number(options?.temperature)
      const temperature = Number.isFinite(temperatureRaw) ? Math.max(0, Math.min(2, temperatureRaw)) : 0.7
      const maxTokensRaw = Number(options?.maxTokens)
      const maxTokens = Number.isFinite(maxTokensRaw) ? Math.max(64, Math.min(8192, Math.round(maxTokensRaw))) : 1400
      const timeoutRaw = Number(options?.timeoutMs)
      const timeoutMs = Number.isFinite(timeoutRaw) ? Math.max(5000, Math.min(120000, Math.round(timeoutRaw))) : 30000
      const apiKey = String(options?.apiKey || '').trim()
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 PQMusic/1.8.9'
      }
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: String(options?.model || DEFAULT_AI_MODEL),
          messages: Array.isArray(options?.messages) ? options.messages : [],
          temperature,
          max_tokens: maxTokens
        }),
        signal: AbortSignal.timeout(timeoutMs)
      })
      const text = await res.text()
      const retryAfter = res.headers.get('retry-after') || undefined
      if (!res.ok) return { ok: false, status: res.status, retryAfter, error: `HTTP ${res.status}：${text.slice(0, 300)}` }
      let data: any = null
      try {
        data = JSON.parse(text)
      } catch {
        return { ok: false, status: res.status, error: 'AI 返回了无法解析的数据' }
      }
      const rawContent = data?.choices?.[0]?.message?.content ?? data?.choices?.[0]?.text ?? data?.output_text ?? ''
      const content = Array.isArray(rawContent)
        ? rawContent
            .map((part: any) => (typeof part === 'string' ? part : String(part?.text || part?.content || '')))
            .join('')
        : String(rawContent || '')
      return { ok: true, status: res.status, text: content }
    } catch (err: any) {
      return { ok: false, error: String(err?.name === 'TimeoutError' ? 'AI 请求超时' : err?.message || err) }
    }
  })

  ipcMain.handle('settings:chooseDownloadDir', async () => {
    const res = await openDialog({
      title: '选择下载目录',
      defaultPath: settings.downloadDir,
      properties: ['openDirectory', 'createDirectory']
    })
    if (res.canceled || !res.filePaths[0]) return null
    settings = { ...settings, downloadDir: res.filePaths[0] }
    try {
      fs.mkdirSync(settings.downloadDir, { recursive: true })
    } catch {
      // ignore
    }
    store.set('settings', settings)
    return settings.downloadDir
  })
  ipcMain.handle('settings:defaultDownloadDir', () => defaultSettings().downloadDir)

  ipcMain.handle('sync:status', () => syncService.getStatus())
  ipcMain.handle('sync:login', (_event, input: any) => {
    const result = syncService.login(input)
    cloudMusicService?.resetMemoryCache()
    return result
  })
  ipcMain.handle('sync:saveConfig', (_event, input: any) => syncService.saveConfig(input))
  ipcMain.handle('sync:test', (_event, input: any) => syncService.test(input))
  ipcMain.handle('sync:pull', () => syncService.pull())
  ipcMain.handle('sync:remoteMeta', () => syncService.remoteMeta())
  ipcMain.handle('sync:push', (_event, payload: any, options?: any) => syncService.push(payload, options || {}))
  ipcMain.handle('sync:setLastSync', (_event, ts: number) => {
    syncService.setLastSync(Number(ts) || Date.now())
    return true
  })
  ipcMain.handle('sync:logout', () => {
    const result = syncService.logout()
    cloudMusicService?.resetMemoryCache()
    return result
  })
  ipcMain.handle('cloudMusic:manifest', (_event, options?: any) => cloudMusicService.manifest(options || {}))
  ipcMain.handle('cloudMusic:uploadTrack', (event, request: any) =>
    cloudMusicService.uploadTrack(request, (evt) => {
      try {
        if (!event.sender.isDestroyed()) event.sender.send('cloudMusic:uploadProgress', evt)
      } catch {
        // ignore
      }
    })
  )
  ipcMain.handle('cloudMusic:cancelUpload', (_event, requestId?: string) => cloudMusicService.cancelUpload(requestId))
  ipcMain.handle('cloudMusic:notifyUploadState', (event, state: any) => {
    try {
      const win = BrowserWindow.fromWebContents(event.sender)
      if (win && !win.isDestroyed()) {
        if (state?.active) {
          const pct = Math.max(0.01, Math.min(1, Number(state.percent || 0) / 100))
          win.setProgressBar(pct)
        } else {
          win.setProgressBar(-1)
        }
      }
    } catch {
      // ignore taskbar progress errors
    }
    return true
  })
  ipcMain.handle('cloudMusic:ensureAudio', (_event, entryId: string) => cloudMusicService.ensureAudio(entryId))
  ipcMain.handle('cloudMusic:cover', (_event, entryId: string) => cloudMusicService.cover(entryId))
  ipcMain.handle('cloudMusic:deleteEntry', (_event, entryId: string) => cloudMusicService.deleteEntry(entryId))
  ipcMain.handle('cloudMusic:cacheStats', () => cloudMusicService.cacheStats())
  ipcMain.handle('cloudMusic:clearCache', () => cloudMusicService.clearCache())

  ipcMain.handle('update:check', async (_event, currentVersion: string) => {
    const auth = syncService.getUpdateAuth()
    if (!auth) throw new Error('请先登录云账号（WebDAV）后再检查更新')
    const manifestUrl = `${auth.url}/${auth.remoteDir}/updates/windows-latest.json`
    const res = await fetch(manifestUrl, {
      headers: {
        Authorization: `Basic ${Buffer.from(`${auth.username}:${auth.password}`, 'utf8').toString('base64')}`,
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout(12_000)
    })
    if (res.status === 404) return null
    if (res.status === 401 || res.status === 403) throw new Error('WebDAV 账号或应用密码错误')
    if (!res.ok) throw new Error(`检查更新失败（HTTP ${res.status}）`)
    let data: any
    try {
      data = await res.json()
    } catch {
      throw new Error('更新清单格式不正确')
    }
    const version = String(data?.version || '').trim()
    if (!version) return null
    const cur = String(currentVersion || app.getVersion() || '0.0.0').split('-')[0].split('.').map((n) => Number(n) || 0)
    const next = version.split('-')[0].split('.').map((n) => Number(n) || 0)
    const len = Math.max(cur.length, next.length, 3)
    let newer = false
    for (let i = 0; i < len; i++) {
      const a = cur[i] || 0
      const b = next[i] || 0
      if (b > a) {
        newer = true
        break
      }
      if (b < a) break
    }
    if (!newer) return null
    const file = path.basename(String(data?.file || `Pulque-Music-${version}-setup.exe`))
    return {
      version,
      versionName: version,
      size: Number(data?.size || 0),
      notes: String(data?.notes || ''),
      file,
      sha256: String(data?.sha256 || ''),
      path: `${auth.remoteDir}/updates/${file}`
    }
  })

  ipcMain.handle('update:download', async (_event, info: any) => {
    const auth = syncService.getUpdateAuth()
    if (!auth) throw new Error('请先登录云账号（WebDAV）后再更新')
    const file = path.basename(String(info?.file || ''))
    if (!file) throw new Error('更新清单缺少安装包文件名')
    const url = `${auth.url}/${auth.remoteDir}/updates/${file}`
    const res = await fetch(url, {
      headers: {
        Authorization: `Basic ${Buffer.from(`${auth.username}:${auth.password}`, 'utf8').toString('base64')}`
      },
      signal: AbortSignal.timeout(10 * 60_000)
    })
    if (res.status === 401 || res.status === 403) throw new Error('WebDAV 账号或应用密码错误')
    if (!res.ok) throw new Error(`下载更新失败（HTTP ${res.status}）`)
    const buf = Buffer.from(await res.arrayBuffer())
    if (info?.sha256) {
      const hash = crypto.createHash('sha256').update(buf).digest('hex')
      if (hash.toLowerCase() !== String(info.sha256).toLowerCase()) throw new Error('安装包校验失败，请重试')
    }
    const dir = path.join(app.getPath('temp'), 'pulque-update')
    fs.mkdirSync(dir, { recursive: true })
    const dest = path.join(dir, file)
    fs.writeFileSync(dest, buf)
    return { path: dest, size: buf.length }
  })

  ipcMain.handle('update:install', async (_event, filePath: string) => {
    const target = String(filePath || '')
    if (!target || !fs.existsSync(target)) throw new Error('安装包不存在，请重新下载')
    const child = spawn(target, ['/S'], { detached: true, stdio: 'ignore' })
    child.unref()
    setTimeout(() => {
      try {
        app.quit()
      } catch {
        // ignore
      }
    }, 900)
    return true
  })

  ipcMain.handle('backup:export', async (_event, data: BackupData) => {
    const stamp = new Date().toISOString().slice(0, 10)
    const res = await saveDialog({
      title: '导出PQ音乐备份',
      defaultPath: path.join(app.getPath('documents'), `pulque-backup-${stamp}.json`),
      filters: [{ name: 'JSON 备份文件', extensions: ['json'] }]
    })
    if (res.canceled || !res.filePath) return { ok: false, canceled: true }
    await fs.promises.writeFile(res.filePath, JSON.stringify(data, null, 2), 'utf8')
    return { ok: true, path: res.filePath }
  })
  ipcMain.handle('backup:import', async () => {
    const res = await openDialog({
      title: '导入PQ音乐备份',
      properties: ['openFile'],
      filters: [{ name: 'JSON 备份文件', extensions: ['json'] }]
    })
    if (res.canceled || !res.filePaths[0]) return { ok: false, canceled: true }
    try {
      const raw = await fs.promises.readFile(res.filePaths[0], 'utf8')
      const data = JSON.parse(raw) as BackupData
      if (!data || typeof data !== 'object') return { ok: false, error: '备份文件格式不正确' }
      return { ok: true, data }
    } catch (err: any) {
      return { ok: false, error: String(err?.message || err) }
    }
  })
}

app.whenReady().then(() => {
  app.setAppUserModelId('com.pulque.music')
  Menu.setApplicationMenu(null)
  registerPulqueProtocol()

  store = new JsonStore(app.getPath('userData'))
  settings = loadSettings()
  store.set('settings', settings)
  api = new MusicApi(path.join(app.getPath('userData'), 'cache', 'api'), () => settings.apiBase, () => settings)
  localLib = new LocalLibrary(path.join(app.getPath('userData'), 'cache'))
  coverCache = new CoverDiskCache(app.getPath('userData'))
  syncService = new SyncService(store)
  cloudMusicService = new CloudMusicService(store, syncService)
  downloads = new DownloadManager(api, store, () => settings)

  downloads.on('tasks', (tasks) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('downloads:changed', tasks)
    }
  })
  downloads.on('completed', (task) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('downloads:completed', task)
      if (!mainWindow.isFocused() && Notification.isSupported()) {
        try {
          new Notification({
            title: '下载完成',
            body: `${task.track.name} - ${(task.track.artist || []).join(' / ')}`
          }).show()
        } catch {
          // ignore
        }
      }
    }
  })

  registerIpc()
  createMainWindow()
  createTray()
  nativeTheme.on('updated', () => {
    try {
      mainWindow?.setIcon(appIconPath())
    } catch {
      // ignore
    }
  })
  registerShortcuts()
  downloads.start()

  app.on('activate', () => showMainWindow())
})

app.on('second-instance', () => {
  showMainWindow()
})

app.on('before-quit', () => {
  isQuitting = true
  try {
    downloads?.shutdown()
  } catch {
    // ignore
  }
  try {
    localLib?.stopWatching()
  } catch {
    // ignore
  }
  saveWindowState()
})

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !settings?.closeToTray) {
    app.quit()
  }
})
