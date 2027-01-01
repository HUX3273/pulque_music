import { Capacitor } from '@capacitor/core'
import type { LocalChangeEvent, LocalScanProgress, LocalScanResult, Track } from '@shared/types'
import { PulqueNative, type NativeAudioItem } from './native'
import { hashLocalPath } from '@shared/localHash'
import { normalizeLocalTrackMeta } from '@/lib/localSync'

const progressListeners = new Set<(p: LocalScanProgress) => void>()
const changeListeners = new Set<(event: LocalChangeEvent) => void>()
let audioChangeHandle: { remove?: () => void } | null = null
let audioChangeStarting = false
let audioChangeStopped = false

function emitProgress(p: LocalScanProgress): void {
  for (const cb of progressListeners) {
    try {
      cb(p)
    } catch {
      // ignore
    }
  }
}

function emitLocalChange(event: LocalChangeEvent): void {
  for (const cb of changeListeners) {
    try {
      cb(event)
    } catch {
      // ignore
    }
  }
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

function nativeItemToTrack(item: NativeAudioItem): Track | null {
  if (!item || (!item.path && !item.uri)) return null
  const ext = extOf(item.path || item.title || '')
  const lossless = ext === 'flac' || ext === 'wav' || ext === 'ape' || ext === 'aiff'
  const cover = item.coverPath ? Capacitor.convertFileSrc(item.coverPath) : null
  const estimatedBitrate =
    item.bitrate && item.bitrate > 0
      ? item.bitrate
      : item.size && item.duration && item.duration > 0
        ? Math.round((item.size * 8000) / item.duration)
        : undefined
  return {
    id: `local:${hashLocalPath(item.path || item.uri || item.id)}`,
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
  }
}

function ensureAudioChangeSubscription(): void {
  if (audioChangeHandle || audioChangeStarting || audioChangeStopped) return
  audioChangeStarting = true
  Promise.resolve(
    PulqueNative.addListener('audioLibraryChanged', (data: any) => {
      if (!data) return
      if (data.full) {
        emitLocalChange({ full: true })
        return
      }
      const upserted = (Array.isArray(data.upserted) ? (data.upserted as NativeAudioItem[]) : [])
        .map(nativeItemToTrack)
        .filter((track): track is Track => Boolean(track))
        .map((track) => normalizeLocalTrackMeta(track))
      const removedPaths = (Array.isArray(data.removedPaths) ? data.removedPaths : [])
        .map((p: unknown) => String(p || '').trim())
        .filter(Boolean)
      if (!upserted.length && !removedPaths.length) return
      emitLocalChange({ upserted, removedPaths })
    })
  )
    .then((handle) => {
      audioChangeStarting = false
      if (audioChangeStopped) {
        try {
          handle?.remove?.()
        } catch {
          // ignore
        }
      } else {
        audioChangeHandle = handle
      }
    })
    .catch(() => {
      audioChangeStarting = false
    })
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
      const track = nativeItemToTrack(item)
      if (!track) {
        skipped++
        continue
      }
      tracks.push(track)
      if (i % 20 === 0 || i === items.length - 1) {
        emitProgress({ current: i + 1, total: items.length, file: item.title || '' })
      }
    }
    emitProgress({ current: items.length, total: items.length, file: '' })
    return { tracks: tracks.map((t) => normalizeLocalTrackMeta(t)), scanned: items.length, skipped, durationMs: Date.now() - started }
  },

  async watch(folders: string[]): Promise<void> {
    ensureAudioChangeSubscription()
    try {
      await (PulqueNative as any).setAudioWatchFolders?.({ folders: folders || [] })
    } catch {
      // ignore; 原生监听会按全库过滤兜底
    }
  },

  /** 主动触发一次轻量 MediaStore 签名对账（本地页可见时低频轮询，发现外部增删改后增量推送）。 */
  async checkChanges(): Promise<void> {
    ensureAudioChangeSubscription()
    try {
      await (PulqueNative as any).checkAudioChanges?.()
    } catch {
      // 旧原生版本无该方法时静默忽略
    }
  },

  onChanged(cb: (event: LocalChangeEvent) => void): () => void {
    changeListeners.add(cb)
    ensureAudioChangeSubscription()
    return () => {
      changeListeners.delete(cb)
      if (!changeListeners.size && audioChangeHandle) {
        try {
          audioChangeHandle.remove?.()
        } catch {
          // ignore
        }
        audioChangeHandle = null
        audioChangeStopped = false
      }
    }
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
