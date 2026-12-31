import { Capacitor } from '@capacitor/core'
import type { LocalScanProgress, LocalScanResult, Track } from '@shared/types'
import { PulqueNative } from './native'
import { normalizeLocalTrackMeta } from '@/lib/localSync'

const progressListeners = new Set<(p: LocalScanProgress) => void>()

function emitProgress(p: LocalScanProgress): void {
  for (const cb of progressListeners) {
    try {
      cb(p)
    } catch {
      // ignore
    }
  }
}

function hashString(input: string): string {
  let h1 = 0xdeadbeef ^ input.length
  let h2 = 0x41c6ce57 ^ input.length
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16)
}

function splitArtists(input: string): string[] {
  return (input || '')
    .split(/\s*(?:\/|、|,|&|;|feat\.?|ft\.?)\s*/i)
    .map((s) => s.trim())
    .filter(Boolean)
}

function extOf(path: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(path || '')
  return m ? m[1].toLowerCase() : ''
}

export const mobileLocal = {
  async scan(folders: string[], _files: string[]): Promise<LocalScanResult> {
    const started = Date.now()
    const selected = (folders || []).filter(Boolean)
    emitProgress({ current: 0, total: 0, file: selected.length ? '正在扫描所选文件夹…' : '正在扫描手机中的音乐…' })
    const res = await PulqueNative.scanAudio({ folders: selected })
    const items = res.items || []
    const tracks: Track[] = []
    let skipped = 0
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      if (!item.path && !item.uri) {
        skipped++
        continue
      }
      const ext = extOf(item.path || item.title || '')
      const lossless = ext === 'flac' || ext === 'wav' || ext === 'ape' || ext === 'aiff'
      const cover = item.coverPath ? Capacitor.convertFileSrc(item.coverPath) : null
      const estimatedBitrate =
        item.bitrate && item.bitrate > 0
          ? item.bitrate
          : item.size && item.duration && item.duration > 0
            ? Math.round((item.size * 8000) / item.duration)
            : undefined
      tracks.push({
        id: `local:${hashString(item.path || item.uri || item.id)}`,
        name: item.title || '未知歌曲',
        artist: splitArtists(item.artist).length ? splitArtists(item.artist) : ['未知歌手'],
        album: item.album || '未知专辑',
        pic: cover,
        source: 'local',
        url_id: item.path || item.uri,
        lyric_id: item.path || item.uri,
        duration: item.duration || 0,
        filePath: item.path || item.uri,
        fileName: (item.path || '').split('/').pop() || item.title,
        format: (ext || 'audio').toUpperCase(),
        bitrate: estimatedBitrate,
        sampleRate: item.sampleRate,
        lossless,
        size: item.size,
        mtimeMs: item.dateAdded || Date.now()
      })
      if (i % 20 === 0 || i === items.length - 1) {
        emitProgress({ current: i + 1, total: items.length, file: item.title || '' })
      }
    }
    emitProgress({ current: items.length, total: items.length, file: '' })
    return { tracks: tracks.map((t) => normalizeLocalTrackMeta(t)), scanned: items.length, skipped, durationMs: Date.now() - started }
  },

  async addFolderDialog(): Promise<string[]> {
    try {
      const res = await PulqueNative.pickFolder()
      if (res?.uri) return [res.uri]
    } catch {
      // ignore
    }
    return []
  },

  async addFilesDialog(): Promise<string[]> {
    return []
  },

  async getLyric(filePath: string): Promise<string> {
    if (!filePath) return ''
    const base = filePath.replace(/\.[^./]+$/, '')
    for (const ext of ['.lrc', '.LRC']) {
      try {
        const res = await PulqueNative.readTextFile({ path: base + ext })
        if (res?.text && res.text.trim()) return res.text
      } catch {
        // 尝试下一个后缀或内嵌歌词
      }
    }
    try {
      const embedded = await PulqueNative.readEmbeddedLyric({ path: filePath })
      return embedded?.lyric || ''
    } catch {
      return ''
    }
  },

  async ensureCover(filePath: string, key: string): Promise<string> {
    if (!filePath) return ''
    try {
      const res = await PulqueNative.readEmbeddedCover({ path: filePath, key: key || '' })
      const coverPath = res?.coverPath || ''
      return coverPath ? Capacitor.convertFileSrc(coverPath) : ''
    } catch {
      return ''
    }
  },

  async classifyPaths(_paths: string[]): Promise<{ folders: string[]; files: string[] }> {
    return { folders: [], files: [] }
  },

  async reveal(filePath: string): Promise<void> {
    if (!filePath) return
    await PulqueNative.openFileByPath({ path: filePath }).catch(() => undefined)
  },

  onProgress(cb: (p: LocalScanProgress) => void): () => void {
    progressListeners.add(cb)
    return () => progressListeners.delete(cb)
  }
}
