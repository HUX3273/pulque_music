import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Track } from '@shared/types'

function local(partial: Partial<Track> & Pick<Track, 'id' | 'name'>): Track {
  return {
    source: 'local',
    artist: ['周杰伦'],
    album: '叶惠美',
    duration: 240_000,
    format: 'MP3',
    bitrate: 192_000,
    size: 6_000_000,
    filePath: `/Music/${partial.name}.mp3`,
    ...partial
  }
}

let store: typeof import('@/store/library').useLibraryStore

beforeAll(async () => {
  ;(globalThis as any).window = {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    pulque: { store: { set: async () => true } }
  }
  store = (await import('@/store/library')).useLibraryStore
})

beforeEach(() => {
  store.setState({
    hydrated: true,
    favorites: [],
    playlists: [],
    history: [],
    searchHistory: [],
    localTracks: [],
    localFolders: [],
    localFiles: [],
    localCleanupWhitelist: {},
    lastScanAt: undefined
  })
})

describe('本地曲库增量刷新与白名单存储', () => {
  it('只合并变更文件：新增 O(1) 置顶，修改保留元数据，删除清理关联与白名单', () => {
    const old = local({ id: 'local:inc-a', name: '晴天', metaVerified: true, pic: 'pulque://cover/old' })
    store.getState().hydrate({ localTracks: [old], favorites: [old], playlists: [], history: [] })
    store.getState().setLocalCleanupWhitelisted(old, true)
    expect(store.getState().localCleanupWhitelist?.[old.id]?.filePath).toBe(old.filePath)

    const fresh = local({
      id: 'local:inc-new',
      name: '夜曲',
      filePath: '/Music/夜曲.mp3',
      mtimeMs: 2_000
    })
    let res = store.getState().applyLocalFileChanges([fresh], [])
    expect(res).toEqual({ added: 1, updated: 0, removed: 0 })
    expect(store.getState().localTracks[0].id).toBe(fresh.id)
    expect(store.getState().localTracks).toHaveLength(2)
    expect(store.getState().favorites).toHaveLength(1)

    const modified = local({
      id: old.id,
      name: '晴天(新标签)',
      filePath: old.filePath,
      bitrate: 320_000,
      mtimeMs: 3_000
    })
    res = store.getState().applyLocalFileChanges([modified], [])
    expect(res).toEqual({ added: 0, updated: 1, removed: 0 })
    const updated = store.getState().localTracks.find((t) => t.id === old.id)
    expect(updated?.bitrate).toBe(320_000)
    expect(updated?.name).toBe('晴天')
    expect(updated?.metaVerified).toBe(true)
    expect(store.getState().localTracks).toHaveLength(2)
    expect(store.getState().favorites[0].bitrate).toBe(320_000)

    res = store.getState().applyLocalFileChanges([], [old.filePath])
    expect(res.removed).toBe(1)
    expect(store.getState().localTracks.find((t) => t.id === old.id)).toBeUndefined()
    expect(store.getState().localCleanupWhitelist?.[old.id]).toBeUndefined()
  })

  it('白名单可移出，全量扫描替换曲库会清理已不存在的白名单条目', () => {
    const a = local({ id: 'local:wl-a', name: '稻香' })
    const b = local({ id: 'local:wl-b', name: '七里香' })
    store.getState().hydrate({ localTracks: [a, b], favorites: [], playlists: [], history: [] })
    store.getState().setLocalCleanupWhitelisted(a, true)
    store.getState().setLocalCleanupWhitelisted(b, true)
    expect(Object.keys(store.getState().localCleanupWhitelist || {}).sort()).toEqual([a.id, b.id].sort())
    store.getState().setLocalCleanupWhitelisted(a, false)
    expect(store.getState().localCleanupWhitelist?.[a.id]).toBeUndefined()
    expect(store.getState().localCleanupWhitelist?.[b.id]).toBeTruthy()
    store.getState().setLocalTracks([a], Date.now())
    expect(store.getState().localCleanupWhitelist?.[b.id]).toBeUndefined()
    expect(Object.keys(store.getState().localCleanupWhitelist || {})).toHaveLength(0)
  })
})
