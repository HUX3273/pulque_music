import { clamp } from './utils'

const IS_MOBILE = typeof window !== 'undefined' && (window as any).pulque?.platform === 'android'

function mediaErrorMessage(audio: HTMLAudioElement): string {
  const err = audio.error
  if (!err) return '音频加载失败'
  switch (err.code) {
    case 1:
      return '音频加载被中断'
    case 2:
      return '网络异常，音频加载失败'
    case 3:
      return '音频解码失败，文件可能已损坏'
    case 4:
      return '当前音频格式或地址不受支持'
    default:
      return '音频加载失败'
  }
}

export class AudioEngine {
  readonly audio: HTMLAudioElement
  private ctx: AudioContext | null = null
  private analyser: AnalyserNode | null = null
  private source: MediaElementAudioSourceNode | null = null
  private loadToken = 0
  private loading = false
  private hasSrc = false
  private intentionalPauseUntil = 0

  onTime?: (seconds: number) => void
  onDuration?: (seconds: number) => void
  onEnded?: () => void
  onError?: (message: string) => void
  onWaiting?: () => void
  onPlaying?: () => void
  onPause?: (unexpected?: boolean) => void
  onCanPlay?: () => void
  onProgress?: (buffered: number, duration: number) => void

  constructor() {
    this.audio = new Audio()
    this.audio.preload = 'auto'
    if (!IS_MOBILE) this.audio.crossOrigin = 'anonymous'
    this.audio.volume = 0.8
    this.attach()
  }

  private attach(): void {
    const a = this.audio
    a.addEventListener('timeupdate', () => {
      if (!this.loading) this.onTime?.(a.currentTime || 0)
    })
    a.addEventListener('durationchange', () => {
      if (Number.isFinite(a.duration) && a.duration > 0) this.onDuration?.(a.duration)
    })
    a.addEventListener('loadedmetadata', () => {
      if (Number.isFinite(a.duration) && a.duration > 0) this.onDuration?.(a.duration)
    })
    a.addEventListener('ended', () => this.onEnded?.())
    a.addEventListener('waiting', () => this.onWaiting?.())
    a.addEventListener('playing', () => {
      this.loading = false
      this.onPlaying?.()
    })
    a.addEventListener('pause', () => {
      const unexpected = Date.now() > this.intentionalPauseUntil
      this.intentionalPauseUntil = 0
      if (!this.loading) this.onPause?.(unexpected)
    })
    a.addEventListener('canplay', () => this.onCanPlay?.())
    a.addEventListener('error', () => {
      if (this.loading) return
      this.onError?.(mediaErrorMessage(a))
    })
    a.addEventListener('progress', () => {
      const d = a.duration
      if (!Number.isFinite(d) || d <= 0) return
      let buffered = 0
      try {
        for (let i = 0; i < a.buffered.length; i++) {
          if (a.buffered.start(i) <= a.currentTime + 0.5) {
            buffered = Math.max(buffered, a.buffered.end(i))
          }
        }
      } catch {
        buffered = 0
      }
      this.onProgress?.(buffered, d)
    })
  }

  ensureWebAudio(): void {
    if (IS_MOBILE) return
    if (this.ctx || this.source) return
    try {
      const Ctor: typeof AudioContext | undefined =
        window.AudioContext || (window as any).webkitAudioContext
      if (!Ctor) return
      this.ctx = new Ctor()
      this.source = this.ctx.createMediaElementSource(this.audio)
      this.analyser = this.ctx.createAnalyser()
      this.analyser.fftSize = 128
      this.analyser.smoothingTimeConstant = 0.82
      this.source.connect(this.analyser)
      this.analyser.connect(this.ctx.destination)
    } catch {
      this.ctx = null
      this.analyser = null
      this.source = null
    }
  }

  getAnalyser(): AnalyserNode | null {
    return this.analyser
  }

  hasSource(): boolean {
    return this.hasSrc
  }

  async load(url: string, autoplay: boolean, startAt = 0): Promise<void> {
    const token = ++this.loadToken
    this.loading = true
    this.hasSrc = true
    const a = this.audio
    try {
      this.intentionalPauseUntil = Date.now() + 1500
      a.pause()
      a.removeAttribute('src')
      a.load()
    } catch {
      // ignore
    }
    await new Promise<void>((resolve, reject) => {
      let settled = false
      const cleanup = () => {
        a.removeEventListener('loadedmetadata', onMeta)
        a.removeEventListener('error', onErr)
        clearTimeout(timer)
      }
      const finish = (fn: () => void) => {
        if (settled) return
        settled = true
        cleanup()
        fn()
      }
      const onMeta = () => {
        if (token !== this.loadToken) return
        if (startAt > 0) {
          const dur = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : startAt + 1
          try {
            a.currentTime = clamp(startAt, 0, Math.max(0, dur - 0.25))
          } catch {
            // ignore
          }
        }
        finish(resolve)
      }
      const onErr = () => {
        if (token !== this.loadToken) return
        finish(() => reject(new Error(mediaErrorMessage(a))))
      }
      const timer = setTimeout(() => {
        if (token !== this.loadToken) return
        finish(() => reject(new Error('音频加载超时，请检查网络')))
      }, 22_000)
      a.addEventListener('loadedmetadata', onMeta)
      a.addEventListener('error', onErr)
      try {
        a.src = url
        a.load()
      } catch (err: any) {
        finish(() => reject(new Error(String(err?.message || err))))
      }
    })
    if (token !== this.loadToken) return
    this.loading = false
    if (autoplay) {
      await this.play()
    }
  }

  async play(): Promise<void> {
    this.ensureWebAudio()
    if (this.ctx && this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume()
      } catch {
        // ignore
      }
    }
    await this.audio.play()
  }

  pause(): void {
    this.intentionalPauseUntil = Date.now() + 1500
    this.audio.pause()
  }

  seek(seconds: number): void {
    const dur = this.audio.duration
    const max = Number.isFinite(dur) && dur > 0 ? dur : seconds
    try {
      this.audio.currentTime = clamp(seconds, 0, Math.max(0, max))
    } catch {
      // ignore
    }
  }

  setVolume(v: number): void {
    this.audio.volume = clamp(v, 0, 1)
  }

  setMuted(m: boolean): void {
    this.audio.muted = m
  }

  setRate(r: number): void {
    this.audio.playbackRate = clamp(r, 0.5, 2)
  }

  stop(): void {
    this.loadToken++
    this.loading = false
    this.hasSrc = false
    try {
      this.intentionalPauseUntil = Date.now() + 1500
      this.audio.pause()
      this.audio.removeAttribute('src')
      this.audio.load()
    } catch {
      // ignore
    }
  }
}

export const audioEngine = new AudioEngine()
