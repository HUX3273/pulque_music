import { create } from 'zustand'
import type {
  CloudMusicEntry,
  CloudMusicManifest,
  CloudMusicManifestView,
  CloudMusicUploadProgressEvent,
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
import { useLibraryStore, flushLibraryPersistence } from './library'
import { requestCloudAutoSync, setCloudAutoSyncSuppressed } from '@/lib/autoSync'
import { useSettingsStore } from './settings'
import {
  checkCloudUploadNetworkAllowed,
  cloudUploadPercent,
  evaluateUploadNetworkPolicy,
  watchUploadNetwork
} from '@/lib/cloudUploadUx'
import { isMobileApp } from '@/lib/platform'

export interface CloudUploadProgress {
  active: boolean
  cancelling: boolean
  total: number
  done: number
  failed: number
  paused: number
  currentIndex: number
  currentName: string
  uploadedBytes: number
  currentUploadedBytes: number
  currentTotalBytes: number
  errors: string[]
}

export interface CloudUploadSummary {
  total: number
  uploaded: number
  deduped: number
  failed: number
  paused: number
  notice?: string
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
  cancelUpload: (reason?: string) => Promise<void>
  deleteEntry: (entryId: string) => Promise<void>
  refreshCacheStats: () => Promise<void>
  clearAudioCache: () => Promise<void>
  patchEntryCover: (entryId: string, dataUrl: string) => void
}

const emptyUpload: CloudUploadProgress = {
  active: false,
  cancelling: false,
  total: 0,
  done: 0,
  failed: 0,
  paused: 0,
  currentIndex: 0,
  currentName: '',
  uploadedBytes: 0,
  currentUploadedBytes: 0,
  currentTotalBytes: 0,
  errors: []
}

const uploadCoverCache = new Map<string, string | null>()
let uploadCancelRequested = false
let uploadCancelReason = ''
let activeUploadRequestId = ''
let lastUploadNotificationAt = 0

function isFatalUploadError(message: string): boolean {
  return /凭据|权限|空间不足|配额|条目录已满|云端曲库读取失败|登录云账号|没有上传权限/.test(message)
}

async function pushUploadNotification(state: {
  active: boolean
  paused?: boolean
  completed?: boolean
  percent: number
  text: string
}): Promise<void> {
  try {
    await (window.pulque.cloudMusic as any).notifyUploadState?.(state)
  } catch {
    // 通知/任务栏进度失败不影响上传本身
  }
}

function rebuildIndex(entries: CloudMusicEntry[]): CloudMusicIndex {
  return new CloudMusicIndex({ entries })
}

function manifestViewSignature(view: CloudMusicManifestView): string {
  const entries = Array.isArray(view.entries) ? view.entries : []
  const ids = entries.map((e) => `${e.id}:${e.contentHash}:${e.updatedAt || 0}`).join(',')
  return `${view.available ? 1 : 0}|${view.isAdmin ? 1 : 0}|${Number(view.revision || 0)}|${Number(view.updatedAt || 0)}|${view.source || ''}|${view.error || ''}|${entries.length}|${ids}`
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

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

/** 云端曲库封面统一压到 ≤640px JPEG：缩小 Capacitor 桥 JSON 体积，避免上传时主线程序列化大封面卡顿与跨端加载大图卡顿 */
async function encodeUploadCoverBlob(blob: Blob): Promise<string | null> {
  const original = async () => {
    const dataUrl = await blobToDataUrl(blob)
    return /^data:image\//i.test(dataUrl) ? dataUrl : null
  }
  try {
    if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return await original()
    const bmp = await createImageBitmap(blob)
    try {
      const maxSide = 640
      const scale = Math.min(1, maxSide / bmp.width, maxSide / bmp.height)
      if (scale >= 1 && blob.size <= 360_000 && /^image\/(jpeg|webp)$/i.test(blob.type || 'image/jpeg')) {
        return await original()
      }
      const w = Math.max(1, Math.round(bmp.width * scale))
      const h = Math.max(1, Math.round(bmp.height * scale))
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')
      if (!ctx) return await original()
      ctx.fillStyle = '#111111'
      ctx.fillRect(0, 0, w, h)
      ctx.drawImage(bmp, 0, 0, w, h)
      const out = canvas.toDataURL('image/jpeg', 0.86)
      return out.startsWith('data:image/') ? out : await original()
    } finally {
      try {
        bmp.close()
      } catch {
        // ignore
      }
    }
  } catch {
    try {
      return await original()
    } catch {
      return null
    }
  }
}

async function shrinkUploadDataUrl(value: string): Promise<string> {
  if (!/^data:image\//i.test(value)) return value
  try {
    if (typeof fetch !== 'function') return value
    const res = await fetch(value)
    if (!res.ok) return value
    const blob = await res.blob()
    return (await encodeUploadCoverBlob(blob)) || value
  } catch {
    return value
  }
}

async function resolveCoverDataUrlForUpload(track: Track): Promise<string | null> {
  if (track.cloud?.entryId) return null
  const candidates = [track.manualCoverUrl, track.pic].filter(
    (v): v is string => typeof v === 'string' && Boolean(v.trim())
  )
  const tryFetchAsDataUrl = async (value: string): Promise<string | null> => {
    if (/^data:image\//i.test(value)) return await shrinkUploadDataUrl(value)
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
      return await encodeUploadCoverBlob(blob)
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
let lastManifestViewSignature = ''
const REVALIDATE_MIN_INTERVAL_MS = 30_000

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
      lastManifestViewSignature = manifestViewSignature(view)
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
    const silent = Boolean(options?.revalidate) && get().ready
    if (!silent) set({ loading: true })
    try {
      const view = await window.pulque.cloudMusic.manifest({
        force: Boolean(options?.force),
        revalidate: options?.revalidate !== false
      })
      const signature = manifestViewSignature(view)
      // 清单内容未变化（常见于后台 revalidate）：不替换 entries/index，避免 O(n) 重建索引与全站徽标重渲染
      if (silent && signature === lastManifestViewSignature && get().ready) {
        if (get().loading) set({ loading: false })
        return
      }
      lastManifestViewSignature = signature
      set(patchStateFromView(view))
    } catch (err: any) {
      if (silent) {
        if (get().loading) set({ loading: false })
      } else {
        set({ loading: false, error: String(err?.message || err || '云端曲库刷新失败') })
      }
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

  onAuthChanged() {
    lastRevalidateAt = 0
    lastManifestViewSignature = ''
    uploadCoverCache.clear()
    return get().refresh({ revalidate: true })
  },

  resetForLogout() {
    if (revalidateTimer) {
      clearTimeout(revalidateTimer)
      revalidateTimer = null
    }
    lastRevalidateAt = 0
    lastManifestViewSignature = ''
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
    const updated = { ...next[idx], pic: dataUrl }
    next[idx] = updated
    const index = get().index
    const patched = index?.patchEntry ? index.patchEntry(updated) : false
    set({
      entries: next,
      ...(patched ? {} : { index: rebuildIndex(next) })
    })
  },

  async uploadTracks(tracks) {
    const list = (tracks || []).filter((t) => t && t.source === 'local' && t.filePath)
    const summary: CloudUploadSummary = {
      total: list.length,
      uploaded: 0,
      deduped: 0,
      failed: 0,
      paused: 0,
      uploadedBytes: 0,
      errors: []
    }
    if (!list.length) return summary
    if (!get().isAdmin) {
      summary.failed = list.length
      summary.errors.push('当前云账号没有管理员上传权限')
      return summary
    }
    const wifiOnly = useSettingsStore.getState().settings.cloudUploadWifiOnly !== false
    const precheck = await checkCloudUploadNetworkAllowed(wifiOnly)
    if (!precheck.allowed) {
      summary.paused = list.length
      summary.notice = precheck.reason || '当前网络不满足上传条件'
      summary.errors.push(summary.notice)
      return summary
    }
    uploadCancelRequested = false
    uploadCancelReason = ''
    activeUploadRequestId = ''
    lastUploadNotificationAt = Date.now()
    let uploadBoundAny = false
    const pendingCloudBinds: Array<{ track: any; entry: any }> = []
    let uploadEntriesDirty = false
    // 批量上传期间暂停云同步触发，直到上传结束后统一落盘 + 同步一次
    setCloudAutoSyncSuppressed(true)
    set({
      upload: {
        active: true,
        cancelling: false,
        total: list.length,
        done: 0,
        failed: 0,
        paused: 0,
        currentIndex: 0,
        currentName: list[0]?.name || '',
        uploadedBytes: 0,
        currentUploadedBytes: 0,
        currentTotalBytes: Number(list[0]?.size || 0),
        errors: []
      }
    })
    let currentRequestId = ''
    let unsubProgress: (() => void) | null = null
    let stopNetworkWatch: (() => void) | null = null
    try {
      try {
        const sub = (window.pulque.cloudMusic as any).onUploadProgress?.(
          (evt: CloudMusicUploadProgressEvent) => {
          if (!evt || !currentRequestId || evt.requestId !== currentRequestId) return
          set((state) => ({
            upload: {
              ...state.upload,
              currentUploadedBytes: Math.max(0, Number(evt.uploadedBytes || 0)),
              currentTotalBytes: Math.max(0, Number(evt.totalBytes || state.upload.currentTotalBytes || 0))
            }
          }))
          const now = Date.now()
          if (now - lastUploadNotificationAt >= 600) {
            lastUploadNotificationAt = now
            const current = get().upload
            const percent = cloudUploadPercent(current)
            void pushUploadNotification({
              active: true,
              percent,
              text: `正在上传 ${current.currentName || '本地歌曲'} · ${percent}%`
            })
          }
        })
        if (typeof sub === 'function') unsubProgress = sub
      } catch {
        // 进度监听不可用时退化为逐首进度
      }
      if (wifiOnly) {
        stopNetworkWatch = watchUploadNetwork((snapshot) => {
          if (!get().upload.active) return
          const decision = evaluateUploadNetworkPolicy(snapshot, { wifiOnly: true, mobile: isMobileApp() })
          if (!decision.allowed && !uploadCancelRequested) {
            uploadCancelReason = decision.reason || '网络已切换，已停止上传'
            void get().cancelUpload(uploadCancelReason)
          }
        })
      }
      await pushUploadNotification({ active: true, percent: 0, text: `正在准备上传 ${list.length} 首歌曲` })

      for (let i = 0; i < list.length; i++) {
        const track = list[i]
        if (uploadCancelRequested) {
          const remain = list.length - i
          summary.paused += remain
          summary.notice = uploadCancelReason || '已停止上传'
          summary.errors.push(summary.notice)
          break
        }
        if (wifiOnly) {
          const decision = await checkCloudUploadNetworkAllowed(true)
          if (!decision.allowed) {
            uploadCancelRequested = true
            uploadCancelReason = decision.reason || '当前不在 Wi-Fi 环境，已暂停上传'
            const remain = list.length - i
            summary.paused += remain
            summary.notice = uploadCancelReason
            summary.errors.push(uploadCancelReason)
            break
          }
        }
        const trackName = track.name || track.fileName || '本地歌曲'
        set((state) => ({
          upload: {
            ...state.upload,
            currentIndex: i,
            currentName: trackName,
            currentUploadedBytes: 0,
            currentTotalBytes: Number(track.size || 0)
          }
        }))
        currentRequestId = `up_${Date.now().toString(36)}_${i}_${Math.random().toString(36).slice(2, 8)}`
        activeUploadRequestId = currentRequestId
        try {
          const request = buildUploadRequest(track)
          request.requestId = currentRequestId
          request.coverDataUrl = await resolveCoverDataUrlForUpload(track)
          if (uploadCancelRequested) throw new Error(uploadCancelReason || '上传已停止')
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
              error: null
            })
            uploadEntriesDirty = true
            pendingCloudBinds.push({ track, entry })
            if (result.deduped) summary.deduped++
            else {
              summary.uploaded++
              summary.uploadedBytes += Number(result.uploadedBytes || 0)
            }
          } else {
            throw new Error('云端曲库未返回有效条目')
          }
        } catch (err: any) {
          const message = String(err?.message || err || '上传失败')
          if (uploadCancelRequested) {
            const remain = list.length - i
            summary.paused += remain
            summary.notice = uploadCancelReason || message
            summary.errors.push(summary.notice)
            currentRequestId = ''
            break
          }
          summary.failed++
          summary.errors.push(`${trackName}：${message}`)
          if (isFatalUploadError(message)) {
            const remaining = list.length - i - 1
            if (remaining > 0) {
              summary.failed += remaining
              summary.errors.push(`其余 ${remaining} 首未尝试：${message}`)
            }
            currentRequestId = ''
            break
          }
        } finally {
          if (activeUploadRequestId === currentRequestId) activeUploadRequestId = ''
        }
        if (uploadCancelRequested) {
          const remain = list.length - i - 1
          if (remain > 0) summary.paused += remain
          summary.notice = uploadCancelReason || '已停止上传'
          if (summary.notice && !summary.errors.includes(summary.notice)) summary.errors.push(summary.notice)
          currentRequestId = ''
          break
        }
        currentRequestId = ''
        const doneNow = i + 1
        const nextName = list[Math.min(doneNow, list.length - 1)]?.name || ''
        set((state) => ({
          upload: {
            ...state.upload,
            done: doneNow,
            failed: summary.failed,
            paused: summary.paused,
            uploadedBytes: summary.uploadedBytes,
            currentUploadedBytes: 0,
            currentTotalBytes: 0,
            errors: summary.errors.slice(-4)
          }
        }))
        const percent = cloudUploadPercent({ total: list.length, done: doneNow, active: false })
        await pushUploadNotification({
          active: true,
          percent,
          text:
            doneNow < list.length
              ? `正在上传 ${doneNow + 1}/${list.length} · ${nextName}`
              : `正在完成云端曲库写入…`
        })
      }
    } finally {
      try {
        unsubProgress?.()
      } catch {
        // ignore
      }
      try {
        stopNetworkWatch?.()
      } catch {
        // ignore
      }
      const processed = summary.uploaded + summary.deduped + summary.failed
      const done = Math.min(list.length, processed)
      const percent = list.length ? Math.round((done / list.length) * 100) : 0
      const succeeded = summary.uploaded + summary.deduped
      const finishedText =
        summary.paused > 0
          ? `上传已暂停：已完成 ${succeeded} 首，剩余 ${summary.paused} 首未上传`
          : summary.failed > 0
            ? `上传完成：成功 ${succeeded} 首，失败 ${summary.failed} 首`
            : `上传完成：共 ${succeeded} 首`
      uploadCancelRequested = false
      uploadCancelReason = ''
      activeUploadRequestId = ''
      if (pendingCloudBinds.length) {
        useLibraryStore.getState().bindCloudTracks(pendingCloudBinds, { deferPersist: true })
        uploadBoundAny = true
      }
      const latestEntries = get().entries
      set((state) => ({
        upload: {
          ...state.upload,
          active: false,
          cancelling: false,
          done,
          failed: summary.failed,
          paused: summary.paused,
          currentName: '',
          uploadedBytes: summary.uploadedBytes,
          currentUploadedBytes: 0,
          currentTotalBytes: 0,
          errors: summary.errors.slice(-4)
        },
        ready: true,
        loading: false,
        // 批量上传期间只更新 entries，结束后一次性重建查询索引，避免每首 O(n) 重建卡顿
        ...(uploadEntriesDirty ? { index: rebuildIndex(latestEntries) } : {})
      }))
      if (uploadBoundAny) flushLibraryPersistence()
      setCloudAutoSyncSuppressed(false)
      if (uploadBoundAny) requestCloudAutoSync(450)
      await pushUploadNotification({
        active: false,
        completed: summary.paused === 0 && summary.failed === 0,
        paused: summary.paused > 0 || summary.failed > 0,
        percent,
        text: finishedText
      })
    }
    return summary
  },

  async cancelUpload(reason) {
    if (!get().upload.active) return
    uploadCancelRequested = true
    if (reason) uploadCancelReason = reason
    else if (!uploadCancelReason) uploadCancelReason = '已停止上传'
    set((state) => ({ upload: { ...state.upload, cancelling: true } }))
    const requestId = activeUploadRequestId
    if (requestId) {
      try {
        await (window.pulque.cloudMusic as any).cancelUpload?.(requestId)
      } catch {
        // 原生取消失败时仍会在当前歌曲结束后停止后续上传
      }
    }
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
    cloudSource: true,
    ...(logicalKey ? { overrideKey: logicalKey } : {}),
    ...(baseTrack.manualCoverUrl ? { manualCoverUrl: baseTrack.manualCoverUrl } : {})
  }
}

export function cloudManifestToEntries(manifest: CloudMusicManifest | null | undefined): CloudMusicEntry[] {
  return Array.isArray(manifest?.entries) ? manifest!.entries : []
}
