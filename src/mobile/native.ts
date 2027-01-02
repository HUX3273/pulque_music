import { registerPlugin } from '@capacitor/core'

export interface NativeDownloadInfo {
  id: number
  status: 'pending' | 'running' | 'paused' | 'successful' | 'failed' | 'unknown'
  progress: number
  receivedBytes: number
  totalBytes: number
  localUri?: string
  localPath?: string
  reason?: number
  error?: string
}

export interface NativeAudioItem {
  id: string
  title: string
  artist: string
  album: string
  duration: number
  path: string
  uri: string
  size: number
  bitrate?: number
  sampleRate?: number
  mime?: string
  coverPath?: string | null
  albumId?: string
  dateAdded?: number
}

export interface PulqueNativePlugin {
  notifyForegroundReady(): Promise<void>
  enqueueDownload(options: {
    url: string
    fileName: string
    headers?: Record<string, string>
  }): Promise<{ id: number; fileName: string }>
  queryDownloads(): Promise<{ items: NativeDownloadInfo[] }>
  removeDownload(options: { id: number }): Promise<void>
  openDownloadedFile(options: { uri?: string; path?: string; mime?: string }): Promise<void>
  openFolder(options: { path: string }): Promise<void>
  fileExists(options: { path: string }): Promise<{ exists: boolean }>
  deleteFile(options: { path?: string; uri?: string }): Promise<{ deleted?: boolean }>
  deleteDownloadedFile(options: { path?: string; uri?: string }): Promise<{ deleted?: boolean; exists?: boolean }>
  hasAllFilesAccess(): Promise<{ granted: boolean }>
  requestAllFilesAccess(): Promise<void>
  scanAudio(options?: { folders?: string[] }): Promise<{ items: NativeAudioItem[] }>
  setAudioWatchFolders(options: { folders: string[] }): Promise<{ ok: boolean }>
  checkAudioChanges(): Promise<{ ok: boolean }>
  pickFolder(): Promise<{ uri?: string; name?: string; cancelled?: boolean }>
  scanMediaFiles(options: { paths: string[] }): Promise<{ ok: boolean }>
  readTextFile(options: { path: string }): Promise<{ text: string }>
  readEmbeddedLyric(options: { path: string }): Promise<{ lyric?: string }>
  readEmbeddedCover(options: { path: string; key?: string }): Promise<{ coverPath?: string }>
  getDeviceName(): Promise<{ name: string }>
  openFileByPath(options: { path: string }): Promise<void>
  downloadUpdateApk(options: { url: string; headers?: Record<string, string>; fileName?: string; expectedSha256?: string; expectedSize?: number }): Promise<{ path: string; size: number }>
  installApk(options: { path: string }): Promise<void>
  setStatusBarTheme(options: { theme: string }): Promise<void>
  updatePlaybackState(options: { title: string; artist: string; album?: string; cover?: string; isPlaying: boolean; isFavorite?: boolean; duration?: number; position?: number; rate?: number }): Promise<void>
  updatePlaybackProgress(options: { position: number; isPlaying: boolean; rate?: number }): Promise<void>
  stopPlaybackService(): Promise<void>
  isIgnoringBatteryOptimizations(): Promise<{ ignoring: boolean; powerSaveMode?: boolean }>
  requestIgnoreBatteryOptimizations(): Promise<void>
  openApplicationDetailsSettings(): Promise<void>
  addListener(eventName: string, listener: (data: any) => void): Promise<{ remove: () => void }>
  probeAudio(options: { url: string; headers?: Record<string, string> }): Promise<{ status: number; contentType?: string; contentLength?: string; contentRange?: string; bytesBase64?: string }>
  embedTags(options: { path: string; title: string; artist: string; album?: string; coverUrl?: string; lyric?: string }): Promise<{ cover?: boolean; lyric?: boolean; warning?: string }>
  publishDownloadedFile(options: { path: string; fileName?: string }): Promise<{ path: string; uri: string; fileName?: string }>
  saveImage(options: { url?: string; filePath?: string; base64?: string; mime?: string; fileName?: string }): Promise<{ ok: boolean; path?: string; size?: number }>
  copyText(options: { text: string }): Promise<{ ok: boolean }>
  cacheCover(options: { key: string; url?: string; dataBase64?: string; mime?: string }): Promise<{ ok: boolean; path: string; bytes: number; mime: string }>
  deleteCachedCover(options: { key?: string; filePath?: string }): Promise<{ deleted: boolean }>
  coverCacheStats(): Promise<{ count: number; bytes: number }>
  clearCoverCache(): Promise<{ ok: boolean }>
  setAudioEffect(options: { preset: string }): Promise<{ supported?: boolean; preset?: string; eq?: boolean }>
  webdavRequest(options: {
    url: string
    method: string
    headers?: Record<string, string>
    body?: string
    timeoutMs?: number
  }): Promise<{ status: number; text: string; etag?: string; lastModified?: string; contentLength?: string; retryAfter?: string }>
  cloudHashAudioFile(options: { path?: string; uri?: string }): Promise<{ sha256: string; size: number }>
  cloudUploadAudioFile(options: {
    url: string
    headers?: Record<string, string>
    sourcePath?: string
    sourceUri?: string
    keyB64: string
    ivB64: string
    expectedSize: number
    mime?: string
    requestId?: string
  }): Promise<{ status: number; etag?: string; plainSize: number; encryptedSize: number; errorText?: string }>
  cloudCancelUpload(options: { requestId: string }): Promise<{ cancelled: boolean }>
  updateTransferNotification(options: {
    id?: number
    title: string
    text?: string
    progress?: number
    total?: number
    ongoing?: boolean
    indeterminate?: boolean
  }): Promise<void>
  clearTransferNotification(options: { id?: number }): Promise<void>
  cloudDownloadAudioFile(options: {
    url: string
    headers?: Record<string, string>
    keyB64: string
    ivB64: string
    contentHash: string
    encSize: number
    plainSize: number
    ext?: string
  }): Promise<{ path: string; size: number; cached: boolean }>
  cloudAudioCacheStats(): Promise<{ count: number; bytes: number }>
  clearCloudAudioCache(): Promise<{ ok: boolean }>
}

export const PulqueNative = registerPlugin<PulqueNativePlugin>('PulqueNative')
