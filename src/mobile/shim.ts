import { Capacitor } from '@capacitor/core'
import { Preferences } from '@capacitor/preferences'
import { StatusBar, Style } from '@capacitor/status-bar'
import { App } from '@capacitor/app'
import { Share } from '@capacitor/share'
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem'
import type { BackupData } from '@shared/types'
import { mobileApi } from './api'
import { mobileSync } from './sync'
import { mobileDownloads } from './downloads'
import { mobileLocal } from './local'
import { PulqueNative } from './native'

const noop = () => () => undefined

async function readStore(ns: string): Promise<any> {
  try {
    const { value } = await Preferences.get({ key: `qiyin_${ns}` })
    const parsed = value ? JSON.parse(value) : null
    if (ns === 'settings') {
      const merged = { downloadDir: 'Music/PQ音乐', ...(parsed || {}) }
      mobileApi.setEnabledSources(merged.enabledSources)
      mobileApi.setMusicFreeUrl(merged.musicFreeUrl)
      return merged
    }
    return parsed
  } catch {
    return null
  }
}

async function writeStore(ns: string, value: unknown): Promise<boolean> {
  await Preferences.set({ key: `qiyin_${ns}`, value: JSON.stringify(value) })
  if (ns === 'settings' && value && typeof value === 'object') {
    const base = (value as any).apiBase
    if (base) mobileApi.setApiBase(base)
    mobileApi.setEnabledSources((value as any).enabledSources)
    mobileApi.setMusicFreeUrl((value as any).musicFreeUrl)
  }
  return true
}

async function applyStatusBar(theme: string): Promise<void> {
  try {
    await PulqueNative.setStatusBarTheme({ theme })
  } catch {
    // ignore
  }
  try {
    if (theme === 'light') {
      await StatusBar.setStyle({ style: Style.Light })
      await StatusBar.setBackgroundColor({ color: '#f2f5f8' })
    } else {
      await StatusBar.setStyle({ style: Style.Dark })
      await StatusBar.setBackgroundColor({ color: '#080b10' })
    }
  } catch {
    // ignore
  }
}

function pickBackupFile(): Promise<{ ok: boolean; data?: BackupData; canceled?: boolean; error?: string }> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.json,application/json'
    input.style.display = 'none'
    document.body.appendChild(input)
    let settled = false
    const finish = (result: { ok: boolean; data?: BackupData; canceled?: boolean; error?: string }) => {
      if (settled) return
      settled = true
      input.remove()
      resolve(result)
    }
    input.onchange = async () => {
      const file = input.files?.[0]
      if (!file) {
        finish({ ok: false, canceled: true })
        return
      }
      try {
        const text = await file.text()
        const data = JSON.parse(text) as BackupData
        if (!data || typeof data !== 'object') finish({ ok: false, error: '备份文件格式不正确' })
        else finish({ ok: true, data })
      } catch (err: any) {
        finish({ ok: false, error: String(err?.message || err) })
      }
    }
    input.oncancel = () => finish({ ok: false, canceled: true })
    input.click()
    window.setTimeout(() => finish({ ok: false, canceled: true }), 120_000)
  })
}

export function installMobileShim(): void {
  const api: any = {
    platform: 'android',
    isNative: true,
    window: {
      minimize: async () => undefined,
      toggleMaximize: async () => undefined,
      close: async () => undefined,
      isMaximized: async () => false,
      onMaximized: noop
    },
    app: {
      info: async () => {
        let nativeInfo: any = null
        try {
          nativeInfo = await App.getInfo()
        } catch {
          nativeInfo = null
        }
        const version = String(nativeInfo?.version || '1.7.6')
        const versionCode = Number(nativeInfo?.build || 0) || 20
        return {
          version,
          versionCode,
          platform: 'android',
          paths: {
            userData: '应用私有存储',
            downloads: 'Music/PQ音乐',
            music: 'Music',
            cache: '应用缓存'
          }
        }
      },
      saveImage: async (options: { url?: string; filePath?: string; base64?: string; mime?: string; fileName?: string }) => {
        return PulqueNative.saveImage(options)
      },
      share: async (options: { title?: string; text?: string; dialogTitle?: string }) => {
        try {
          await Share.share({
            title: options?.title || 'PQ音乐',
            text: options?.text || '',
            dialogTitle: options?.dialogTitle || options?.title || '分享'
          })
          return true
        } catch {
          return false
        }
      },
      openExternal: async (url: string) => {
        if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
          window.open(url, '_system')
        }
      },
      showItemInFolder: async (path: string) => {
        if (path) PulqueNative.openFileByPath({ path }).catch(() => undefined)
      },
      openPath: async (path: string) => {
        PulqueNative.openFolder({ path: path || 'Music/PQ音乐' }).catch(() => undefined)
        return ''
      },
      openDataDir: async () => undefined,
      quit: async () => {
        await App.exitApp()
      },
      setStatusBarTheme: applyStatusBar
    },
    store: {
      get: readStore,
      set: writeStore
    },
    ai: {
      chat: async (options: { baseUrl: string; apiKey: string; model: string; messages: { role: string; content: string }[] }) => {
        try {
          const base = String(options?.baseUrl || 'https://opencode.ai/zen/v1').replace(/\/+$/, '')
          const res = await PulqueNative.webdavRequest({
            url: `${base}/chat/completions`,
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${String(options?.apiKey || 'public')}`
            },
            body: JSON.stringify({
              model: String(options?.model || 'nemotron-3.5-lightning-free'),
              messages: Array.isArray(options?.messages) ? options.messages : [],
              temperature: 0.7,
              max_tokens: 1400
            })
          })
          if (res.status < 200 || res.status >= 300) return { ok: false, error: `HTTP ${res.status}：${String(res.text || '').slice(0, 200)}` }
          let data: any = null
          try {
            data = JSON.parse(res.text || '')
          } catch {
            return { ok: false, error: 'AI 返回了无法解析的数据' }
          }
          const content = data?.choices?.[0]?.message?.content || data?.choices?.[0]?.text || data?.output_text || ''
          return { ok: true, text: String(content) }
        } catch (err: any) {
          return { ok: false, error: String(err?.message || err) }
        }
      }
    },
    api: {
      hydrateCache: () => mobileApi.hydrateCache(),
      search: (keyword: string, source: any, page: number, limit: number) => mobileApi.search(keyword, source, page, limit),
      searchFast: (keyword: string, limit: number) => mobileApi.searchFast(keyword, limit),
      searchPlaylists: (keyword: string, page: number, limit: number) => mobileApi.searchPlaylists(keyword, page, limit),
      searchAlbums: (keyword: string, page: number, limit: number) => mobileApi.searchAlbums(keyword, page, limit),
      searchArtists: (keyword: string, page: number, limit: number) => mobileApi.searchArtists(keyword, page, limit),
      searchPrograms: (keyword: string, page: number, limit: number) => mobileApi.searchPrograms(keyword, page, limit),
      searchVideos: (keyword: string, page: number, limit: number) => mobileApi.searchVideos(keyword, page, limit),
      suggest: (keyword: string) => mobileApi.suggest(keyword),
      home: (force = false) => mobileApi.home(force),
      charts: () => mobileApi.charts(),
      playlist: (id: string) => mobileApi.playlist(id),
      externalPlaylist: (input: string) => mobileApi.externalPlaylist(input),
      playlistSquare: (cat: string, order: string, limit: number, offset: number) =>
        mobileApi.playlistSquare(cat, order, limit, offset),
      artist: (id: string) => mobileApi.artist(id),
      album: (id: string) => mobileApi.album(id),
      comments: (id: string, limit: number, offset: number) => mobileApi.comments(id, limit, offset),
      lyric: (track: any) => mobileApi.lyric(track),
      lyricReload: (track: any) => mobileApi.lyric(track, true),
      lyricFast: (track: any) => mobileApi.lyricFast(track),
      pic: (track: any, size: number) => mobileApi.pic(track, size),
      bestCover: (track: any, size = 1000) => mobileApi.bestCover(track, size),
      coverCandidates: (track: any, size = 1000) => mobileApi.coverCandidates(track, size),
      playUrl: (track: any, br: number, forceRefresh = false) => mobileApi.playUrl(track, br, forceRefresh),
      prefetch: (track: any, br: number) => {
        mobileApi.prefetch(track, br).catch(() => undefined)
        return Promise.resolve(true)
      },
      test: () => mobileApi.test(),
      warmupMusicFree: () => {
        mobileApi.warmupMusicFree()
        return true
      },
      musicFreeDiagnostics: () => mobileApi.musicFreeDiagnostics(),
      fetchJson: (url: string, init?: any, timeoutMs?: number) => mobileApi.fetchJson(url, init, timeoutMs),
      clearCache: () => {
        mobileApi.clearCache()
        return true
      }
    },
    downloads: {
      list: () => mobileDownloads.list(),
      add: (track: any, quality: any) => mobileDownloads.add(track, quality),
      addMany: (tracks: any[], quality: any) => mobileDownloads.addMany(tracks, quality),
      pause: (id: string) => mobileDownloads.pause(id),
      resume: (id: string) => mobileDownloads.resume(id),
      cancel: (id: string) => mobileDownloads.cancel(id),
      remove: (id: string, deleteFile: boolean) => mobileDownloads.remove(id, deleteFile),
      clearCompleted: () => mobileDownloads.clearCompleted(),
      openFolder: (id: string) => mobileDownloads.openFolder(id),
      openFile: (id: string) => mobileDownloads.openFile(id),
      onChanged: (cb: any) => mobileDownloads.onChanged(cb),
      onCompleted: (cb: any) => mobileDownloads.onCompleted(cb)
    },
    local: {
      scan: (folders: string[], files: string[]) => mobileLocal.scan(folders, files),
      onProgress: (cb: any) => mobileLocal.onProgress(cb),
      addFolderDialog: () => mobileLocal.addFolderDialog(),
      scanMediaFiles: async (paths: string[]) => {
        try {
          return await PulqueNative.scanMediaFiles({ paths: paths || [] })
        } catch {
          return { ok: false }
        }
      },
      addFilesDialog: () => mobileLocal.addFilesDialog(),
      requestAllFilesAccess: async () => {
        try {
          const access = await PulqueNative.hasAllFilesAccess()
          if (!access?.granted) await PulqueNative.requestAllFilesAccess()
          return true
        } catch {
          return false
        }
      },
      getLyric: (filePath: string) => mobileLocal.getLyric(filePath),
      classifyPaths: (paths: string[]) => mobileLocal.classifyPaths(paths),
      reveal: (filePath: string) => mobileLocal.reveal(filePath),
      deleteFiles: async (paths: string[]) => {
        const list = paths || []
        if (list.length) {
          try {
            const access = await PulqueNative.hasAllFilesAccess()
            if (!access?.granted) {
              await PulqueNative.requestAllFilesAccess()
              return { deleted: 0, failed: list, needPermission: true }
            }
          } catch {
            // 旧版原生层没有权限接口时继续尝试直接删除
          }
        }
        let deleted = 0
        const failed: string[] = []
        for (const p of list) {
          try {
            await PulqueNative.deleteFile({ path: p })
            deleted++
          } catch {
            failed.push(p)
          }
        }
        return { deleted, failed }
      }
    },
    lyrics: {
      setVisible: async (visible: boolean) => {
        try {
          if (visible) {
            const perm: any = await (PulqueNative as any).hasDesktopLyricPermission?.()
            if (perm && perm.granted === false) {
              await (PulqueNative as any).requestDesktopLyricPermission?.()
              return false
            }
          }
          const res: any = await (PulqueNative as any).setDesktopLyricVisible?.({ visible })
          if (res && res.granted === false) return false
          return true
        } catch {
          return true
        }
      },
      update: async (payload: any) => {
        try {
          await (PulqueNative as any).updateDesktopLyric?.(payload)
          return true
        } catch {
          return true
        }
      },
      setLocked: async (locked: boolean) => {
        try {
          await (PulqueNative as any).setDesktopLyricLocked?.({ locked })
          return true
        } catch {
          return true
        }
      },
      close: async () => {
        try {
          await (PulqueNative as any).setDesktopLyricVisible?.({ visible: false })
          return true
        } catch {
          return true
        }
      },
      getState: async () => {
        try {
          return (await (PulqueNative as any).getDesktopLyricState?.()) ?? null
        } catch {
          return null
        }
      },
      hasPermission: async () => {
        try {
          const res: any = await (PulqueNative as any).hasDesktopLyricPermission?.()
          return res?.granted !== false
        } catch {
          return true
        }
      },
      requestPermission: async () => {
        try {
          const res: any = await (PulqueNative as any).requestDesktopLyricPermission?.()
          return Boolean(res?.granted)
        } catch {
          return false
        }
      },
      onState: noop,
      onLockChange: (cb: (locked: boolean) => void) => {
        let disposed = false
        let handle: any = null
        PulqueNative.addListener('desktopLyricLocked', (data: any) => {
          if (!disposed) cb(Boolean(data?.locked))
        })
          .then((h: any) => {
            if (disposed) h.remove?.()
            else handle = h
          })
          .catch(() => undefined)
        return () => {
          disposed = true
          handle?.remove?.()
        }
      },
      onVisibleChange: (cb: (visible: boolean) => void) => {
        let disposed = false
        let handle: any = null
        PulqueNative.addListener('desktopLyricVisible', (data: any) => {
          if (!disposed) cb(Boolean(data?.visible))
        })
          .then((h: any) => {
            if (disposed) h.remove?.()
            else handle = h
          })
          .catch(() => undefined)
        return () => {
          disposed = true
          handle?.remove?.()
        }
      },
      onSettingsChange: (cb: (patch: { showTranslation?: boolean; fontSize?: number }) => void) => {
        let disposed = false
        let handle: any = null
        PulqueNative.addListener('desktopLyricSettings', (data: any) => {
          if (disposed) return
          cb({
            showTranslation: typeof data?.showTranslation === 'boolean' ? data.showTranslation : undefined,
            fontSize: typeof data?.fontSize === 'number' ? data.fontSize : undefined
          })
        })
          .then((h: any) => {
            if (disposed) h.remove?.()
            else handle = h
          })
          .catch(() => undefined)
        return () => {
          disposed = true
          handle?.remove?.()
        }
      }
    },
    player: {
      sync: async () => true,
      onCommand: noop
    },
    update: {
      check: (currentVersionCode: number) => mobileSync.checkUpdate(currentVersionCode),
      download: (info: any) => mobileSync.downloadUpdate(info),
      install: (path: string) => mobileSync.installUpdate(path)
    },
    playback: {
      updateState: (state: any) => PulqueNative.updatePlaybackState(state).catch(() => undefined),
      updateProgress: (state: any) => PulqueNative.updatePlaybackProgress(state).catch(() => undefined),
      stop: () => PulqueNative.stopPlaybackService().catch(() => undefined),
      onAction: (cb: (action: string, data?: any) => void) => {
        let handle: any = null
        let disposed = false
        const seen = new Set<string>()
        const dispatch = (data: any) => {
          if (disposed) return
          const action = String(data?.action || '')
          if (!action) return
          const rawId = data?.id
          const key = rawId != null ? String(rawId) : ''
          if (key) {
            if (seen.has(key)) return
            seen.add(key)
            if (seen.size > 300) {
              const first = seen.values().next().value
              if (first) seen.delete(first)
            }
          }
          let result: any
          try {
            result = cb(action, data)
          } catch {
            result = undefined
          }
          Promise.resolve(result)
            .catch(() => undefined)
            .finally(() => {
              if (rawId == null) return
              const ack = (PulqueNative as any).ackPlaybackAction
              if (typeof ack === 'function') {
                Promise.resolve(ack.call(PulqueNative, { id: Number(rawId) })).catch(() => undefined)
              }
            })
        }
        const drain = () => {
          const getPending = (PulqueNative as any).getPendingPlaybackActions
          if (typeof getPending !== 'function') return
          Promise.resolve(getPending.call(PulqueNative))
            .then((res: any) => {
              const list = Array.isArray(res?.actions) ? res.actions : []
              for (const a of list) dispatch(a)
            })
            .catch(() => undefined)
        }
        PulqueNative.addListener('playbackAction', dispatch)
          .then((h: any) => {
            if (disposed) h.remove?.()
            else {
              handle = h
              // 原生端会保留未确认的控制指令：注册监听后立即拉取一次，避免页面重建/后台恢复期间丢指令
              drain()
            }
          })
          .catch(() => undefined)
        return () => {
          disposed = true
          handle?.remove?.()
        }
      }
    },
    settings: {
      chooseDownloadDir: async () => null,
      defaultDownloadDir: async () => 'Music/PQ音乐'
    },
    sync: {
      status: () => mobileSync.status(),
      login: (input: any) => mobileSync.login(input),
      saveConfig: (input: any) => mobileSync.saveConfig(input),
      test: (input?: any) => mobileSync.test(input),
      pull: () => mobileSync.pull(),
      push: (payload: any) => mobileSync.push(payload),
      setLastSync: (ts: number) => mobileSync.setLastSync(ts),
      logout: () => mobileSync.logout()
    },
    backup: {
      export: async (data: BackupData) => {
        try {
          const stamp = new Date().toISOString().slice(0, 10)
          const fileName = `pulque-backup-${stamp}.json`
          await Filesystem.writeFile({
            path: fileName,
            data: JSON.stringify(data, null, 2),
            directory: Directory.Cache,
            encoding: Encoding.UTF8
          })
          const { uri } = await Filesystem.getUri({ path: fileName, directory: Directory.Cache })
          await Share.share({ title: 'PQ音乐备份', text: 'PQ音乐数据备份', files: [uri], dialogTitle: '导出PQ音乐备份' })
          return { ok: true, path: uri }
        } catch (err: any) {
          return { ok: false, error: String(err?.message || err) }
        }
      },
      import: () => pickBackupFile()
    },
    getPathForFile: () => ''
  }

  ;(window as any).pulque = api

  App.addListener('backButton', () => {
    window.dispatchEvent(new CustomEvent('pulque:back'))
  }).catch(() => undefined)

  StatusBar.setOverlaysWebView({ overlay: false }).catch(() => undefined)
  applyStatusBar('dark').catch(() => undefined)

  readStore('settings')
    .then((settings) => {
      if (settings?.apiBase) mobileApi.setApiBase(settings.apiBase)
      if (settings?.theme) applyStatusBar(settings.theme).catch(() => undefined)
    })
    .catch(() => undefined)
}
