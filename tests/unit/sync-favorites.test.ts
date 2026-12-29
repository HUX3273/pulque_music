import { describe, expect, it } from 'vitest'
import type { SyncPayload, Track } from '@shared/types'
import { localSyncId } from '@/lib/localSync'
import { mergePayloads } from '@/store/sync'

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
