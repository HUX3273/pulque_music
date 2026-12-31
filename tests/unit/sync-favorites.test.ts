import { describe, expect, it } from 'vitest'
import type { SyncPayload, Track } from '@shared/types'
import {
  favoriteAddedTime,
  favoriteKey,
  favoriteTrackSnapshot,
  isSameTrack,
  localSyncId,
  reconcileFavoriteMeta,
  repairSwappedLocalTrackOrientations,
  supersedeFavoriteTombstones
} from '@/lib/localSync'
import { mergePayloads } from '@/store/sync'
import type { FavoriteMetaEntry } from '@shared/types'

function localTrack(partial: Partial<Track> = {}): Track {
  return {
    source: 'local',
    id: 'local:rawid',
    name: '晴天',
    artist: ['周杰伦'],
    album: '叶惠美',
    duration: 240_000,
    filePath: '/Music/晴天.mp3',
    ...partial
  }
}

function payload(overrides: Partial<SyncPayload> = {}): SyncPayload {
  return {
    version: 1,
    updatedAt: Date.now(),
    deviceId: 'device-a',
    settingsUpdatedAt: 0,
    data: { favorites: [], playlists: [], history: [], searchHistory: [], settings: {} },
    tombstones: { deletedPlaylists: {}, favoriteMeta: {} },
    ...overrides
  }
}

describe('收藏取消的云同步合并', () => {
  it('本地收藏取消后，云端旧收藏不会在合并时恢复', () => {
    const local = localTrack()
    const syncId = localSyncId(local)
    const synced: Track = { ...local, id: syncId, filePath: undefined }
    const localPayload = payload({
      data: { favorites: [], playlists: [], history: [], searchHistory: [], settings: {} },
      tombstones: {
        deletedPlaylists: {},
        favoriteMeta: { [syncId]: { addedAt: 1000, removedAt: 5000 } }
      }
    })
    const remotePayload = payload({
      deviceId: 'device-b',
      data: { favorites: [synced], playlists: [], history: [], searchHistory: [], settings: {} },
      tombstones: {
        deletedPlaylists: {},
        favoriteMeta: { [syncId]: { addedAt: 1000 } }
      }
    })
    const merged = mergePayloads(localPayload, remotePayload)
    expect(merged.payload.data.favorites.length).toBe(0)
    expect(merged.payload.tombstones.favoriteMeta[syncId].removedAt).toBe(5000)
  })

  it('重新喜欢的时间晚于取消时间时保留收藏', () => {
    const local = localTrack()
    const syncId = localSyncId(local)
    const synced: Track = { ...local, id: syncId, filePath: undefined }
    const localPayload = payload({
      data: { favorites: [synced], playlists: [], history: [], searchHistory: [], settings: {} },
      tombstones: {
        deletedPlaylists: {},
        favoriteMeta: { [syncId]: { addedAt: 9000, removedAt: 5000 } }
      }
    })
    const remotePayload = payload({
      deviceId: 'device-b',
      data: { favorites: [], playlists: [], history: [], searchHistory: [], settings: {} },
      tombstones: {
        deletedPlaylists: {},
        favoriteMeta: { [syncId]: { addedAt: 1000, removedAt: 5000 } }
      }
    })
    const merged = mergePayloads(localPayload, remotePayload)
    expect(merged.payload.data.favorites.length).toBe(1)
    expect(merged.payload.data.favorites[0].id).toBe(syncId)
  })

  it('自定义歌词匹配按更新时间合并并随同步保留', () => {
    const localPayload = payload({
      data: {
        favorites: [],
        playlists: [],
        history: [],
        searchHistory: [],
        settings: {},
        lyricOverrides: {
          'netease:1': {
            candidateId: 'lrclib:10',
            channel: 'lrclib',
            sourceLabel: 'LRCLIB',
            title: '晴天',
            artist: '周杰伦',
            lyric: '[00:01.00]故事的小黄花',
            updatedAt: 2000
          }
        }
      }
    })
    const remotePayload = payload({
      data: {
        favorites: [],
        playlists: [],
        history: [],
        searchHistory: [],
        settings: {},
        lyricOverrides: {
          'netease:1': {
            candidateId: 'netease:2',
            channel: 'netease',
            sourceLabel: '网易云音乐',
            title: '晴天',
            artist: '周杰伦',
            lyric: '[00:01.00]旧歌词',
            updatedAt: 1000
          },
          'local:sync:abc': {
            candidateId: 'local:x',
            channel: 'local',
            sourceLabel: '本地 LRC 歌词',
            title: '晴天',
            artist: '周杰伦',
            lyric: '[00:01.00]本地歌词',
            updatedAt: 1500
          }
        }
      }
    })
    const merged = mergePayloads(localPayload, remotePayload)
    const overrides = merged.payload.data.lyricOverrides || {}
    expect(overrides['netease:1'].candidateId).toBe('lrclib:10')
    expect(overrides['local:sync:abc'].lyric).toContain('本地歌词')
  })

  it('本地歌曲元数据变化导致同步键不同，取消收藏仍能删除云端旧收藏', () => {
    const oldTrack = localTrack({ album: '旧专辑', duration: 238_000 })
    const newTrack = localTrack({ album: '叶惠美（修正）', duration: 240_000 })
    const oldSynced: Track = { ...oldTrack, id: localSyncId(oldTrack), filePath: undefined }
    const newSyncId = localSyncId(newTrack)
    expect(localSyncId(oldTrack)).not.toBe(newSyncId)
    const localPayload = payload({
      data: { favorites: [], playlists: [], history: [], searchHistory: [], settings: {} },
      tombstones: {
        deletedPlaylists: {},
        favoriteMeta: {
          [newSyncId]: { addedAt: 1000, removedAt: 5000, track: newTrack }
        }
      }
    })
    const remotePayload = payload({
      deviceId: 'device-b',
      data: { favorites: [oldSynced], playlists: [], history: [], searchHistory: [], settings: {} },
      tombstones: {
        deletedPlaylists: {},
        favoriteMeta: { [localSyncId(oldTrack)]: { addedAt: 1000 } }
      }
    })
    const merged = mergePayloads(localPayload, remotePayload)
    expect(merged.payload.data.favorites.length).toBe(0)
  })

  it('网易云收藏被播放替换为无损源后取消，云端旧网易云收藏不会被加回', () => {
    const ne: Track = { source: 'netease', id: '1001', name: '晴天', artist: ['周杰伦'], album: '叶惠美', duration: 269000 }
    const flac: Track = { source: 'flac', id: 'flac-1001', name: '晴天', artist: ['周杰伦'], album: '叶惠美', duration: 270000 }
    const localPayload = payload({
      data: { favorites: [], playlists: [], history: [], searchHistory: [], settings: {} },
      tombstones: {
        deletedPlaylists: {},
        favoriteMeta: { 'flac:flac-1001': { addedAt: 1000, removedAt: 5000, track: flac } }
      }
    })
    const remotePayload = payload({
      deviceId: 'device-b',
      data: { favorites: [ne], playlists: [], history: [], searchHistory: [], settings: {} },
      tombstones: { deletedPlaylists: {}, favoriteMeta: { 'netease:1001': { addedAt: 1000 } } }
    })
    const merged = mergePayloads(localPayload, remotePayload)
    expect(merged.payload.data.favorites.length).toBe(0)
  })
})

function syncedLocal(track: Track): Track {
  return { ...track, id: localSyncId(track), filePath: undefined }
}

function active(meta: FavoriteMetaEntry | undefined): boolean {
  return Boolean(meta && meta.removedAt && meta.removedAt > (meta.addedAt || 0))
}

describe('收藏丢失回归：旧文件墓碑 vs 重新收藏', () => {
  // 复现用户真实案例：手机里同一首歌旧文件（mp3，197433ms）昨天取消收藏留下墓碑；
  // 今天换成 flac（197387ms，哈希不同）后一键全选收藏，合并时墓碑宽松匹配把新收藏删掉。
  const mp3: Track = localTrack({ fileName: '孙燕姿 - 围绕.mp3', duration: 197_433 })
  const flac: Track = localTrack({ fileName: '孙燕姿 - 围绕.flac', duration: 199_100 })
  const mp3Key = localSyncId(mp3)
  const flacKey = localSyncId(flac)
  const tombstone: FavoriteMetaEntry = {
    addedAt: 1000,
    removedAt: 5000,
    track: favoriteTrackSnapshot(mp3)
  }

  it('测试数据本身：两个版本哈希不同但被判定为同一首歌', () => {
    expect(mp3Key).not.toBe(flacKey)
    expect(favoriteKey(mp3)).not.toBe(favoriteKey(flac))
  })

  it('新收藏时间晚于旧墓碑时保留收藏，并中和旧墓碑', () => {
    const localPayload = payload({
      data: { favorites: [syncedLocal(flac)], playlists: [], history: [], searchHistory: [], settings: {} },
      tombstones: {
        deletedPlaylists: {},
        favoriteMeta: {
          [mp3Key]: tombstone,
          [flacKey]: { addedAt: 9000, track: favoriteTrackSnapshot(flac) }
        }
      }
    })
    const remotePayload = payload({
      deviceId: 'device-b',
      data: { favorites: [], playlists: [], history: [], searchHistory: [], settings: {} },
      tombstones: { deletedPlaylists: {}, favoriteMeta: { [mp3Key]: tombstone } }
    })
    const merged = mergePayloads(localPayload, remotePayload)
    expect(merged.payload.data.favorites.map((t) => t.id)).toContain(flacKey)
    expect(active(merged.payload.tombstones.favoriteMeta[mp3Key])).toBe(false)
    // 再合并一次（幂等），收藏仍在
    const again = mergePayloads(merged.payload, remotePayload)
    expect(again.payload.data.favorites.map((t) => t.id)).toContain(flacKey)
  })

  it('反向：取消了很老的收藏，之后没有新的收藏时仍会被删除（旧能力不回退）', () => {
    const localPayload = payload({
      data: { favorites: [], playlists: [], history: [], searchHistory: [], settings: {} },
      tombstones: { deletedPlaylists: {}, favoriteMeta: { [mp3Key]: tombstone } }
    })
    const remotePayload = payload({
      deviceId: 'device-b',
      data: { favorites: [syncedLocal(mp3)], playlists: [], history: [], searchHistory: [], settings: {} },
      tombstones: { deletedPlaylists: {}, favoriteMeta: { [mp3Key]: { addedAt: 1000 } } }
    })
    const merged = mergePayloads(localPayload, remotePayload)
    expect(merged.payload.data.favorites.length).toBe(0)
  })

  it('本机手动再收藏时会把同歌旧墓碑标记为已覆盖', () => {
    const meta: Record<string, FavoriteMetaEntry> = { [mp3Key]: { ...tombstone } }
    supersedeFavoriteTombstones(meta, flac, 9000, flacKey)
    expect(active(meta[mp3Key])).toBe(false)
    expect(meta[mp3Key].removedAt).toBe(5000)
  })

  it('favoriteAddedTime 能从同歌其它键的快照推断出添加时间', () => {
    const meta: Record<string, FavoriteMetaEntry> = {
      [mp3Key]: tombstone,
      [flacKey]: { addedAt: 9000, track: favoriteTrackSnapshot(flac) }
    }
    expect(favoriteAddedTime(meta, flac, flacKey)).toBe(9000)
    expect(favoriteAddedTime(meta, mp3, flacKey)).toBe(9000)
  })

  it('reconcileFavoriteMeta：本地元数据解析换键后继承添加时间并中和旧墓碑', () => {
    const meta: Record<string, FavoriteMetaEntry> = {
      [mp3Key]: tombstone,
      [flacKey]: { addedAt: 9000, track: favoriteTrackSnapshot(flac) }
    }
    const resolved = reconcileFavoriteMeta([flac], meta)
    expect(active(resolved[mp3Key])).toBe(false)
    expect(resolved[flacKey].addedAt).toBe(9000)
  })
})

describe('收藏自愈：元数据里最后一次是收藏但收藏列表缺失', () => {
  const mp3: Track = localTrack({ fileName: '孙燕姿 - 渴.mp3', duration: 282_540 })
  const mp3Key = localSyncId(mp3)

  it('旧墓碑早于添加时间时，合并从添加事件快照恢复收藏', () => {
    const localPayload = payload({
      data: { favorites: [], playlists: [], history: [], searchHistory: [], settings: {} },
      tombstones: {
        deletedPlaylists: {},
        favoriteMeta: {
          'local:sync:oldfile': { addedAt: 1000, removedAt: 5000, track: favoriteTrackSnapshot(mp3) },
          [mp3Key]: { addedAt: 9000, track: favoriteTrackSnapshot(mp3) }
        }
      }
    })
    const merged = mergePayloads(localPayload, payload())
    const keys = merged.payload.data.favorites.map((t) => t.id)
    expect(keys).toContain(mp3Key)
    expect(active(merged.payload.tombstones.favoriteMeta['local:sync:oldfile'])).toBe(false)
  })

  it('添加之后又出现更新的取消记录时不恢复', () => {
    const localPayload = payload({
      data: { favorites: [], playlists: [], history: [], searchHistory: [], settings: {} },
      tombstones: {
        deletedPlaylists: {},
        favoriteMeta: {
          [mp3Key]: { addedAt: 9000, track: favoriteTrackSnapshot(mp3) }
        }
      }
    })
    const remotePayload = payload({
      deviceId: 'device-b',
      data: { favorites: [], playlists: [], history: [], searchHistory: [], settings: {} },
      tombstones: {
        deletedPlaylists: {},
        favoriteMeta: { [mp3Key]: { addedAt: 9000, removedAt: 12000 } }
      }
    })
    const merged = mergePayloads(localPayload, remotePayload)
    expect(merged.payload.data.favorites.length).toBe(0)
  })
})

describe('本地文件歌名/歌手写反导致的一键取消收藏复活', () => {
  // 复现用户真实案例：部分本地文件标签把歌名与歌手写反，例如歌名=周杰伦、歌手=晴天。
  // 新安卓端解析后 localSyncId 与云端正常方向的收藏不同，一键取消后云端旧收藏又合并回来。
  const normal = localTrack({
    name: '晴天',
    artist: ['周杰伦'],
    fileName: '周杰伦 - 晴天.mp3',
    duration: 269_000
  })
  const swapped = localTrack({
    name: '周杰伦',
    artist: ['晴天'],
    fileName: '周杰伦 - 晴天.mp3',
    duration: 269_000
  })
  const normalKey = localSyncId(normal)
  const swappedKey = localSyncId(swapped)

  it('写反的本地曲目与正常曲目判定为同一首歌，且同步键确实不同', () => {
    expect(swappedKey).not.toBe(normalKey)
    expect(isSameTrack(normal, swapped)).toBe(true)
    expect(isSameTrack(normal, localTrack({ id: 'local:other', filePath: '/Music/七里香.mp3', name: '七里香', artist: ['周杰伦'], duration: 299_000 }))).toBe(false)
  })

  it('手机用写反的键取消收藏后，云端正常方向的旧收藏不会复活', () => {
    const localPayload = payload({
      data: { favorites: [], playlists: [], history: [], searchHistory: [], settings: {} },
      tombstones: {
        deletedPlaylists: {},
        favoriteMeta: {
          [swappedKey]: { addedAt: 1000, removedAt: 5000, track: favoriteTrackSnapshot(swapped) }
        }
      }
    })
    const remotePayload = payload({
      deviceId: 'device-b',
      data: { favorites: [syncedLocal(normal)], playlists: [], history: [], searchHistory: [], settings: {} },
      tombstones: {
        deletedPlaylists: {},
        favoriteMeta: { [normalKey]: { addedAt: 1000, track: favoriteTrackSnapshot(normal) } }
      }
    })
    const merged = mergePayloads(localPayload, remotePayload)
    expect(merged.payload.data.favorites.length).toBe(0)
    // 在正常方向的键上也补上墓碑，下一次合并 / 自愈不会再把它加回来
    expect(active(merged.payload.tombstones.favoriteMeta[normalKey])).toBe(true)
  })

  it('收藏列表已空但存在正常方向的旧添加事件时，写反的取消墓碑能阻止自愈', () => {
    const localPayload = payload({
      data: { favorites: [], playlists: [], history: [], searchHistory: [], settings: {} },
      tombstones: {
        deletedPlaylists: {},
        favoriteMeta: {
          [swappedKey]: { addedAt: 1000, removedAt: 5000, track: favoriteTrackSnapshot(swapped) }
        }
      }
    })
    const remotePayload = payload({
      deviceId: 'device-b',
      data: { favorites: [], playlists: [], history: [], searchHistory: [], settings: {} },
      tombstones: {
        deletedPlaylists: {},
        favoriteMeta: { [normalKey]: { addedAt: 1000, track: favoriteTrackSnapshot(normal) } }
      }
    })
    const merged = mergePayloads(localPayload, remotePayload)
    expect(merged.payload.data.favorites.length).toBe(0)
  })

  it('写反墓碑之后用户在正常方向重新收藏，收藏仍然保留', () => {
    const localPayload = payload({
      data: { favorites: [], playlists: [], history: [], searchHistory: [], settings: {} },
      tombstones: {
        deletedPlaylists: {},
        favoriteMeta: {
          [swappedKey]: { addedAt: 1000, removedAt: 5000, track: favoriteTrackSnapshot(swapped) }
        }
      }
    })
    const remotePayload = payload({
      deviceId: 'device-b',
      data: { favorites: [syncedLocal(normal)], playlists: [], history: [], searchHistory: [], settings: {} },
      tombstones: {
        deletedPlaylists: {},
        favoriteMeta: { [normalKey]: { addedAt: 9000, track: favoriteTrackSnapshot(normal) } }
      }
    })
    const merged = mergePayloads(localPayload, remotePayload)
    expect(merged.payload.data.favorites.map((t) => t.id)).toContain(normalKey)
  })

  it('反向：正常键取消墓碑也能删除云端写反的旧收藏', () => {
    const localPayload = payload({
      data: { favorites: [], playlists: [], history: [], searchHistory: [], settings: {} },
      tombstones: {
        deletedPlaylists: {},
        favoriteMeta: {
          [normalKey]: { addedAt: 1000, removedAt: 5000, track: favoriteTrackSnapshot(normal) }
        }
      }
    })
    const remotePayload = payload({
      deviceId: 'device-b',
      data: { favorites: [syncedLocal(swapped)], playlists: [], history: [], searchHistory: [], settings: {} },
      tombstones: {
        deletedPlaylists: {},
        favoriteMeta: { [swappedKey]: { addedAt: 1000, track: favoriteTrackSnapshot(swapped) } }
      }
    })
    const merged = mergePayloads(localPayload, remotePayload)
    expect(merged.payload.data.favorites.length).toBe(0)
  })

  it('元数据只有写反方向的收藏事件时，仍能推断添加时间并对齐收藏键', () => {
    const meta: Record<string, FavoriteMetaEntry> = {
      [swappedKey]: { addedAt: 7000, track: favoriteTrackSnapshot(swapped) }
    }
    expect(favoriteAddedTime(meta, normal, normalKey)).toBe(7000)
    const resolved = reconcileFavoriteMeta([normal], meta)
    expect(resolved[normalKey]?.addedAt).toBe(7000)
  })

  it('保守修复：曲库频次与文件名共同确认写反时自动翻正，正常曲目不动', () => {
    const other1 = localTrack({ name: '七里香', artist: ['周杰伦'], fileName: '周杰伦 - 七里香.mp3', duration: 299_000 })
    const other2 = localTrack({ name: '稻香', artist: ['周杰伦'], fileName: '周杰伦 - 稻香.mp3', duration: 223_000 })
    const repaired = repairSwappedLocalTrackOrientations([other1, other2, swapped])
    const fixed = repaired.find((t) => t.fileName === '周杰伦 - 晴天.mp3')
    expect(fixed?.name).toBe('晴天')
    expect(fixed?.artist).toEqual(['周杰伦'])
    // 正常方向的曲目保持不变
    expect(repaired.find((t) => t.fileName === '周杰伦 - 七里香.mp3')?.name).toBe('七里香')
  })
})

describe('歌曲元信息云同步（歌词快慢）', () => {
  it('两端歌词偏移按 updatedAt 最新者生效，旧设备复位不会覆盖新调整', () => {
    const key = 'netease:123:晴天'
    const localPayload = payload({
      data: {
        favorites: [],
        playlists: [],
        history: [],
        searchHistory: [],
        settings: {},
        lyricOffsets: { [key]: { offsetMs: 1500, updatedAt: 5000 } }
      }
    })
    const remotePayload = payload({
      deviceId: 'device-b',
      data: {
        favorites: [],
        playlists: [],
        history: [],
        searchHistory: [],
        settings: {},
        lyricOffsets: { [key]: { offsetMs: -500, updatedAt: 3000 } }
      }
    })
    const merged = mergePayloads(localPayload, remotePayload)
    expect(merged.payload.data.lyricOffsets?.[key]).toEqual({ offsetMs: 1500, updatedAt: 5000 })

    // 另一端更新的复位（0ms）应当胜出，跨端清除旧的偏移
    const newerReset = payload({
      deviceId: 'device-b',
      data: {
        favorites: [],
        playlists: [],
        history: [],
        searchHistory: [],
        settings: {},
        lyricOffsets: { [key]: { offsetMs: 0, updatedAt: 9000 } }
      }
    })
    const mergedReset = mergePayloads(localPayload, newerReset)
    expect(mergedReset.payload.data.lyricOffsets?.[key]).toEqual({ offsetMs: 0, updatedAt: 9000 })
  })

  it('旧版云端载荷没有 lyricOffsets 字段时保留本地数据', () => {
    const key = 'netease:123:晴天'
    const localPayload = payload({
      data: {
        favorites: [],
        playlists: [],
        history: [],
        searchHistory: [],
        settings: {},
        lyricOffsets: { [key]: { offsetMs: 500, updatedAt: 2000 } }
      }
    })
    const legacyRemote = payload({ deviceId: 'device-b' })
    const merged = mergePayloads(localPayload, legacyRemote)
    expect(merged.payload.data.lyricOffsets?.[key]).toEqual({ offsetMs: 500, updatedAt: 2000 })
  })
})
