import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Track } from '@shared/types'
import { songIdentityKey } from '@shared/cover'

const storage = new Map<string, string>()
let usePlayerStore: typeof import('@/store/player').usePlayerStore
let useLibraryStore: typeof import('@/store/library').useLibraryStore
let useSettingsStore: typeof import('@/store/settings').useSettingsStore
let audioEngine: typeof import('@/lib/audio').audioEngine
let playUrlMock: ReturnType<typeof vi.fn>
let searchFastMock: ReturnType<typeof vi.fn>
let searchMock: ReturnType<typeof vi.fn>

beforeAll(async () => {
  ;(globalThis as any).Audio = class {
    preload = ''
    crossOrigin = ''
    volume = 1
    muted = false
    playbackRate = 1
    src = ''
    currentTime = 0
    duration = 0
    readyState = 0
    buffered = { length: 0 }
    paused = true
    addEventListener() {}
    removeEventListener() {}
    pause() {
      this.paused = true
    }
    load() {}
    removeAttribute() {
      this.src = ''
    }
    play() {
      this.paused = false
      return Promise.resolve()
    }
  }
  const localStorageMock = {
    getItem: (key: string) => (storage.has(key) ? storage.get(key)! : null),
    setItem: (key: string, value: string) => {
      storage.set(key, String(value))
    },
    removeItem: (key: string) => {
      storage.delete(key)
    }
  }
  playUrlMock = vi.fn(async (track: Track) => ({
    url: `mock://${track.source}/${track.id}`,
    streamUrl: `mock://${track.source}/${track.id}`,
    br: 320,
    source: track.source,
    quality: '标准',
    expiresAt: Date.now() + 60_000
  }))
  searchFastMock = vi.fn(async () => ({ items: [], hasMore: false }))
  searchMock = vi.fn(async () => ({ items: [], hasMore: false }))
  ;(globalThis as any).localStorage = localStorageMock
  ;(globalThis as any).window = {
    pulque: {
      store: { set: vi.fn(async () => true) },
      api: {
        playUrl: playUrlMock,
        searchFast: searchFastMock,
        search: searchMock,
        prefetch: vi.fn(async () => undefined)
      },
      playback: { stop: vi.fn(async () => undefined) }
    },
    localStorage: localStorageMock,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: () => undefined
  }
  ;(globalThis as any).document = {
    visibilityState: 'visible',
    addEventListener: () => undefined
  }
  ;({ usePlayerStore } = await import('@/store/player'))
  ;({ useLibraryStore } = await import('@/store/library'))
  ;({ useSettingsStore } = await import('@/store/settings'))
  audioEngine = (await import('@/lib/audio')).audioEngine
  vi.spyOn(audioEngine, 'load').mockResolvedValue(undefined)
})

const shortOnline: Track = {
  source: 'musicfree',
  id: 'mf:kw:short',
  mfPlatform: '拾光·酷我音乐',
  mfId: 'short',
  name: 'Snow halation',
  artist: ["μ's"],
  album: 'Snow halation',
  duration: 166_000
}
const localFull: Track = {
  source: 'local',
  id: 'local:snow',
  name: 'Snow halation',
  artist: ["μ's"],
  album: 'Snow halation',
  duration: 256_000,
  filePath: '/storage/emulated/0/Music/PQ音乐/Snow halation.flac',
  fileName: 'Snow halation.flac'
}
const vipOnline: Track = {
  source: 'netease',
  id: 'vip-1',
  name: '我不想忘记你',
  artist: ['郭静'],
  album: '我不想忘记你',
  duration: 260_000
}
const localVipFull: Track = {
  source: 'local',
  id: 'local:vip-full',
  name: '我不想忘记你',
  artist: ['郭静'],
  album: '我不想忘记你',
  duration: 260_000,
  filePath: '/storage/emulated/0/Music/PQ音乐/我不想忘记你.flac',
  fileName: '我不想忘记你.flac'
}

beforeEach(() => {
  storage.clear()
  playUrlMock.mockClear()
  searchFastMock.mockClear()
  searchMock.mockClear()
  useSettingsStore.setState({ settings: { ...useSettingsStore.getState().settings, preferLocal: true } } as any)
  useLibraryStore.setState({
    favorites: [],
    playlists: [],
    history: [],
    localTracks: [],
    sourceOverrides: {},
    syncMeta: {},
    hydrated: true
  } as any)
  usePlayerStore.setState({
    queue: [],
    currentIndex: -1,
    currentTrack: null,
    isPlaying: false,
    isLoading: false,
    fullPlayerOpen: false,
    fullPlayerSheet: null
  } as any)
  try {
    audioEngine.stop()
  } catch {
    // ignore
  }
})

describe('1.9.5 本地完整音频优先（避免 VIP 试听/短版）', () => {
  it('线上 2:46 短版：本机有同歌名歌手 4:16 完整版时优先播放本地完整版', async () => {
    useLibraryStore.setState({ localTracks: [localFull] } as any)
    await usePlayerStore.getState().playAll([shortOnline], 0)
    const state = usePlayerStore.getState()
    expect(state.currentTrack?.source).toBe('local')
    expect(state.currentTrack?.id).toBe(localFull.id)
    expect(playUrlMock).toHaveBeenCalledTimes(1)
    expect(playUrlMock.mock.calls[0][0].source).toBe('local')
  })

  it('带 overrideKey 的会员曲目（我不想忘记你）：本机有完整文件时仍优先本地，不解析线上试听', async () => {
    const key = songIdentityKey(vipOnline)
    const onlineWithKey: Track = { ...vipOnline, overrideKey: key }
    useLibraryStore.setState({
      localTracks: [localVipFull],
      sourceOverrides: { [key]: { track: { ...vipOnline, overrideKey: key }, updatedAt: 1000 } }
    } as any)
    await usePlayerStore.getState().playAll([onlineWithKey], 0)
    const state = usePlayerStore.getState()
    expect(state.currentTrack?.source).toBe('local')
    expect(state.currentTrack?.id).toBe(localVipFull.id)
    expect(playUrlMock.mock.calls[0][0].source).toBe('local')
  })

  it('收藏里的云端本地占位：本机有 4:16 本地文件时直接绑定本地，不解析 2:46 线上来源', async () => {
    const placeholder: Track = {
      source: 'local',
      id: 'local:sync:cloud-placeholder',
      name: 'Snow halation',
      artist: ["μ's"],
      album: 'Snow halation',
      duration: 166_000,
      downloadSource: { source: shortOnline.source, id: shortOnline.id, mfPlatform: shortOnline.mfPlatform, mfId: shortOnline.mfId }
    }
    useLibraryStore.setState({ localTracks: [localFull], favorites: [placeholder] } as any)
    await usePlayerStore.getState().playTrack(placeholder, [placeholder])
    const state = usePlayerStore.getState()
    expect(state.currentTrack?.source).toBe('local')
    expect(state.currentTrack?.filePath).toBe(localFull.filePath)
    expect(useLibraryStore.getState().favorites[0].source).toBe('local')
    expect(useLibraryStore.getState().favorites[0].filePath).toBe(localFull.filePath)
    expect(playUrlMock.mock.calls[0][0].source).toBe('local')
  })

  it('新设备收藏里无 downloadSource 的本地占位：多音源在线匹配成功后固定 downloadSource 并自动播放', async () => {
    const placeholder: Track = {
      source: 'local',
      id: 'local:sync:online-only-195',
      name: 'OnlineOnlySong',
      artist: ['测试歌手'],
      album: '跨端专辑',
      duration: 198_000
    }
    const matchedOnline: Track = {
      source: 'joox',
      id: 'joox-195',
      name: 'OnlineOnlySong',
      artist: ['测试歌手'],
      album: '跨端专辑',
      duration: 198_000,
      pic: 'https://example.test/j.jpg'
    }
    searchMock.mockImplementation(async (_keyword: string, source: string) =>
      source === 'joox' ? { items: [matchedOnline], hasMore: false } : { items: [], hasMore: false }
    )
    useLibraryStore.setState({ localTracks: [], favorites: [placeholder], sourceOverrides: {} } as any)
    await usePlayerStore.getState().playTrack(placeholder, [placeholder])
    const state = usePlayerStore.getState()
    expect(state.currentTrack?.source).toBe('joox')
    expect(state.currentTrack?.id).toBe('joox-195')
    expect(state.currentTrack?.downloadSource?.source).toBe('joox')
    expect(state.currentTrack?.downloadSource?.id).toBe('joox-195')
    const favs = useLibraryStore.getState().favorites
    expect(favs[0].source).toBe('joox')
    expect(favs[0].downloadSource?.id).toBe('joox-195')
    expect(playUrlMock.mock.calls[0][0].source).toBe('joox')
  })
})
