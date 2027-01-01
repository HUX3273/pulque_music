import { clamp } from './utils'

const IS_MOBILE = typeof window !== 'undefined' && (window as any).pulque?.platform === 'android'

/**
 * 页面是否处于后台/息屏态（原生事件会同时维护 app-background 类，兼容 WebView visibilityState 失真）。
 * 后台期间要避免 1Hz 级的 React 状态更新、localStorage 同步写和 rAF 唤醒，把主线程与 IO 留给音频管线。
 */
export function isPlaybackBackgrounded(): boolean {
  try {
    return (
      typeof document !== 'undefined' &&
      (document.documentElement.classList.contains('app-background') || document.visibilityState === 'hidden')
    )
  } catch {
    return false
  }
}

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
  private preamp: GainNode | null = null
  private eqFilters: BiquadFilterNode[] = []
  private convolver: ConvolverNode | null = null
  private wetGain: GainNode | null = null
  private dryGain: GainNode | null = null
  private pendingEq: { bands: [number, number, number, number, number]; preamp: number; wet: number } | null = null
  private loadToken = 0
  private loading = false
  private hasSrc = false
  private intentionalPauseUntil = 0
  /** 被系统音频焦点/其他应用打断时的临时压低系数（不改变用户持久化的音量） */
  private duckFactor = 1
  private baseVolume = 0.8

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
      // stop() 清空音源时 Chromium 会把 currentTime 复位为 0 并派发 timeupdate，
      // 此时 hasSrc 已为 false，必须忽略，否则会把刚恢复的播放进度覆盖成 0
      if (!this.loading && this.hasSrc) this.onTime?.(a.currentTime || 0)
    })
    a.addEventListener('durationchange', () => {
      if (this.hasSrc && Number.isFinite(a.duration) && a.duration > 0) this.onDuration?.(a.duration)
    })
    a.addEventListener('loadedmetadata', () => {
      if (this.hasSrc && Number.isFinite(a.duration) && a.duration > 0) this.onDuration?.(a.duration)
    })
    a.addEventListener('ended', () => {
      if (this.hasSrc) this.onEnded?.()
    })
    a.addEventListener('waiting', () => {
      if (this.hasSrc) this.onWaiting?.()
    })
    a.addEventListener('playing', () => {
      if (!this.hasSrc) return
      this.loading = false
      this.onPlaying?.()
    })
    a.addEventListener('pause', () => {
      const unexpected = Date.now() > this.intentionalPauseUntil
      this.intentionalPauseUntil = 0
      if (!this.loading && this.hasSrc) this.onPause?.(unexpected)
    })
    a.addEventListener('canplay', () => {
      if (this.hasSrc) this.onCanPlay?.()
    })
    a.addEventListener('error', () => {
      if (this.loading || !this.hasSrc) return
      this.onError?.(mediaErrorMessage(a))
    })
    a.addEventListener('progress', () => {
      if (!this.hasSrc) return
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
      // 音效链：source -> preamp -> 5 段均衡 -> (干声/混响并行) -> analyser -> 输出
      this.preamp = this.ctx.createGain()
      const freqs = [80, 250, 1000, 3500, 9000]
      this.eqFilters = freqs.map((freq, i) => {
        const filter = this.ctx!.createBiquadFilter()
        filter.type = i === 0 ? 'lowshelf' : i === freqs.length - 1 ? 'highshelf' : 'peaking'
        filter.frequency.value = freq
        if (filter.type === 'peaking') filter.Q.value = 0.9
        filter.gain.value = 0
        return filter
      })
      this.dryGain = this.ctx.createGain()
      this.dryGain.gain.value = 1
      this.wetGain = this.ctx.createGain()
      this.wetGain.gain.value = 0
      this.convolver = this.ctx.createConvolver()
      // 生成 1.4s 立体声指数衰减脉冲响应，用于「现场环绕」的轻量混响
      const rate = this.ctx.sampleRate || 44100
      const len = Math.floor(rate * 1.4)
      const impulse = this.ctx.createBuffer(2, len, rate)
      for (let ch = 0; ch < 2; ch++) {
        const data = impulse.getChannelData(ch)
        for (let i = 0; i < len; i++) {
          const decay = Math.pow(1 - i / len, 2.8)
          data[i] = (Math.random() * 2 - 1) * decay * 0.55
        }
      }
      this.convolver.buffer = impulse
      this.source.connect(this.preamp)
      let node: AudioNode = this.preamp
      for (const filter of this.eqFilters) {
        node.connect(filter)
        node = filter
      }
      node.connect(this.dryGain)
      this.dryGain.connect(this.analyser)
      node.connect(this.convolver)
      this.convolver.connect(this.wetGain)
      this.wetGain.connect(this.analyser)
      this.analyser.connect(this.ctx.destination)
      this.applyPendingEq()
    } catch {
      this.ctx = null
      this.analyser = null
      this.source = null
      this.preamp = null
      this.eqFilters = []
      this.convolver = null
      this.wetGain = null
      this.dryGain = null
    }
  }

  private applyPendingEq(): void {
    if (!this.ctx || !this.pendingEq || !this.preamp || this.eqFilters.length !== 5) return
    const { bands, preamp, wet } = this.pendingEq
    const now = this.ctx.currentTime
    try {
      this.preamp.gain.setTargetAtTime(Math.pow(10, preamp / 20), now, 0.02)
      this.eqFilters.forEach((filter, i) => {
        filter.gain.setTargetAtTime(bands[i] || 0, now, 0.02)
      })
      if (this.wetGain) this.wetGain.gain.setTargetAtTime(clamp(wet, 0, 0.6), now, 0.03)
      if (this.dryGain) this.dryGain.gain.setTargetAtTime(1 - clamp(wet, 0, 0.6) * 0.35, now, 0.03)
    } catch {
      // ignore
    }
  }

  /** 应用五段均衡 + 混响参数；WebAudio 尚未建立时先缓存，首次播放后自动生效。 */
  setEqEffect(bands: [number, number, number, number, number], preamp: number, wet = 0): void {
    this.pendingEq = { bands, preamp, wet }
    if (!this.ctx) this.ensureWebAudio()
    this.applyPendingEq()
  }

  getAnalyser(): AnalyserNode | null {
    return this.analyser
  }

  hasSource(): boolean {
    return this.hasSrc
  }

  /** 读取音频元素当前的真实播放位置（秒）；正在装载/切换音源时返回 null，避免拿到上一首的旧值。 */
  getPlaybackTime(): number | null {
    if (!this.hasSrc || this.loading) return null
    const a = this.audio
    try {
      const t = a.currentTime
      if (!Number.isFinite(t) || t < 0) return null
      const d = a.duration
      if (Number.isFinite(d) && d > 0 && t > d + 0.25) return null
      return t
    } catch {
      return null
    }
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
    this.baseVolume = clamp(v, 0, 1)
    this.audio.volume = clamp(this.baseVolume * this.duckFactor, 0, 1)
  }

  /** 临时闪避（duck）：0.25 表示压低到 25%，恢复时传 1 */
  setDuckFactor(factor: number): void {
    this.duckFactor = clamp(factor, 0, 1)
    this.audio.volume = clamp(this.baseVolume * this.duckFactor, 0, 1)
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
