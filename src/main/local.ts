import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { parseFile, selectCover } from 'music-metadata'
import type { LocalScanProgress, LocalScanResult, Track } from '@shared/types'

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

export class LocalLibrary {
  private index: Record<string, IndexEntry> = {}
  private coversDir: string
  private indexFile: string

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

  private findSidecarCover(filePath: string): string | null {
    const dir = path.dirname(filePath)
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
