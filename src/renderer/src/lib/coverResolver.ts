import type { Track } from '@shared/types'

/**
 * 封面解析缓存：window.pulque.api.bestCover 是多源检索（网络较慢），
 * 这里做内存 + localStorage 两级缓存，避免同一首歌反复请求。
 */
const LS_KEY = 'qiyin.bestCovers.v1'
const mem = new Map<string, string>()
const pending = new Map<string, Promise<string | null>>()
let lsLoaded = false
let lsMap: Record<string, string> = {}
let saveTimer = 0

function loadLs() {
  if (lsLoaded) return
  lsLoaded = true
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(LS_KEY) : null
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') lsMap = parsed
    }
  } catch {
    lsMap = {}
  }
}

function scheduleSave() {
  if (saveTimer || typeof window === 'undefined') return
  saveTimer = window.setTimeout(() => {
    saveTimer = 0
    try {
      const keys = Object.keys(lsMap)
      if (keys.length > 900) {
        const trimmed: Record<string, string> = {}
        for (const k of keys.slice(-600)) trimmed[k] = lsMap[k]
        lsMap = trimmed
      }
      localStorage.setItem(LS_KEY, JSON.stringify(lsMap))
    } catch {
      // 存储满/隐私模式忽略
    }
  }, 800)
}

export function coverTrackKey(track: Pick<Track, 'source' | 'id' | 'name' | 'artist'>): string {
  const artist = (track.artist || [])[0] || ''
  return `${track.source}|${track.id}|${track.name || ''}|${artist}`
}

export function peekBestCover(track: Pick<Track, 'source' | 'id' | 'name' | 'artist'> | null | undefined): string | null {
  if (!track) return null
  loadLs()
  const key = coverTrackKey(track)
  return mem.get(key) || lsMap[key] || null
}

export function rememberBestCover(track: Pick<Track, 'source' | 'id' | 'name' | 'artist'>, url: string) {
  if (!url) return
  loadLs()
  const key = coverTrackKey(track)
  mem.set(key, url)
  lsMap[key] = url
  scheduleSave()
}

/** 清除封面缓存时同步清空多源最佳封面的内存与持久映射。 */
export function clearBestCoverCacheMemory(): void {
  mem.clear()
  lsMap = {}
  pending.clear()
  lsLoaded = true
  if (saveTimer && typeof window !== 'undefined') {
    window.clearTimeout(saveTimer)
    saveTimer = 0
  }
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(LS_KEY)
  } catch {
    // ignore
  }
}

export function resolveBestCover(track: Track): Promise<string | null> {
  if (!track) return Promise.resolve(null)
  const key = coverTrackKey(track)
  const hit = peekBestCover(track)
  if (hit) return Promise.resolve(hit)
  if (pending.has(key)) return pending.get(key) as Promise<string | null>
  const api = typeof window !== 'undefined' ? (window as any).pulque?.api : null
  if (!api || typeof api.bestCover !== 'function') return Promise.resolve(null)
  const p: Promise<string | null> = Promise.resolve(api.bestCover(track, 1000))
    .then((url: unknown) => {
      if (typeof url === 'string' && /^(https?:|data:|pulque:|qiyin:)/.test(url)) {
        rememberBestCover(track, url)
        return url
      }
      return null
    })
    .catch(() => null)
    .finally(() => {
      pending.delete(key)
    })
  pending.set(key, p)
  return p
}