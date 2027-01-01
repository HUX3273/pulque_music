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

  it('同一首歌跨语言条目并存时，取消其中一条不会连带移除另一条', () => {
    const a = track({ id: '2001', source: 'netease', name: '破滅の純情', artist: ['ワルキューレ'], duration: 240000 })
    const b = track({ id: '2002', source: 'netease', name: '破滅の純情 (破灭的纯情)', artist: ['Walküre (ワルキューレ)'], duration: 241000 })
    store.setState({ favorites: [a, b] })
    expect(store.getState().dedupeFavorites()).toBe(1)
    expect(store.getState().favorites.map((t) => t.id)).toEqual(['2001'])
    store.setState({ favorites: [a, b] })
    const removed = store.getState().toggleFavorite(b)
    expect(removed).toBe(false)
    expect(store.getState().favorites.map((t) => t.id)).toEqual(['2001'])
  })

  it('加载收藏时不会静默合并跨语言疑似重复，交由查重入口确认，取消其中一条不影响另一条', () => {
    const a = track({ id: '2001', source: 'netease', name: '破滅の純情', artist: ['ワルキューレ'], duration: 240000 })
    const b = track({ id: '2002', source: 'netease', name: '破滅の純情 (破灭的纯情)', artist: ['Walküre (ワルキューレ)'], duration: 241000 })
    store.getState().hydrate({ favorites: [a, b], playlists: [], history: [] })
    expect(store.getState().favorites.map((t) => t.id)).toEqual(['2001', '2002'])
    expect(store.getState().toggleFavorite(b)).toBe(false)
    expect(store.getState().favorites.map((t) => t.id)).toEqual(['2001'])
  })

  it('同一首歌的网易云与无损源收藏会去重，取消时跨源一起移除', () => {
    const ne = track({ id: '1001', source: 'netease', name: '晴天', artist: ['周杰伦'], duration: 269000, album: '叶惠美' })
    const flac = track({ id: 'flac-1001', source: 'flac', name: '晴天', artist: ['周杰伦'], duration: 270000, album: '叶惠美' })
    store.getState().hydrate({ favorites: [ne, flac], playlists: [], history: [] })
    expect(store.getState().favorites).toHaveLength(1)
    const removed = store.getState().toggleFavorite(flac)
    expect(removed).toBe(false)
    expect(store.getState().favorites).toHaveLength(0)
    const meta = store.getState().syncMeta?.favoriteMeta || {}
    const tomb = Object.values(meta).find((m) => m.removedAt && m.track)
    expect(tomb?.track?.name).toBe('晴天')
  })

  it('收藏和歌单手动去重时，优先保留本地实际文件而不是排在前面的在线条目', () => {
    const onlineTrack = track({ id: '7777', name: '晴天', artist: ['周杰伦'], duration: 269000, album: '叶惠美' })
    const localTrack = track({
      id: 'local:qingtian',
      source: 'local',
      name: '晴天',
      artist: ['周杰伦'],
      duration: 269000,
      album: '叶惠美',
      filePath: '/Music/周杰伦 - 晴天.mp3'
    })
    store.getState().hydrate({ favorites: [], playlists: [], localTracks: [localTrack], history: [] })
    store.setState({ favorites: [onlineTrack, localTrack] })
    expect(store.getState().dedupeFavorites()).toBe(1)
    expect(store.getState().favorites).toHaveLength(1)
    expect(store.getState().favorites[0].source).toBe('local')

    const playlist: UserPlaylist = {
      id: 'pl-local-priority',
      name: '本地优先',
      tracks: [onlineTrack, localTrack],
      createdAt: 1,
      updatedAt: 1
    }
    store.setState({ playlists: [playlist], localTracks: [localTrack] })
    expect(store.getState().dedupePlaylist(playlist.id)).toBe(1)
    expect(store.getState().playlists[0].tracks).toHaveLength(1)
    expect(store.getState().playlists[0].tracks[0].source).toBe('local')
  })

  it('确认弹层传入选中的重复项下标时只移除勾选项不误删其他歌曲', () => {
    const a = track({ id: '3001', name: '幸福不是情歌', artist: ['刘若英'], duration: 264000 })
    const b = track({ id: '3002', name: '幸福不是情歌-《两个爸爸》电视剧片尾曲', artist: ['刘若英'], duration: 270000 })
    const c = track({ id: '3003', name: '后来', artist: ['刘若英'], duration: 350000 })
    store.setState({ favorites: [a, b, c], localTracks: [] })
    // 只勾选第 2 项（下标 1），不勾选应移除的重复项应保持不变
    expect(store.getState().dedupeFavorites([1])).toBe(1)
    expect(store.getState().favorites.map((t) => t.id)).toEqual(['3001', '3003'])

    const playlist: UserPlaylist = {
      id: 'pl-selected',
      name: '部分清理',
      tracks: [a, b, c],
      createdAt: 1,
      updatedAt: 1
    }
    store.setState({ playlists: [playlist] })
    expect(store.getState().dedupePlaylist(playlist.id, [1])).toBe(1)
    expect(store.getState().playlists[0].tracks.map((t) => t.id)).toEqual(['3001', '3003'])
  })

  it('传入非重复项下标时不会误删，必须保持在查重算法判定范围内', () => {
    const a = track({ id: '4001', name: '晴天', artist: ['周杰伦'], duration: 269000 })
    const b = track({ id: '4002', name: '七里香', artist: ['周杰伦'], duration: 299000 })
    store.setState({ favorites: [a, b], localTracks: [] })
    expect(store.getState().dedupeFavorites([0, 1])).toBe(0)
    expect(store.getState().favorites.map((t) => t.id)).toEqual(['4001', '4002'])
    const playlist: UserPlaylist = {
      id: 'pl-invalid',
      name: '无效下标',
      tracks: [a, b],
      createdAt: 1,
      updatedAt: 1
    }
    store.setState({ playlists: [playlist] })
    expect(store.getState().dedupePlaylist(playlist.id, [0, 1])).toBe(0)
    expect(store.getState().playlists[0].tracks).toHaveLength(2)
  })
})
