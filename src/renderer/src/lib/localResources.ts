import type { Track } from '@shared/types'
import { isLocalCoverUrl } from '@shared/cover'

/** 本地歌曲自身封面/歌词资源探测与内存缓存：本地文件永远先于线上缓存与线上请求。 */

const rawLyricCache = new Map<string, string>()
const MAX_RAW_LYRIC_ENTRIES = 80
const localLyricInflight = new Map<string, Promise<{ raw: string; failed: boolean; error?: string }>>()
const localCoverInflight = new Map<string, Promise<string>>()
// 本地封面探测结果缓存：'' 表示已确认本地文件内嵌/同目录都没有封面，允许回退线上匹配；
// 未命中该缓存表示尚未探测，播放页/列表必须先做本地判断，不能提前请求线上封面。
const localCoverProbeCache = new Map<string, string>()
let localCoverProbeActive = 0
const localCoverProbeQueue: Array<() => void> = []
const LOCAL_COVER_PROBE_CONCURRENCY = 2

function localCoverProbeKey(track: Pick<Track, 'id' | 'filePath'>): string {
  return `${track.filePath || ''}|${track.id || ''}`
}

export function isLocalCoverProbeDone(track: Pick<Track, 'id' | 'filePath'> | null | undefined): boolean {
  if (!track) return true
  return localCoverProbeCache.has(localCoverProbeKey(track))
}

export function getLocalCoverProbeResult(track: Pick<Track, 'id' | 'filePath'> | null | undefined): string | null {
  if (!track) return null
  const hit = localCoverProbeCache.get(localCoverProbeKey(track))
  return hit === undefined ? null : hit
}

async function runLocalCoverProbeLimited<T>(job: () => Promise<T>): Promise<T> {
  while (localCoverProbeActive >= LOCAL_COVER_PROBE_CONCURRENCY) {
    await new Promise<void>((resolve) => localCoverProbeQueue.push(resolve))
  }
  localCoverProbeActive += 1
  try {
    return await job()
  } finally {
    localCoverProbeActive = Math.max(0, localCoverProbeActive - 1)
    const next = localCoverProbeQueue.shift()
    if (next) next()
  }
}

export function hasLocalCoverResource(track: Pick<Track, 'source' | 'pic'> | null | undefined): boolean {
  return Boolean(track && track.source === 'local' && track.pic && isLocalCoverUrl(track.pic))
}

/**
 * 确保本地歌曲的内嵌/同目录封面已解析为本地地址。
 * 只在本地歌曲当前没有本地封面时触发一次原生读取（不发起任何网络请求），并优先于历史线上封面缓存。
 */
export async function ensureLocalCoverResource(track: Pick<Track, 'source' | 'id' | 'filePath' | 'pic'> | null | undefined): Promise<string> {
  if (!track || track.source !== 'local' || !track.filePath) return ''
  if (hasLocalCoverResource(track)) return String(track.pic || '')
  if (typeof window === 'undefined') return ''
  const probeKey = localCoverProbeKey(track)
  if (localCoverProbeCache.has(probeKey)) return localCoverProbeCache.get(probeKey) || ''
  const fn = (window as any).pulque?.local?.ensureCover
  if (typeof fn !== 'function') {
    localCoverProbeCache.set(probeKey, '')
    return ''
  }
  const existing = localCoverInflight.get(probeKey)
  if (existing) return existing
  const pending = (async () => {
    try {
      const url = await runLocalCoverProbeLimited(() => fn(track.filePath, track.id || ''))
      const value = String(url || '')
      const cover = value && isLocalCoverUrl(value) ? value : ''
      localCoverProbeCache.set(probeKey, cover)
      return cover
    } catch {
      // 探测通道异常（例如旧原生版本无该方法）也记为已检查，允许后续线上兜底，避免永久空白
      localCoverProbeCache.set(probeKey, '')
      return ''
    } finally {
      localCoverInflight.delete(probeKey)
    }
  })()
  localCoverInflight.set(probeKey, pending)
  return pending
}

export interface LocalLyricReadResult {
  raw: string
  /** 读取通道真实报错（区别于确认没有本地歌词资源）；用于「加载失败」与「暂无歌词」彻底分离 */
  failed: boolean
  error?: string
}

/** 读取本地歌曲自带歌词并保留失败信息：优先同目录 .lrc，其次音频内嵌歌词。 */
export async function readLocalLyricResourceDetailed(
  track: Pick<Track, 'source' | 'filePath'> | null | undefined,
  fresh = false
): Promise<LocalLyricReadResult> {
  if (!track || track.source !== 'local' || !track.filePath) return { raw: '', failed: false }
  const key = track.filePath
  if (!fresh) {
    const hit = rawLyricCache.get(key)
    if (hit !== undefined) return { raw: hit, failed: false }
    const pendingHit = localLyricInflight.get(key)
    if (pendingHit) return pendingHit
  }
  if (typeof window === 'undefined') return { raw: '', failed: false }
  const local = (window as any).pulque?.local
  if (!local) return { raw: '', failed: false }
  const pending = (async (): Promise<LocalLyricReadResult> => {
    let raw = ''
    let firstError = ''
    let embeddedError = ''
    try {
      raw = String((await local.getLyric(track.filePath)) || '')
    } catch (err) {
      firstError = String((err as any)?.message || err || '读取本地歌词失败')
    }
    if (!raw && typeof local.readEmbeddedLyric === 'function') {
      try {
        raw = String((await local.readEmbeddedLyric(track.filePath)) || '')
      } catch (err) {
        embeddedError = String((err as any)?.message || err || '读取内嵌歌词失败')
      }
    }
    const failed = !raw && Boolean(firstError) && (Boolean(embeddedError) || typeof local.readEmbeddedLyric !== 'function')
    if (failed) {
      // 失败结果不写入负缓存，用户点击重试时会真实重新读盘/读内嵌歌词。
      return { raw: '', failed: true, error: embeddedError || firstError || '读取本地歌词失败' }
    }
    // 正负结果都进短缓存：没有本地歌词的歌曲也记住“已检查”，避免每次 fetch 都重复读盘/解内嵌歌词。
    if (rawLyricCache.has(key)) rawLyricCache.delete(key)
    rawLyricCache.set(key, raw.trim() ? raw : '')
    while (rawLyricCache.size > MAX_RAW_LYRIC_ENTRIES) {
      const first = rawLyricCache.keys().next().value
      if (first === undefined) break
      rawLyricCache.delete(first)
    }
    return { raw, failed: false }
  })()
  localLyricInflight.set(key, pending)
  try {
    return await pending
  } finally {
    if (localLyricInflight.get(key) === pending) localLyricInflight.delete(key)
  }
}

/** 读取本地歌曲自带歌词（兼容旧调用方，仅返回原始文本） */
export async function readLocalLyricResource(
  track: Pick<Track, 'source' | 'filePath'> | null | undefined,
  fresh = false
): Promise<string> {
  return (await readLocalLyricResourceDetailed(track, fresh)).raw
}

export function clearLocalLyricResourceCache(): void {
  rawLyricCache.clear()
}
