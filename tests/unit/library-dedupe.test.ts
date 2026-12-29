import { beforeAll, describe, expect, it } from 'vitest'
import type { Track, UserPlaylist } from '@shared/types'

function track(partial: Partial<Track> & Pick<Track, 'id' | 'name' | 'artist'>): Track {
  return { source: 'netease', duration: 238000, album: '', ...partial }
}

const local = track({ id: 'local:1', source: 'local', name: '错觉', artist: ['孙燕姿'], duration: 238000, filePath: '/Music/错觉.mp3' })
const online = track({ id: '5566', name: '错觉', artist: ['孙燕姿'], duration: 239000 })
let store: typeof import('@/store/library').useLibraryStore

beforeAll(async () => {
  ;(globalThis as any).window = { addEventListener: () => undefined, removeEventListener: () => undefined, pulque: { store: { set: async () => true } } }
  store = (await import('@/store/library')).useLibraryStore
})

describe('曲库收藏与歌单查重', () => {
  it('批量喜欢本地歌曲后，匹配到的线上歌曲显示已喜欢且可取消', () => {
    store.getState().hydrate({ favorites: [local], playlists: [], history: [] })
    expect(store.getState().favorites).toHaveLength(1)
    const removed = store.getState().toggleFavorite(online)
    expect(removed).toBe(false)
    expect(store.getState().favorites).toHaveLength(0)
  })

  it('批量取消喜欢会一次移除本地与线上重复项，不会把歌曲重新加回', () => {
    store.getState().hydrate({ favorites: [local, online], playlists: [], history: [] })
    expect(store.getState().favorites).toHaveLength(1)
    const removed = store.getState().removeFavorites([local, online])
    expect(removed).toBeGreaterThanOrEqual(1)
    expect(store.getState().favorites).toHaveLength(0)
  })

  it('本地歌曲加入已有线上同曲的歌单时会被去重', () => {
    const playlist: UserPlaylist = {
      id: 'pl1',
      name: '孙燕姿',
      tracks: [online],
      createdAt: 1,
      updatedAt: 1
    }
    store.getState().hydrate({ favorites: [], playlists: [playlist], history: [] })
    const added = store.getState().addToPlaylist('pl1', [local, online])
    expect(added).toBe(0)
    expect(store.getState().playlists[0].tracks).toHaveLength(1)
  })
})
