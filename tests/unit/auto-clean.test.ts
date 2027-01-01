import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { Track, UserPlaylist } from '@shared/types'

vi.mock('@/lib/coverCache', () => ({
  pruneCoverCacheNow: () => ({ removedFiles: 0, freedBytes: 0 })
}))

function track(partial: Partial<Track> & Pick<Track, 'id' | 'name' | 'artist'>): Track {
  return { source: 'netease', duration: 240000, album: '', ...partial }
}

let useLibraryStore: typeof import('@/store/library').useLibraryStore
let runAutoCleanup: typeof import('@/lib/autoClean').runAutoCleanup

beforeAll(async () => {
  const storage = new Map<string, string>()
  ;(globalThis as any).localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key)
  }
  ;(globalThis as any).window = {
    pulque: {
      api: { autoCleanCache: async () => ({ removed: 1, freedChars: 100 }) },
      store: { set: async () => true }
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  }
  ;({ useLibraryStore } = await import('@/store/library'))
  ;({ runAutoCleanup } = await import('@/lib/autoClean'))
})

describe('自动缓存清洗不静默清除歌曲数据', () => {
  it('只清理缓存，不改动收藏、歌单与历史中的重复歌曲，交由确认弹层处理', async () => {
    const full = track({ id: '5001', name: '幸福不是情歌-《两个爸爸》电视剧片尾曲', artist: ['刘若英'], duration: 270000 })
    const short = track({ id: '5002', name: '幸福不是情歌', artist: ['刘若英'], duration: 264000 })
    const playlist: UserPlaylist = {
      id: 'pl-auto-clean',
      name: '不自动清理',
      tracks: [full, short],
      createdAt: 1,
      updatedAt: 1
    }
    useLibraryStore.setState({
      favorites: [full, short],
      playlists: [playlist],
      history: [
        { id: 'h1', track: full, playedAt: 2, playCount: 1 },
        { id: 'h2', track: short, playedAt: 1, playCount: 1 }
      ]
    })
    const result = await runAutoCleanup()
    expect(result.removedApiEntries).toBe(1)
    expect(useLibraryStore.getState().favorites.map((t) => t.id)).toEqual(['5001', '5002'])
    expect(useLibraryStore.getState().playlists[0].tracks.map((t) => t.id)).toEqual(['5001', '5002'])
    expect(useLibraryStore.getState().history).toHaveLength(2)
  })
})
