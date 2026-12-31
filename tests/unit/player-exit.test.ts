import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Track } from '@shared/types'

const storage = new Map<string, string>()
const storeSets: any[] = []
const playbackStop = vi.fn(async () => undefined)
let usePlayerStore: typeof import('@/store/player').usePlayerStore
let prepareForAppExit: typeof import('@/store/player').prepareForAppExit
let audioEngine: typeof import('@/lib/audio').audioEngine
let audioPlay: ReturnType<typeof vi.fn>

beforeAll(async () => {
  audioPlay = vi.fn(async () => undefined)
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
      return audioPlay()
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
  ;(globalThis as any).localStorage = localStorageMock
  ;(globalThis as any).window = {
    pulque: {
      store: {
        set: vi.fn(async (ns: string, value: any) => {
          if (ns === 'player') storeSets.push(JSON.parse(JSON.stringify(value)))
          return true
        })
      },
      playback: { stop: playbackStop }
    },
    localStorage: localStorageMock,
    addEventListener: () => undefined
  }
  ;(globalThis as any).document = {
    visibilityState: 'visible',
    addEventListener: () => undefined
  }
  const player = await import('@/store/player')
  usePlayerStore = player.usePlayerStore
  prepareForAppExit = player.prepareForAppExit
  audioEngine = (await import('@/lib/audio')).audioEngine
})

const track: Track = {
  source: 'local',
  id: 'local:exit-test',
  name: '退出测试曲',
  artist: ['测试歌手'],
  album: '测试专辑',
  duration: 200_000,
  filePath: '/Music/exit-test.mp3'
}

beforeEach(() => {
  storage.clear()
  storeSets.length = 0
  playbackStop.mockClear()
  audioPlay.mockClear()
  try {
    audioEngine.stop()
  } catch {
    // ignore
  }
})

describe('退出应用时记录当前歌曲与进度', () => {
  it('退出瞬间定格真实进度、暂停播放并同步镜像，重启恢复后保持暂停且不自动续播', async () => {
    usePlayerStore.getState().hydrate({
      queue: [track],
      index: 0,
      currentTrack: track,
      position: 10,
      duration: 200,
      mode: 'repeat-all',
      savedAt: Date.now() - 30_000
    })
    ;(audioEngine as any).hasSrc = true
    Object.defineProperty(audioEngine.audio, 'duration', { value: 200, configurable: true })
    Object.defineProperty(audioEngine.audio, 'currentTime', { value: 37.25, configurable: true })
    usePlayerStore.setState({ hydrated: true, isPlaying: true, isLoading: false, currentTime: 30_000 })

    await prepareForAppExit()

    const afterExit = usePlayerStore.getState()
    expect(afterExit.isPlaying).toBe(false)
    expect(afterExit.currentTime).toBeCloseTo(37_250, 1)
    expect(audioEngine.hasSource()).toBe(false)
    expect(playbackStop).toHaveBeenCalledTimes(1)

    const saved = storeSets[storeSets.length - 1]
    expect(saved.currentTrack.id).toBe(track.id)
    expect(saved.position).toBeCloseTo(37.25, 2)
    const mirror = JSON.parse(storage.get('qiyin_cache_player') || 'null')
    expect(mirror.currentTrack.id).toBe(track.id)
    expect(mirror.position).toBeCloseTo(37.25, 2)

    // 退出后音频结束事件绝不能触发自动切歌
    ;(audioEngine as any).onEnded?.()
    expect(usePlayerStore.getState().currentTrack?.id).toBe(track.id)
    expect(usePlayerStore.getState().isPlaying).toBe(false)

    // 模拟重新启动：从镜像恢复，必须停在退出时这首歌与进度，并且是暂停态
    usePlayerStore.getState().hydrate(mirror, {})
    const restored = usePlayerStore.getState()
    expect(restored.currentTrack?.id).toBe(track.id)
    expect(restored.currentTime).toBeCloseTo(37_250, 1)
    expect(restored.isPlaying).toBe(false)
    expect(restored.isLoading).toBe(false)
    expect(audioEngine.hasSource()).toBe(false)
    expect(audioPlay).not.toHaveBeenCalled()
  })
})
