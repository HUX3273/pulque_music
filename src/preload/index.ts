import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import type {
  ApiSource,
  BackupData,
  CloudMusicAudioResult,
  CloudMusicCoverResult,
  CloudMusicManifestView,
  CloudMusicUploadNotificationState,
  CloudMusicUploadProgressEvent,
  CloudMusicUploadRequest,
  CloudMusicUploadResult,
  CoverCandidate,
  DesktopLyricPayload,
  DownloadQuality,
  DownloadTask,
  LocalChangeEvent,
  LocalScanProgress,
  PlayerSyncPayload,
  SyncConfigInput,
  SyncLoginInput,
  SyncLoginResult,
  SyncPayload,
  SyncPullResult,
  SyncPushResult,
  SyncRemoteMeta,
  SyncStatus,
  SyncTestResult,
  Track
} from '@shared/types'

function on<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, payload: T) => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api = {
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
    close: () => ipcRenderer.invoke('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:isMaximized') as Promise<boolean>,
    onMaximized: (cb: (maximized: boolean) => void) => on('window:maximized', cb)
  },
  app: {
    info: () => ipcRenderer.invoke('app:info'),
    openExternal: (url: string) => ipcRenderer.invoke('app:openExternal', url),
    showItemInFolder: (path: string) => ipcRenderer.invoke('app:showItemInFolder', path),
    openPath: (path: string) => ipcRenderer.invoke('app:openPath', path),
    openDataDir: () => ipcRenderer.invoke('app:openDataDir'),
    quit: () => ipcRenderer.invoke('app:quit')
  },
  store: {
    get: (ns: string) => ipcRenderer.invoke('store:get', ns),
    set: (ns: string, value: unknown) => ipcRenderer.invoke('store:set', ns, value)
  },
  coverCache: {
    cache: (options: { key: string; url?: string; dataBase64?: string; mime?: string }) =>
      ipcRenderer.invoke('coverCache:cache', options),
    delete: (options: { key?: string; filePath?: string }) => ipcRenderer.invoke('coverCache:delete', options),
    stats: () => ipcRenderer.invoke('coverCache:stats'),
    clear: () => ipcRenderer.invoke('coverCache:clear')
  },
  api: {
    search: (keyword: string, source: ApiSource, page: number, limit: number) =>
      ipcRenderer.invoke('api:search', keyword, source, page, limit),
    searchPlaylists: (keyword: string, page: number, limit: number) =>
      ipcRenderer.invoke('api:searchPlaylists', keyword, page, limit),
    searchAlbums: (keyword: string, page: number, limit: number) =>
      ipcRenderer.invoke('api:searchAlbums', keyword, page, limit),
    searchArtists: (keyword: string, page: number, limit: number) =>
      ipcRenderer.invoke('api:searchArtists', keyword, page, limit),
    searchPrograms: (keyword: string, page: number, limit: number) =>
      ipcRenderer.invoke('api:searchPrograms', keyword, page, limit),
    searchVideos: (keyword: string, page: number, limit: number) =>
      ipcRenderer.invoke('api:searchVideos', keyword, page, limit),
    suggest: (keyword: string) => ipcRenderer.invoke('api:suggest', keyword),
    home: (force = false) => ipcRenderer.invoke('api:home', force),
    charts: () => ipcRenderer.invoke('api:charts'),
    playlist: (id: string) => ipcRenderer.invoke('api:playlist', id),
    playlistSquare: (cat: string, order: string, limit: number, offset: number) =>
      ipcRenderer.invoke('api:playlistSquare', cat, order, limit, offset),
    artist: (id: string) => ipcRenderer.invoke('api:artist', id),
    album: (id: string) => ipcRenderer.invoke('api:album', id),
    comments: (id: string, limit: number, offset: number) =>
      ipcRenderer.invoke('api:comments', id, limit, offset),
    lyric: (track: Track) => ipcRenderer.invoke('api:lyric', track),
    lyricReload: (track: Track) => ipcRenderer.invoke('api:lyric', track, true),
    pic: (track: Track, size: number) => ipcRenderer.invoke('api:pic', track, size),
    bestCover: (track: Track, size = 1000) => ipcRenderer.invoke('api:bestCover', track, size) as Promise<string | null>,
    coverCandidates: (track: Track, size = 1000) =>
      ipcRenderer.invoke('api:coverCandidates', track, size) as Promise<CoverCandidate[]>,
    playUrl: (track: Track, br: number, forceRefresh = false) =>
      ipcRenderer.invoke('api:playUrl', track, br, forceRefresh),
    sourceHealth: () => ipcRenderer.invoke('api:sourceHealth'),
    prefetch: (track: Track, br: number) => ipcRenderer.invoke('api:prefetch', track, br),
    test: () => ipcRenderer.invoke('api:test'),
    warmupMusicFree: () => ipcRenderer.invoke('api:warmupMusicFree'),
    clearCache: () => ipcRenderer.invoke('api:clearCache'),
    fetchJson: (
      url: string,
      init?: { method?: string; headers?: Record<string, string>; body?: string },
      timeoutMs?: number
    ) => ipcRenderer.invoke('api:fetchJson', url, init, timeoutMs)
  },
  downloads: {
    list: () => ipcRenderer.invoke('downloads:list') as Promise<DownloadTask[]>,
    add: (track: Track, quality: DownloadQuality, options?: { replaceLocalPath?: string; replaceLocalTrackId?: string }) =>
      ipcRenderer.invoke('downloads:add', track, quality, options) as Promise<DownloadTask>,
    addMany: (tracks: Track[], quality: DownloadQuality) =>
      ipcRenderer.invoke('downloads:addMany', tracks, quality) as Promise<number>,
    pause: (id: string) => ipcRenderer.invoke('downloads:pause', id),
    pauseMany: (ids: string[]) => ipcRenderer.invoke('downloads:pauseMany', ids),
    resume: (id: string) => ipcRenderer.invoke('downloads:resume', id),
    resumeMany: (ids: string[]) => ipcRenderer.invoke('downloads:resumeMany', ids),
    cancel: (id: string) => ipcRenderer.invoke('downloads:cancel', id),
    remove: (id: string, deleteFile: boolean) =>
      ipcRenderer.invoke('downloads:remove', id, deleteFile),
    removeMany: (ids: string[], deleteFile: boolean) =>
      ipcRenderer.invoke('downloads:removeMany', ids, deleteFile),
    clearCompleted: () => ipcRenderer.invoke('downloads:clearCompleted'),
    openFolder: (id: string) => ipcRenderer.invoke('downloads:openFolder', id),
    openFile: (id: string) => ipcRenderer.invoke('downloads:openFile', id),
    onChanged: (cb: (tasks: DownloadTask[]) => void) => on('downloads:changed', cb),
    onCompleted: (cb: (task: DownloadTask) => void) => on('downloads:completed', cb)
  },
  local: {
    scan: (folders: string[], files: string[]) =>
      ipcRenderer.invoke('local:scan', folders, files),
    watch: (folders: string[], files: string[]) =>
      ipcRenderer.invoke('local:watch', folders, files) as Promise<{ ok: boolean }>,
    checkChanges: () => Promise.resolve({ ok: true }),
    onChanged: (cb: (event: LocalChangeEvent) => void) => on<LocalChangeEvent>('local:changed', cb),
    onProgress: (cb: (p: LocalScanProgress) => void) => on('local:progress', cb),
    addFolderDialog: () => ipcRenderer.invoke('local:addFolderDialog') as Promise<string[]>,
    addFilesDialog: () => ipcRenderer.invoke('local:addFilesDialog') as Promise<string[]>,
    getLyric: (filePath: string) => ipcRenderer.invoke('local:getLyric', filePath) as Promise<string>,
    classifyPaths: (paths: string[]) =>
      ipcRenderer.invoke('local:classifyPaths', paths) as Promise<{ folders: string[]; files: string[] }>,
    reveal: (filePath: string) => ipcRenderer.invoke('local:reveal', filePath),
    deleteFiles: (paths: string[]) => ipcRenderer.invoke('local:deleteFiles', paths) as Promise<{ deleted: number; failed: string[]; needPermission?: boolean }>,
    deleteDownloadedFile: async (options: { path?: string; uri?: string }) => {
      if (!options?.path) return { deleted: false, exists: false }
      const res = await ipcRenderer.invoke('local:deleteFiles', [options.path]) as { deleted: number; failed: string[] }
      return { deleted: (res?.deleted || 0) > 0, exists: (res?.failed || []).includes(options.path) }
    }
  },
  lyrics: {
    setVisible: (visible: boolean) => ipcRenderer.invoke('lyrics:setVisible', visible),
    update: (payload: DesktopLyricPayload) => ipcRenderer.invoke('lyrics:update', payload),
    setLocked: (locked: boolean) => ipcRenderer.invoke('lyrics:setLocked', locked),
    close: () => ipcRenderer.invoke('lyrics:close'),
    getState: () => ipcRenderer.invoke('lyrics:getState') as Promise<DesktopLyricPayload | null>,
    onState: (cb: (payload: DesktopLyricPayload) => void) => on('desktop-lyric:state', cb),
    onLockChange: (cb: (locked: boolean) => void) => on('lyrics:lock-changed', cb),
    onVisibleChange: (cb: (visible: boolean) => void) => on('lyrics:visible-changed', cb)
  },
  player: {
    sync: (payload: PlayerSyncPayload) => ipcRenderer.invoke('player:sync', payload),
    onCommand: (cb: (command: string) => void) => on('player:command', cb)
  },
  update: {
    check: (currentVersion: number | string) => ipcRenderer.invoke('update:check', currentVersion) as Promise<any>,
    download: (info: any) => ipcRenderer.invoke('update:download', info) as Promise<{ path: string; size: number }>,
    install: (path: string) => ipcRenderer.invoke('update:install', path) as Promise<boolean>
  },
  playback: {
    updateState: (_state: { title: string; artist: string; album?: string; cover?: string; isPlaying: boolean; isFavorite?: boolean; duration?: number; position?: number }) => Promise.resolve(),
    updateProgress: (_state: { position: number; isPlaying: boolean }) => Promise.resolve(),
    stop: () => Promise.resolve(),
    onAction: (_cb: (action: string, data?: any) => void) => () => undefined
  },
  settings: {
    chooseDownloadDir: () => ipcRenderer.invoke('settings:chooseDownloadDir') as Promise<string | null>,
    defaultDownloadDir: () => ipcRenderer.invoke('settings:defaultDownloadDir') as Promise<string>
  },
  ai: {
    chat: (options: {
      baseUrl: string
      apiKey: string
      model: string
      messages: { role: string; content: string }[]
      temperature?: number
      maxTokens?: number
      timeoutMs?: number
    }) => ipcRenderer.invoke('ai:chat', options) as Promise<{ ok: boolean; text?: string; error?: string; status?: number; retryAfter?: string }>
  },
  sync: {
    status: () => ipcRenderer.invoke('sync:status') as Promise<SyncStatus>,
    login: (input: SyncLoginInput) => ipcRenderer.invoke('sync:login', input) as Promise<SyncLoginResult>,
    saveConfig: (input: SyncConfigInput) => ipcRenderer.invoke('sync:saveConfig', input) as Promise<SyncStatus>,
    test: (input?: Partial<SyncConfigInput>) => ipcRenderer.invoke('sync:test', input) as Promise<SyncTestResult>,
    pull: () => ipcRenderer.invoke('sync:pull') as Promise<SyncPullResult>,
    remoteMeta: () => ipcRenderer.invoke('sync:remoteMeta') as Promise<SyncRemoteMeta>,
    push: (payload: SyncPayload, options?: { ifMatch?: string; ifNoneMatch?: boolean }) =>
      ipcRenderer.invoke('sync:push', payload, options) as Promise<SyncPushResult>,
    setLastSync: (ts: number) => ipcRenderer.invoke('sync:setLastSync', ts) as Promise<boolean>,
    logout: () => ipcRenderer.invoke('sync:logout') as Promise<SyncStatus>
  },
  cloudMusic: {
    manifest: (options?: { revalidate?: boolean; force?: boolean }) =>
      ipcRenderer.invoke('cloudMusic:manifest', options) as Promise<CloudMusicManifestView>,
    uploadTrack: (request: CloudMusicUploadRequest) =>
      ipcRenderer.invoke('cloudMusic:uploadTrack', request) as Promise<CloudMusicUploadResult>,
    cancelUpload: (requestId?: string) => ipcRenderer.invoke('cloudMusic:cancelUpload', requestId) as Promise<boolean>,
    onUploadProgress: (cb: (event: CloudMusicUploadProgressEvent) => void) =>
      on<CloudMusicUploadProgressEvent>('cloudMusic:uploadProgress', cb),
    notifyUploadState: (state: CloudMusicUploadNotificationState) =>
      ipcRenderer.invoke('cloudMusic:notifyUploadState', state) as Promise<boolean>,
    ensureAudio: (entryId: string) => ipcRenderer.invoke('cloudMusic:ensureAudio', entryId) as Promise<CloudMusicAudioResult>,
    cover: (entryId: string) => ipcRenderer.invoke('cloudMusic:cover', entryId) as Promise<CloudMusicCoverResult>,
    deleteEntry: (entryId: string) => ipcRenderer.invoke('cloudMusic:deleteEntry', entryId) as Promise<CloudMusicManifestView>,
    cacheStats: () => ipcRenderer.invoke('cloudMusic:cacheStats') as Promise<{ count: number; bytes: number }>,
    clearCache: () => ipcRenderer.invoke('cloudMusic:clearCache') as Promise<{ ok: boolean }>
  },
  backup: {
    export: (data: BackupData) => ipcRenderer.invoke('backup:export', data) as Promise<{ ok: boolean; path?: string; canceled?: boolean }>,
    import: () => ipcRenderer.invoke('backup:import') as Promise<{ ok: boolean; data?: BackupData; canceled?: boolean; error?: string }>
  },
  getPathForFile: (file: File) => {
    try {
      return webUtils.getPathForFile(file)
    } catch {
      return ''
    }
  }
}

contextBridge.exposeInMainWorld('pulque', api)

export type PulqueApi = typeof api
