import { describe, expect, it } from 'vitest'
import type { SyncPayload, Track } from '@shared/types'
import {
  favoriteAddedTime,
  favoriteKey,
  favoriteTrackSnapshot,
  localSyncId,
  reconcileFavoriteMeta,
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
