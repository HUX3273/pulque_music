import { create } from 'zustand'
import type {
  CloudMusicEntry,
  CloudMusicManifest,
  CloudMusicManifestView,
  CloudMusicUploadRequest,
  CloudMusicUploadResult,
  Track
} from '@shared/types'
import {
  CloudMusicIndex,
  collectCloudAliases,
  materializeCloudTrack,
  totalCloudMusicBytes
} from '@shared/cloudMusic'
import { logicalSongKey } from '@shared/songOverrides'
import { localSyncId } from '@/lib/localSync'
import { useLibraryStore } from './library'

export interface CloudUploadProgress {
  active: boolean
  total: number
  done: number
  failed: number
  currentIndex: number
  currentName: string
  uploadedBytes: number
  errors: string[]
}

export interface CloudUploadSummary {
  total: number
  uploaded: number
  deduped: number
  failed: number
  uploadedBytes: number
  errors: string[]
}

interface CloudMusicState {
  ready: boolean
  loading: boolean
  available: boolean
  isAdmin: boolean
  revision: number
  updatedAt: number
  entries: CloudMusicEntry[]
  totalBytes: number
  source?: CloudMusicManifestView['source']
  error: string | null
  cacheStats: { count: number; bytes: number }
  upload: CloudUploadProgress
  index: CloudMusicIndex | null
  init: () => Promise<void>
  refresh: (options?: { force?: boolean; revalidate?: boolean }) => Promise<void>
  revalidate: (force?: boolean) => Promise<void>
  onAuthChanged: () => Promise<void>
  resetForLogout: () => void
  findMatch: (track: Track | null | undefined) => CloudMusicEntry | null
  entryForTrack: (track: Track | null | undefined) => CloudMusicEntry | null
  ensureAudio: (entryId: string) => Promise<string>
  ensureCover: (entryId: string) => Promise<string | null>
  uploadTracks: (tracks: Track[]) => Promise<CloudUploadSummary>
  deleteEntry: (entryId: string) => Promise<void>
  refreshCacheStats: () => Promise<void>
  clearAudioCache: () => Promise<void>
  patchEntryCover: (entryId: string, dataUrl: string) => void
}

const emptyUpload: CloudUploadProgress = {
  active: false,
  total: 0,
  done: 0,
  failed: 0,
  currentIndex: 0,
  currentName: '',
  uploadedBytes: 0,
  errors: []
}

const uploadCoverCache = new Map<string, string | null>()

function rebuildIndex(entries: CloudMusicEntry[]): CloudMusicIndex {
  return new CloudMusicIndex({ entries })
}

function patchStateFromView(view: CloudMusicManifestView, previous?: Partial<CloudMusicState>): Partial<CloudMusicState> {
  const entries = Array.isArray(view.entries) ? view.entries : []
  return {
    ready: true,
    loading: false,
    available: Boolean(view.available),
    isAdmin: Boolean(view.isAdmin),
    revision: Number(view.revision || 0),
    updatedAt: Number(view.updatedAt || 0),
    entries,
    totalBytes: totalCloudMusicBytes(entries),
    source: view.source,
    error: view.error || null,
    index: rebuildIndex(entries),
    ...(previous?.cacheStats ? { cacheStats: previous.cacheStats } : {})
  }
}

async function resolveCoverDataUrlForUpload(track: Track): Promise<string | null> {
  if (track.cloud?.entryId) return null
  const candidates = [track.manualCoverUrl, track.pic].filter(
    (v): v is string => typeof v === 'string' && Boolean(v.trim())
  )
  const tryFetchAsDataUrl = async (value: string): Promise<string | null> => {
    if (/^data:image\//i.test(value)) return value
    if (/^https?:\/\//i.test(value) && !/_capacitor_(?:file|content)_\//i.test(value)) {
      // 远端图片 URL 已可直接跨端访问，不必重复上传 blob（通过 request.picUrl 写入条目）
      return null
    }
    if (typeof fetch !== 'function') return null
    try {
      const res = await fetch(value)
      if (!res.ok) return null
      const blob = await res.blob()
      if (!blob.size || !/^image\//i.test(blob.type || 'image/jpeg')) return null
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result || ''))
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(blob)
      })
      return /^data:image\//i.test(dataUrl) ? dataUrl : null
    } catch {
      return null
    }
  }
  for (const raw of candidates) {
    const dataUrl = await tryFetchAsDataUrl(raw.trim())
    if (dataUrl) return dataUrl
  }
  // 本地文件没有任何手动/远端封面时，提取音频内嵌/同目录封面并转为 data URL 随云端曲库跨端保存
  if (track.filePath && typeof window !== 'undefined') {
    const ensureCover = (window as any).pulque?.local?.ensureCover as
      | ((filePath: string, key: string) => Promise<string>)
      | undefined
    try {
      const localCoverUrl = ensureCover ? await ensureCover(track.filePath, localSyncId(track)) : ''
      if (localCoverUrl) {
        const dataUrl = await tryFetchAsDataUrl(localCoverUrl)
        if (dataUrl) return dataUrl
      }
    } catch {
      // 内嵌封面读取失败不阻塞音频上传
    }
  }
  return null
}

function extractRemoteCoverUrl(track: Track): string | null {
  for (const raw of [track.manualCoverUrl, track.pic]) {
    if (typeof raw !== 'string') continue
    const value = raw.trim()
    if (/^https?:\/\//i.test(value) && !/_capacitor_(?:file|content)_\//i.test(value)) return value
  }
  return null
}

function buildUploadRequest(track: Track): CloudMusicUploadRequest {
  const syncId = localSyncId(track)
  const sourceOverrides = useLibraryStore.getState().sourceOverrides
  const aliases = new Set<string>(collectCloudAliases(track, syncId))
  const logical = logicalSongKey(track, sourceOverrides)
  if (logical) aliases.add(logical)
  if (track.overrideKey) aliases.add(track.overrideKey)
  if (track.online) {
    const ref = logicalSongKey(track, sourceOverrides)
    if (ref) aliases.add(`online:${track.online.source}:${track.online.id}`)
  }
  return {
    track,
    syncId,
    aliases: [...aliases],
    picUrl: extractRemoteCoverUrl(track),
    fileName: track.fileName || (track.filePath ? track.filePath.split('/').pop() : undefined),
    deviceId: '',
    mime: track.format
      ? `audio/${String(track.format).toLowerCase() === 'mp3' ? 'mpeg' : String(track.format).toLowerCase()}`
      : undefined
  }
}

let revalidateTimer: ReturnType<typeof setTimeout> | null = null
let lastRevalidateAt = 0
const REVALIDATE_MIN_INTERVAL_MS = 12_000

export const useCloudMusicStore = create<CloudMusicState>((set, get) => ({
  ready: false,
  loading: false,
  available: false,
  isAdmin: false,
  revision: 0,
  updatedAt: 0,
  entries: [],
  totalBytes: 0,
  source: undefined,
  error: null,
  cacheStats: { count: 0, bytes: 0 },
  upload: emptyUpload,
  index: new CloudMusicIndex(null),

  async init() {
    if (get().loading) return
    set({ loading: true })
    try {
      const view = await window.pulque.cloudMusic.manifest({ revalidate: false })
      set(patchStateFromView(view))
      void get().refreshCacheStats()
    } catch (err: any) {
      set({
        ready: true,
        loading: false,
        error: String(err?.message || err || '云端曲库初始化失败')
      })
    }
  },

  async refresh(options) {
    set({ loading: true })
    try {
      const view = await window.pulque.cloudMusic.manifest({
        force: Boolean(options?.force),
        revalidate: options?.revalidate !== false
      })
      set(patchStateFromView(view))
    } catch (err: any) {
      set({ loading: false, error: String(err?.message || err || '云端曲库刷新失败') })
    }
  },

  async revalidate(force = false) {
    const now = Date.now()
    if (!force && now - lastRevalidateAt < REVALIDATE_MIN_INTERVAL_MS) return
    if (revalidateTimer) {
      clearTimeout(revalidateTimer)
      revalidateTimer = null
    }
    lastRevalidateAt = now
    const delay = force ? 0 : 120
    revalidateTimer = setTimeout(() => {
      revalidateTimer = null
      void get().refresh({ revalidate: true })
    }, delay)
  },

  async onAuthChanged() {
    lastRevalidateAt = 0
    uploadCoverCache.clear()
    await get().refresh({ revalidate: true })
  },

  resetForLogout() {
    if (revalidateTimer) {
      clearTimeout(revalidateTimer)
      revalidateTimer = null
    }
    uploadCoverCache.clear()
    set({
      ready: true,
      loading: false,
      available: false,
      isAdmin: false,
      revision: 0,
      updatedAt: 0,
      entries: [],
      totalBytes: 0,
      source: 'empty',
      error: null,
      cacheStats: { count: 0, bytes: 0 },
      upload: { ...emptyUpload },
      index: new CloudMusicIndex(null)
    })
  },

  findMatch(track) {
    if (!track) return null
    return get().index?.find(track) || null
  },

  entryForTrack(track) {
    if (!track) return null
    const index = get().index
    if (!index) return null
    if (track.cloud?.entryId) return index.byEntryId(track.cloud.entryId) || index.byContentHash(track.cloud.contentHash)
    return index.find(track)
  },

  async ensureAudio(entryId) {
    const res = await window.pulque.cloudMusic.ensureAudio(entryId)
    if (!res?.ok || !res.path) throw new Error('云端音频未能成功缓存到本地')
    return res.path
  },

  async ensureCover(entryId) {
    if (uploadCoverCache.has(entryId)) {
      const cached = uploadCoverCache.get(entryId) || null
      // 刷新清单会重新生成条目对象（pic 为 null），命中内存封面缓存时也要回填当前 store，
      // 否则返回云端曲库页或刷新后会丢失已拉取过的云端封面。
      if (cached) get().patchEntryCover(entryId, cached)
      return cached
    }
    try {
      const res = await window.pulque.cloudMusic.cover(entryId)
      const dataUrl = res?.dataUrl || null
      uploadCoverCache.set(entryId, dataUrl)
      if (uploadCoverCache.size > 80) {
        const first = uploadCoverCache.keys().next().value
        if (first !== undefined) uploadCoverCache.delete(first)
      }
      if (dataUrl) get().patchEntryCover(entryId, dataUrl)
      return dataUrl
    } catch {
      return null
    }
  },

  patchEntryCover(entryId, dataUrl) {
    const entries = get().entries
    const idx = entries.findIndex((e) => e.id === entryId)
    if (idx < 0 || entries[idx].pic === dataUrl) return
    const next = entries.slice()
    next[idx] = { ...next[idx], pic: dataUrl }
    set({ entries: next, index: rebuildIndex(next) })
  },

  async uploadTracks(tracks) {
    const list = (tracks || []).filter((t) => t && t.source === 'local' && t.filePath)
    const summary: CloudUploadSummary = {
      total: list.length,
      uploaded: 0,
      deduped: 0,
      failed: 0,
      uploadedBytes: 0,
      errors: []
    }
    if (!list.length) return summary
    if (!get().isAdmin) {
      summary.failed = list.length
      summary.errors.push('当前云账号没有管理员上传权限')
      return summary
    }
    set({
      upload: {
        active: true,
        total: list.length,
        done: 0,
        failed: 0,
        currentIndex: 0,
        currentName: list[0]?.name || '',
        uploadedBytes: 0,
        errors: []
      }
    })
    for (let i = 0; i < list.length; i++) {
      const track = list[i]
      set((state) => ({
        upload: {
          ...state.upload,
          currentIndex: i,
          currentName: track.name || track.fileName || '本地歌曲'
        }
      }))
      try {
        const request = buildUploadRequest(track)
        request.coverDataUrl = await resolveCoverDataUrlForUpload(track)
        const result: CloudMusicUploadResult = await window.pulque.cloudMusic.uploadTrack(request)
        if (result?.entry) {
          const entry = result.entry
          const current = get()
          const existingIdx = current.entries.findIndex(
            (e) => e.id === entry.id || e.contentHash === entry.contentHash
          )
          const entries = existingIdx >= 0 ? current.entries.slice() : [entry, ...current.entries]
          if (existingIdx >= 0) entries[existingIdx] = entry
          set({
            available: true,
            entries,
            totalBytes: totalCloudMusicBytes(entries),
            revision: result.manifestRevision || current.revision,
            updatedAt: result.updatedAt || current.updatedAt,
            index: rebuildIndex(entries),
            error: null
          })
          useLibraryStore.getState().bindCloudTrack(track, entry)
          if (result.deduped) summary.deduped++
          else {
            summary.uploaded++
            summary.uploadedBytes += Number(result.uploadedBytes || 0)
          }
        } else {
          throw new Error('云端曲库未返回有效条目')
        }
      } catch (err: any) {
        summary.failed++
        const message = String(err?.message || err || '上传失败')
        summary.errors.push(`${track.name || track.fileName || '未知歌曲'}：${message}`)
      }
      set((state) => ({
        upload: {
          ...state.upload,
          done: i + 1,
          failed: summary.failed,
          uploadedBytes: summary.uploadedBytes,
          errors: summary.errors.slice(-4)
        }
      }))
    }
    set((state) => ({
      upload: {
        ...state.upload,
        active: false,
        currentName: '',
        uploadedBytes: summary.uploadedBytes,
        failed: summary.failed,
        errors: summary.errors.slice(-4)
      },
      ready: true,
      loading: false
    }))
    return summary
  },

  async deleteEntry(entryId) {
    const view = await window.pulque.cloudMusic.deleteEntry(entryId)
    uploadCoverCache.delete(entryId)
    if (view?.available !== undefined && Array.isArray(view.entries)) {
      set(patchStateFromView(view, { cacheStats: get().cacheStats }))
    } else {
      await get().refresh({ revalidate: true })
    }
  },

  async refreshCacheStats() {
    try {
      const stats = await window.pulque.cloudMusic.cacheStats()
      set({ cacheStats: { count: Number(stats?.count || 0), bytes: Number(stats?.bytes || 0) } })
    } catch {
      // ignore
    }
  },

  async clearAudioCache() {
    try {
      await window.pulque.cloudMusic.clearCache()
    } finally {
      await get().refreshCacheStats()
    }
  }
}))

/** 供非 React 环境（播放器/同步回调）直接使用的云端匹配与绑定辅助 */
export function findCloudEntryForTrack(track: Track | null | undefined): CloudMusicEntry | null {
  return useCloudMusicStore.getState().findMatch(track)
}

export function buildCloudPlayableTrack(
  entry: CloudMusicEntry,
  baseTrack: Track,
  options: { filePath: string; pic?: string | null }
): Track {
  const baseOverrides = useLibraryStore.getState().sourceOverrides
  const logicalKey = logicalSongKey(baseTrack, baseOverrides) || baseTrack.overrideKey
  const cloudTrack = materializeCloudTrack(entry, baseTrack, options)
  return {
    ...cloudTrack,
    ...(logicalKey ? { overrideKey: logicalKey } : {}),
    ...(baseTrack.manualCoverUrl ? { manualCoverUrl: baseTrack.manualCoverUrl } : {})
  }
}

export function cloudManifestToEntries(manifest: CloudMusicManifest | null | undefined): CloudMusicEntry[] {
  return Array.isArray(manifest?.entries) ? manifest!.entries : []
}
