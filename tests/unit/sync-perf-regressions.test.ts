import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SyncPayload, SyncStatus, Track } from '@shared/types'
import { hydrateCoverOverrides, parseCoverBlobFile, sha256Hex } from '@shared/syncProtocol'

let useLibraryStore: typeof import('@/store/library').useLibraryStore
let useSyncStore: typeof import('@/store/sync').useSyncStore
let buildLocalPayload: typeof import('@/store/sync').buildLocalPayload

const storage = new Map<string, string>()
const localStorageMock = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => {
    storage.set(key, String(value))
  },
  removeItem: (key: string) => {
    storage.delete(key)
  },
  clear: () => storage.clear()
}

const deviceStatus: SyncStatus = {
  configured: true,
  hasPassword: true,
  hasPassphrase: true,
  config: {
    provider: 'custom',
    url: 'http://127.0.0.1:18080/',
    username: 'qa',
    accountId: 'qa-account',
    remotePath: 'Qiyin/qa-sync.json',
    autoSync: true,
    deviceId: 'device-qa',
    deviceName: 'QA Emulator'
  }
}

const pinnedTrack: Track = {
  source: 'musicfree',
  id: 'mf-1',
  name: 'Pinned Online Song',
  artist: ['QA'],
  album: 'QA Album',
  duration: 240_000,
  downloadSource: { source: 'flac', id: 'fl-1', lyric_id: 'lrc-1' }
}

let remoteVersion = 1
let remoteEtag = 'etag-1'
let cloudPayload: SyncPayload

const pullMock = vi.fn(async () => ({ exists: true, payload: structuredClone(cloudPayload) }))
const pushMock = vi.fn(async (payload: SyncPayload) => {
  remoteVersion += 1
  remoteEtag = `etag-${remoteVersion}`
  cloudPayload = structuredClone(payload)
  return { ok: true, updatedAt: Date.now(), bytes: JSON.stringify(payload).length }
})
const metaMock = vi.fn(async () => ({ exists: true, etag: remoteEtag, version: `${remoteEtag}|${JSON.stringify(cloudPayload).length}` }))
const setLastSyncMock = vi.fn(async () => true)
const statusMock = vi.fn(async () => structuredClone(deviceStatus))
const logoutMock = vi.fn(async () => structuredClone(deviceStatus))

beforeAll(async () => {
  ;(globalThis as any).localStorage = localStorageMock
  ;(globalThis as any).window = {
    pulque: {
      store: { set: vi.fn(async () => true) },
      sync: {
        status: statusMock,
        remoteMeta: metaMock,
        pull: pullMock,
        push: pushMock,
        setLastSync: setLastSyncMock,
        logout: logoutMock
      },
      settings: { get: vi.fn(async () => ({})), set: vi.fn(async () => true) }
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  }
  ;(globalThis as any).document = {
    visibilityState: 'visible',
    documentElement: { classList: { contains: () => false } },
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  }
  ;({ useLibraryStore } = await import('@/store/library'))
  ;({ useSyncStore, buildLocalPayload } = await import('@/store/sync'))
})

beforeEach(async () => {
  localStorageMock.clear()
  pullMock.mockClear()
  pushMock.mockClear()
  metaMock.mockClear()
  setLastSyncMock.mockClear()
  logoutMock.mockClear()
  await useSyncStore.getState().logout()
  useSyncStore.setState({ status: null, syncing: false, lastMessage: '', diagnostics: [] })
  useLibraryStore.setState({
    favorites: [pinnedTrack],
    playlists: [],
    history: [],
    searchHistory: [],
    localTracks: [],
    localFolders: [],
    localFiles: [],
    syncMeta: {},
    lyricOverrides: {},
    coverOverrides: {},
    sourceOverrides: {},
    lyricOffsets: {},
    dailyPlays: {},
    hydrated: true
  })
  remoteVersion = 1
  remoteEtag = 'etag-1'
  cloudPayload = structuredClone(buildLocalPayload(deviceStatus))
})

describe('云同步性能回归（避免切页/轮询重复拉取解密与重建）', () => {
  it('云端版本未变且本地未变时，即使含固定音源在线收藏也零 pull/零 push', async () => {
    const first = await useSyncStore.getState().syncNow('merge', { auto: true, interactive: true })
    expect(first.ok).toBe(true)
    expect(pullMock).toHaveBeenCalledTimes(1)
    expect(pushMock).not.toHaveBeenCalled()

    const beforeStatus = useSyncStore.getState().status
    const second = await useSyncStore.getState().syncNow('merge', { auto: true, interactive: true })
    expect(second.ok).toBe(true)
    expect(second.message).toContain('已是最新')
    expect(pullMock).toHaveBeenCalledTimes(1)
    expect(pushMock).not.toHaveBeenCalled()
    // 状态对象未变化时保持同一引用，避免常驻顶部栏重渲染
    expect(useSyncStore.getState().status).toBe(beforeStatus)
  })

  it('云端版本未变但本地新增非绑定改动时复用缓存远端，不重复拉取仍正确合并上传', async () => {
    await useSyncStore.getState().syncNow('merge', { auto: true, interactive: true })
    expect(pullMock).toHaveBeenCalledTimes(1)

    // 仅本地新增一条最近播放（本地脏，但云端 ETag 未变）
    useLibraryStore.setState({
      history: [
        {
          track: pinnedTrack,
          playedAt: Date.now(),
          durationPlayed: 1000
        }
      ]
    })

    const result = await useSyncStore.getState().syncNow('merge', { auto: true, interactive: true })
    expect(result.ok).toBe(true)
    expect(pullMock).toHaveBeenCalledTimes(1)
    expect(pushMock).toHaveBeenCalledTimes(1)
    const pushed = pushMock.mock.calls[0][0] as SyncPayload
    // 固定来源元数据必须在合并后完整保留
    expect(pushed.data.favorites?.[0]?.source).toBe('musicfree')
    expect(pushed.data.favorites?.[0]?.downloadSource?.source).toBe('flac')
    expect(pushed.data.favorites?.[0]?.downloadSource?.id).toBe('fl-1')
    expect(pushed.data.history?.length).toBe(1)

    // 上传后的新版本被缓存：紧接着再同步一次仍零 pull/零 push
    const again = await useSyncStore.getState().syncNow('merge', { auto: true, interactive: true })
    expect(again.ok).toBe(true)
    expect(pullMock).toHaveBeenCalledTimes(1)
    expect(pushMock).toHaveBeenCalledTimes(1)
  })
})

describe('封面 blob 还原性能路径', () => {
  it('已由适配层校验的 blob 跳过二次 SHA-256，且仍拒绝哈希不匹配的未标记内容', async () => {
    const dataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lVs2AAAAAElFTkSuQmCC'
    const hash = sha256Hex(dataUrl)
    const payload = buildLocalPayload(deviceStatus)
    const withBlob: SyncPayload = {
      ...payload,
      data: {
        ...payload.data,
        coverOverrides: {
          [`${pinnedTrack.source}:${pinnedTrack.id}`]: {
            url: '',
            blob: { hash, mime: 'image/png', size: 100, encoding: 'base64' },
            sourceLabel: '手动',
            updatedAt: 1000
          }
        }
      }
    }
    const blobText = JSON.stringify({ version: 1, hash, mime: 'image/png', size: 100, dataUrl })
    const parsed = parseCoverBlobFile(blobText, hash)
    expect(parsed).not.toBeNull()
    const verified = { ...parsed!, hashVerified: true }

    let maxConcurrency = 0
    let active = 0
    const download = vi.fn(async () => {
      active += 1
      maxConcurrency = Math.max(maxConcurrency, active)
      await new Promise((resolve) => setTimeout(resolve, 15))
      active -= 1
      return verified
    })
    const hydrated = await hydrateCoverOverrides(withBlob, download)
    expect(hydrated.hydrated).toBe(1)
    expect(hydrated.missingHashes).toEqual([])
    expect(hydrated.payload.data.coverOverrides?.[`${pinnedTrack.source}:${pinnedTrack.id}`]?.url).toBe(dataUrl)

    // 未标记 hashVerified 且哈希不符时必须拒绝
    const bad = await hydrateCoverOverrides(withBlob, async () => ({
      version: 1,
      hash,
      mime: 'image/png',
      size: 100,
      dataUrl: 'data:image/png;base64,AAAA'
    }))
    expect(bad.hydrated).toBe(0)
    expect(bad.missingHashes).toEqual([hash])

    // 多个不同封面并行下载，不能串行等待
    const dataUrl2 = 'data:image/png;base64,BBBB'
    const hash2 = sha256Hex(dataUrl2)
    const twoBlobs: SyncPayload = {
      ...payload,
      data: {
        ...payload.data,
        coverOverrides: {
          a: { url: '', blob: { hash, mime: 'image/png', size: 100, encoding: 'base64' }, updatedAt: 1 },
          b: { url: '', blob: { hash: hash2, mime: 'image/png', size: 10, encoding: 'base64' }, updatedAt: 2 }
        }
      }
    }
    maxConcurrency = 0
    const parallel = await hydrateCoverOverrides(twoBlobs, async (ref) => {
      active += 1
      maxConcurrency = Math.max(maxConcurrency, active)
      await new Promise((resolve) => setTimeout(resolve, 20))
      active -= 1
      return ref.hash === hash
        ? verified
        : { version: 1, hash: hash2, mime: 'image/png', size: 10, dataUrl: dataUrl2, hashVerified: true }
    })
    expect(parallel.hydrated).toBe(2)
    expect(maxConcurrency).toBe(2)
  })
})
