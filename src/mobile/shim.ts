import { Capacitor } from '@capacitor/core'
import { Preferences } from '@capacitor/preferences'
import { StatusBar, Style } from '@capacitor/status-bar'
import { App } from '@capacitor/app'
import { Share } from '@capacitor/share'
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem'
import type { BackupData } from '@shared/types'
import { DEFAULT_AI_MODEL } from '@shared/aiModels'
import { mobileSync } from './sync'
import { mobileCloudMusic } from './cloudMusic'
import { mobileLocal } from './local'
import { PulqueNative } from './native'

const noop = () => () => undefined

// mobileApi（搜索/音源/歌词/MusicFree）体积较大，延迟到首屏壳渲染后再加载，缩短冷启动解析时间。
// 首屏业务首次调用 api 方法时自动触发动态 import，调用方仍拿到同样的 Promise。
type MobileApiModule = (typeof import('./api'))['mobileApi']
let mobileApiPromise: Promise<MobileApiModule> | null = null
let pendingApiSettings: any = null

function applySettingsToModule(api: MobileApiModule, value: any): void {
  if (!api || !value || typeof value !== 'object') return
  if (value.apiBase) api.setApiBase(value.apiBase)
  if (value.enabledSources !== undefined) api.setEnabledSources(value.enabledSources)
  if (value.musicFreeUrl !== undefined) api.setMusicFreeUrl(value.musicFreeUrl)
}

function loadMobileApi(): Promise<MobileApiModule> {
  if (!mobileApiPromise) {
    mobileApiPromise = import('./api')
      .then((m) => {
        const api = m.mobileApi
        if (pendingApiSettings) {
          applySettingsToModule(api, pendingApiSettings)
          pendingApiSettings = null
        }
        return api
      })
      .catch((err) => {
        mobileApiPromise = null
        throw err
      })
  }
  return mobileApiPromise
}

function callApi(method: string, ...args: any[]): Promise<any> {
  return loadMobileApi().then((api) => (api as any)[method](...args))
}

type MobileDownloadsModule = (typeof import('./downloads'))['mobileDownloads']
let downloadsPromise: Promise<MobileDownloadsModule> | null = null

function loadMobileDownloads(): Promise<MobileDownloadsModule> {
  if (!downloadsPromise) {
    downloadsPromise = import('./downloads')
      .then((m) => m.mobileDownloads)
      .catch((err) => {
        downloadsPromise = null
        throw err
      })
  }
  return downloadsPromise
}

function callDownloads(method: string, ...args: any[]): Promise<any> {
  return loadMobileDownloads().then((m) => (m as any)[method](...args))
}

function subscribeDownloads(method: 'onChanged' | 'onCompleted', cb: any): () => void {
  let disposed = false
  let off: (() => void) | null = null
  loadMobileDownloads()
    .then((m) => {
      if (disposed) return
      off = (m as any)[method](cb)
    })
    .catch(() => undefined)
  return () => {
    disposed = true
    try {
      off?.()
    } catch {
      // ignore
    }
    off = null
  }
}

function applySettingsToApi(value: any): void {
  if (!value || typeof value !== 'object') return
  const snapshot = {
    apiBase: (value as any).apiBase,
    enabledSources: (value as any).enabledSources,
    musicFreeUrl: (value as any).musicFreeUrl
  }
  if (mobileApiPromise) {
    mobileApiPromise.then((api) => applySettingsToModule(api, snapshot)).catch(() => undefined)
  } else {
    pendingApiSettings = snapshot
  }
}

function readMirror(ns: string): any {
  try {
    const raw = localStorage.getItem(`qiyin_cache_${ns}`)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

function writeMirrorJson(ns: string, json: string): boolean {
  try {
    localStorage.setItem(`qiyin_cache_${ns}`, json)
    return true
  } catch {
    // localStorage 配额不足时不能保留旧的同步镜像，否则下一次启动会优先读到旧数据，
    // 导致刚收藏的本地歌曲、刚改的设置等“过一会/重启后丢失”。删除旧镜像，让启动回退到 Preferences 权威数据。
    try {
      localStorage.removeItem(`qiyin_cache_${ns}`)
    } catch {
      // ignore
    }
    return false
  }
}

function normalizeSettings(raw: any): any {
  const merged = { downloadDir: 'Music/PQ音乐', ...(raw || {}) }
  applySettingsToApi(merged)
  return merged
}

async function readStore(ns: string): Promise<any> {
  // 安卓端启动秒开：优先读 localStorage 同步镜像，避免 Capacitor 桥每次冷启动都异步取 Preferences
  const cached = readMirror(ns)
  if (cached !== null) {
    return ns === 'settings' ? normalizeSettings(cached) : cached
  }
  try {
    const { value } = await Preferences.get({ key: `qiyin_${ns}` })
    const parsed = value ? JSON.parse(value) : null
    if (parsed !== null) writeMirrorJson(ns, JSON.stringify(parsed))
    return ns === 'settings' ? normalizeSettings(parsed) : parsed
  } catch {
    return ns === 'settings' ? normalizeSettings(null) : null
  }
}

async function writeStore(ns: string, value: unknown): Promise<boolean> {
  // 大曲库快照只序列化一次：localStorage 镜像与 Preferences 共用同一份 JSON，避免每次保存双倍主线程开销
  const json = JSON.stringify(value)
  writeMirrorJson(ns, json)
  if (ns === 'settings') applySettingsToApi(value)
  await Preferences.set({ key: `qiyin_${ns}`, value: json })
  return true
}

// 同一存储命名空间的写入串行化，避免快速连续更新时较早的异步写后完成覆盖较新的状态
const storeWriteChains = new Map<string, Promise<boolean>>()
function enqueueStoreWrite(ns: string, value: unknown): Promise<boolean> {
  const prev = storeWriteChains.get(ns) || Promise.resolve(true)
  const next = prev.catch(() => false).then(() => writeStore(ns, value))
  storeWriteChains.set(ns, next)
  next.finally(() => {
    if (storeWriteChains.get(ns) === next) storeWriteChains.delete(ns)
  }).catch(() => undefined)
  return next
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
        const version = String(nativeInfo?.version || (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0'))
        const versionCode = Number(nativeInfo?.build || 0) || (typeof __APP_VERSION_CODE__ !== 'undefined' ? __APP_VERSION_CODE__ : 0)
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
      copyText: async (text: string) => {
        try {
          const res = await PulqueNative.copyText({ text: String(text || '') })
          return res?.ok !== false
        } catch {
          return false
        }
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
      setStatusBarTheme: applyStatusBar,
      notifyForegroundReady: async () => {
        try {
          await (PulqueNative as any).notifyForegroundReady?.()
        } catch {
          // ignore
        }
      },
      setAudioEffect: async (options: { preset: string }) => {
        return PulqueNative.setAudioEffect(options)
      },
      isIgnoringBatteryOptimizations: async () => {
        try {
          return await (PulqueNative as any).isIgnoringBatteryOptimizations()
        } catch {
          return { ignoring: true, powerSaveMode: false }
        }
      },
      requestIgnoreBatteryOptimizations: async () => {
        try {
          await (PulqueNative as any).requestIgnoreBatteryOptimizations()
        } catch {
          // ignore
        }
      },
      openApplicationDetailsSettings: async () => {
        try {
          await (PulqueNative as any).openApplicationDetailsSettings()
        } catch {
          // ignore
        }
      }
    },
    store: {
      get: readStore,
      set: (ns: string, value: unknown) => enqueueStoreWrite(ns, value)
    },
    ai: {
      chat: async (options: {
        baseUrl: string
        apiKey: string
        model: string
        messages: { role: string; content: string }[]
        temperature?: number
        maxTokens?: number
        timeoutMs?: number
      }) => {
        try {
          const base = String(options?.baseUrl || 'https://opencode.ai/zen/v1').replace(/\/+$/, '')
          const temperatureRaw = Number(options?.temperature)
          const temperature = Number.isFinite(temperatureRaw) ? Math.max(0, Math.min(2, temperatureRaw)) : 0.7
          const maxTokensRaw = Number(options?.maxTokens)
          const maxTokens = Number.isFinite(maxTokensRaw) ? Math.max(64, Math.min(8192, Math.round(maxTokensRaw))) : 1400
          const timeoutRaw = Number(options?.timeoutMs)
          const timeoutMs = Number.isFinite(timeoutRaw) ? Math.max(5000, Math.min(120000, Math.round(timeoutRaw))) : 30000
          const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            'User-Agent': 'Mozilla/5.0 (Linux; Android 16; PQMusic/1.8.9) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36'
          }
          const apiKey = String(options?.apiKey || '').trim()
          if (apiKey) headers.Authorization = `Bearer ${apiKey}`
          const res = await PulqueNative.webdavRequest({
            url: `${base}/chat/completions`,
            method: 'POST',
            headers,
            body: JSON.stringify({
              model: String(options?.model || DEFAULT_AI_MODEL),
              messages: Array.isArray(options?.messages) ? options.messages : [],
              temperature,
              max_tokens: maxTokens
            }),
            timeoutMs
          })
          if (res.status < 200 || res.status >= 300) {
            return {
              ok: false,
              status: res.status,
              retryAfter: (res as any).retryAfter || undefined,
              error: `HTTP ${res.status}：${String(res.text || '').slice(0, 300)}`
            }
          }
          let data: any = null
          try {
            data = JSON.parse(res.text || '')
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
          return { ok: false, error: String(err?.message || err) }
        }
      }
    },
    coverCache: {
      cache: async (options: { key: string; url?: string; dataBase64?: string; mime?: string }) => {
        const res = await PulqueNative.cacheCover(options)
        return {
          ok: Boolean(res?.ok),
          filePath: res?.path || '',
          localUrl: res?.path ? Capacitor.convertFileSrc(res.path) : '',
          bytes: Number(res?.bytes) || 0,
          mime: res?.mime || options.mime || 'image/jpeg'
        }
      },
      delete: (options: { key?: string; filePath?: string }) => PulqueNative.deleteCachedCover(options),
      stats: () => PulqueNative.coverCacheStats(),
      clear: () => PulqueNative.clearCoverCache()
    },
    api: {
      hydrateCache: () => callApi('hydrateCache'),
      search: (keyword: string, source: any, page: number, limit: number) =>
        callApi('search', keyword, source, page, limit),
      searchFast: (keyword: string, limit: number) => callApi('searchFast', keyword, limit),
      searchPlaylists: (keyword: string, page: number, limit: number) =>
        callApi('searchPlaylists', keyword, page, limit),
      searchAlbums: (keyword: string, page: number, limit: number) => callApi('searchAlbums', keyword, page, limit),
      searchArtists: (keyword: string, page: number, limit: number) =>
        callApi('searchArtists', keyword, page, limit),
      searchPrograms: (keyword: string, page: number, limit: number) =>
        callApi('searchPrograms', keyword, page, limit),
      searchVideos: (keyword: string, page: number, limit: number) => callApi('searchVideos', keyword, page, limit),
      suggest: (keyword: string) => callApi('suggest', keyword),
      home: (force = false) => callApi('home', force),
      charts: () => callApi('charts'),
      playlist: (id: string) => callApi('playlist', id),
      externalPlaylist: (input: string) => callApi('externalPlaylist', input),
      playlistSquare: (cat: string, order: string, limit: number, offset: number) =>
        callApi('playlistSquare', cat, order, limit, offset),
      artist: (id: string) => callApi('artist', id),
      album: (id: string) => callApi('album', id),
      comments: (id: string, limit: number, offset: number) => callApi('comments', id, limit, offset),
      lyric: (track: any) => callApi('lyric', track),
      lyricReload: (track: any) => callApi('lyric', track, true),
      lyricFast: (track: any) => callApi('lyricFast', track),
      pic: (track: any, size: number) => callApi('pic', track, size),
      bestCover: (track: any, size = 1000) => callApi('bestCover', track, size),
      coverCandidates: (track: any, size = 1000) => callApi('coverCandidates', track, size),
      playUrl: (track: any, br: number, forceRefresh = false) => callApi('playUrl', track, br, forceRefresh),
      sourceHealth: () => callApi('sourceHealthSnapshot'),
      prefetch: (track: any, br: number) => {
        callApi('prefetch', track, br).catch(() => undefined)
        return Promise.resolve(true)
      },
      test: () => callApi('test'),
      warmupMusicFree: () => {
        callApi('warmupMusicFree').catch(() => undefined)
        return true
      },
      musicFreeDiagnostics: () => callApi('musicFreeDiagnostics'),
      fetchJson: (url: string, init?: any, timeoutMs?: number) => callApi('fetchJson', url, init, timeoutMs),
      clearCache: () => {
        return callApi('clearCache')
          .then(() => true)
          .catch(() => true)
      },
      autoCleanCache: () => callApi('autoCleanCache')
    },
    downloads: {
      list: () => callDownloads('list'),
      add: (track: any, quality: any, options?: any) => callDownloads('add', track, quality, options),
      addMany: (tracks: any[], quality: any) => callDownloads('addMany', tracks, quality),
      pause: (id: string) => callDownloads('pause', id),
      pauseMany: (ids: string[]) => callDownloads('pauseMany', ids),
      resume: (id: string) => callDownloads('resume', id),
      resumeMany: (ids: string[]) => callDownloads('resumeMany', ids),
      cancel: (id: string) => callDownloads('cancel', id),
      remove: (id: string, deleteFile: boolean) => callDownloads('remove', id, deleteFile),
      removeMany: (ids: string[], deleteFile: boolean) => callDownloads('removeMany', ids, deleteFile),
      clearCompleted: () => callDownloads('clearCompleted'),
      openFolder: (id: string) => callDownloads('openFolder', id),
      openFile: (id: string) => callDownloads('openFile', id),
      onChanged: (cb: any) => subscribeDownloads('onChanged', cb),
      onCompleted: (cb: any) => subscribeDownloads('onCompleted', cb)
    },
    local: {
      scan: (folders: string[], files: string[]) => mobileLocal.scan(folders, files),
      watch: (folders: string[], _files: string[]) => mobileLocal.watch(folders),
      checkChanges: () => mobileLocal.checkChanges(),
      onChanged: (cb: any) => mobileLocal.onChanged(cb),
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
      ensureCover: (filePath: string, key: string) => mobileLocal.ensureCover(filePath, key),
      readEmbeddedLyric: async (filePath: string) => {
        try {
          const res = await PulqueNative.readEmbeddedLyric({ path: filePath })
          return res?.lyric || ''
        } catch {
          return ''
        }
      },
      classifyPaths: (paths: string[]) => mobileLocal.classifyPaths(paths),
      reveal: (filePath: string) => mobileLocal.reveal(filePath),
      deleteFiles: async (paths: string[]) => {
        const list = paths || []
        let deleted = 0
        const failed: string[] = []
        const remaining: string[] = []
        // 先走无需“所有文件访问权限”的智能删除：应用自己下载到公共音乐目录的文件
        // 可以直接通过 MediaStore/路径删除，不再一上来就要求用户去系统设置授权。
        for (const p of list) {
          try {
            const res: any = await (PulqueNative as any).deleteDownloadedFile?.({ path: p })
            if (res && (res.deleted || res.exists === false)) {
              deleted++
              continue
            }
          } catch {
            // 旧版原生层无此接口或删除失败，交给后续权限/直删流程
          }
          remaining.push(p)
        }
        if (!remaining.length) return { deleted, failed }
        let hasAccess = true
        try {
          const access = await PulqueNative.hasAllFilesAccess()
          hasAccess = Boolean(access?.granted)
        } catch {
          // 旧版原生层没有权限接口时继续尝试直接删除
          hasAccess = true
        }
        if (!hasAccess) {
          try {
            await PulqueNative.requestAllFilesAccess()
          } catch {
            // ignore
          }
          return { deleted, failed: remaining, needPermission: true }
        }
        for (const p of remaining) {
          try {
            await PulqueNative.deleteFile({ path: p })
            deleted++
          } catch {
            failed.push(p)
          }
        }
        return { deleted, failed }
      },
      deleteDownloadedFile: async (options: { path?: string; uri?: string }) => {
        try {
          const res: any = await (PulqueNative as any).deleteDownloadedFile(options || {})
          return { deleted: Boolean(res?.deleted), exists: Boolean(res?.exists) }
        } catch {
          return { deleted: false, exists: true }
        }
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
      login: async (input: any) => {
        const result = await mobileSync.login(input)
        mobileCloudMusic.resetMemoryCache()
        return result
      },
      saveConfig: (input: any) => mobileSync.saveConfig(input),
      test: (input?: any) => mobileSync.test(input),
      pull: () => mobileSync.pull(),
      remoteMeta: () => mobileSync.remoteMeta(),
      push: (payload: any, options?: any) => mobileSync.push(payload, options),
      setLastSync: (ts: number) => mobileSync.setLastSync(ts),
      logout: async () => {
        const result = await mobileSync.logout()
        mobileCloudMusic.resetMemoryCache()
        return result
      }
    },
    cloudMusic: {
      manifest: (options?: { revalidate?: boolean; force?: boolean }) => mobileCloudMusic.manifest(options),
      uploadTrack: (request: any) => mobileCloudMusic.uploadTrack(request),
      cancelUpload: (requestId?: string) => mobileCloudMusic.cancelUpload(requestId),
      ensureAudio: (entryId: string) => mobileCloudMusic.ensureAudio(entryId),
      cover: (entryId: string) => mobileCloudMusic.cover(entryId),
      deleteEntry: (entryId: string) => mobileCloudMusic.deleteEntry(entryId),
      cacheStats: () => mobileCloudMusic.cacheStats(),
      clearCache: () => mobileCloudMusic.clearCache(),
      onUploadProgress: (cb: (event: any) => void) => {
        let disposed = false
        let handle: any = null
        PulqueNative.addListener('cloudUploadProgress', (data: any) => {
          if (!disposed) cb(data)
        })
          .then((h: any) => {
            if (disposed) h?.remove?.()
            else handle = h
          })
          .catch(() => undefined)
        return () => {
          disposed = true
          try {
            handle?.remove?.()
          } catch {
            // ignore
          }
        }
      },
      notifyUploadState: async (state: any) => {
        try {
          await (PulqueNative as any).updateTransferNotification?.({
            id: 4301,
            title: state.active ? '正在上传到自建云端曲库' : state.paused ? '云端上传已暂停' : '云端上传完成',
            text: state.text || '',
            progress: state.active ? Number(state.percent || 0) : 100,
            total: 100,
            ongoing: Boolean(state.active),
            indeterminate: false
          })
        } catch {
          // ignore notification errors
        }
      }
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
      if (settings) applySettingsToApi(settings)
      if (settings?.theme) applyStatusBar(settings.theme).catch(() => undefined)
    })
    .catch(() => undefined)
}
