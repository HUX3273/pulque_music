import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LyricOverride, SourceOverride, SyncPayload, Track } from '@shared/types'
import { songIdentityKey } from '@shared/cover'
import { applyLibrarySourceOverride, applySourceOverride, effectiveCoverOverrideForTrack, isSameLogicalSong, logicalSongKey } from '@shared/songOverrides'
import { favoriteKey, localSyncId } from '@/lib/localSync'
import { canonicalizeLyricOverrides, findLyricOverride } from '@/lib/lyricOverrides'

let useLibraryStore: typeof import('@/store/library').useLibraryStore
let mergePayloads: typeof import('@/store/sync').mergePayloads
let buildLocalPayload: typeof import('@/store/sync').buildLocalPayload
let toSyncLocalTrack: typeof import('@/lib/localSync').toSyncLocalTrack

beforeAll(async () => {
  ;(globalThis as any).window = {
    pulque: {
      store: { set: vi.fn(async () => true) }
    },
    addEventListener: () => undefined
  }
  ;(globalThis as any).document = { visibilityState: 'visible', addEventListener: () => undefined }
  ;({ useLibraryStore } = await import('@/store/library'))
  ;({ mergePayloads, buildLocalPayload } = await import('@/store/sync'))
  ;({ toSyncLocalTrack } = await import('@/lib/localSync'))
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
const B: Track = {
  source: 'flac',
  id: '200',
  name: '夜に駆ける (Album Version)',
  artist: ['YOASOBI'],
  album: 'THE BOOK',
  duration: 262_000,
  pic: 'https://img.example/flac.jpg'
}
const C: Track = {
  source: 'joox',
  id: '300',
  name: '夜に駆ける (Album Version)',
  artist: ['YOASOBI'],
  album: 'THE BOOK',
  duration: 262_000,
  pic: 'https://img.example/joox.jpg'
}
const KEY = songIdentityKey(A)
const cover = { url: 'https://img.example/manual.jpg', sourceLabel: '手动', updatedAt: 5000, manual: true }
const lyric: LyricOverride = {
  candidateId: 'l1',
  channel: 'lrclib',
  sourceLabel: 'LRCLIB',
  title: A.name,
  artist: A.artist.join(' / '),
  lyric: '[00:01.00]夢ならば\n[00:05.00]どれほどよかったでしょう',
  tlyric: '[00:01.00]如果只是一场梦\n[00:05.00]那该有多好',
  updatedAt: 5000
}
const overrideB: SourceOverride = { track: { ...B, overrideKey: KEY }, updatedAt: 4000 }
const sourceOverrides: Record<string, SourceOverride> = { [KEY]: overrideB }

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
  })
})

describe('跨端歌曲云数据（封面/歌词/音源覆盖）', () => {
  it('手动换源后目标曲目仍保留原曲逻辑身份，且能找到换源前保存的封面与歌词', () => {
    const resolved = applySourceOverride(A, sourceOverrides)
    expect(resolved.source).toBe('flac')
    expect(resolved.id).toBe('200')
    expect(resolved.overrideKey).toBe(KEY)
    expect(logicalSongKey(resolved, sourceOverrides)).toBe(KEY)

    // 换源前按原曲身份保存的封面/歌词，换源后目标曲目（专辑/歌名写法不同）仍能查到
    const coverOverrides = { [KEY]: cover }
    expect(effectiveCoverOverrideForTrack(resolved, coverOverrides, sourceOverrides)?.url).toBe(cover.url)
    const lyricOverrides = { [KEY]: lyric }
    expect(findLyricOverride(resolved, lyricOverrides, sourceOverrides)?.lyric).toBe(lyric.lyric)

    // 没有 overrideKey 的旧端目标曲目，也能靠 sourceOverrides 反向命中
    const bareB = { ...B }
    expect(findLyricOverride(bareB, lyricOverrides, sourceOverrides)?.lyric).toBe(lyric.lyric)
  })

  it('在换源后的曲目上修改/清空歌词覆盖：写入稳定逻辑键，清空写墓碑并压过旧端旧歌词', () => {
    const store = useLibraryStore.getState()
    const resolved = applySourceOverride(A, sourceOverrides)
    useLibraryStore.setState({ sourceOverrides })
    store.setLyricOverride(resolved, { ...lyric, updatedAt: 3000 })

    const state1 = useLibraryStore.getState()
    expect(state1.lyricOverrides?.[KEY]?.lyric).toBe(lyric.lyric)
    expect(Object.keys(state1.lyricOverrides || {})).toEqual([KEY])
    expect(findLyricOverride(A, state1.lyricOverrides, state1.sourceOverrides)?.lyric).toBe(lyric.lyric)

    store.setLyricOverride(resolved, null)
    const state2 = useLibraryStore.getState()
    expect(state2.lyricOverrides?.[KEY]?.removed).toBe(true)
    expect(findLyricOverride(resolved, state2.lyricOverrides, state2.sourceOverrides)).toBeUndefined()

    // 旧端仍保留旧歌词（updatedAt 更早），合并后删除墓碑生效
    const local = payload({
      data: {
        favorites: [],
        playlists: [],
        history: [],
        searchHistory: [],
        settings: {},
        lyricOverrides: state2.lyricOverrides
      }
    })
    const remote = payload({
      deviceId: 'device-b',
      data: {
        favorites: [],
        playlists: [],
        history: [],
        searchHistory: [],
        settings: {},
        lyricOverrides: { [KEY]: lyric }
      }
    })
    const merged = mergePayloads(local, remote)
    expect(merged.payload.data.lyricOverrides?.[KEY]?.removed).toBe(true)
    expect(findLyricOverride(A, merged.payload.data.lyricOverrides, sourceOverrides)).toBeUndefined()
  })

  it('再次切换音源时继续沿用原逻辑键，不产生嵌套新键', () => {
    useLibraryStore.setState({ sourceOverrides })
    const resolvedB = applySourceOverride(A, sourceOverrides)
    useLibraryStore.getState().setSourceOverride(resolvedB, C)
    const next = useLibraryStore.getState().sourceOverrides || {}
    expect(Object.keys(next)).toEqual([KEY])
    expect(next[KEY].track.source).toBe('joox')
    expect(next[KEY].track.overrideKey).toBe(KEY)
    expect(applySourceOverride(A, next).source).toBe('joox')
  })

  it('合并时把旧版 source:id 键的歌词覆盖迁移到稳定歌曲身份键（换源前后都能迁移）', () => {
    const legacyKey = favoriteKey(A)
    expect(legacyKey).toBe('netease:100')
    const merged = mergePayloads(
      payload(),
      payload({
        deviceId: 'device-b',
        data: {
          favorites: [A],
          playlists: [],
          history: [],
          searchHistory: [],
          settings: {},
          lyricOverrides: { [legacyKey]: lyric }
        }
      })
    )
    expect(merged.payload.data.lyricOverrides?.[KEY]?.lyric).toBe(lyric.lyric)
    expect(merged.payload.data.lyricOverrides?.[legacyKey]).toBeUndefined()

    // 换源后旧端用目标音源 id 保存的歌词键，也映射回原曲逻辑键
    const targetLegacyKey = favoriteKey(B)
    const merged2 = mergePayloads(
      payload({
        data: {
          favorites: [],
          playlists: [],
          history: [],
          searchHistory: [],
          settings: {},
          sourceOverrides
        }
      }),
      payload({
        deviceId: 'device-b',
        data: {
          favorites: [B],
          playlists: [],
          history: [],
          searchHistory: [],
          settings: {},
          sourceOverrides,
          lyricOverrides: { [targetLegacyKey]: lyric }
        }
      })
    )
    expect(merged2.payload.data.lyricOverrides?.[KEY]?.lyric).toBe(lyric.lyric)
    expect(merged2.payload.data.lyricOverrides?.[targetLegacyKey]).toBeUndefined()
  })

  it('本地歌曲元数据修正后，旧的歌曲身份覆盖键会迁移到新键', () => {
    const localOld: Track = {
      source: 'local',
      id: 'local:1',
      name: 'Unknown',
      artist: ['未知歌手'],
      album: '未知专辑',
      duration: 200_000,
      filePath: '/Music/a.mp3'
    }
    const localNew: Track = {
      ...localOld,
      name: '夜に駆ける',
      artist: ['YOASOBI'],
      album: '夜に駆ける'
    }
    const kOld = songIdentityKey(localOld)
    const kNew = songIdentityKey(localNew)
    useLibraryStore.setState({
      localTracks: [localOld],
      favorites: [localOld],
      coverOverrides: { [kOld]: cover },
      lyricOverrides: { [kOld]: lyric },
      lyricOffsets: { [kOld]: { offsetMs: 500, updatedAt: 5000 } }
    })
    useLibraryStore.getState().enrichLocalTrack(localOld, {
      name: localNew.name,
      artist: localNew.artist,
      album: localNew.album
    })
    const state = useLibraryStore.getState()
    expect(state.coverOverrides?.[kNew]?.url).toBe(cover.url)
    expect(state.lyricOverrides?.[kNew]?.lyric).toBe(lyric.lyric)
    expect(state.lyricOffsets?.[kNew]?.offsetMs).toBe(500)
    expect(state.coverOverrides?.[kOld]).toBeUndefined()
  })

  it('自动降级换源 → 手动换源 → 手动封面/歌词：新客户端收藏点击仍还原同一音源与元信息', () => {
    const store = useLibraryStore.getState()
    const poorFallback: Track = {
      source: 'flac',
      id: 'fallback-poor',
      name: '夜に駆ける (Live Version)',
      artist: ['YOASOBI'],
      album: 'LIVE',
      duration: 261_000,
      pic: 'https://img.example/poor.jpg'
    }
    const goodSource: Track = {
      source: 'joox',
      id: 'good-joox',
      name: '夜に駆ける',
      artist: ['YOASOBI'],
      album: 'THE BOOK',
      duration: 260_000,
      pic: 'https://img.example/good.jpg'
    }
    // 收藏原始搜索曲目（网易云）
    store.toggleFavorite(A)
    // 播放失败自动降级到差音源
    store.replaceTrack(A, poorFallback)
    const poorWithKey = useLibraryStore.getState().favorites[0]
    expect(poorWithKey.source).toBe('flac')
    expect(poorWithKey.overrideKey).toBe(KEY)
    // 用户手动换到好音源
    store.replaceTrack(poorWithKey, goodSource)
    store.setSourceOverride(poorWithKey, goodSource)
    // 在好音源曲目上手动选封面、歌词
    const goodWithKey = useLibraryStore.getState().favorites[0]
    expect(goodWithKey.source).toBe('joox')
    expect(goodWithKey.overrideKey).toBe(KEY)
    store.setCoverOverride(goodWithKey, { url: cover.url, sourceLabel: cover.sourceLabel, manual: true })
    store.setLyricOverride(goodWithKey, lyric)

    const phone = useLibraryStore.getState()
    const remote: SyncPayload = payload({
      deviceId: 'device-phone',
      data: {
        favorites: phone.favorites,
        playlists: phone.playlists,
        history: phone.history,
        searchHistory: phone.searchHistory,
        settings: {},
        lyricOverrides: phone.lyricOverrides,
        coverOverrides: phone.coverOverrides,
        sourceOverrides: phone.sourceOverrides,
        lyricOffsets: phone.lyricOffsets
      },
      tombstones: {
        deletedPlaylists: {},
        favoriteMeta: phone.syncMeta.favoriteMeta || {}
      }
    })
    // 新客户端首次登录：本地为空，合并云端
    const merged = mergePayloads(payload(), remote).payload
    const fresh = useLibraryStore.getState()
    fresh.applySyncData({
      favorites: merged.data.favorites,
      playlists: merged.data.playlists,
      history: merged.data.history,
      searchHistory: merged.data.searchHistory,
      syncMeta: {
        deletedPlaylists: merged.tombstones.deletedPlaylists,
        favoriteMeta: merged.tombstones.favoriteMeta,
        historyRemoved: merged.tombstones.historyRemoved,
        searchHistoryMeta: merged.tombstones.searchHistoryMeta
      },
      lyricOverrides: merged.data.lyricOverrides,
      coverOverrides: merged.data.coverOverrides,
      sourceOverrides: merged.data.sourceOverrides,
      lyricOffsets: merged.data.lyricOffsets
    })
    const freshState = useLibraryStore.getState()
    expect(freshState.favorites).toHaveLength(1)
    const fav = freshState.favorites[0]
    const resolved = applySourceOverride(fav, freshState.sourceOverrides)
    expect(resolved.source).toBe('joox')
    expect(resolved.id).toBe('good-joox')
    expect(effectiveCoverOverrideForTrack(resolved, freshState.coverOverrides, freshState.sourceOverrides)?.url).toBe(cover.url)
    expect(findLyricOverride(resolved, freshState.lyricOverrides, freshState.sourceOverrides)?.lyric).toBe(lyric.lyric)
    expect(logicalSongKey(fav, freshState.sourceOverrides)).toBe(KEY)
  })

  it('收藏停留在其它音源且歌名写法不同时，也能按逻辑同曲对齐到云端手动选定的音源与封面/歌词', () => {
    const goodSource: Track = {
      source: 'joox',
      id: 'good-joox',
      name: '夜に駆ける-《未然》主题曲',
      artist: ['YOASOBI'],
      album: 'THE BOOK',
      duration: 260_000,
      pic: 'https://img.example/good.jpg'
    }
    // 另一来源的收藏：歌名带括号说明，songIdentityKey 与 A/GOOD 都不同，但属于同一首原版歌
    const otherSourceFavorite: Track = {
      source: 'kugou',
      id: 'other-kugou',
      name: '夜に駆ける (日剧《未然》主题曲)',
      artist: ['YOASOBI'],
      album: 'THE BOOK',
      duration: 259_000,
      pic: 'https://img.example/other.jpg'
    }
    expect(songIdentityKey(otherSourceFavorite)).not.toBe(KEY)
    expect(isSameLogicalSong(otherSourceFavorite, A)).toBe(true)
    expect(isSameLogicalSong(otherSourceFavorite, goodSource)).toBe(true)
    // 同歌名但 Live 版本不同、时长也不同，不能被误判成同一首歌
    expect(isSameLogicalSong(A, { ...A, source: 'kugou', id: 'live-version', name: '夜に駆ける (Live)', duration: 420_000 })).toBe(false)

    const overrides: Record<string, SourceOverride> = {
      [KEY]: { track: { ...goodSource, overrideKey: KEY }, updatedAt: 4000 }
    }
    const coverOverrides = { [KEY]: cover }
    const lyricOverrides = { [KEY]: lyric }
    // 新客户端云端收藏残留其它来源条目 + 云端音源覆盖
    const remote = payload({
      deviceId: 'device-phone',
      data: {
        favorites: [otherSourceFavorite],
        playlists: [],
        history: [],
        searchHistory: [],
        settings: {},
        coverOverrides,
        lyricOverrides,
        sourceOverrides: overrides
      }
    })
    const merged = mergePayloads(payload(), remote).payload
    expect(merged.data.favorites).toHaveLength(1)
    expect(merged.data.favorites[0].source).toBe('joox')
    expect(merged.data.favorites[0].id).toBe('good-joox')

    const resolved = applyLibrarySourceOverride(otherSourceFavorite, overrides)
    expect(resolved.source).toBe('joox')
    expect(resolved.id).toBe('good-joox')
    expect(effectiveCoverOverrideForTrack(resolved, coverOverrides, overrides)?.url).toBe(cover.url)
    expect(findLyricOverride(resolved, lyricOverrides, overrides)?.lyric).toBe(lyric.lyric)
    // 即使只拿到旧收藏本身（没有 overrideKey），也能在播放前解析到同一音频
    const played = applySourceOverride(otherSourceFavorite, overrides)
    expect(played.source).toBe('joox')
    expect(played.id).toBe('good-joox')
  })

  it('手机手动换源会同步对齐收藏中的所有逻辑同曲条目，并迁移旧键上的手动封面/歌词/歌词偏移', () => {
    const original: Track = { ...A }
    const otherVariant: Track = {
      source: 'kugou',
      id: 'other-kugou',
      name: '夜に駆ける (日剧《未然》主题曲)',
      artist: ['YOASOBI'],
      album: 'THE BOOK',
      duration: 259_000,
      pic: 'https://img.example/other.jpg'
    }
    const goodSource: Track = {
      source: 'joox',
      id: 'good-joox',
      name: '夜に駆ける-《未然》主题曲',
      artist: ['YOASOBI'],
      album: 'THE BOOK',
      duration: 260_000,
      pic: 'https://img.example/good.jpg'
    }
    const otherKey = songIdentityKey(otherVariant)
    useLibraryStore.setState({
      favorites: [original, otherVariant],
      playlists: [
        {
          id: 'pl1',
          name: '测试歌单',
          description: '',
          cover: null,
          tracks: [otherVariant],
          createdAt: 1,
          updatedAt: 1
        }
      ],
      history: [{ id: 'h1', track: otherVariant, playedAt: 1000, playCount: 2 }],
      syncMeta: { favoriteMeta: { [favoriteKey(original)]: { addedAt: 100 }, [favoriteKey(otherVariant)]: { addedAt: 200 } } },
      coverOverrides: { [otherKey]: cover },
      lyricOverrides: { [otherKey]: lyric },
      lyricOffsets: { [otherKey]: { offsetMs: 350, updatedAt: 5000 } }
    })
    useLibraryStore.getState().setSourceOverride(otherVariant, goodSource)
    const state = useLibraryStore.getState()
    expect(state.favorites).toHaveLength(1)
    expect(state.favorites[0].source).toBe('joox')
    expect(state.favorites[0].id).toBe('good-joox')
    expect(state.favorites[0].overrideKey).toBe(otherKey)
    expect(state.playlists[0].tracks).toHaveLength(1)
    expect(state.playlists[0].tracks[0].source).toBe('joox')
    expect(state.history[0].track.source).toBe('joox')
    // 旧键（手动元信息所在键）与当前逻辑键保持一致，不产生丢失/重复键
    expect(state.coverOverrides?.[otherKey]?.url).toBe(cover.url)
    expect(state.lyricOverrides?.[otherKey]?.lyric).toBe(lyric.lyric)
    expect(state.lyricOffsets?.[otherKey]?.offsetMs).toBe(350)
    expect(state.coverOverrides?.[KEY]).toBeUndefined()
    expect(state.lyricOverrides?.[KEY]).toBeUndefined()
    // 收藏添加时间保留较晚的一条
    const favKey = favoriteKey(state.favorites[0])
    expect(state.syncMeta?.favoriteMeta?.[favKey]?.addedAt).toBe(200)
    const resolvedOriginal = applySourceOverride(original, state.sourceOverrides)
    expect(resolvedOriginal.source).toBe('joox')
    expect(resolvedOriginal.overrideKey).toBe(otherKey)
    // 另一端用旧写法键（KEY）保存的封面/歌词与源端新键合并时归并到当前逻辑键
    const merged = mergePayloads(
      payload({ data: { favorites: [original], playlists: [], history: [], searchHistory: [], settings: {}, coverOverrides: { [KEY]: cover } } }),
      payload({
        deviceId: 'device-phone',
        data: {
          favorites: [state.favorites[0]],
          playlists: [],
          history: [],
          searchHistory: [],
          settings: {},
          lyricOverrides: state.lyricOverrides,
          coverOverrides: state.coverOverrides,
          sourceOverrides: state.sourceOverrides
        }
      })
    ).payload
    expect(merged.data.favorites).toHaveLength(1)
    expect(merged.data.favorites[0].source).toBe('joox')
    expect(merged.data.coverOverrides?.[KEY]).toBeUndefined()
    expect(merged.data.coverOverrides?.[otherKey]?.url).toBe(cover.url)
    expect(merged.data.lyricOverrides?.[otherKey]?.lyric).toBe(lyric.lyric)
  })

  it('canonicalizeLyricOverrides 清理旧键并保留最新墓碑', () => {
    const legacyKey = favoriteKey(A)
    const tombstone: LyricOverride = { ...lyric, lyric: '', removed: true, updatedAt: 9000 }
    const out = canonicalizeLyricOverrides({ [legacyKey]: lyric, [KEY]: tombstone }, [A], sourceOverrides)
    expect(out[KEY]?.removed).toBe(true)
    expect(out[legacyKey]).toBeUndefined()
  })
})

describe('跨端历史与搜索历史合并', () => {
  it('不同端用不同音源播同一首歌，历史按逻辑歌曲合并为一条而不是重复', () => {
    const local = payload({
      data: {
        favorites: [],
        playlists: [],
        history: [{ id: 'h1', track: A, playedAt: 1000, playCount: 3 }],
        searchHistory: [],
        settings: {},
        sourceOverrides
      }
    })
    const remote = payload({
      deviceId: 'device-b',
      data: {
        favorites: [],
        playlists: [],
        history: [{ id: 'h2', track: B, playedAt: 2000, playCount: 2 }],
        searchHistory: [],
        settings: {},
        sourceOverrides
      }
    })
    const merged = mergePayloads(local, remote)
    expect(merged.payload.data.history).toHaveLength(1)
    expect(merged.payload.data.history[0].track.source).toBe('flac')
    expect(merged.payload.data.history[0].track.overrideKey).toBe(KEY)
    expect(merged.payload.data.history[0].playedAt).toBe(2000)
    expect(merged.payload.data.history[0].playCount).toBe(3)
  })

  it('单条删除最近播放的墓碑生效；重新播放时间更晚则合法恢复', () => {
    const local = payload({
      tombstones: {
        deletedPlaylists: {},
        favoriteMeta: {},
        historyRemoved: { [KEY]: 5000 }
      }
    })
    const remoteOld = payload({
      deviceId: 'device-b',
      data: {
        favorites: [],
        playlists: [],
        history: [{ id: 'h1', track: A, playedAt: 4000, playCount: 1 }],
        searchHistory: [],
        settings: {},
        sourceOverrides
      }
    })
    const mergedOld = mergePayloads(local, remoteOld)
    expect(mergedOld.payload.data.history).toHaveLength(0)

    const remoteNew = payload({
      deviceId: 'device-c',
      data: {
        favorites: [],
        playlists: [],
        history: [{ id: 'h3', track: B, playedAt: 9000, playCount: 1 }],
        searchHistory: [],
        settings: {},
        sourceOverrides
      }
    })
    const mergedNew = mergePayloads(local, remoteNew)
    expect(mergedNew.payload.data.history).toHaveLength(1)
    expect(mergedNew.payload.data.history[0].playedAt).toBe(9000)
  })

  it('本地 store 播放同一首歌的不同音源时更新同一条历史并记录删除墓碑', () => {
    useLibraryStore.setState({ sourceOverrides })
    useLibraryStore.getState().addHistory(A)
    const first = useLibraryStore.getState().history
    expect(first).toHaveLength(1)
    useLibraryStore.getState().addHistory(B)
    const second = useLibraryStore.getState().history
    expect(second).toHaveLength(1)
    expect(second[0].track.overrideKey).toBe(KEY)
    expect(second[0].playCount).toBe(2)

    useLibraryStore.getState().removeHistory(second[0].id)
    const third = useLibraryStore.getState()
    expect(third.history).toHaveLength(0)
    expect(third.syncMeta?.historyRemoved?.[KEY]).toBeGreaterThan(0)
  })

  it('搜索历史删除/清空不会从旧端复活，重新搜索后可以恢复', () => {
    const state = useLibraryStore.getState()
    state.addSearchHistory('yoasobi')
    state.addSearchHistory('夜に駆ける')
    state.removeSearchHistory('yoasobi')
    const afterRemove = useLibraryStore.getState()
    expect(afterRemove.searchHistory).toEqual(['夜に駆ける'])
    expect(afterRemove.syncMeta?.searchHistoryMeta?.yoasobi?.removedAt).toBeGreaterThan(0)

    const mergedRemove = mergePayloads(
      payload({
        data: { favorites: [], playlists: [], history: [], searchHistory: afterRemove.searchHistory, settings: {} },
        tombstones: {
          deletedPlaylists: {},
          favoriteMeta: {},
          searchHistoryMeta: afterRemove.syncMeta?.searchHistoryMeta || {}
        }
      }),
      payload({
        deviceId: 'device-b',
        data: { favorites: [], playlists: [], history: [], searchHistory: ['yoasobi', 'jay'], settings: {} }
      })
    )
    expect(mergedRemove.payload.data.searchHistory).toEqual(['夜に駆ける', 'jay'])

    // 重新搜索后被删除关键词恢复（addedAt 晚于 removedAt）
    useLibraryStore.getState().addSearchHistory('yoasobi')
    const readded = useLibraryStore.getState()
    expect(readded.searchHistory[0]).toBe('yoasobi')
    const mergedReadd = mergePayloads(
      payload({
        data: { favorites: [], playlists: [], history: [], searchHistory: readded.searchHistory, settings: {} },
        tombstones: {
          deletedPlaylists: {},
          favoriteMeta: {},
          searchHistoryMeta: readded.syncMeta?.searchHistoryMeta || {}
        }
      }),
      payload({
        deviceId: 'device-b',
        data: { favorites: [], playlists: [], history: [], searchHistory: ['yoasobi'], settings: {} },
        tombstones: {
          deletedPlaylists: {},
          favoriteMeta: {},
          searchHistoryMeta: { yoasobi: { addedAt: 1000, removedAt: 5000 } }
        }
      })
    )
    expect(mergedReadd.payload.data.searchHistory[0]).toBe('yoasobi')

    useLibraryStore.getState().clearSearchHistory()
    const cleared = useLibraryStore.getState()
    expect(cleared.syncMeta?.searchHistoryClearedAt).toBeGreaterThan(0)
    const mergedClear = mergePayloads(
      payload({
        data: { favorites: [], playlists: [], history: [], searchHistory: [], settings: {} },
        tombstones: {
          deletedPlaylists: {},
          favoriteMeta: {},
          searchHistoryClearedAt: cleared.syncMeta?.searchHistoryClearedAt,
          searchHistoryMeta: {}
        }
      }),
      payload({
        deviceId: 'device-c',
        data: { favorites: [], playlists: [], history: [], searchHistory: ['旧关键词', 'jay'], settings: {} }
      })
    )
    expect(mergedClear.payload.data.searchHistory).toEqual([])
  })
})

describe('跨端歌单并发编辑合并', () => {
  const plBase = {
    id: 'pl1',
    name: '通勤',
    description: '旧描述',
    cover: null,
    tracks: [A],
    createdAt: 1000,
    updatedAt: 1000,
    metaUpdatedAt: 1000,
    order: 0,
    orderUpdatedAt: 1000,
    trackMeta: { [KEY]: { addedAt: 1000 } }
  }

  it('一个端重命名歌单、另一个端同时加歌：两边修改都保留，不互相覆盖', () => {
    const local = payload({
      data: {
        favorites: [],
        playlists: [{ ...plBase, name: '夜跑', description: '新描述', updatedAt: 2000, metaUpdatedAt: 2000 }],
        history: [],
        searchHistory: [],
        settings: {}
      }
    })
    const remote = payload({
      deviceId: 'device-b',
      data: {
        favorites: [],
        playlists: [
          {
            ...plBase,
            tracks: [A, C],
            updatedAt: 3000,
            trackMeta: { [KEY]: { addedAt: 1000 }, [songIdentityKey(C)]: { addedAt: 3000 } }
          }
        ],
        history: [],
        searchHistory: [],
        settings: {}
      }
    })
    const merged = mergePayloads(local, remote)
    const pl = merged.payload.data.playlists[0]
    expect(pl.name).toBe('夜跑')
    expect(pl.description).toBe('新描述')
    expect(pl.tracks.map((t) => t.id)).toEqual(['100', '300'])
    expect(pl.trackMeta?.[songIdentityKey(C)]?.addedAt).toBe(3000)
  })

  it('一个端删除歌单内歌曲，不会被另一端旧歌单重新加回来', () => {
    const local = payload({
      data: {
        favorites: [],
        playlists: [
          {
            ...plBase,
            tracks: [C],
            updatedAt: 4000,
            trackMeta: {
              [KEY]: { addedAt: 1000, removedAt: 4000 },
              [songIdentityKey(C)]: { addedAt: 3000 }
            }
          }
        ],
        history: [],
        searchHistory: [],
        settings: {}
      }
    })
    const remote = payload({
      deviceId: 'device-b',
      data: {
        favorites: [],
        playlists: [
          {
            ...plBase,
            tracks: [A, C],
            updatedAt: 3000,
            trackMeta: { [KEY]: { addedAt: 1000 }, [songIdentityKey(C)]: { addedAt: 3000 } }
          }
        ],
        history: [],
        searchHistory: [],
        settings: {}
      }
    })
    const merged = mergePayloads(local, remote)
    const pl = merged.payload.data.playlists[0]
    expect(pl.tracks.map((t) => t.id)).toEqual(['300'])
  })

  it('store 增删歌单歌曲会记录逐曲事件供跨端合并', () => {
    const D: Track = {
      source: 'netease',
      id: '900',
      name: '群青',
      artist: ['YOASOBI'],
      album: 'THE BOOK',
      duration: 244_000
    }
    const store = useLibraryStore.getState()
    const created = store.createPlaylist('测试歌单')
    useLibraryStore.getState().addToPlaylist(created.id, [A, D])
    const withTracks = useLibraryStore.getState().playlists.find((p) => p.id === created.id)!
    expect(withTracks.trackMeta?.[songIdentityKey(A)]?.addedAt).toBeGreaterThan(0)
    expect(withTracks.trackMeta?.[songIdentityKey(D)]?.addedAt).toBeGreaterThan(0)
    useLibraryStore.getState().removeFromPlaylist(created.id, A.id)
    const afterRemove = useLibraryStore.getState().playlists.find((p) => p.id === created.id)!
    expect(afterRemove.tracks.map((t) => t.id)).toEqual([D.id])
    expect(afterRemove.trackMeta?.[songIdentityKey(A)]?.removedAt).toBeGreaterThan(0)
  })
})

describe('本地文件收藏绑定下载来源（换源后下载 → 收藏 → 跨端）', () => {
  const Good: Track = {
    source: 'joox',
    id: 'good-joox',
    name: '夜に駆ける (Good Audio)',
    artist: ['YOASOBI'],
    album: 'THE BOOK',
    duration: 262_000,
    pic: 'https://img.example/good.jpg',
    lyric_id: 'lyric-good',
    url_id: 'url-good'
  }
  const goodOverrides: Record<string, SourceOverride> = {
    [KEY]: { track: { ...Good, overrideKey: KEY }, updatedAt: 6000 }
  }
  // 模拟“手动换源到好音源 → 下载该音源 → 本地文件标签被改写/扫描后只剩文件名”的本地曲目：
  // 标签与在线目标完全不同，只能通过下载来源 online 引用识别。
  const downloadedLocal: Track = {
    source: 'local',
    id: 'local:downloaded-good',
    name: '本地文件名 - 完全不同的标签',
    artist: ['其它歌手'],
    album: '本地专辑',
    duration: 180_000,
    filePath: '/storage/emulated/0/Music/PQ音乐/夜に駆ける.mp3',
    fileName: '夜に駆ける.mp3',
    format: 'FLAC',
    lossless: true,
    pic: 'https://img.example/good.jpg',
    metaVerified: true,
    online: {
      source: 'joox',
      id: 'good-joox',
      lyric_id: 'lyric-good',
      url_id: 'url-good',
      pic: 'https://img.example/good.jpg'
    }
  }

  it('本地曲目即使标签不同，也通过下载来源 online 引用解析到手动换源后的音源', () => {
    expect(logicalSongKey(downloadedLocal, goodOverrides)).toBe(KEY)
    const mapped = applyLibrarySourceOverride(downloadedLocal, goodOverrides)
    expect(mapped.source).toBe('local')
    expect(mapped.id).toBe(downloadedLocal.id)
    expect(mapped.overrideKey).toBe(KEY)
    expect(mapped.online?.id).toBe('good-joox')
  })

  it('本地文件收藏后同步到云端仍保留本地绑定 + 下载来源，不变成换源前音源', () => {
    useLibraryStore.setState({
      localTracks: [downloadedLocal],
      sourceOverrides: goodOverrides
    })
    useLibraryStore.getState().toggleFavorite(downloadedLocal)
    const fav = useLibraryStore.getState().favorites[0]
    expect(fav.source).toBe('local')
    expect(fav.filePath).toBe(downloadedLocal.filePath)
    expect(fav.overrideKey).toBe(KEY)
    expect(fav.online?.source).toBe('joox')
    expect(fav.online?.id).toBe('good-joox')

    const cloud = buildLocalPayload(null)
    expect(cloud.data.favorites).toHaveLength(1)
    const synced = cloud.data.favorites[0]
    expect(synced.source).toBe('local')
    expect(synced.filePath).toBeUndefined()
    expect(synced.id).toBe(localSyncId(downloadedLocal))
    expect(synced.overrideKey).toBe(KEY)
    expect(synced.online?.source).toBe('joox')
    expect(synced.online?.id).toBe('good-joox')
    expect(synced.online?.pic).toBe('https://img.example/good.jpg')
  })

  it('旧云端本地收藏缺少 online 下载来源引用时，仍按逻辑同曲匹配到手动换源后的目标音源', () => {
    const legacyNoOrigin: Track = {
      source: 'local',
      id: 'local:sync:legacy-no-origin',
      name: 'Lemon 本地文件名',
      artist: ['米津玄師'],
      album: 'LEMON',
      duration: 256_000,
      overrideKey: KEY
    }
    expect(logicalSongKey(legacyNoOrigin, goodOverrides)).toBe(KEY)
    // 即便本地标签写法与目标音源有差异，只要 overrideKey 在，也直接命中目标
    const legacyDifferentName: Track = {
      ...legacyNoOrigin,
      id: 'local:sync:legacy-no-origin-2',
      name: '完全不同的旧标签',
      artist: ['某歌手']
    }
    const resolved = applyLibrarySourceOverride(legacyDifferentName, goodOverrides)
    expect(resolved.source).toBe('local')
    expect(resolved.overrideKey).toBe(KEY)
    expect(goodOverrides[resolved.overrideKey!]?.track.id).toBe('good-joox')
  })

  it('新客户端没有本地文件时，同步后的本地收藏仍携带下载来源与逻辑键，不会退化成旧音源', () => {
    useLibraryStore.setState({
      localTracks: [downloadedLocal],
      favorites: [],
      sourceOverrides: goodOverrides
    })
    useLibraryStore.getState().toggleFavorite(downloadedLocal)
    const cloudPayload = buildLocalPayload(null)
    const cloudFavorites = JSON.parse(JSON.stringify(cloudPayload.data.favorites)) as Track[]

    // 新客户端：本地曲库为空，只有云端同步数据与 sourceOverrides
    useLibraryStore.setState({
      localTracks: [],
      favorites: [],
      playlists: [],
      history: [],
      sourceOverrides: {},
      lyricOverrides: {},
      coverOverrides: {},
      lyricOffsets: {}
    })
    useLibraryStore.getState().applySyncData({
      favorites: cloudFavorites,
      playlists: [],
      history: [],
      searchHistory: [],
      syncMeta: {},
      sourceOverrides: JSON.parse(JSON.stringify(goodOverrides)),
      lyricOverrides: {},
      coverOverrides: {},
      lyricOffsets: {}
    })
    const placeholder = useLibraryStore.getState().favorites[0]
    expect(placeholder.source).toBe('local')
    expect(placeholder.filePath).toBeUndefined()
    expect(placeholder.overrideKey).toBe(KEY)
    expect(placeholder.online?.source).toBe('joox')
    expect(placeholder.online?.id).toBe('good-joox')
    // 播放分支解析：逻辑键为原曲 KEY → 云端目标必须是换源后的 Good，而不是 A 或其它自动搜索来源
    const logical = logicalSongKey(placeholder, useLibraryStore.getState().sourceOverrides)
    expect(logical).toBe(KEY)
    expect(useLibraryStore.getState().sourceOverrides?.[logical!]?.track.id).toBe('good-joox')
  })

  it('同步合并不会把本地收藏改写成在线条目，也不会在另一端丢下载来源', () => {
    const localFavorite = toSyncLocalTrack({
      ...downloadedLocal,
      overrideKey: KEY
    })
    const merged = mergePayloads(payload({ data: { favorites: [localFavorite] } }), payload({ deviceId: 'device-b' }))
    const mergedFav = merged.payload.data.favorites[0]
    expect(mergedFav.source).toBe('local')
    expect(mergedFav.overrideKey).toBe(KEY)
    expect(mergedFav.online?.source).toBe('joox')
    expect(mergedFav.online?.id).toBe('good-joox')
  })
})
