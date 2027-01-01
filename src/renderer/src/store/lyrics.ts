import { create } from 'zustand'
import { Preferences } from '@capacitor/preferences'
import type { LyricOverride, Track } from '@shared/types'
import {
  INSTRUMENTAL_LYRICS_TEXT,
  isInstrumentalLyric,
  isInstrumentalLyricResult,
  isInstrumentalTrack
} from '@shared/instrumental'
import { LYRICS_PARSER_VERSION, hasReversedBilingual, parseLyrics, type ParsedLyrics } from '@/lib/lrc'
import { safeError } from '@/lib/utils'
import { clearOnlineMatchCache, matchOnlineTrackDetailed, onlineRefFromTrack } from '@/lib/localSync'
import { readLocalLyricResourceDetailed } from '@/lib/localResources'
import { getLyricDebugMode } from '@/lib/lyricDebug'
import { findLyricOverride } from '@/lib/lyricOverrides'
import { useLibraryStore } from './library'

function lyricOverrideFor(track: Track): LyricOverride | undefined {
  const lib = useLibraryStore.getState()
  return findLyricOverride(track, lib.lyricOverrides, lib.sourceOverrides)
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve(fallback)
    }, ms)
    promise
      .then((value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      })
      .catch(() => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(fallback)
      })
  })
}

export function lyricKey(track: Pick<Track, 'source' | 'id'>): string {
  return `${track.source}:${track.id}`
}

/**
 * 歌词加载态统一判定：只要尚未得到确定的解析结果（缓存）且没有报错，就应展示加载动效，
 * 不能把“还没加载完”误显示成“暂无歌词”。真正无歌词时 fetch 会写入空 lines 的缓存对象，
 * 此时返回 false，界面才显示“暂无歌词”。
 */
export function isLyricLoadingState(
  state: {
    cache: Record<string, ParsedLyrics>
    loading: Record<string, boolean>
    errors: Record<string, string>
  },
  track: Pick<Track, 'source' | 'id'> | null | undefined
): boolean {
  if (!track) return false
  const key = lyricKey(track)
  if (state.cache[key]) return false
  if (state.loading[key]) return true
  return !state.errors[key]
}

const LEGACY_LYRIC_KEY = 'pulque_lyrics_cache_v1'
const LYRIC_PREF_KEY = 'qiyin_lyrics_cache_v2'
const MAX_PERSISTED_LYRICS = 160
const MAX_PERSISTED_LYRIC_CHARS = 2_400_000

/** 本地歌曲持久化缓存键优先用文件路径：即使曲目 id 重建/元数据修正，也能命中同一份歌词缓存。 */
function persistedLyricKey(track: Pick<Track, 'source' | 'id' | 'filePath'>): string {
  if (track.source === 'local' && track.filePath) return `local:file:${track.filePath}`
  return lyricKey(track)
}

function isLocalLyricKey(key: string): boolean {
  return key.startsWith('local:')
}

type PersistedLyricEntry = { parsed: ParsedLyrics; savedAt: number }

function detectInlineBilingualRaw(raw: string): boolean {
  const timeRe = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g
  const rows: { time: number; text: string }[] = []
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    timeRe.lastIndex = 0
    let match: RegExpExecArray | null
    let firstTime = -1
    while ((match = timeRe.exec(line))) {
      const frac = match[3] || ''
      const ms = frac.length === 1 ? Number(frac) * 100 : frac.length === 2 ? Number(frac) * 10 : Number((frac + '000').slice(0, 3))
      const t = Number(match[1]) * 60000 + Number(match[2]) * 1000 + ms
      if (firstTime < 0) firstTime = t
    }
    if (firstTime < 0) continue
    const text = line.replace(timeRe, '').trim()
    if (text) rows.push({ time: firstTime, text })
  }
  rows.sort((a, b) => a.time - b.time)
  for (let i = 1; i < rows.length; i++) {
    if (rows[i].time - rows[i - 1].time <= 60 && rows[i].text !== rows[i - 1].text) return true
  }
  return false
}

/** 旧版双语错位解析结果在启动时按新规则重排；独立 tlyric 的缓存保留译文不做破坏性重算。 */
function migratePersistedLyric(parsed: ParsedLyrics): ParsedLyrics | null {
  if (!parsed || !Array.isArray(parsed.lines)) return null
  if (parsed.parserVersion === LYRICS_PARSER_VERSION) return parsed
  // 旧缓存里可能保存了「英文歌把中文当原词、英文当翻译」的反向结果；
  // 缓存未保存曲目元信息且独立 tlyric 原文不落盘，无法可靠翻转，直接失效并在播放时按曲目语言重新拉取。
  if (parsed.hasTranslation && hasReversedBilingual(parsed.lines)) return null
  if (parsed.hasTranslation && parsed.raw && detectInlineBilingualRaw(parsed.raw)) {
    try {
      const reparsed = parseLyrics(parsed.raw)
      if (reparsed.lines.length) return reparsed
    } catch {
      // 保留原缓存
    }
  }
  return { ...parsed, parserVersion: LYRICS_PARSER_VERSION }
}

let persistedLyrics: Record<string, PersistedLyricEntry> = {}
let persistTimer: ReturnType<typeof setTimeout> | null = null
let listenersBound = false
let lyricsHydrated = false
let markLyricsHydrated: () => void = () => undefined
const lyricsHydratedPromise = new Promise<void>((resolve) => {
  markLyricsHydrated = resolve
})

function boundLyricFlushListeners(): void {
  if (listenersBound || typeof document === 'undefined') return
  listenersBound = true
  try {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushPersistedLyrics()
    })
    window.addEventListener('pagehide', () => flushPersistedLyrics())
  } catch {
    // ignore
  }
}

/** 首屏渲染前从原生偏好存储恢复歌词缓存，并迁移旧版 localStorage 缓存。 */
export async function hydrateLyricsCache(): Promise<void> {
  boundLyricFlushListeners()
  try {
    const { value } = await Preferences.get({ key: LYRIC_PREF_KEY })
    const parsed = value ? JSON.parse(value) : null
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      let migrated = false
      for (const [key, entry] of Object.entries(parsed as Record<string, PersistedLyricEntry>)) {
        if (entry && entry.parsed && Array.isArray(entry.parsed.lines) && !persistedLyrics[key]) {
          const nextParsed = migratePersistedLyric(entry.parsed)
          if (!nextParsed) {
            migrated = true
            continue
          }
          if (nextParsed !== entry.parsed) migrated = true
          persistedLyrics[key] = { ...entry, parsed: nextParsed }
        }
      }
      if (migrated) schedulePersistLyrics()
    }
  } catch {
    // ignore
  }
  try {
    const raw = localStorage.getItem(LEGACY_LYRIC_KEY)
    if (raw) {
      const legacy = JSON.parse(raw)
      if (legacy && typeof legacy === 'object' && !Array.isArray(legacy)) {
        let migrated = false
        for (const [key, entry] of Object.entries(legacy as Record<string, PersistedLyricEntry>)) {
          if (entry && entry.parsed && Array.isArray(entry.parsed.lines) && !persistedLyrics[key]) {
            const nextParsed = migratePersistedLyric(entry.parsed)
            migrated = true
            if (nextParsed) persistedLyrics[key] = { ...entry, parsed: nextParsed }
          }
        }
        localStorage.removeItem(LEGACY_LYRIC_KEY)
        if (migrated) schedulePersistLyrics()
      }
    }
  } catch {
    // ignore broken legacy cache
  } finally {
    // 通知等待中的歌词请求：缓存已就绪（修复冷启动时 fetch 先于缓存恢复导致的重启后歌词丢失）
    lyricsHydrated = true
    markLyricsHydrated()
  }
}

function loadPersistedLyric(key: string): ParsedLyrics | null {
  const entry = persistedLyrics[key]
  if (!entry || !entry.parsed || !Array.isArray(entry.parsed.lines)) return null
  return entry.parsed
}

function schedulePersistLyrics(): void {
  if (persistTimer) return
  persistTimer = setTimeout(() => {
    persistTimer = null
    persistLyricsNow()
  }, 300)
}

/** 立即落盘歌词缓存（切后台/退出前调用，避免匹配结果在进程被回收前丢失导致重启后重新联网）。 */
export function flushPersistedLyrics(): void {
  if (persistTimer) {
    clearTimeout(persistTimer)
    persistTimer = null
  }
  persistLyricsNow()
}

function persistLyricsNow(): void {
  try {
    const entries = Object.entries(persistedLyrics).sort((a, b) => {
      // 本地歌曲的歌词缓存优先保留，避免长时间刷线上歌曲把本地匹配结果挤出缓存后再次联网。
      const localDiff = Number(isLocalLyricKey(b[0])) - Number(isLocalLyricKey(a[0]))
      if (localDiff !== 0) return localDiff
      return (b[1].savedAt || 0) - (a[1].savedAt || 0)
    })
    const kept: Record<string, PersistedLyricEntry> = {}
    let total = 0
    for (const [key, entry] of entries) {
      if (Object.keys(kept).length >= MAX_PERSISTED_LYRICS) break
      let len = 0
      try {
        len = JSON.stringify(entry).length
      } catch {
        continue
      }
      if (total + len > MAX_PERSISTED_LYRIC_CHARS) break
      kept[key] = entry
      total += len
    }
    persistedLyrics = kept
    Preferences.set({ key: LYRIC_PREF_KEY, value: JSON.stringify(kept) }).catch(() => undefined)
  } catch {
    // ignore
  }
}

function savePersistedLyric(key: string, parsed: ParsedLyrics): void {
  if (!parsed.lines.length) return
  try {
    const json = JSON.stringify(parsed)
    if (json.length > 180_000) return
    persistedLyrics[key] = { parsed, savedAt: Date.now() }
    const entries = Object.entries(persistedLyrics)
    if (entries.length > MAX_PERSISTED_LYRICS) {
      // 先淘汰最早的线上歌词，最后才淘汰本地歌词（本地内嵌歌词重读虽不耗流量，但匹配歌词重拉会）
      entries.sort((a, b) => {
        const localDiff = Number(isLocalLyricKey(a[0])) - Number(isLocalLyricKey(b[0]))
        if (localDiff !== 0) return localDiff
        return (a[1].savedAt || 0) - (b[1].savedAt || 0)
      })
      const removeCount = entries.length - MAX_PERSISTED_LYRICS
      for (let i = 0; i < removeCount; i++) delete persistedLyrics[entries[i][0]]
    }
    schedulePersistLyrics()
  } catch {
    // 本地存储不可用时忽略，不影响正常歌词加载
  }
}

/** 真实持久化歌词缓存占用（首数 + JSON UTF-8 字节数），供设置页展示。 */
export function getLyricsCacheStats(): { count: number; bytes: number } {
  let count = 0
  let bytes = 0
  for (const entry of Object.values(persistedLyrics)) {
    if (!entry?.parsed || !Array.isArray(entry.parsed.lines) || !entry.parsed.lines.length) continue
    count += 1
    try {
      const json = JSON.stringify(entry)
      bytes += typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(json).length : json.length * 2
    } catch {
      // ignore malformed entry
    }
  }
  return { count, bytes }
}

/** 彻底清除歌词缓存：内存状态、持久化偏好与旧版 localStorage 缓存。 */
export async function clearLyricsCache(): Promise<void> {
  if (persistTimer) {
    clearTimeout(persistTimer)
    persistTimer = null
  }
  persistedLyrics = {}
  try {
    localStorage.removeItem(LEGACY_LYRIC_KEY)
  } catch {
    // ignore
  }
  useLyricsStore.setState({ cache: {}, loading: {}, errors: {}, overrideApplied: {} })
  try {
    await Preferences.remove({ key: LYRIC_PREF_KEY })
  } catch {
    // ignore
  }
}

function instrumentalParsed(): ParsedLyrics {
  return parseLyrics(INSTRUMENTAL_LYRICS_TEXT)
}

interface LyricsState {
  cache: Record<string, ParsedLyrics>
  loading: Record<string, boolean>
  errors: Record<string, string>
  /** 当前缓存是否来自手动歌词覆盖：云端删除/恢复默认覆盖时需要清掉旧覆盖缓存并重新加载原歌词 */
  overrideApplied: Record<string, boolean>
  fetch: (track: Track, force?: boolean) => Promise<void>
  reload: (track: Track) => Promise<void>
  applyOverride: (track: Track, override: LyricOverride) => void
  refreshOverride: (track: Track | null | undefined) => void
  get: (track: Track | null | undefined) => ParsedLyrics | null
  isLoading: (track: Track | null | undefined) => boolean
  getError: (track: Track | null | undefined) => string
}

export const useLyricsStore = create<LyricsState>((set, get) => ({
  cache: {},
  loading: {},
  errors: {},
  overrideApplied: {},
  fetch: async (track, force = false) => {
    // 冷启动时 fetch 可能早于首帧后的歌词缓存恢复：先等缓存就绪，避免离线/弱网重启后误报歌词加载失败
    if (!lyricsHydrated) {
      // 冷启动必须等原生偏好里的持久化歌词读出来再判断未命中；800ms 在慢设备上会提前失败并重复在线拉取。
      await Promise.race([
        lyricsHydratedPromise,
        new Promise<void>((resolve) => setTimeout(resolve, 5000))
      ])
    }
    const key = lyricKey(track)
    const pKey = persistedLyricKey(track)
    // QA 调试模式：在进入任何缓存/本地 LRC/线上逻辑之前拦截，保证可真实验收慢加载、无歌词与失败态。
    const debugMode = getLyricDebugMode()
    if (debugMode !== 'off') {
      const snapshot = get().cache[key] || loadPersistedLyric(pKey) || loadPersistedLyric(key)
      if (!force && get().loading[key] && !snapshot) return
      set((s) => {
        const cache = { ...s.cache }
        delete cache[key]
        return {
          cache,
          loading: { ...s.loading, [key]: true },
          errors: { ...s.errors, [key]: '' }
        }
      })
      if (debugMode === 'slow') {
        await new Promise<void>((resolve) => setTimeout(resolve, 3500))
        if (snapshot) {
          set((s) => ({
            cache: { ...s.cache, [key]: snapshot },
            loading: { ...s.loading, [key]: false },
            errors: { ...s.errors, [key]: '' }
          }))
          return
        }
        // 没有缓存快照：解除 loading 拦截后继续真实加载流程，UI 仍保持加载动效直到真实结果返回
        set((s) => ({ loading: { ...s.loading, [key]: false } }))
      } else if (debugMode === 'empty') {
        set((s) => ({
          cache: { ...s.cache, [key]: parseLyrics('') },
          loading: { ...s.loading, [key]: false },
          errors: { ...s.errors, [key]: '' }
        }))
        return
      } else if (debugMode === 'error') {
        set((s) => ({
          cache: { ...s.cache, [key]: parseLyrics('') },
          loading: { ...s.loading, [key]: false },
          errors: { ...s.errors, [key]: '模拟歌词加载失败（调试模式）' }
        }))
        return
      }
    }
    const state = get()
    const override = lyricOverrideFor(track)
    if (override && override.lyric) {
      const parsedOverride = parseLyrics(override.lyric, override.tlyric || '', track)
      if (!state.cache[key] || force) {
        set({
          cache: { ...state.cache, [key]: parsedOverride },
          loading: { ...state.loading, [key]: false },
          errors: { ...state.errors, [key]: '' },
          overrideApplied: { ...state.overrideApplied, [key]: true }
        })
      }
      return
    }
    // 本地歌曲自身有歌词资源（同目录 .lrc 或音频内嵌歌词）时必须优先使用，
    // 不能被旧持久化缓存或线上匹配覆盖，也不因元数据“纯音乐”误判而跳过本地歌词。
    let localLoadStarted = false
    let localRawInvalid = false
    if (track.source === 'local' && track.filePath) {
      const before = get()
      if (!force && before.loading[key]) return
      if (force || !before.cache[key]) {
        localLoadStarted = true
        set((s) => ({
          loading: { ...s.loading, [key]: true },
          errors: { ...s.errors, [key]: '' }
        }))
      }
      const localRead = await readLocalLyricResourceDetailed(track, force)
      if (localRead.failed) {
        // 读盘/权限/文件损坏属于「加载失败」，不能静默降级成「暂无歌词」
        const current = get()
        set({
          cache: { ...current.cache, [key]: parseLyrics('') },
          loading: { ...current.loading, [key]: false },
          errors: { ...current.errors, [key]: localRead.error || '读取本地歌词失败，点击重试' }
        })
        return
      }
      const raw = localRead.raw
      if (raw) {
        const localParsed = isInstrumentalLyric(raw) ? instrumentalParsed() : parseLyrics(raw, '', track)
        if (localParsed.lines.length) {
          savePersistedLyric(pKey, localParsed)
          const current = get()
          set({
            cache: { ...current.cache, [key]: localParsed },
            loading: { ...current.loading, [key]: false },
            errors: { ...current.errors, [key]: '' }
          })
          return
        }
        // 本地歌词文件存在但格式/编码异常：先尝试线上匹配，若仍无可用歌词则展示可重试的加载失败态
        localRawInvalid = true
      }
      // 本地没有可用歌词时保持 loading，让下方线上匹配/纯音乐分支接管，期间 UI 显示加载动效而不是“暂无歌词”
    }
    // 纯音乐不请求任何歌词接口，直接展示占位文案
    if (isInstrumentalTrack(track)) {
      if (!force) {
        const cur = get()
        if (cur.cache[key]) {
          if (cur.loading[key] || cur.errors[key]) {
            set((s) => ({
              loading: { ...s.loading, [key]: false },
              errors: { ...s.errors, [key]: '' }
            }))
          }
          return
        }
        if (cur.loading[key] && !localLoadStarted) return
      }
      const parsed = instrumentalParsed()
      const current = get()
      set({
        cache: { ...current.cache, [key]: parsed },
        loading: { ...current.loading, [key]: false },
        errors: { ...current.errors, [key]: '' }
      })
      savePersistedLyric(pKey, parsed)
      return
    }
    // 本地歌词读取是异步的：期间可能已有另一个组件对同一首歌发起了 fetch 并写入了 loading/cache。
    // 必须用最新状态再检查一次，避免同一切歌瞬间重复触发线上匹配与歌词请求。
    const fresh = get()
    if (!force && !localLoadStarted && (fresh.cache[key] || fresh.loading[key])) return
    let persisted = loadPersistedLyric(pKey)
    if (!persisted && pKey !== key) {
      // 兼容旧版按 local:id 存的缓存：迁移到稳定文件键，不重新联网
      const legacy = loadPersistedLyric(key)
      if (legacy) {
        persisted = legacy
        persistedLyrics[pKey] = { parsed: legacy, savedAt: Date.now() }
        schedulePersistLyrics()
      }
    }
    if (!force && persisted) {
      const current = get()
      set({
        cache: { ...current.cache, [key]: persisted },
        loading: { ...current.loading, [key]: false },
        errors: { ...current.errors, [key]: '' }
      })
      return
    }
    set((s) => ({ loading: { ...s.loading, [key]: true }, errors: { ...s.errors, [key]: '' } }))
    try {
      const api = window.pulque.api as any
      type OnlineLyricAttempt = {
        ok: boolean
        value?: { lyric?: string; tlyric?: string }
        error?: string
        timeout?: boolean
      }
      // 区分「接口正常返回空歌词（确实没有歌词）」与「网络异常/超时（加载失败，可重试）」
      const attempt = (promise: Promise<any>, timeoutMs: number): Promise<OnlineLyricAttempt> =>
        withTimeout(
          Promise.resolve(promise)
            .then((value) => ({ ok: true, value: value || {} }) as OnlineLyricAttempt)
            .catch((err) => ({ ok: false, error: safeError(err) || '歌词请求失败' }) as OnlineLyricAttempt),
          timeoutMs,
          { ok: false, timeout: true } as OnlineLyricAttempt
        )
      const fetchOnlineLyric = async (onlineTrack: Track): Promise<OnlineLyricAttempt> => {
        if (force && typeof api.lyricReload === 'function') {
          return await attempt(api.lyricReload(onlineTrack), 10000)
        }
        // MusicFree 插件歌词本身已可能耗时数秒，不再先快取超时再重试一次，避免双倍等待
        const fastSupported = onlineTrack.source === 'netease'
        if (fastSupported && typeof api.lyricFast === 'function') {
          const fast = await attempt(api.lyricFast(onlineTrack), 3500)
          if (fast.ok && fast.value?.lyric) return fast
        }
        return await attempt(api.lyric(onlineTrack), 9000)
      }
      const work = (async (): Promise<ParsedLyrics> => {
        if (track.source === 'local') {
          // 本地文件自带歌词已在进入 loading 前优先处理并返回；走到这里说明本地没有可用歌词，
          // 再复用已匹配的线上身份或按需匹配一次线上歌词。
          let parsed = parseLyrics('')
          const detail = track.online ? null : await matchOnlineTrackDetailed(track)
          if (detail) {
            // 匹配成功后把线上身份/封面写回曲库并持久化，后续重启直接复用，不再重复搜索匹配。
            try {
              useLibraryStore.getState().enrichLocalTrack(track, {
                online: onlineRefFromTrack(detail.match),
                metaVerified: true,
                ...(track.pic ? {} : { pic: detail.match.pic || null })
              })
            } catch {
              // 曲库写入失败不影响本次歌词加载
            }
          }
          const onlineTrack = track.online
            ? { ...track, source: track.online.source, id: track.online.id, lyric_id: track.online.lyric_id, url_id: track.online.url_id, pic: track.online.pic || track.pic }
            : detail?.match || null
          if (!onlineTrack) return parsed
          const res = await fetchOnlineLyric(onlineTrack)
          if (!res.ok) {
            throw new Error(res.timeout ? '歌词加载超时，点击重试' : res.error || '歌词加载失败，点击重试')
          }
          if (isInstrumentalLyricResult(res.value?.lyric, res.value?.tlyric)) return instrumentalParsed()
          return parseLyrics(res.value?.lyric || '', res.value?.tlyric || '', onlineTrack)
        }
        const res = await fetchOnlineLyric(track)
        if (!res.ok) {
          throw new Error(res.timeout ? '歌词加载超时，点击重试' : res.error || '歌词加载失败，点击重试')
        }
        if (isInstrumentalLyricResult(res.value?.lyric, res.value?.tlyric)) return instrumentalParsed()
        return parseLyrics(res.value?.lyric || '', res.value?.tlyric || '', track)
      })()
      const parsed = await withTimeout(work, force ? 14000 : 10000, null as ParsedLyrics | null)
      if (!parsed) {
        if (persisted) {
          set((s) => ({
            cache: { ...s.cache, [key]: persisted },
            loading: { ...s.loading, [key]: false },
            errors: { ...s.errors, [key]: '' }
          }))
          return
        }
        set((s) => ({
          cache: { ...s.cache, [key]: parseLyrics('') },
          loading: { ...s.loading, [key]: false },
          errors: { ...s.errors, [key]: '歌词加载超时，点击重新加载' }
        }))
        return
      }
      if (localRawInvalid && !parsed.lines.length) {
        // 本地歌词文件存在但无法解析、线上也没有可用结果：属于加载失败而非真正无歌词
        set((s) => ({
          cache: { ...s.cache, [key]: parsed },
          loading: { ...s.loading, [key]: false },
          errors: { ...s.errors, [key]: '本地歌词格式无法解析，点击重试' }
        }))
        return
      }
      savePersistedLyric(persistedLyricKey(track), parsed)
      set((s) => ({
        cache: { ...s.cache, [key]: parsed },
        loading: { ...s.loading, [key]: false },
        errors: { ...s.errors, [key]: '' }
      }))
    } catch (err) {
      if (persisted) {
        set((s) => ({
          cache: { ...s.cache, [key]: persisted },
          loading: { ...s.loading, [key]: false },
          errors: { ...s.errors, [key]: '' }
        }))
        return
      }
      set((s) => ({
        cache: { ...s.cache, [key]: parseLyrics('') },
        loading: { ...s.loading, [key]: false },
        errors: { ...s.errors, [key]: safeError(err) }
      }))
    }
  },
  reload: async (track) => {
    const key = lyricKey(track)
    const override = lyricOverrideFor(track)
    if (override && override.lyric) {
      get().applyOverride(track, override)
      return
    }
    if (track.source === 'local') clearOnlineMatchCache(track)
    set((s) => {
      const cache = { ...s.cache }
      delete cache[key]
      const overrideApplied = { ...s.overrideApplied }
      delete overrideApplied[key]
      return { cache, overrideApplied, loading: { ...s.loading, [key]: false }, errors: { ...s.errors, [key]: '' } }
    })
    await get().fetch(track, true)
  },
  applyOverride: (track, override) => {
    const key = lyricKey(track)
    const parsed = parseLyrics(override.lyric, override.tlyric || '', track)
    set((s) => ({
      cache: { ...s.cache, [key]: parsed },
      loading: { ...s.loading, [key]: false },
      errors: { ...s.errors, [key]: '' },
      overrideApplied: { ...s.overrideApplied, [key]: true }
    }))
  },
  refreshOverride: (track) => {
    if (!track) return
    const key = lyricKey(track)
    const override = lyricOverrideFor(track)
    if (override && override.lyric) {
      get().applyOverride(track, override)
      return
    }
    // 云端删掉手动歌词/恢复默认后，必须清掉旧的覆盖缓存并回源加载普通歌词，否则会一直停留在旧覆盖
    if (get().overrideApplied[key]) {
      set((s) => {
        const cache = { ...s.cache }
        delete cache[key]
        const overrideApplied = { ...s.overrideApplied }
        delete overrideApplied[key]
        return {
          cache,
          overrideApplied,
          loading: { ...s.loading, [key]: false },
          errors: { ...s.errors, [key]: '' }
        }
      })
      void get().fetch(track, false)
    }
  },
  get: (track) => {
    if (!track) return null
    return get().cache[lyricKey(track)] || null
  },
  isLoading: (track) => {
    if (!track) return false
    return isLyricLoadingState(get(), track)
  },
  getError: (track) => {
    if (!track) return ''
    return get().errors[lyricKey(track)] || ''
  }
}))
