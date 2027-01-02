import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DownloadTask, SourceOverride, SyncPayload, Track } from '@shared/types'
import { songIdentityKey } from '@shared/cover'
import { applyLibrarySourceOverride, applySourceOverride, resolveLocalPlaceholderTrack } from '@shared/songOverrides'
import { dedupeSameTracksStrict, favoriteKey, favoriteTrackSnapshot, findLocalTrackByDownloadSource, findLocalTrackForPlaceholder, findOtherSourceLocalTrack, findPreferredLocalTrack, isSameTrack, localSyncId, localTrackSourceRelation, resolveLocalFavorites, toSyncLocalTrack } from '@/lib/localSync'
import { downloadTaskMatchesSource, effectiveDownloadTaskTrack, getDownloadedTrackInfo } from '@/lib/downloadStatus'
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

  it('1.9.6 无来源记录的云端本地占位在线匹配后，replaceLocalTrack 自动固定 downloadSource', () => {
    const placeholder: Track = {
      source: 'local',
      id: 'local:sync:no-source-195',
      name: F.name,
      artist: F.artist,
      album: F.album,
      duration: F.duration
    }
    const matched: Track = {
      source: 'joox',
      id: 'joox-no-source-195',
      name: F.name,
      artist: F.artist,
      album: F.album,
      duration: F.duration,
      pic: F.pic
    }
    useLibraryStore.setState({ favorites: [placeholder], localTracks: [], playlists: [], history: [] })
    useLibraryStore.getState().replaceLocalTrack(placeholder, matched)
    const fav = useLibraryStore.getState().favorites[0]
    expect(fav.source).toBe('joox')
    expect(fav.id).toBe('joox-no-source-195')
    expect(fav.downloadSource?.source).toBe('joox')
    expect(fav.downloadSource?.id).toBe('joox-no-source-195')
  })

  it('P1-6 下载来源关系判断：同来源/不同来源/未知来源', () => {
    const local = localDownload()
    expect(localTrackSourceRelation(local, D1)).toBe('same')
    expect(localTrackSourceRelation(local, D2)).toBe('different')
    expect(localTrackSourceRelation(localDownload({ downloadSource: undefined, online: undefined }), D1)).toBe('unknown')
  })

  it('1.9.4-1 resolveLocalPlaceholder 继承云端占位的 downloadSource/online/manualCoverUrl/overrideKey', () => {
    const cloudSource: Track = localDownload({
      downloadSource: { source: F.source, id: F.id, mfPlatform: F.mfPlatform, mfId: F.mfId, pic: F.pic },
      online: { source: F.source, id: F.id, mfPlatform: F.mfPlatform, mfId: F.mfId, pic: F.pic },
      manualCoverUrl: 'https://img.example/manual-scan.jpg'
    })
    const cloudPlaceholder = toSyncLocalTrack(cloudSource)
    const scannedLocal: Track = {
      ...localDownload(),
      id: 'local:scanned-without-source',
      filePath: '/storage/emulated/0/Music/scan/夜に駆ける.mp3',
      fileName: '夜に駆ける.mp3',
      overrideKey: undefined,
      downloadSource: undefined,
      online: undefined,
      manualCoverUrl: undefined
    }
    useLibraryStore.setState({
      localTracks: [scannedLocal],
      favorites: [cloudPlaceholder],
      syncMeta: {
        favoriteMeta: { [favoriteKey(cloudPlaceholder)]: { addedAt: 1234, track: favoriteTrackSnapshot(cloudPlaceholder) } }
      } as any
    })
    const ok = useLibraryStore.getState().resolveLocalPlaceholder(cloudPlaceholder, scannedLocal)
    expect(ok).toBe(true)
    const fav = useLibraryStore.getState().favorites[0]
    expect(fav.source).toBe('local')
    expect(fav.filePath).toBe(scannedLocal.filePath)
    expect(fav.overrideKey).toBe(KEY)
    expect(fav.downloadSource?.id).toBe('f1')
    expect(fav.online?.id).toBe('f1')
    expect(fav.manualCoverUrl).toBe('https://img.example/manual-scan.jpg')
  })

  it('1.9.4-2 歌单/历史跨端合并优先保留本地绑定，不被在线解析条目覆盖', () => {
    const localPlaceholder = toSyncLocalTrack(localDownload({
      downloadSource: { source: F.source, id: F.id, mfPlatform: F.mfPlatform, mfId: F.mfId, pic: F.pic },
      online: { source: F.source, id: F.id, mfPlatform: F.mfPlatform, mfId: F.mfId, pic: F.pic }
    }))
    const pinnedOnline: Track = {
      ...F,
      overrideKey: KEY,
      downloadSource: { source: F.source, id: F.id, mfPlatform: F.mfPlatform, mfId: F.mfId, pic: F.pic }
    }
    const playlistBase = {
      id: 'pl-src',
      name: '来源测试',
      description: '',
      cover: null,
      createdAt: 1000,
      updatedAt: 2000,
      metaUpdatedAt: 2000,
      order: 0,
      orderUpdatedAt: 2000,
      trackMeta: { [KEY]: { addedAt: 1000 } }
    }
    const merged = mergePayloads(
      payload({
        data: {
          playlists: [{ ...playlistBase, tracks: [pinnedOnline] }],
          history: [{ id: 'h-local', track: pinnedOnline, playedAt: 2000, playCount: 2 }]
        }
      }),
      payload({
        deviceId: 'device-b',
        data: {
          playlists: [{ ...playlistBase, tracks: [localPlaceholder] }],
          history: [{ id: 'h-remote', track: localPlaceholder, playedAt: 2000, playCount: 2 }]
        }
      })
    )
    const pl = merged.payload.data.playlists[0]
    expect(pl.tracks).toHaveLength(1)
    expect(pl.tracks[0].source).toBe('local')
    expect(pl.tracks[0].downloadSource?.id).toBe('f1')
    const hist = merged.payload.data.history
    expect(hist).toHaveLength(1)
    expect(hist[0].track.source).toBe('local')
    expect(hist[0].track.downloadSource?.id).toBe('f1')
  })

  it('1.9.4-3 下载任务状态/完成判断按实际下载来源（fallback resolvedTrack 优先）', () => {
    const task: DownloadTask = {
      id: 'download:fallback-194',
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
    expect(effectiveDownloadTaskTrack(task)?.id).toBe('f1')
    expect(downloadTaskMatchesSource(task, F)).toBe(true)
    expect(downloadTaskMatchesSource(task, D1)).toBe(false)
    expect(getDownloadedTrackInfo({ ...D1 }, [task], [])).toBeNull()
    expect(getDownloadedTrackInfo({ ...F }, [task], [])).toBeTruthy()
  })

  it('1.9.4-3/6 同曲不同来源本地文件：识别其它来源并用于批量替换提示', () => {
    const local = localDownload({ name: D2.name, album: D2.album, duration: D2.duration })
    expect(findOtherSourceLocalTrack(D2, [local])?.id).toBe(local.id)
    expect(findOtherSourceLocalTrack(D1, [local])).toBeNull()
    const unknownLocal = localDownload({ name: D2.name, album: D2.album, duration: D2.duration, downloadSource: undefined, online: undefined })
    expect(findOtherSourceLocalTrack(D2, [unknownLocal])).toBeNull()
  })

  it('1.9.4-4 两个本地键（元数据修正前后）跨端合并折叠为一条本地收藏', () => {
    const current = toSyncLocalTrack(localDownload({
      name: 'Lemon 本地文件名',
      overrideKey: KEY,
      downloadSource: { source: F.source, id: F.id, mfPlatform: F.mfPlatform, mfId: F.mfId, pic: F.pic },
      online: { source: F.source, id: F.id, mfPlatform: F.mfPlatform, mfId: F.mfId, pic: F.pic }
    }))
    const oldMeta = toSyncLocalTrack(localDownload({
      name: 'Lemon 旧标签',
      overrideKey: KEY,
      downloadSource: { source: F.source, id: F.id, mfPlatform: F.mfPlatform, mfId: F.mfId, pic: F.pic },
      online: { source: F.source, id: F.id, mfPlatform: F.mfPlatform, mfId: F.mfId, pic: F.pic }
    }))
    expect(favoriteKey(current)).not.toBe(favoriteKey(oldMeta))
    const merged = mergePayloads(
      payload({ data: { favorites: [current] } }),
      payload({
        deviceId: 'device-b',
        data: { favorites: [oldMeta] },
        tombstones: {
          deletedPlaylists: {},
          favoriteMeta: { [favoriteKey(oldMeta)]: { addedAt: 500, track: favoriteTrackSnapshot(oldMeta) } }
        }
      })
    )
    expect(merged.payload.data.favorites).toHaveLength(1)
    expect(merged.payload.data.favorites[0].source).toBe('local')
    expect(merged.payload.data.favorites[0].downloadSource?.id).toBe('f1')
    expect(merged.payload.data.favorites[0].overrideKey).toBe(KEY)
  })

  it('1.9.4-5 MusicFree 下载来源快照保留 mfRaw 必要字段供新端解析直链', () => {
    const raw = { songmid: 'mid-abc', hash: 'hash-xyz', pay: { price: 1, vip: true }, huge: 'x'.repeat(2000), dataUrl: 'data:image/png;base64,AAAA' }
    const task: DownloadTask = {
      id: 'download:mf-raw',
      track: { ...F, overrideKey: KEY },
      resolvedTrack: { ...F, mfRaw: raw },
      quality: 320,
      actualBr: 320,
      status: 'completed',
      progress: 100,
      receivedBytes: 10_000_000,
      totalBytes: 10_000_000,
      speed: 0,
      filePath: '/storage/emulated/0/Music/PQ音乐/f-raw.mp3',
      fileName: 'f-raw.mp3',
      createdAt: 1000,
      completedAt: 2000
    }
    const local = localTrackFromCompletedTask(task)!
    expect(local.downloadSource?.sourceRaw?.songmid).toBe('mid-abc')
    expect((local.downloadSource?.sourceRaw as any)?.pay?.vip).toBe(true)
    expect((local.downloadSource?.sourceRaw as any)?.huge).toBeUndefined()
    expect((local.downloadSource?.sourceRaw as any)?.dataUrl).toBeUndefined()
    const cloud = toSyncLocalTrack(local)
    expect((cloud.downloadSource?.sourceRaw as any)?.hash).toBe('hash-xyz')
    const resolved = resolveLocalPlaceholderTrack(cloud, { [KEY]: { track: { ...D2, overrideKey: KEY }, updatedAt: 9000 } })!
    // downloadSource 为实际下载来源 F，优先于 sourceOverrides 的 D2，并带回 mfRaw 供插件解析
    expect(resolved.source).toBe('musicfree')
    expect(resolved.id).toBe('f1')
    expect((resolved.mfRaw as any)?.songmid).toBe('mid-abc')
    // 解析结果必须固定住实际下载来源，否则新端播放后会把本地占位覆盖成普通在线收藏
    expect(resolved.downloadSource?.id).toBe('f1')
  })

  it('1.9.5-1 手动换源折叠在线重复后，跨端合并不得把保留下来的本地收藏删掉', () => {
    const local = localDownload()
    const onlineDup: Track = { ...D1, overrideKey: KEY }
    useLibraryStore.setState({
      localTracks: [local],
      favorites: [local, onlineDup],
      syncMeta: {
        favoriteMeta: {
          [favoriteKey(local)]: { addedAt: 1000, track: favoriteTrackSnapshot(local) },
          [favoriteKey(onlineDup)]: { addedAt: 1500, track: favoriteTrackSnapshot(onlineDup) }
        }
      } as any
    })
    useLibraryStore.getState().setSourceOverride(local, D2)
    const state = useLibraryStore.getState()
    expect(state.favorites).toHaveLength(1)
    expect(state.favorites[0].source).toBe('local')
    const localSend = payload({
      deviceId: 'device-a',
      data: { favorites: [toSyncLocalTrack(state.favorites[0])], sourceOverrides: state.sourceOverrides },
      tombstones: { deletedPlaylists: {}, favoriteMeta: state.syncMeta?.favoriteMeta || {} }
    })
    const merged = mergePayloads(localSend, payload({ deviceId: 'remote' }))
    expect(merged.payload.data.favorites).toHaveLength(1)
    expect(merged.payload.data.favorites[0].source).toBe('local')
    expect(merged.payload.data.favorites[0].downloadSource?.id).toBe('d1')
  })

  it('1.9.5-2 一端清空收藏时，线上短版（2:46）的取消墓碑也能清掉另一端本地完整版（4:16）收藏', () => {
    const onlineShort: Track = {
      source: 'musicfree',
      id: 'short-246',
      name: 'Snow halation',
      artist: ['μ\'s'],
      album: 'Snow halation',
      duration: 166_000
    }
    const localFull: Track = {
      source: 'local',
      id: 'local:snow-full',
      name: 'Snow halation',
      artist: ['μ\'s'],
      album: 'Snow halation',
      duration: 256_000,
      filePath: '/storage/emulated/0/Music/PQ音乐/Snow halation.flac',
      fileName: 'Snow halation.flac'
    }
    const deviceA = payload({
      deviceId: 'device-a',
      data: { favorites: [] },
      tombstones: {
        deletedPlaylists: {},
        favoriteMeta: {
          [favoriteKey(onlineShort)]: { addedAt: 500, removedAt: 1000, track: favoriteTrackSnapshot(onlineShort) }
        }
      }
    })
    const deviceB = payload({
      deviceId: 'device-b',
      data: { favorites: [toSyncLocalTrack(localFull)] },
      tombstones: {
        deletedPlaylists: {},
        favoriteMeta: { [favoriteKey(localFull)]: { addedAt: 400, track: favoriteTrackSnapshot(localFull) } }
      }
    })
    const merged = mergePayloads(deviceA, deviceB)
    expect(merged.payload.data.favorites).toHaveLength(0)
    const mergedReverse = mergePayloads(deviceB, deviceA)
    expect(mergedReverse.payload.data.favorites).toHaveLength(0)
  })

  it('1.9.5-3 本地完整音频优先匹配线上短版，但本地更短的片段不替代线上完整版', () => {
    const onlineShort: Track = { source: 'musicfree', id: 's246', name: 'Snow halation', artist: ['μ\'s'], album: 'Snow halation', duration: 166_000 }
    const localFull: Track = { source: 'local', id: 'local:full', name: 'Snow halation', artist: ['μ\'s'], album: 'Snow halation', duration: 256_000, filePath: '/music/Snow halation.flac', fileName: 'Snow halation.flac' }
    const localClip: Track = { source: 'local', id: 'local:clip', name: 'Snow halation', artist: ['μ\'s'], album: 'Snow halation', duration: 30_000, filePath: '/music/clip.mp3', fileName: 'clip.mp3' }
    expect(findPreferredLocalTrack(onlineShort, [localFull])?.id).toBe(localFull.id)
    const onlineFull: Track = { ...onlineShort, duration: 256_000 }
    expect(findPreferredLocalTrack(onlineFull, [localClip])).toBeNull()
    // 版本标记不同（Live）不能误用本地原版
    const onlineLive: Track = { ...onlineShort, name: 'Snow halation (Live)' }
    expect(findPreferredLocalTrack(onlineLive, [localFull])).toBeNull()
  })

  it('1.9.5-4 云端占位元数据与本机标签不一致时，downloadSource 精确匹配仍能绑定本地文件', () => {
    const local = localDownload({ name: '本机修正后的歌名', album: '本机专辑', duration: 262_000 })
    const placeholder: Track = {
      source: 'local',
      id: 'local:sync:cloud-key',
      name: '云端旧歌名',
      artist: ['YOASOBI'],
      album: '云端旧专辑',
      duration: 260_000,
      downloadSource: { source: D1.source, id: D1.id, pic: D1.pic },
      online: { source: D1.source, id: D1.id, pic: D1.pic }
    }
    expect(findLocalTrackByDownloadSource(placeholder, [local])?.id).toBe(local.id)
    expect(findLocalTrackForPlaceholder(placeholder, [local])?.id).toBe(local.id)
    expect(resolveLocalFavorites([placeholder], [local])[0].filePath).toBe(local.filePath)
  })

  it('1.9.5-5 不同目录的同名本地文件不是同一首歌，分别收藏不会互相取消', () => {
    const a: Track = { source: 'local', id: 'local:a', name: 'A Song', artist: ['Artist A'], album: 'AA', duration: 200_000, filePath: '/music/album1/01.mp3', fileName: '01.mp3' }
    const b: Track = { source: 'local', id: 'local:b', name: 'B Song', artist: ['Artist B'], album: 'BB', duration: 210_000, filePath: '/music/album2/01.mp3', fileName: '01.mp3' }
    expect(isSameTrack(a, b)).toBe(false)
    useLibraryStore.setState({ localTracks: [a, b], favorites: [], syncMeta: {} } as any)
    expect(useLibraryStore.getState().toggleFavorite(a)).toBe(true)
    expect(useLibraryStore.getState().toggleFavorite(b)).toBe(true)
    const favs = useLibraryStore.getState().favorites
    expect(favs).toHaveLength(2)
    expect(new Set(favs.map((t) => t.id))).toEqual(new Set([a.id, b.id]))
  })

  it('1.9.5-6 旧版只有 online 引用的本地占位解析后升级并固定 downloadSource', () => {
    const legacy: Track = {
      source: 'local',
      id: 'local:sync:legacy',
      name: '夜に駆ける',
      artist: ['YOASOBI'],
      album: 'THE BOOK',
      duration: 260_000,
      online: { source: D1.source, id: D1.id, pic: D1.pic }
    }
    const resolved = resolveLocalPlaceholderTrack(legacy)!
    expect(resolved.source).toBe(D1.source)
    expect(resolved.id).toBe(D1.id)
    expect(resolved.downloadSource?.source).toBe(D1.source)
    expect(resolved.downloadSource?.id).toBe(D1.id)
  })
})
