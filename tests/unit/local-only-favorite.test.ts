import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SyncPayload, Track } from '@shared/types'
import {
  buildFavoriteLookup,
  favoriteKey,
  favoriteTrackSnapshot,
  isFavoriteInLookup,
  localSyncId,
  toSyncLocalTrack
} from '@/lib/localSync'
import { mergePayloads } from '@/store/sync'

let useLibraryStore: typeof import('@/store/library').useLibraryStore
let buildLocalPayload: typeof import('@/store/sync').buildLocalPayload
let validateAndMigrateSyncPayload: typeof import('@shared/syncProtocol').validateAndMigrateSyncPayload

const localOnly: Track = {
  source: 'local',
  id: 'local:raw-local-only',
  name: '只有本地的录音',
  artist: ['独立音乐人'],
  album: '本地专辑',
  duration: 184_000,
  fileName: '只有本地的录音.mp3',
  filePath: '/storage/emulated/0/Music/只有本地的录音.mp3'
}

beforeAll(async () => {
  ;(globalThis as any).window = {
    pulque: {
      store: {
        get: vi.fn(async () => null),
        set: vi.fn(async () => true)
      }
    },
    addEventListener: () => undefined,
    dispatchEvent: () => true
  }
  ;(globalThis as any).document = { visibilityState: 'visible', addEventListener: () => undefined }
  ;({ useLibraryStore } = await import('@/store/library'))
  ;({ buildLocalPayload } = await import('@/store/sync'))
  ;({ validateAndMigrateSyncPayload } = await import('@shared/syncProtocol'))
})

function emptyPayload(): SyncPayload {
  return {
    version: 1,
    updatedAt: 1,
    deviceId: 'd1',
    settingsUpdatedAt: 0,
    data: { favorites: [], playlists: [], history: [], searchHistory: [], settings: {} },
    tombstones: { deletedPlaylists: {}, favoriteMeta: {} }
  }
}

beforeEach(() => {
  useLibraryStore.setState({
    favorites: [],
    playlists: [],
    history: [],
    searchHistory: [],
    localTracks: [localOnly],
    localFolders: [],
    localFiles: [],
    syncMeta: {},
    lyricOverrides: {},
    coverOverrides: {},
    sourceOverrides: {},
    lyricOffsets: {},
    hydrated: true
  })
})

describe('仅本地资源的歌曲收藏', () => {
  it('toggleFavorite 能收藏并在 hydrate 后保留本地文件绑定', () => {
    expect(useLibraryStore.getState().toggleFavorite(localOnly)).toBe(true)
    expect(useLibraryStore.getState().favorites).toHaveLength(1)
    expect(useLibraryStore.getState().favorites[0].filePath).toBe(localOnly.filePath)

    const persisted = {
      favorites: useLibraryStore.getState().favorites,
      localTracks: [localOnly],
      syncMeta: useLibraryStore.getState().syncMeta
    }
    useLibraryStore.getState().hydrate(persisted)
    expect(useLibraryStore.getState().favorites).toHaveLength(1)
    expect(useLibraryStore.getState().favorites[0].filePath).toBe(localOnly.filePath)
  })

  it('本地收藏同步载荷经过校验与合并后不会丢失，应用回本地仍绑定本地文件', () => {
    useLibraryStore.getState().toggleFavorite(localOnly)
    const payload = buildLocalPayload(null)
    const validated = validateAndMigrateSyncPayload(payload)
    expect(validated.ok).toBe(true)
    const merged = mergePayloads(validated.payload!, emptyPayload())
    expect(merged.payload.data.favorites.some((t) => t.name === localOnly.name)).toBe(true)
    useLibraryStore.getState().applySyncData(merged.payload.data)
    const fav = useLibraryStore.getState().favorites.find((t) => t.name === localOnly.name)
    expect(fav).toBeTruthy()
    expect(fav?.filePath).toBe(localOnly.filePath)
  })

  it('旧端同名取消墓碑不影响现在重新收藏仅本地歌曲', () => {
    const syncId = localSyncId(localOnly)
    const oldTombstone = {
      addedAt: 1000,
      removedAt: 2000,
      track: favoriteTrackSnapshot(localOnly)
    }
    useLibraryStore.getState().toggleFavorite(localOnly)
    const payload = buildLocalPayload(null)
    payload.tombstones.favoriteMeta = { ...payload.tombstones.favoriteMeta }
    // 模拟旧端在其他键上留下的旧取消墓碑
    payload.tombstones.favoriteMeta['local:sync:stale-old-key'] = oldTombstone
    const remote = emptyPayload()
    remote.tombstones.favoriteMeta = { 'local:sync:stale-old-key': oldTombstone }
    const validated = validateAndMigrateSyncPayload(payload)
    expect(validated.ok).toBe(true)
    const merged = mergePayloads(validated.payload!, remote)
    expect(merged.payload.data.favorites.some((t) => t.name === localOnly.name)).toBe(true)
    useLibraryStore.getState().applySyncData(merged.payload.data)
    expect(useLibraryStore.getState().favorites.some((t) => t.name === localOnly.name)).toBe(true)
    expect(favoriteKey(useLibraryStore.getState().favorites[0])).toBe(syncId)
  })

  it('不同路径但同文件名的本地歌曲不会互相误判为已收藏，且可分别收藏', () => {
    const other: Track = {
      source: 'local',
      id: 'local:raw-other-folder',
      name: '另一首本地录音',
      artist: ['另一位音乐人'],
      album: '另一张本地专辑',
      duration: 201_000,
      fileName: localOnly.fileName,
      filePath: `/storage/emulated/0/Music/OtherFolder/${localOnly.fileName}`
    }
    useLibraryStore.setState({ localTracks: [localOnly, other] } as any)
    expect(useLibraryStore.getState().toggleFavorite(localOnly)).toBe(true)
    const lookup = buildFavoriteLookup(useLibraryStore.getState().favorites)
    expect(isFavoriteInLookup(lookup, localOnly)).toBe(true)
    expect(isFavoriteInLookup(lookup, other)).toBe(false)
    expect(useLibraryStore.getState().toggleFavorite(other)).toBe(true)
    expect(useLibraryStore.getState().favorites).toHaveLength(2)
  })

  it('跨端占位同步后无线上对应资源也不会被丢弃', () => {
    const synced = toSyncLocalTrack(localOnly)
    expect(synced.source).toBe('local')
    expect(synced.filePath).toBeUndefined()
    const payload = emptyPayload()
    payload.data.favorites = [synced]
    payload.tombstones.favoriteMeta = { [favoriteKey(localOnly)]: { addedAt: 9999999999999, track: favoriteTrackSnapshot(localOnly) } }
    const validated = validateAndMigrateSyncPayload(payload)
    expect(validated.ok).toBe(true)
    const merged = mergePayloads(emptyPayload(), validated.payload!)
    expect(merged.payload.data.favorites).toHaveLength(1)
    useLibraryStore.getState().applySyncData(merged.payload.data)
    expect(useLibraryStore.getState().favorites).toHaveLength(1)
    expect(useLibraryStore.getState().favorites[0].filePath).toBe(localOnly.filePath)
  })
})
