import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DownloadTask, SourceOverride, SyncPayload, Track } from '@shared/types'
import { songIdentityKey } from '@shared/cover'
import { applyLibrarySourceOverride, applySourceOverride, resolveLocalPlaceholderTrack } from '@shared/songOverrides'
import { dedupeSameTracksStrict, favoriteKey, favoriteTrackSnapshot, localSyncId, localTrackSourceRelation, toSyncLocalTrack } from '@/lib/localSync'
import { getDownloadedTrackInfo } from '@/lib/downloadStatus'
import { localTrackFromCompletedTask } from '@/lib/localTrackFromDownload'

let useLibraryStore: typeof import('@/store/library').useLibraryStore
let mergePayloads: typeof import('@/store/sync').mergePayloads

beforeAll(async () => {
  ;(globalThis as any).window = {
    pulque: { store: { set: vi.fn(async () => true) } },
    addEventListener: () => undefined
  }
  ;(globalThis as any).document = { visibilityState: 'visible', addEventListener: () => undefined }
  ;({ useLibraryStore } = await import('@/store/library'))
  ;({ mergePayloads } = await import('@/store/sync'))
})

const A: Track = {
  source: 'netease',
  id: '100',
  name: '夜に駆ける',
  artist: ['YOASOBI'],
  album: '夜に駆ける',
  duration: 260_000,
  pic: 'https://img.example/netease.jpg'
}
const KEY = songIdentityKey(A)
const D1: Track = {
  source: 'joox',
  id: 'd1',
  name: '夜に駆ける (D1)',
  artist: ['YOASOBI'],
  album: 'THE BOOK',
  duration: 261_000,
  pic: 'https://img.example/d1.jpg'
}
const D2: Track = {
  source: 'flac',
  id: 'd2',
  name: '夜に駆ける (D2)',
  artist: ['YOASOBI'],
  album: 'THE BOOK',
  duration: 262_000,
  pic: 'https://img.example/d2.jpg'
}
const F: Track = {
  source: 'musicfree',
  id: 'f1',
  mfPlatform: '拾光·酷我音乐',
  mfId: 'f1',
  name: '夜に駆ける (Fallback)',
  artist: ['YOASOBI'],
  album: 'THE BOOK',
  duration: 260_500,
  pic: 'https://img.example/f.jpg'
}

function localDownload(overrides: Partial<Track> = {}): Track {
  const filePath = overrides.filePath || '/storage/emulated/0/Music/PQ音乐/夜に駆ける.mp3'
  return {
    source: 'local',
    id: `local:${filePath}`,
    name: '本地文件名',
    artist: ['YOASOBI'],
    album: 'THE BOOK',
    duration: 260_000,
    filePath,
    fileName: filePath.split('/').pop(),
    online: { source: D1.source, id: D1.id, pic: D1.pic },
    downloadSource: { source: D1.source, id: D1.id, pic: D1.pic },
    overrideKey: KEY,
    ...overrides
  }
}

function payload(partial: Partial<SyncPayload> = {}): SyncPayload {
  const base: SyncPayload = {
    version: 1,
    updatedAt: Date.now(),
    deviceId: 'device-a',
    settingsUpdatedAt: 0,
    data: {
      favorites: [],
      playlists: [],
      history: [],
      searchHistory: [],
      settings: {},
      lyricOverrides: {},
      coverOverrides: {},
      sourceOverrides: {},
      lyricOffsets: {}
    },
    tombstones: { deletedPlaylists: {}, favoriteMeta: {} }
  }
  return {
    ...base,
    ...partial,
    data: { ...base.data, ...(partial.data || {}) },
    tombstones: { ...base.tombstones, ...(partial.tombstones || {}) }
  }
}

beforeEach(() => {
  useLibraryStore.setState({
    favorites: [],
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
  } as any)
})

describe('P0/P1 来源绑定回归（修复前应先失败）', () => {
  it('P0-1 手动换源不能把本地文件收藏替换成在线条目', () => {
    const local = localDownload()
    useLibraryStore.setState({
      localTracks: [local],
      favorites: [local],
      syncMeta: { favoriteMeta: { [favoriteKey(local)]: { addedAt: 1000, track: favoriteTrackSnapshot(local) } } } as any
    })
    useLibraryStore.getState().setSourceOverride(local, D2)
    const state = useLibraryStore.getState()
    expect(state.sourceOverrides?.[KEY]?.track.id).toBe('d2')
    expect(state.favorites).toHaveLength(1)
    expect(state.favorites[0].source).toBe('local')
    expect(state.favorites[0].filePath).toBe(local.filePath)
    expect(state.favorites[0].overrideKey).toBe(KEY)
    expect(state.syncMeta?.favoriteMeta?.[favoriteKey(local)]?.removedAt).toBeFalsy()
  })

  it('P0-2 替换本地文件时新下载来源必须覆盖旧来源，并更新该逻辑歌曲线上的音源', () => {
    const oldLocal = localDownload()
    const newLocal = localDownload({
      id: 'local:new-file',
      filePath: '/storage/emulated/0/Music/PQ音乐/夜に駆ける-new.flac',
      fileName: '夜に駆ける-new.flac',
      online: { source: D2.source, id: D2.id, pic: D2.pic },
      downloadSource: { source: D2.source, id: D2.id, pic: D2.pic }
    })
    useLibraryStore.setState({
      localTracks: [oldLocal],
      favorites: [oldLocal],
      sourceOverrides: { [KEY]: { track: { ...D1, overrideKey: KEY }, updatedAt: 1000 } }
    })
    useLibraryStore.getState().rebindLocalTrackFile(oldLocal.filePath!, oldLocal, newLocal)
    const state = useLibraryStore.getState()
    expect(state.favorites[0].source).toBe('local')
    expect(state.favorites[0].filePath).toBe(newLocal.filePath)
    expect(state.favorites[0].online?.id).toBe('d2')
    expect(state.favorites[0].downloadSource?.id).toBe('d2')
    expect(state.sourceOverrides?.[KEY]?.track.id).toBe('d2')
  })

  it('P0-3 下载解析回退到不同来源时：downloadSource 记录实际音频来源，overrideKey 只保留逻辑元信息键', () => {
    const task: DownloadTask = {
      id: 'download:fallback',
      track: { ...D1, overrideKey: KEY },
      resolvedTrack: F,
      quality: 320,
      actualBr: 320,
      status: 'completed',
      progress: 100,
      receivedBytes: 10_000_000,
      totalBytes: 10_000_000,
      speed: 0,
      filePath: '/storage/emulated/0/Music/PQ音乐/fallback.mp3',
      fileName: 'fallback.mp3',
      createdAt: 1000,
      completedAt: 2000
    }
    const local = localTrackFromCompletedTask(task)!
    expect(local.overrideKey).toBe(KEY)
    expect(local.downloadSource?.source).toBe('musicfree')
    expect(local.downloadSource?.id).toBe('f1')
    expect(local.online?.id).toBe('f1')
  })

  it('P0-4 本地收藏经新端解析成在线后再同步合并，不应同时保留本地占位与在线两份收藏', () => {
    const local = localDownload()
    const cloudLocal = { ...local, id: localSyncId(local), filePath: undefined, fileName: undefined } as Track
    const resolvedOnline: Track = { ...D1, overrideKey: KEY, downloadSource: { source: D1.source, id: D1.id, pic: D1.pic } }
    const merged = mergePayloads(
      payload({ data: { favorites: [resolvedOnline] } }),
      payload({ deviceId: 'device-b', data: { favorites: [cloudLocal] } })
    )
    expect(merged.payload.data.favorites).toHaveLength(1)
    expect(merged.payload.data.favorites[0].source).toBe('local')
    expect(merged.payload.data.favorites[0].downloadSource?.id).toBe('d1')
  })

  it('P1-5 收藏快照与同曲去重不能丢失 overrideKey/downloadSource/manualCoverUrl', () => {
    const local = localDownload({ manualCoverUrl: 'https://img.example/manual.jpg' })
    const snap = favoriteTrackSnapshot(local)
    expect(snap.overrideKey).toBe(KEY)
    expect(snap.downloadSource?.id).toBe('d1')
    expect(snap.manualCoverUrl).toBe('https://img.example/manual.jpg')
  })

  it('P1-6 本地旧来源文件存在时，另一来源仍应被视为“未下载该来源”', () => {
    const local = localDownload()
    const infoD1 = getDownloadedTrackInfo({ ...D1 }, [], [local])
    expect(infoD1).toBeTruthy()
    const infoD2 = getDownloadedTrackInfo({ ...D2 }, [], [local])
    expect(infoD2).toBeNull()
  })

  it('P0-3 新端解析本地下载来源为在线后，云端同步不能把它改回 sourceOverrides 的旧目标', () => {
    const pinned: Track = {
      ...D1,
      overrideKey: KEY,
      downloadSource: { source: D1.source, id: D1.id, pic: D1.pic }
    }
    const overrides: Record<string, SourceOverride> = {
      [KEY]: { track: { ...D2, overrideKey: KEY }, updatedAt: 5000 }
    }
    // 若实际本地文件来源是 D1（downloadSource pinned），不能被全局换源目标 D2 改走
    expect(applySourceOverride(pinned, overrides).id).toBe('d1')
    expect(applyLibrarySourceOverride(pinned, overrides).id).toBe('d1')
  })

  it('P0-3 本地占位解析优先级：downloadSource > sourceOverrides > online > 自动搜索', () => {
    const overrides: Record<string, SourceOverride> = {
      [KEY]: { track: { ...D2, overrideKey: KEY }, updatedAt: 5000 }
    }
    const fallbackF = { source: F.source, id: F.id, mfPlatform: F.mfPlatform, mfId: F.mfId, pic: F.pic }
    const withDownloadSource = toSyncLocalTrack(localDownload({
      name: D2.name,
      downloadSource: fallbackF,
      online: { source: D2.source, id: D2.id, pic: D2.pic }
    }))
    const resolvedByDownload = resolveLocalPlaceholderTrack(withDownloadSource, overrides)!
    expect(resolvedByDownload.source).toBe('musicfree')
    expect(resolvedByDownload.id).toBe('f1')
    expect(resolvedByDownload.mfPlatform).toBe('拾光·酷我音乐')
    expect(resolvedByDownload.overrideKey).toBe(KEY)

    // 下载来源与云端选定音源一致时，采用元数据更完整的云端目标
    const sameAsTarget = toSyncLocalTrack(localDownload({
      name: '本地文件名',
      downloadSource: { source: D2.source, id: D2.id, pic: D2.pic }
    }))
    const resolvedTarget = resolveLocalPlaceholderTrack(sameAsTarget, overrides)!
    expect(resolvedTarget.id).toBe('d2')
    expect(resolvedTarget.name).toBe(D2.name)

    // 旧数据没有 downloadSource：云端 sourceOverrides 优先于 online 关联
    const legacy = toSyncLocalTrack(localDownload({
      downloadSource: undefined,
      online: { source: D1.source, id: D1.id, pic: D1.pic }
    }))
    expect(resolveLocalPlaceholderTrack(legacy, overrides)?.id).toBe('d2')
    expect(resolveLocalPlaceholderTrack(legacy, {})?.id).toBe('d1')
  })

  it('P0-3 下载/播放回退到其它来源后，不能把收藏中的在线曲目持久化改写', () => {
    const local = localDownload()
    // 本地文件在 replaceTrack 中不可被替换为在线曲目（保持本地文件绑定）
    useLibraryStore.setState({ localTracks: [local], favorites: [local] })
    const changed = useLibraryStore.getState().replaceTrack(local, D2)
    expect(changed).toBe(false)
    expect(useLibraryStore.getState().favorites[0].source).toBe('local')
    expect(useLibraryStore.getState().favorites[0].filePath).toBe(local.filePath)
  })

  it('P0-1 本地收藏与同曲在线重复条目并存时，手动换源保留本地条目并移除在线重复项', () => {
    const local = localDownload()
    const onlineDup: Track = { ...D1, overrideKey: KEY }
    useLibraryStore.setState({
      localTracks: [local],
      favorites: [local, onlineDup],
      syncMeta: {
        favoriteMeta: {
          [favoriteKey(local)]: { addedAt: 1000, track: favoriteTrackSnapshot(local) },
          [favoriteKey(onlineDup)]: { addedAt: 2000, track: favoriteTrackSnapshot(onlineDup) }
        }
      } as any
    })
    useLibraryStore.getState().setSourceOverride(local, D2)
    const state = useLibraryStore.getState()
    expect(state.favorites).toHaveLength(1)
    expect(state.favorites[0].source).toBe('local')
    expect(state.favorites[0].downloadSource?.id).toBe('d1')
    expect(state.favorites[0].overrideKey).toBe(KEY)
    expect(state.syncMeta?.favoriteMeta?.[favoriteKey(onlineDup)]?.removedAt).toBeGreaterThan(0)
    expect(state.syncMeta?.favoriteMeta?.[favoriteKey(local)]?.removedAt).toBeFalsy()
  })

  it('P1-5 同曲去重合并时高优先级本地文件缺少 overrideKey/downloadSource，应继承另一条元数据', () => {
    const highQuality: Track = localDownload({
      overrideKey: undefined,
      downloadSource: undefined,
      online: undefined,
      format: 'FLAC',
      lossless: true,
      bitrate: 1_411_200,
      size: 50_000_000,
      filePath: '/storage/emulated/0/Music/PQ音乐/夜に駆ける-hq.flac'
    })
    const withMeta: Track = localDownload({
      id: 'local:meta-only',
      filePath: undefined,
      fileName: undefined,
      format: 'MP3',
      bitrate: 128_000,
      size: 1_000_000
    })
    const deduped = dedupeSameTracksStrict([highQuality, withMeta])
    expect(deduped).toHaveLength(1)
    expect(deduped[0].filePath).toContain('夜に駆ける-hq.flac')
    expect(deduped[0].overrideKey).toBe(KEY)
    expect(deduped[0].downloadSource?.id).toBe('d1')
  })

  it('P0-4 旧数据无 downloadSource 的本地占位与在线解析条目也能在合并时折叠为本地收藏', () => {
    const local = localDownload({ downloadSource: undefined, online: { source: D1.source, id: D1.id, pic: D1.pic } })
    const cloudLocal = toSyncLocalTrack(local)
    const onlineD: Track = { ...D1, overrideKey: KEY }
    const merged = mergePayloads(
      payload({ data: { favorites: [onlineD] } }),
      payload({ deviceId: 'device-b', data: { favorites: [cloudLocal] } })
    )
    expect(merged.payload.data.favorites).toHaveLength(1)
    expect(merged.payload.data.favorites[0].source).toBe('local')
    expect(merged.payload.data.favorites[0].online?.id).toBe('d1')
  })

  it('P0-4 手机端同步云端本地收藏后仍解析为本地文件，并保留下载来源与逻辑键', () => {
    const local = localDownload()
    const cloudLocal = toSyncLocalTrack(local)
    useLibraryStore.setState({ localTracks: [local], sourceOverrides: {} })
    useLibraryStore.getState().applySyncData({
      favorites: [cloudLocal],
      playlists: [],
      history: [],
      searchHistory: [],
      syncMeta: {},
      lyricOverrides: {},
      coverOverrides: {},
      sourceOverrides: { [KEY]: { track: { ...D2, overrideKey: KEY }, updatedAt: 5000 } },
      lyricOffsets: {}
    })
    const fav = useLibraryStore.getState().favorites[0]
    expect(fav.source).toBe('local')
    expect(fav.filePath).toBe(local.filePath)
    expect(fav.downloadSource?.id).toBe('d1')
    expect(fav.overrideKey).toBe(KEY)
  })

  it('P0-4 云端旧在线收藏的活跃“收藏事件”不会在同曲本地收藏存在时自愈出重复项', () => {
    const local = localDownload({ downloadSource: undefined, online: { source: D1.source, id: D1.id, pic: D1.pic } })
    const cloudLocal = toSyncLocalTrack(local)
    const onlineD: Track = { ...D1, overrideKey: KEY }
    const merged = mergePayloads(
      payload({
        data: { favorites: [cloudLocal] },
        tombstones: {
          deletedPlaylists: {},
          favoriteMeta: {
            [`${onlineD.source}:${onlineD.id}`]: { addedAt: 3000, track: favoriteTrackSnapshot(onlineD) }
          }
        }
      }),
      payload({ deviceId: 'device-b' })
    )
    expect(merged.payload.data.favorites).toHaveLength(1)
    expect(merged.payload.data.favorites[0].source).toBe('local')
  })

  it('P0-3 本地占位经新端解析为在线后，替换条目保留 downloadSource 钉住实际来源', () => {
    const local = localDownload()
    const cloudLocal = toSyncLocalTrack(local)
    const matched: Track = {
      ...F,
      overrideKey: KEY,
      downloadSource: { source: F.source, id: F.id, mfPlatform: F.mfPlatform, mfId: F.mfId, pic: F.pic }
    }
    useLibraryStore.setState({ favorites: [cloudLocal], localTracks: [] })
    useLibraryStore.getState().replaceLocalTrack(cloudLocal, matched)
    const fav = useLibraryStore.getState().favorites[0]
    expect(fav.source).toBe('musicfree')
    expect(fav.id).toBe('f1')
    expect(fav.downloadSource?.id).toBe('f1')
    expect(fav.overrideKey).toBe(KEY)
  })

  it('P1-6 下载来源关系判断：同来源/不同来源/未知来源', () => {
    const local = localDownload()
    expect(localTrackSourceRelation(local, D1)).toBe('same')
    expect(localTrackSourceRelation(local, D2)).toBe('different')
    expect(localTrackSourceRelation(localDownload({ downloadSource: undefined, online: undefined }), D1)).toBe('unknown')
  })
})
