import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Track } from '@shared/types'
import { clearOnlineMatchCache, localSyncId, matchOnlineTrackDetailed } from '@/lib/localSync'

const storage = new Map<string, string>()
let api: {
  searchFast: ReturnType<typeof vi.fn>
  search: ReturnType<typeof vi.fn>
}

beforeAll(() => {
  const localStorageMock = {
    getItem: (key: string) => (storage.has(key) ? storage.get(key)! : null),
    setItem: (key: string, value: string) => {
      storage.set(key, String(value))
    },
    removeItem: (key: string) => {
      storage.delete(key)
    }
  }
  ;(globalThis as any).localStorage = localStorageMock
  ;(globalThis as any).window = { pulque: { api: {} } }
})

beforeEach(() => {
  storage.clear()
  clearOnlineMatchCache()
  api = {
    searchFast: vi.fn(async () => ({ items: [], hasMore: false })),
    search: vi.fn(async () => ({ items: [], hasMore: false }))
  }
  ;(globalThis as any).window = { pulque: { api } }
})

const placeholder = (overrides: Partial<Track> & Pick<Track, 'name'>): Track => ({
  source: 'local',
  id: `local:sync:${overrides.name}`,
  artist: ['未知歌手'],
  album: '',
  duration: 0,
  ...overrides
})

const qqLemon: Track = {
  source: 'musicfree',
  id: 'qq-lemon',
  mfPlatform: '拾光·QQ音乐（夏·立夏）',
  mfId: 'qq-lemon',
  name: 'Lemon',
  artist: ['米津玄師'],
  album: 'BOOTLEG',
  duration: 256000,
  pic: 'https://example.test/lemon.jpg'
}

describe('跨端本地占位在线匹配（修复“该歌曲仅原设备可用”）', () => {
  it('searchFast 无结果时继续查询 joox/flac/musicfree，匹配非网易云曲目并缓存正向结果', async () => {
    api.search.mockImplementation(async (_keyword: string, source: string) =>
      source === 'musicfree' ? { items: [qqLemon], hasMore: false } : { items: [], hasMore: false }
    )
    const track = placeholder({ name: 'Lemon', artist: ['米津玄師'], album: 'BOOTLEG', duration: 256000 })
    const result = await matchOnlineTrackDetailed(track)
    expect(result?.match.source).toBe('musicfree')
    expect(result?.match.id).toBe('qq-lemon')
    expect((result?.match as any).mfPlatform).toBe('拾光·QQ音乐（夏·立夏）')
    expect(api.searchFast).toHaveBeenCalled()
    const sources = api.search.mock.calls.map((call) => call[1])
    expect(sources).toEqual(expect.arrayContaining(['netease', 'joox', 'flac', 'musicfree']))
    const callsAfterFirst = api.search.mock.calls.length
    // 第二次直接命中正向缓存，不重复请求
    const second = await matchOnlineTrackDetailed(track)
    expect(second?.match.id).toBe('qq-lemon')
    expect(api.search.mock.calls.length).toBe(callsAfterFirst)
  })

  it('忽略旧版本持久化的 null 负缓存（一次网络失败不应永久卡死）', async () => {
    const track = placeholder({ name: 'Negacy', artist: ['测试歌手'], album: 'A', duration: 200000 })
    const fileKey = `meta:${localSyncId(track)}`
    storage.set(
      'qiyin_local_online_match_v2',
      JSON.stringify({ [fileKey]: { result: null, savedAt: Date.now() } })
    )
    const candidate: Track = { source: 'joox', id: 'joox-1', name: 'Negacy', artist: ['测试歌手'], album: 'A', duration: 201000 }
    api.search.mockImplementation(async (_keyword: string, source: string) =>
      source === 'joox' ? { items: [candidate], hasMore: false } : { items: [], hasMore: false }
    )
    const result = await matchOnlineTrackDetailed(track)
    expect(result?.match.id).toBe('joox-1')
  })

  it('显式播放 force 可绕过会话短负缓存 / 冷却强制重查', async () => {
    const track = placeholder({ name: 'RetryMe', artist: ['测试歌手'], album: 'B', duration: 180000 })
    const first = await matchOnlineTrackDetailed(track)
    expect(first).toBeNull()
    const callsAfterFirst = api.search.mock.calls.length + api.searchFast.mock.calls.length
    api.search.mockImplementation(async (_keyword: string, source: string) =>
      source === 'flac' ? { items: [{ source: 'flac', id: 'flac-9', name: 'RetryMe', artist: ['测试歌手'], album: 'B', duration: 180000 }], hasMore: false } : { items: [], hasMore: false }
    )
    const cachedNeg = await matchOnlineTrackDetailed(track)
    expect(cachedNeg).toBeNull()
    expect(api.search.mock.calls.length + api.searchFast.mock.calls.length).toBe(callsAfterFirst)
    const forced = await matchOnlineTrackDetailed(track, { force: true })
    expect(forced?.match.id).toBe('flac-9')
  })

  it('跨端版本时长差异（本地 4:16 对线上 2:46）可匹配，Live 版本不误配', async () => {
    const snow: Track = { source: 'musicfree', id: 'mf-snow-246', name: 'Snow halation', artist: ["μ's"], album: 'Snow halation', duration: 166000 }
    const track = placeholder({ name: 'Snow halation', artist: ["μ's"], album: 'Snow halation', duration: 256000 })
    api.search.mockImplementation(async (_keyword: string, source: string) =>
      source === 'netease' ? { items: [snow], hasMore: false } : { items: [], hasMore: false }
    )
    const result = await matchOnlineTrackDetailed(track)
    expect(result?.match.id).toBe('mf-snow-246')
  })

  it('Live 版本与本地原版不匹配', async () => {
    const live: Track = { source: 'netease', id: 'live-1', name: 'Lemon (Live)', artist: ['米津玄師'], album: 'LIVE', duration: 256000 }
    const track = placeholder({ name: 'Lemon', artist: ['米津玄師'], album: 'BOOTLEG', duration: 256000 })
    api.search.mockImplementation(async (_keyword: string, source: string) =>
      source === 'netease' ? { items: [live], hasMore: false } : { items: [], hasMore: false }
    )
    const result = await matchOnlineTrackDetailed(track)
    expect(result).toBeNull()
  })

  it('无空格“歌手-歌名”文件名可通过反序候选匹配', async () => {
    const track = placeholder({ name: '米津玄師-Lemon', artist: [], album: '', duration: 0 })
    api.search.mockImplementation(async (_keyword: string, source: string) =>
      source === 'joox' ? { items: [qqLemon], hasMore: false } : { items: [], hasMore: false }
    )
    const result = await matchOnlineTrackDetailed(track)
    expect(result?.match.id).toBe('qq-lemon')
  })
})
