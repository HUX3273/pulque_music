import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Track } from '@shared/types'
import { favoriteKey, favoriteTrackSnapshot, localSyncId } from '@/lib/localSync'

let useLibraryStore: typeof import('@/store/library').useLibraryStore
const written: any[] = []

beforeAll(async () => {
  ;(globalThis as any).window = {
    pulque: {
      store: {
        set: vi.fn(async (_ns: string, value: any) => {
          written.push(JSON.parse(JSON.stringify(value)))
          return true
        })
      }
    },
    addEventListener: () => undefined
  }
  ;(globalThis as any).document = {
    visibilityState: 'visible',
    addEventListener: () => undefined
  }
  ;({ useLibraryStore } = await import('@/store/library'))
})

const mp3: Track = {
  source: 'local',
  id: 'local:raw-mp3',
  name: '围绕',
  artist: ['孙燕姿'],
  album: '克卜勒',
  duration: 197_433,
  fileName: '孙燕姿 - 围绕.mp3',
  filePath: '/Music/孙燕姿 - 围绕.mp3'
}
const flac: Track = {
  ...mp3,
  id: 'local:raw-flac',
  duration: 199_100,
  fileName: '孙燕姿 - 围绕.flac',
  filePath: '/Music/孙燕姿 - 围绕.flac'
}

function active(entry: any): boolean {
  return Boolean(entry && entry.removedAt && entry.removedAt > (entry.addedAt || 0))
}

beforeEach(() => {
  written.length = 0
  useLibraryStore.setState({
    favorites: [],
    playlists: [],
    history: [],
    searchHistory: [],
    localTracks: [mp3, flac],
    localFolders: [],
    localFiles: [],
    syncMeta: {},
    lyricOverrides: {},
    hydrated: true
  })
})

describe('library store 收藏一致性', () => {
  it('一键全选收藏(addFavorites)会中和同歌旧墓碑', () => {
    const mp3Key = localSyncId(mp3)
    useLibraryStore.setState({
      syncMeta: { favoriteMeta: { [mp3Key]: { addedAt: 1000, removedAt: 5000, track: favoriteTrackSnapshot(mp3) } } }
    })
    const added = useLibraryStore.getState().addFavorites([flac])
    expect(added).toBe(1)
    const state = useLibraryStore.getState()
    expect(state.favorites).toHaveLength(1)
    expect(active(state.syncMeta?.favoriteMeta?.[mp3Key])).toBe(false)
    const flacKey = favoriteKey(flac)
    expect(active(state.syncMeta?.favoriteMeta?.[flacKey])).toBe(false)
    expect(state.syncMeta?.favoriteMeta?.[flacKey]?.addedAt).toBeGreaterThan(5000)
  })

  it('手动 toggleFavorite 收藏也会中和同歌旧墓碑', () => {
    const mp3Key = localSyncId(mp3)
    useLibraryStore.setState({
      syncMeta: { favoriteMeta: { [mp3Key]: { addedAt: 1000, removedAt: 5000, track: favoriteTrackSnapshot(mp3) } } }
    })
    expect(useLibraryStore.getState().toggleFavorite(flac)).toBe(true)
    expect(active(useLibraryStore.getState().syncMeta?.favoriteMeta?.[mp3Key])).toBe(false)
  })

  it('本地歌曲元数据补全(enrichLocalTrack)会迁移收藏元数据的键', () => {
    useLibraryStore.getState().toggleFavorite(mp3)
    const before = localSyncId(mp3)
    const addedAt = useLibraryStore.getState().syncMeta?.favoriteMeta?.[before]?.addedAt
    expect(addedAt).toBeGreaterThan(0)
    useLibraryStore.getState().enrichLocalTrack(mp3, { album: '克卜勒 (Deluxe)' })
    const afterTrack = useLibraryStore.getState().favorites[0]
    const after = localSyncId(afterTrack)
    expect(after).not.toBe(before)
    const meta = useLibraryStore.getState().syncMeta?.favoriteMeta || {}
    expect(meta[before]).toBeUndefined()
    expect(meta[after]?.addedAt).toBe(addedAt)
    expect(active(meta[after])).toBe(false)
  })

  it('applySyncData 解析本地收藏换键后仍能保留添加时间并中和旧墓碑', () => {
    const mp3Key = localSyncId(mp3)
    useLibraryStore.getState().applySyncData({
      favorites: [flac],
      playlists: [],
      history: [],
      searchHistory: [],
      syncMeta: {
        favoriteMeta: {
          [mp3Key]: { addedAt: 1000, removedAt: 5000, track: favoriteTrackSnapshot(mp3) },
          [favoriteKey(flac)]: { addedAt: 9000, track: favoriteTrackSnapshot(flac) }
        }
      }
    })
    const state = useLibraryStore.getState()
    expect(state.favorites).toHaveLength(1)
    expect(state.favorites[0].filePath).toBe(flac.filePath)
    const meta = state.syncMeta?.favoriteMeta || {}
    expect(active(meta[mp3Key])).toBe(false)
    expect(meta[favoriteKey(state.favorites[0])]?.addedAt).toBe(9000)
  })
})