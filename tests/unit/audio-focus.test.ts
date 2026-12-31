import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Track } from '@shared/types'

const storage = new Map<string, string>()
let audioPlay: ReturnType<typeof vi.fn>
let usePlayerStore: typeof import('@/store/player').usePlayerStore
let audioEngine: typeof import('@/lib/audio').audioEngine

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
      store: { set: vi.fn(async () => true) },
      playback: { stop: vi.fn(async () => undefined) }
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
  audioEngine = (await import('@/lib/audio')).audioEngine
})

const track: Track = {
  source: 'local',
  id: 'local:focus-test',
  name: '焦点测试曲',
  artist: ['测试歌手'],
  album: '测试专辑',
  duration: 200_000,
  filePath: '/Music/focus-test.mp3'
}

beforeEach(() => {
  storage.clear()
  audioPlay.mockClear()
  try {
    audioEngine.stop()
  } catch {
    // ignore
  }
  audioEngine.setVolume(0.8)
  audioEngine.setDuckFactor(1)
})

function seedState(isPlaying: boolean, audible: boolean) {
  usePlayerStore.getState().hydrate({
    queue: [track],
    index: 0,
    currentTrack: track,
    position: 10,
    duration: 200,
    mode: 'repeat-all',
    savedAt: Date.now()
  })
  ;(audioEngine as any).hasSrc = true
  Object.defineProperty(audioEngine.audio, 'duration', { value: 200, configurable: true })
  Object.defineProperty(audioEngine.audio, 'currentTime', { value: 42, configurable: true })
  audioEngine.audio.paused = !audible
  usePlayerStore.setState({ hydrated: true, isPlaying, isLoading: false, currentTime: 42_000 })
}

describe('音频焦点打断时的播放状态切换', () => {
  it('短暂打断时暂停播放，焦点恢复后自动续播到原歌曲原进度', async () => {
    seedState(true, true)
    const p = usePlayerStore.getState()

    p.interruptPlayback(true)
    expect(usePlayerStore.getState().isPlaying).toBe(false)
    expect(audioEngine.audio.paused).toBe(true)

    p.resumeFromInterruption()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(audioPlay).toHaveBeenCalledTimes(1)
    expect(usePlayerStore.getState().isPlaying).toBe(true)
  })

  it('永久打断时不保留自动续播资格，即使收到 GAIN 也不会自动播放', async () => {
    seedState(true, true)
    const p = usePlayerStore.getState()

    p.interruptPlayback(false)
    expect(usePlayerStore.getState().isPlaying).toBe(false)

    p.resumeFromInterruption()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(audioPlay).not.toHaveBeenCalled()
    expect(usePlayerStore.getState().isPlaying).toBe(false)
  })

  it('原本处于暂停态时不因打断恢复而自动开始播放', async () => {
    seedState(false, false)
    const p = usePlayerStore.getState()

    p.interruptPlayback(true)
    p.resumeFromInterruption()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(audioPlay).not.toHaveBeenCalled()
    expect(usePlayerStore.getState().isPlaying).toBe(false)
  })

  it('允许闪避时临时压低音量并在结束后恢复', () => {
    seedState(true, true)
    const p = usePlayerStore.getState()

    p.setFocusDucked(true)
    expect(audioEngine.audio.volume).toBeCloseTo(0.2, 4)

    p.setFocusDucked(false)
    expect(audioEngine.audio.volume).toBeCloseTo(0.8, 4)
  })
})
