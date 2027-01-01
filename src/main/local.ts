import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { parseFile, selectCover } from 'music-metadata'
import type { LocalChangeEvent, LocalScanProgress, LocalScanResult, Track } from '@shared/types'

const AUDIO_EXT = new Set([
  '.mp3',
  '.flac',
  '.m4a',
  '.aac',
  '.ogg',
  '.opus',
  '.wav',
  '.wma',
  '.ape',
  '.aiff',
  '.aif',
  '.dsf',
  '.webm'
])

const COVER_NAMES = [
  'cover.jpg',
  'cover.jpeg',
  'cover.png',
  'cover.webp',
  'folder.jpg',
  'folder.jpeg',
  'folder.png',
  'front.jpg',
  'front.jpeg',
  'front.png',
  'album.jpg',
  'album.png'
]

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '$recycle.bin',
  'system volume information',
  'windows',
  'program files',
  'program files (x86)',
  'programdata'
])

interface IndexEntry {
  mtimeMs: number
  size: number
  coverCachePath?: string | null
  track: Track
}

function b64url(input: string): string {
  return Buffer.from(input, 'utf8').toString('base64url')
}

function hash(input: string): string {
  return crypto.createHash('sha1').update(input).digest('hex')
}

function extFromMime(mime?: string): string {
  const m = (mime || '').toLowerCase()
  if (m.includes('png')) return '.png'
  if (m.includes('webp')) return '.webp'
  if (m.includes('gif')) return '.gif'
  if (m.includes('bmp')) return '.bmp'
  return '.jpg'
}

function splitArtists(common: any): string[] {
  if (Array.isArray(common.artists) && common.artists.length) {
    return common.artists.map((a: string) => String(a).trim()).filter(Boolean)
  }
  if (common.artist) {
    return String(common.artist)
      .split(/\s*(?:\/|、|,|&|;|feat\.?|ft\.?)\s*/i)
      .map((s) => s.trim())
      .filter(Boolean)
  }
  return []
}

interface WatchRoot {
  root: string
  recursive: boolean
  onlyFiles: Set<string> | null
}

export class LocalLibrary {
  private index: Record<string, IndexEntry> = {}
  private coversDir: string
  private indexFile: string
  private watchers: fs.FSWatcher[] = []
  private watchFolders: string[] = []
  private watchFiles: string[] = []
  private watchConfigKey = ''
  private watchCallback: ((event: LocalChangeEvent) => void) | null = null
  private watchTimer: ReturnType<typeof setTimeout> | null = null
  private pendingWatchPaths = new Map<string, { path: string; rename: boolean }>()
  private pendingWatchFull = false
  private watchFlushing = false
  private watchFlushAgain = false

  constructor(cacheDir: string) {
    this.coversDir = path.join(cacheDir, 'local-covers')
    this.indexFile = path.join(cacheDir, 'local-index.json')
    fs.mkdirSync(this.coversDir, { recursive: true })
    try {
      if (fs.existsSync(this.indexFile)) {
        this.index = JSON.parse(fs.readFileSync(this.indexFile, 'utf8')) as Record<string, IndexEntry>
      }
    } catch {
      this.index = {}
    }
  }

  private saveIndex(): void {
    try {
      fs.writeFileSync(this.indexFile, JSON.stringify(this.index), 'utf8')
    } catch {
      // ignore
    }
  }

  private collectFolder(folder: string, out: Set<string>, depth = 0): void {
    if (depth > 10) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(folder, entry.name)
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name.toLowerCase())) continue
        this.collectFolder(full, out, depth + 1)
      } else if (entry.isFile()) {
        if (AUDIO_EXT.has(path.extname(entry.name).toLowerCase())) out.add(full)
      }
    }
  }

  /**
   * 监听本地曲库变化：只对 fs.watch 推送的变更文件做定向解析与目录对账，
   * 避免定时/全量扫描；高开销解析仍复用 local-index.json 的 mtime+size 缓存。
   */
  setWatchTargets(
    folders: string[],
    files: string[],
    onChange: (event: LocalChangeEvent) => void
  ): void {
    this.watchCallback = onChange
    const cleanFolders = [...new Set((folders || []).map((f) => String(f || '').trim()).filter(Boolean).map((f) => path.resolve(f)))]
    const cleanFiles = [...new Set((files || []).map((f) => String(f || '').trim()).filter(Boolean).map((f) => path.resolve(f)))]
    const configKey = JSON.stringify([cleanFolders.slice().sort(), cleanFiles.slice().sort()])
    if (configKey === this.watchConfigKey) return
    this.watchConfigKey = configKey
    this.closeWatchers()
    this.watchFolders = cleanFolders
    this.watchFiles = cleanFiles

    const keptFolders: string[] = []
    for (const folder of cleanFolders.slice().sort((a, b) => a.length - b.length)) {
      const lower = folder.toLowerCase()
      if (keptFolders.some((parent) => lower === parent.toLowerCase() || lower.startsWith(parent.toLowerCase() + path.sep))) continue
      try {
        if (!fs.statSync(folder).isDirectory()) continue
      } catch {
        continue
      }
      keptFolders.push(folder)
    }
    const rootFolderLowers = keptFolders.map((f) => f.toLowerCase())
    const coveredByFolder = (file: string) => {
      const lower = file.toLowerCase()
      return rootFolderLowers.some((root) => lower.startsWith(root + path.sep))
    }

    for (const folder of keptFolders) {
      const root: WatchRoot = { root: folder, recursive: true, onlyFiles: null }
      try {
        let watcher: fs.FSWatcher
        try {
          watcher = fs.watch(folder, { recursive: true }, (event, filename) => this.enqueueWatchPath(root, event, filename))
        } catch {
          root.recursive = false
          watcher = fs.watch(folder, (event, filename) => this.enqueueWatchPath(root, event, filename))
        }
        watcher.on('error', () => {
          this.pendingWatchFull = true
          this.scheduleWatchFlush()
        })
        this.watchers.push(watcher)
      } catch {
        // 文件夹不可监听时由手动刷新/全量扫描兜底
      }
    }

    const parentGroups = new Map<string, { parent: string; files: Set<string> }>()
    for (const file of cleanFiles) {
      if (coveredByFolder(file)) continue
      const parent = path.dirname(file)
      const key = parent.toLowerCase()
      const group = parentGroups.get(key) || { parent, files: new Set<string>() }
      group.files.add(file.toLowerCase())
      parentGroups.set(key, group)
    }
    for (const group of parentGroups.values()) {
      try {
        const root: WatchRoot = { root: group.parent, recursive: false, onlyFiles: group.files }
        const watcher = fs.watch(group.parent, (event, filename) => this.enqueueWatchPath(root, event, filename))
        watcher.on('error', () => {
          this.pendingWatchFull = true
          this.scheduleWatchFlush()
        })
        this.watchers.push(watcher)
      } catch {
        // ignore missing parent
      }
    }
  }

  stopWatching(): void {
    this.watchCallback = null
    this.watchConfigKey = ''
    this.closeWatchers()
    this.watchFolders = []
    this.watchFiles = []
  }

  private closeWatchers(): void {
    for (const watcher of this.watchers) {
      try {
        watcher.close()
      } catch {
        // ignore
      }
    }
    this.watchers = []
    if (this.watchTimer) {
      clearTimeout(this.watchTimer)
      this.watchTimer = null
    }
    this.pendingWatchPaths.clear()
    this.pendingWatchFull = false
  }

  private enqueueWatchPath(root: WatchRoot, eventType: string, filename: string | Buffer | null): void {
    let rel = ''
    if (filename) rel = typeof filename === 'string' ? filename : filename.toString('utf8')
    if (!rel || rel.includes('\u0000')) {
      this.pendingWatchFull = true
      this.scheduleWatchFlush()
      return
    }
    const relativeParts = rel.split(/[\\/]+/).filter(Boolean)
    if (relativeParts.some((seg) => SKIP_DIRS.has(seg.toLowerCase()) || seg.startsWith('.'))) return
    const resolved = path.isAbsolute(rel) ? path.resolve(rel) : path.resolve(root.root, rel)
    if (root.onlyFiles && !root.onlyFiles.has(resolved.toLowerCase())) return
    const key = resolved.toLowerCase()
    const prev = this.pendingWatchPaths.get(key)
    this.pendingWatchPaths.set(key, {
      path: resolved,
      rename: eventType === 'rename' || Boolean(prev?.rename)
    })
    this.scheduleWatchFlush()
  }

  private scheduleWatchFlush(): void {
    if (this.watchTimer) clearTimeout(this.watchTimer)
    this.watchTimer = setTimeout(() => {
      this.watchTimer = null
      void this.flushWatchEvents()
    }, 280)
  }

  private async flushWatchEvents(): Promise<void> {
    if (this.watchFlushing) {
      this.watchFlushAgain = true
      return
    }
    this.watchFlushing = true
    try {
      do {
        this.watchFlushAgain = false
        const pending = [...this.pendingWatchPaths.values()]
        this.pendingWatchPaths.clear()
        const full = this.pendingWatchFull
        this.pendingWatchFull = false
        const cb = this.watchCallback
        if (!cb) continue
        if (full) {
          try {
            const res = await this.scan(this.watchFolders, this.watchFiles)
            if (this.watchCallback === cb) cb({ snapshot: res.tracks })
          } catch {
            if (this.watchCallback === cb) cb({ full: true })
          }
          continue
        }
        if (!pending.length) continue
        await this.processWatchBatch(pending, cb)
      } while (this.watchFlushAgain || this.pendingWatchPaths.size > 0 || this.pendingWatchFull)
    } finally {
      this.watchFlushing = false
    }
  }

  private async processWatchBatch(
    pending: Array<{ path: string; rename: boolean }>,
    cb: (event: LocalChangeEvent) => void
  ): Promise<void> {
    const upserted = new Map<string, Track>()
    const removed = new Map<string, string>()
    const dirs = new Map<string, string>()

    const removeKey = (keyLower: string): void => {
      const cached = this.index[keyLower]
      if (!cached) {
        if (!removed.has(keyLower)) removed.set(keyLower, keyLower)
        return
      }
      delete this.index[keyLower]
      removed.set(keyLower, cached.track?.filePath || keyLower)
    }
    const addUpsert = (keyLower: string, track: Track): void => {
      upserted.set(keyLower, track)
      removed.delete(keyLower)
    }
    const ingestFile = async (filePath: string, live: Set<string> | null): Promise<void> => {
      const key = path.resolve(filePath).toLowerCase()
      try {
        const st = await fs.promises.stat(filePath)
        if (!st.isFile() || st.size === 0) {
          if (this.index[key]) removeKey(key)
          return
        }
        const track = await this.parseTrack(filePath, st)
        addUpsert(key, track)
        live?.add(key)
      } catch {
        if (this.index[key]) removeKey(key)
      }
    }

    for (const item of pending) {
      const filePath = item.path
      const key = path.resolve(filePath).toLowerCase()
      const ext = path.extname(key)
      if (AUDIO_EXT.has(ext)) {
        await ingestFile(filePath, null)
        dirs.set(path.dirname(key), path.dirname(filePath))
        continue
      }
      let stat: fs.Stats | null = null
      try {
        stat = await fs.promises.stat(filePath)
      } catch {
        stat = null
      }
      if (stat?.isDirectory()) {
        const files = new Set<string>()
        this.collectFolder(filePath, files)
        const live = new Set<string>()
        for (const file of files) await ingestFile(file, live)
        const prefix = key.endsWith(path.sep) ? key : key + path.sep
        for (const indexKey of Object.keys(this.index)) {
          if ((indexKey === key || indexKey.startsWith(prefix)) && !live.has(indexKey)) removeKey(indexKey)
        }
      } else if (!stat) {
        const prefix = key.endsWith(path.sep) ? key : key + path.sep
        for (const indexKey of Object.keys(this.index)) {
          if (indexKey === key || indexKey.startsWith(prefix)) removeKey(indexKey)
        }
      }
    }

    // 对账改动文件所在目录：捕获重命名导致的旧文件名残留，以及遗漏的新文件事件。
    for (const [dirLower, dirPath] of dirs) {
      let entries: fs.Dirent[] = []
      try {
        entries = await fs.promises.readdir(dirPath, { withFileTypes: true })
      } catch {
        continue
      }
      const seen = new Set<string>()
      for (const entry of entries) {
        if (!entry.isFile() || !AUDIO_EXT.has(path.extname(entry.name).toLowerCase())) continue
        const full = path.join(dirPath, entry.name)
        const key = path.resolve(full).toLowerCase()
        seen.add(key)
        if (!this.index[key]) await ingestFile(full, null)
      }
      for (const indexKey of Object.keys(this.index)) {
        if (path.dirname(indexKey) !== dirLower) continue
        if (!seen.has(indexKey)) removeKey(indexKey)
      }
    }

    if (!upserted.size && !removed.size) return
    for (const key of upserted.keys()) removed.delete(key)
    this.saveIndex()
    if (this.watchCallback !== cb) return
    const tracks = [...upserted.values()].sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0))
    cb({ upserted: tracks, removedPaths: [...removed.values()] })
  }

  private findSidecarCover(filePath: string): string | null {    const dir = path.dirname(filePath)
    for (const name of COVER_NAMES) {
      const candidate = path.join(dir, name)
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
      } catch {
        // ignore
      }
    }
    return null
  }

  private async parseTrack(filePath: string, stat: fs.Stats): Promise<Track> {
    const key = path.resolve(filePath).toLowerCase()
    const cached = this.index[key]
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      const coverOk = !cached.coverCachePath || fs.existsSync(cached.coverCachePath)
      if (coverOk) return { ...cached.track, filePath }
    }

    let common: any = {}
    let format: any = {}
    try {
      const meta = await parseFile(filePath, { duration: true, skipCovers: false })
      common = meta.common || {}
      format = meta.format || {}
    } catch {
      common = {}
      format = {}
    }

    let coverCachePath: string | null = null
    let pic: string | null = null
    const picture = selectCover(common.picture)
    if (picture?.data) {
      const ext = extFromMime(picture.format)
      const coverFile = path.join(this.coversDir, `${hash(`${key}:${stat.mtimeMs}`)}${ext}`)
      try {
        if (!fs.existsSync(coverFile)) {
          await fs.promises.writeFile(coverFile, Buffer.from(picture.data))
        }
        coverCachePath = coverFile
        pic = `pulque://cover/${b64url(coverFile)}`
      } catch {
        pic = null
      }
    }
    if (!pic) {
      const sidecar = this.findSidecarCover(filePath)
      if (sidecar) pic = `pulque://cover/${b64url(sidecar)}`
    }

    const ext = path.extname(filePath).toLowerCase()
    const artists = splitArtists(common)
    const track: Track = {
      id: `local:${hash(key).slice(0, 16)}`,
      name: String(common.title || path.basename(filePath, ext) || '未知歌曲').trim(),
      artist: artists.length ? artists : ['未知歌手'],
      album: String(common.album || '未知专辑').trim(),
      pic,
      source: 'local',
      url_id: filePath,
      lyric_id: filePath,
      duration: format.duration ? Math.round(format.duration * 1000) : 0,
      filePath,
      fileName: path.basename(filePath),
      format: String(format.container || ext.replace('.', '') || 'audio').toUpperCase(),
      bitrate: format.bitrate ? Math.round(format.bitrate) : undefined,
      sampleRate: format.sampleRate || undefined,
      lossless: Boolean(format.lossless),
      size: stat.size,
      mtimeMs: stat.mtimeMs
    }
    this.index[key] = { mtimeMs: stat.mtimeMs, size: stat.size, coverCachePath, track }
    return track
  }

  async scan(
    folders: string[],
    files: string[],
    onProgress?: (p: LocalScanProgress) => void
  ): Promise<LocalScanResult> {
    const started = Date.now()
    const set = new Set<string>()
    for (const folder of folders || []) {
      if (!folder) continue
      try {
        if (fs.statSync(folder).isDirectory()) this.collectFolder(folder, set)
      } catch {
        // skip missing folder
      }
    }
    for (const file of files || []) {
      if (!file) continue
      try {
        if (fs.statSync(file).isFile() && AUDIO_EXT.has(path.extname(file).toLowerCase())) {
          set.add(file)
        }
      } catch {
        // skip missing file
      }
    }
    const list = [...set].sort((a, b) => a.localeCompare(b, 'zh-CN'))
    const tracks: Track[] = []
    let skipped = 0
    let cursor = 0
    let done = 0
    const total = list.length
    const worker = async () => {
      for (;;) {
        const idx = cursor++
        if (idx >= total) return
        const filePath = list[idx]
        try {
          const stat = await fs.promises.stat(filePath)
          if (!stat.isFile() || stat.size === 0) {
            skipped++
          } else {
            const track = await this.parseTrack(filePath, stat)
            tracks.push(track)
          }
        } catch {
          skipped++
        }
        done++
        if (onProgress && (done % 3 === 0 || done === total)) {
          onProgress({ current: done, total, file: path.basename(filePath) })
        }
      }
    }
    const workers = Array.from({ length: Math.min(4, Math.max(1, total)) }, () => worker())
    await Promise.all(workers)
    // Drop index entries for files that no longer exist
    const liveKeys = new Set(list.map((f) => path.resolve(f).toLowerCase()))
    for (const key of Object.keys(this.index)) {
      if (!liveKeys.has(key)) delete this.index[key]
    }
    this.saveIndex()
    tracks.sort((a, b) => (a.filePath || '').localeCompare(b.filePath || '', 'zh-CN'))
    return { tracks, scanned: total, skipped, durationMs: Date.now() - started }
  }

  async getLyric(filePath: string): Promise<string> {
    if (!filePath) return ''
    const lrcPath = filePath.replace(/\.[^.]+$/, '.lrc')
    try {
      if (fs.existsSync(lrcPath)) {
        const text = await fs.promises.readFile(lrcPath, 'utf8')
        if (text.trim()) return text
      }
    } catch {
      // ignore
    }
    try {
      const meta = await parseFile(filePath, { duration: false, skipCovers: true })
      const native: any = meta.native || {}
      const vorbis = native.vorbis || native.vorbisComments || []
      for (const tag of vorbis) {
        if (/^(LYRICS|UNSYNCEDLYRICS|LYRIC)$/i.test(String(tag.id || '')) && typeof tag.value === 'string' && tag.value.trim()) {
          return tag.value
        }
      }
      for (const key of Object.keys(native)) {
        if (!key.startsWith('ID3v2')) continue
        for (const frame of native[key] || []) {
          if (frame?.id === 'USLT' && frame.value) {
            const text = typeof frame.value === 'string' ? frame.value : frame.value.text
            if (text && String(text).trim()) return String(text)
          }
        }
      }
      const lyrics: any = meta.common?.lyrics
      if (Array.isArray(lyrics)) {
        return lyrics
          .map((l) => (typeof l === 'string' ? l : l?.text || ''))
          .filter(Boolean)
          .join('\n')
      }
      if (typeof lyrics === 'string') return lyrics
    } catch {
      // ignore
    }
    return ''
  }

  async deleteFiles(paths: string[]): Promise<{ deleted: number; failed: string[] }> {
    let deleted = 0
    const failed: string[] = []
    for (const filePath of paths || []) {
      try {
        if (!filePath || !AUDIO_EXT.has(path.extname(filePath).toLowerCase())) {
          failed.push(filePath)
          continue
        }
        const stat = await fs.promises.stat(filePath)
        if (!stat.isFile()) {
          failed.push(filePath)
          continue
        }
        await fs.promises.rm(filePath, { force: true })
        const lrcPath = filePath.replace(/\.[^.]+$/, '.lrc')
        await fs.promises.rm(lrcPath, { force: true }).catch(() => undefined)
        deleted++
      } catch {
        failed.push(filePath)
      }
    }
    return { deleted, failed }
  }

  classifyPaths(paths: string[]): { folders: string[]; files: string[] } {
    const folders: string[] = []
    const files: string[] = []
    for (const p of paths || []) {
      try {
        const stat = fs.statSync(p)
        if (stat.isDirectory()) folders.push(p)
        else if (stat.isFile() && AUDIO_EXT.has(path.extname(p).toLowerCase())) files.push(p)
      } catch {
        // ignore
      }
    }
    return { folders, files }
  }
}
