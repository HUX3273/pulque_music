import CryptoJS from 'crypto-js'
import type { Track } from './types'
import { rankTracks } from './searchRank'
import { MUSICFREE_BUILTIN_INDEX, MUSICFREE_BUILTIN_PLUGINS } from './musicfreeBuiltin'

export const MUSICFREE_INDEX_URL = 'https://moro.cn.mt/plugins/index.json'
export const MUSICFREE_FALLBACK_INDEXES = [
  'https://raw.githubusercontent.com/Miao-moe/Lumen-Music-Source/main/mf/plugins.json',
  'https://cdn.jsdelivr.net/gh/Miao-moe/Lumen-Music-Source@main/mf/plugins.json'
]

const LUMEN_PLUGIN_FILES: Record<string, string> = {
  酷我: 'lumen-kw.js',
  酷狗: 'lumen-kg.js',
  QQ: 'lumen-tx.js',
  咪咕: 'lumen-mg.js',
  网易: 'lumen-wy.js'
}

function githubMirrorUrls(url: string): string[] {
  const raw = /^https?:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/i.exec(url)
  if (raw) return [`https://cdn.jsdelivr.net/gh/${raw[1]}/${raw[2]}@${raw[3]}/${raw[4]}`]
  const jsdelivr = /^https?:\/\/cdn\.jsdelivr\.net\/gh\/([^/@]+)\/([^/@]+)@([^/]+)\/(.+)$/i.exec(url)
  if (jsdelivr) return [`https://raw.githubusercontent.com/${jsdelivr[1]}/${jsdelivr[2]}/${jsdelivr[3]}/${jsdelivr[4]}`]
  return []
}

function pluginUrlCandidates(info: MusicFreePluginInfo): string[] {
  const urls = [info.url, ...githubMirrorUrls(info.url)]
  if (/moro\.cn\.mt/i.test(info.url)) {
    for (const [keyword, file] of Object.entries(LUMEN_PLUGIN_FILES)) {
      if (!info.platform.includes(keyword)) continue
      urls.push(
        `https://raw.githubusercontent.com/Miao-moe/Lumen-Music-Source/main/mf/${file}`,
        `https://cdn.jsdelivr.net/gh/Miao-moe/Lumen-Music-Source@main/mf/${file}`
      )
      break
    }
  }
  return Array.from(new Set(urls.filter(Boolean)))
}

export interface MusicFreeHttpRequest {
  url: string
  method?: string
  headers?: Record<string, string>
  body?: string
  timeout?: number
}

export interface MusicFreeHttpResponse {
  status: number
  text: string
  headers?: Record<string, string>
}

export interface MusicFreeProbeResult {
  status: number
  contentType?: string
  contentLength?: number
  contentRange?: string
  bytes?: Uint8Array
}

export interface MusicFreeAdapter {
  request: (req: MusicFreeHttpRequest) => Promise<MusicFreeHttpResponse>
  probeAudio: (req: { url: string; headers?: Record<string, string> }) => Promise<MusicFreeProbeResult>
}

export interface MusicFreeStorage {
  get: (key: string) => Promise<string | null> | string | null
  set: (key: string, value: string) => Promise<void> | void
}

export const SLOW_MUSICFREE_PLATFORM = '拾光·QQ音乐（夏·立夏）'
/** 第三方 QQ 兜底后端连续两次网络失败后的短暂冷却，避免批量下载每首歌都白等已挂后端 */
const qqBackendCooldown = new Map<string, number>()
const qqBackendFailStreak = new Map<string, number>()
/** 某后台返回了时长不符的试听/错歌时，对该歌曲临时跳过该后台（例如回响对部分曲目只给 120s 片段） */
const qqRejectedBackend = new Map<string, number>()

/**
 * QQ 音乐插件取链会按音质串行请求多次外部接口，慢且容易卡住；调用方应直接走其它音源匹配。
 * 这里按平台关键字识别而不是只认某个精确字符串，避免插件改名/换版本后慢源判断失效。
 */
export function isSlowMusicFreePlatform(platform?: string): boolean {
  const text = String(platform || '').trim().toLowerCase()
  if (!text) return false
  if (text === SLOW_MUSICFREE_PLATFORM.toLowerCase()) return true
  if (/(?:^|[^a-z0-9])one[·.\-_\s]?qq(?:\b|$)/.test(text)) return true
  if (/(?:^|[^a-z0-9])qq(?:$|[^a-z0-9])/.test(text)) return true
  return /qq\s*音乐|qqmusic|拾光[·.\-]?qq|落月[·.\-]?qq|tencent\s*music/.test(text) || text === 'qq' || text.startsWith('qq音乐')
}

export interface MusicFreePluginInfo {
  name: string
  platform: string
  version?: string
  file: string
  url: string
  description?: string
}

export interface MusicFreeMediaResult {
  url: string
  br: number
  quality: string
  type?: string
  size?: number
  headers?: Record<string, string>
  /** 直链后端随响应返回的封面地址（QQ 回响/cyapi 等），供下载写标签和本地曲库使用 */
  artwork?: string
  validation: AudioValidation
}

export interface AudioValidation {
  ok: boolean
  reason?: string
  contentType?: string
  totalBytes?: number
  durationSec?: number
}

interface LoadedPlugin extends MusicFreePluginInfo {
  api: any
}

const PLATFORM_PRIORITY: { match: string; order: number }[] = [
  { match: '酷我', order: 1 },
  { match: '酷狗', order: 2 },
  { match: 'QQ', order: 3 },
  { match: '咪咕', order: 4 },
  { match: '网易', order: 5 },
  { match: '汽水', order: 6 }
]

function platformOrder(platform: string): number {
  const hit = PLATFORM_PRIORITY.find((p) => platform.includes(p.match))
  return hit ? hit.order : 50
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve(fallback)
    }, ms)
    promise
      .then((value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      })
      .catch(() => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(fallback)
      })
  })
}

function normalize(input: string): string {
  return (input || '')
    .toLowerCase()
    .replace(/[\s\-_·.,，。!！?？'"“”‘’()（）[\]【】《》<>/\\|:：;；~～]/g, '')
}

function splitArtists(input: unknown): string[] {
  if (Array.isArray(input)) return input.map((x) => String(x || '').trim()).filter(Boolean)
  return String(input || '')
    .split(/\s*(?:\/|、|,|&|;|feat\.?|ft\.?)\s*/i)
    .map((s) => s.trim())
    .filter(Boolean)
}

function createAxiosShim(adapter: MusicFreeAdapter): any {
  const flattenHeaders = (...parts: any[]): Record<string, string> => {
    const out: Record<string, string> = {}
    for (const part of parts) {
      if (!part || typeof part !== 'object') continue
      for (const [k, v] of Object.entries(part)) {
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = String(v)
      }
    }
    return out
  }
  const make = (defaults: any = {}): any => {
    const request = async (config: any = {}) => {
      let url = String(config.url || '')
      const params = config.params
      if (params && typeof params === 'object') {
        const qs = new URLSearchParams()
        for (const [k, v] of Object.entries(params)) {
          if (v !== undefined && v !== null) qs.append(k, String(v))
        }
        const text = qs.toString()
        if (text) url += `${url.includes('?') ? '&' : '?'}${text}`
      }
      const method = String(config.method || defaults.method || 'GET').toUpperCase()
      const headers = flattenHeaders(defaults.headers, defaults.headers?.common, config.headers)
      let body: any = config.data
      if (body !== undefined && body !== null && typeof body !== 'string') {
        const ctKey = Object.keys(headers).find((k) => k.toLowerCase() === 'content-type')
        const ct = ctKey ? headers[ctKey].toLowerCase() : ''
        if (ct.includes('application/x-www-form-urlencoded') && typeof body === 'object') {
          const form = new URLSearchParams()
          for (const [k, v] of Object.entries(body)) {
            if (v !== undefined && v !== null) form.append(k, String(v))
          }
          body = form.toString()
        } else {
          body = JSON.stringify(body)
          if (!ctKey) headers['Content-Type'] = 'application/json'
        }
      }
      const res = await adapter.request({
        url,
        method,
        headers,
        body: typeof body === 'string' ? body : undefined,
        timeout: Number(config.timeout) || 15000
      })
      let data: any = res.text
      try {
        data = JSON.parse(res.text)
      } catch {
        // keep text
      }
      const response = {
        data,
        status: res.status,
        statusText: String(res.status),
        headers: res.headers || {},
        config
      }
      if (res.status < 200 || res.status >= 300) {
        const err: any = new Error(`Request failed with status code ${res.status}`)
        err.isAxiosError = true
        err.response = response
        err.config = config
        throw err
      }
      return response
    }
    const instance: any = (urlOrConfig: any, config?: any) => {
      if (typeof urlOrConfig === 'string') return request({ ...(config || {}), url: urlOrConfig })
      return request(urlOrConfig || {})
    }
    instance.request = request
    instance.get = (url: string, config?: any) => request({ ...(config || {}), url, method: 'get' })
    instance.delete = (url: string, config?: any) => request({ ...(config || {}), url, method: 'delete' })
    instance.head = (url: string, config?: any) => request({ ...(config || {}), url, method: 'head' })
    instance.post = (url: string, data?: any, config?: any) => request({ ...(config || {}), url, method: 'post', data })
    instance.put = (url: string, data?: any, config?: any) => request({ ...(config || {}), url, method: 'put', data })
    instance.patch = (url: string, data?: any, config?: any) => request({ ...(config || {}), url, method: 'patch', data })
    instance.create = (extra: any = {}) =>
      make({
        ...defaults,
        ...extra,
        headers: { ...(defaults.headers || {}), ...(extra.headers || {}) }
      })
    instance.defaults = { headers: { common: {} }, ...defaults }
    instance.interceptors = {
      request: { use: () => 0, eject: () => undefined },
      response: { use: () => 0, eject: () => undefined }
    }
    instance.isAxiosError = (err: any) => Boolean(err?.isAxiosError)
    return instance
  }
  return make()
}

function parseContentRangeTotal(range?: string): number {
  if (!range) return 0
  const m = /\/(\d+)\s*$/.exec(range)
  return m ? Number(m[1]) : 0
}

function hasMagic(bytes: Uint8Array): boolean {
  if (!bytes || bytes.length < 4) return false
  const ascii = (start: number, len: number) => String.fromCharCode(...bytes.slice(start, start + len))
  if (ascii(0, 3) === 'ID3') return true
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return true
  if (ascii(0, 4) === 'fLaC') return true
  if (bytes.length >= 8 && ascii(4, 4) === 'ftyp') return true
  if (ascii(0, 4) === 'OggS') return true
  if (ascii(0, 4) === 'RIFF' && bytes.length >= 12 && ascii(8, 4) === 'WAVE') return true
  return false
}

function parseFlacDuration(bytes: Uint8Array): number | null {
  if (bytes.length < 42) return null
  if (String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== 'fLaC') return null
  const type = bytes[4] & 0x7f
  if (type !== 0) return null
  const off = 8 + 10
  if (bytes.length < off + 8) return null
  const b = bytes.slice(off, off + 8)
  const sampleRate = (b[0] << 12) | (b[1] << 4) | (b[2] >> 4)
  if (!sampleRate) return null
  const totalSamples =
    (b[3] & 0x0f) * 4294967296 + ((b[4] << 24) >>> 0) + (b[5] << 16) + (b[6] << 8) + b[7]
  if (!totalSamples) return null
  return totalSamples / sampleRate
}

const MP3_BITRATES: Record<string, number[]> = {
  '1-1': [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  '1-2': [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  '1-3': [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  '2-1': [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  '2-2': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  '2-3': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
}

function parseMp3Info(bytes: Uint8Array, totalBytes: number): number | null {
  let start = 0
  if (bytes.length > 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    const size =
      ((bytes[6] & 0x7f) << 21) | ((bytes[7] & 0x7f) << 14) | ((bytes[8] & 0x7f) << 7) | (bytes[9] & 0x7f)
    start = 10 + size
    if ((bytes[5] & 0x10) !== 0) start += 10
  }
  const limit = Math.min(bytes.length - 4, start + 4096)
  for (let i = Math.max(0, start); i < limit; i++) {
    if (bytes[i] !== 0xff || (bytes[i + 1] & 0xe0) !== 0xe0) continue
    const b1 = bytes[i + 1]
    const b2 = bytes[i + 2]
    const b3 = bytes[i + 3]
    const versionBits = (b1 >> 3) & 3
    const layerBits = (b1 >> 1) & 3
    if (versionBits === 1 || layerBits === 0) continue
    const version = versionBits === 3 ? 1 : 2
    const layer = 4 - layerBits
    const brIndex = (b2 >> 4) & 0x0f
    const srIndex = (b2 >> 2) & 3
    if (brIndex === 0 || brIndex === 15 || srIndex === 3) continue
    const table = MP3_BITRATES[`${version}-${layer}`]
    if (!table) continue
    const bitrate = table[brIndex] || 0
    if (!bitrate) continue
    const srTable = version === 1 ? [44100, 48000, 32000] : [22050, 24000, 16000]
    const sampleRate = srTable[srIndex] || 0
    if (!sampleRate) continue
    const channelMode = (b3 >> 6) & 3
    const samplesPerFrame = layer === 1 ? 384 : layer === 2 ? 1152 : version === 1 ? 1152 : 576
    const sideInfo = layer === 3 ? (version === 1 ? (channelMode === 3 ? 17 : 32) : channelMode === 3 ? 9 : 17) : 0
    const xingOff = i + 4 + sideInfo
    if (xingOff + 12 <= bytes.length) {
      const tag = String.fromCharCode(bytes[xingOff], bytes[xingOff + 1], bytes[xingOff + 2], bytes[xingOff + 3])
      if (tag === 'Xing' || tag === 'Info') {
        const flags = (bytes[xingOff + 4] << 24) | (bytes[xingOff + 5] << 16) | (bytes[xingOff + 6] << 8) | bytes[xingOff + 7]
        if (flags & 1) {
          const frames =
            (bytes[xingOff + 8] << 24) | (bytes[xingOff + 9] << 16) | (bytes[xingOff + 10] << 8) | bytes[xingOff + 11]
          if (frames > 0) return (frames * samplesPerFrame) / sampleRate
        }
      }
    }
    if (totalBytes > 0) {
      return (totalBytes * 8) / (bitrate * 1000)
    }
    return null
  }
  return null
}

/** 解析 MP4/M4A 头部 moov 中的时长（mvhd 或 trak/mdia/mdhd）。只需要前 128KB 头部即可判断是否试听/错歌。 */
export function parseMp4Duration(bytes: Uint8Array | undefined): number | null {
  if (!bytes || bytes.length < 16) return null
  const u32 = (off: number) =>
    ((bytes[off] << 24) | (bytes[off + 1] << 16) | (bytes[off + 2] << 8) | bytes[off + 3]) >>> 0
  const readBox = (off: number) => {
    if (off + 8 > bytes.length) return null
    let size = u32(off)
    const type = String.fromCharCode(bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7])
    let header = 8
    if (size === 1) {
      if (off + 16 > bytes.length) return null
      size = u32(off + 8) * 4294967296 + u32(off + 12)
      header = 16
    } else if (size === 0) {
      size = bytes.length - off
    }
    if (size < header) return null
    return { type, size, header, start: off, dataStart: off + header }
  }
  let off = 0
  let moov: ReturnType<typeof readBox> = null
  while (off + 8 <= bytes.length) {
    const box = readBox(off)
    if (!box) break
    if (box.type === 'moov') {
      moov = box
      break
    }
    const next = box.start + box.size
    if (next <= off) break
    off = next
  }
  if (!moov) return null
  const readDurationBox = (box: NonNullable<ReturnType<typeof readBox>>): number | null => {
    const d = box.dataStart
    if (d + 20 > bytes.length) return null
    const version = bytes[d]
    let timescale = 0
    let duration = 0
    if (version === 1) {
      if (d + 32 > bytes.length) return null
      timescale = u32(d + 20)
      duration = u32(d + 24) * 4294967296 + u32(d + 28)
    } else {
      timescale = u32(d + 12)
      duration = u32(d + 16)
    }
    if (!timescale || !duration) return null
    const sec = duration / timescale
    return Number.isFinite(sec) && sec > 0 ? sec : null
  }
  const moovEnd = Math.min(bytes.length, moov.start + moov.size)
  let p = moov.dataStart
  while (p + 8 <= moovEnd) {
    const box = readBox(p)
    if (!box) break
    if (box.type === 'mvhd') {
      const sec = readDurationBox(box)
      if (sec) return sec
    } else if (box.type === 'trak') {
      const trakEnd = Math.min(moovEnd, box.start + box.size)
      let q = box.dataStart
      while (q + 8 <= trakEnd) {
        const trakChild = readBox(q)
        if (!trakChild) break
        if (trakChild.type === 'mdia') {
          const mdiaEnd = Math.min(trakEnd, trakChild.start + trakChild.size)
          let r = trakChild.dataStart
          while (r + 8 <= mdiaEnd) {
            const mdiaChild = readBox(r)
            if (!mdiaChild) break
            if (mdiaChild.type === 'mdhd') {
              const sec = readDurationBox(mdiaChild)
              if (sec) return sec
            }
            if (mdiaChild.size <= 0) break
            r += mdiaChild.size
          }
          break
        }
        if (trakChild.size <= 0) break
        q += trakChild.size
      }
    }
    if (box.size <= 0) break
    p += box.size
  }
  return null
}

export function estimateAudioDuration(bytes: Uint8Array | undefined, totalBytes: number): number | null {
  if (!bytes || !bytes.length) return null
  const ascii = (start: number, len: number) => String.fromCharCode(...bytes.slice(start, start + len))
  if (ascii(0, 4) === 'fLaC') return parseFlacDuration(bytes)
  if (bytes.length >= 8) {
    const boxType = ascii(4, 4)
    if (boxType === 'ftyp' || boxType === 'moov' || boxType === 'styp' || boxType === 'free' || boxType === 'wide') {
      const mp4 = parseMp4Duration(bytes)
      if (mp4) return mp4
    }
  }
  const mp3 = parseMp3Info(bytes, totalBytes)
  if (mp3) return mp3
  return null
}

export async function validateAudioUrl(
  adapter: MusicFreeAdapter,
  url: string,
  track: Pick<Track, 'duration'>,
  headers?: Record<string, string>,
  probeTimeoutMs = 9000
): Promise<AudioValidation> {
  let probe: MusicFreeProbeResult
  try {
    probe = await withTimeout(adapter.probeAudio({ url, headers }), Math.max(800, probeTimeoutMs), { status: 0 })
  } catch {
    return { ok: false, reason: '音频地址探测失败' }
  }
  if (probe.status !== 200 && probe.status !== 206) {
    return { ok: false, reason: `音频地址不可用（HTTP ${probe.status || '超时'}）` }
  }
  const contentType = String(probe.contentType || '').toLowerCase()
  if (contentType && (contentType.includes('text/html') || contentType.includes('application/json') || contentType.includes('text/plain'))) {
    return { ok: false, reason: '音频地址返回了网页或文本', contentType }
  }
  if (!hasMagic(probe.bytes || new Uint8Array())) {
    return { ok: false, reason: '文件头不是有效音频，疑似广告或错误页面', contentType }
  }
  const totalBytes = parseContentRangeTotal(probe.contentRange) || Number(probe.contentLength || 0) || 0
  const expectedSec = track.duration && track.duration > 0 ? track.duration / 1000 : 0
  if (totalBytes > 0 && expectedSec > 0) {
    const bytesPerSec = totalBytes / expectedSec
    if (bytesPerSec < 5000) {
      return { ok: false, reason: '文件过小，疑似试听片段或广告音频', contentType, totalBytes }
    }
  }
  const durationSec = estimateAudioDuration(probe.bytes, totalBytes) || undefined
  if (durationSec && expectedSec > 0) {
    // 原来的 75%/40% 阈值过于宽松，会把 120s 试听片段/错歌当成完整歌曲下载（例如 157s 的 QQ 曲目）。
    // 正常同曲时长偏差通常在 ±2% 内；这里收紧到 88%（且绝对差 >8s）以及 +30%（且绝对差 >20s）。
    if (durationSec < expectedSec * 0.88 && expectedSec - durationSec > 8) {
      return { ok: false, reason: '音频时长明显短于歌曲，疑似试听/片段', contentType, totalBytes, durationSec }
    }
    if (durationSec > expectedSec * 1.3 && durationSec - expectedSec > 20) {
      return { ok: false, reason: '音频时长与歌曲信息不符', contentType, totalBytes, durationSec }
    }
  }
  return { ok: true, contentType, totalBytes, durationSec }
}

export class MusicFreeService {
  private axios: any
  private index: MusicFreePluginInfo[] | null = null
  private plugins = new Map<string, LoadedPlugin>()
  private loadingPlugins = new Map<string, Promise<LoadedPlugin | null>>()
  private mediaCache = new Map<string, { expiresAt: number; value: MusicFreeMediaResult | null }>()
  private indexUrl: string

  constructor(
    private adapter: MusicFreeAdapter,
    options: { indexUrl?: string; storage?: MusicFreeStorage } = {}
  ) {
    this.axios = createAxiosShim(adapter)
    this.indexUrl = options.indexUrl || MUSICFREE_INDEX_URL
    this.storage = options.storage
  }

  private storage?: MusicFreeStorage
  private searchCache = new Map<string, { expiresAt: number; tracks: Track[] }>()
  private searchInflight = new Map<string, Promise<Track[]>>()
  private lastSearchErrors: Record<string, string> = {}
  private pluginDebug: Record<string, string> = {}

  getDiagnostics(): Record<string, any> {
    return {
      errors: { ...this.lastSearchErrors },
      pluginDebug: { ...this.pluginDebug },
      loadingPlugins: [...this.loadingPlugins.keys()],
      platforms: (this.index || []).map((p) => p.platform),
      plugins: [...this.plugins.keys()]
    }
  }

  setIndexUrl(url: string): void {
    const next = (url || MUSICFREE_INDEX_URL).trim()
    if (next && next !== this.indexUrl) {
      this.indexUrl = next
      this.index = null
      this.plugins.clear()
      this.mediaCache.clear()
      this.searchCache.clear()
      this.searchInflight.clear()
    }
  }

  private mergeWithBuiltin(list: MusicFreePluginInfo[]): MusicFreePluginInfo[] {
    const builtin = MUSICFREE_BUILTIN_INDEX as MusicFreePluginInfo[]
    const seen = new Set(builtin.map((p) => p.platform))
    const extra = (Array.isArray(list) ? list : []).filter((p) => p && p.platform && !seen.has(p.platform))
    return [...builtin, ...extra]
  }

  async loadIndex(force = false): Promise<MusicFreePluginInfo[]> {
    if (this.index && !force) return this.index
    if (!force) {
      let cached: MusicFreePluginInfo[] | null = null
      try {
        const raw = await this.storage?.get('mf:index')
        if (raw) {
          const list = JSON.parse(raw)
          if (Array.isArray(list) && list.length) cached = list
        }
      } catch {
        cached = null
      }
      this.index = this.mergeWithBuiltin(cached || [])
      this.refreshIndex().catch(() => undefined)
      return this.index
    }
    return this.refreshIndex()
  }

  private parseIndexResponse(text: string): MusicFreePluginInfo[] {
    try {
      const data = JSON.parse(text)
      const rawList: any[] = Array.isArray(data?.plugins) ? data.plugins : []
      return rawList
        .map((p) => {
          const platform = String(p?.platform || p?.name || '').trim()
          const pluginUrl = String(p?.url || '').trim()
          if (!platform || !pluginUrl) return null
          return {
            name: String(p?.name || platform),
            platform,
            version: p?.version ? String(p.version) : undefined,
            file: String(p?.file || pluginUrl.split('/').pop() || ''),
            url: pluginUrl,
            description: p?.description ? String(p.description) : undefined
          } as MusicFreePluginInfo
        })
        .filter((p): p is MusicFreePluginInfo =>
          Boolean(p && !p.platform.includes('听书') && !String(p.file || '').includes('kwting'))
        )
        .sort((a, b) => platformOrder(a.platform) - platformOrder(b.platform))
    } catch {
      return []
    }
  }

  private fetchIndexFromUrl(url: string): Promise<MusicFreePluginInfo[]> {
    return this.adapter
      .request({ url, method: 'GET', timeout: 5000 })
      .then((res) => {
        if (res.status < 200 || res.status >= 300) return []
        return this.parseIndexResponse(res.text)
      })
      .catch(() => [] as MusicFreePluginInfo[])
  }

  private refreshIndex(): Promise<MusicFreePluginInfo[]> {
    const pending = (this as any)._indexRefresh as Promise<MusicFreePluginInfo[]> | undefined
    if (pending) return pending
    const task = new Promise<MusicFreePluginInfo[]>((resolve, reject) => {
      const urls = [this.indexUrl, ...MUSICFREE_FALLBACK_INDEXES].filter(
        (u, i, arr) => Boolean(u) && arr.indexOf(u) === i
      )
      let pendingCount = urls.length
      let settled = false
      const finishWithCache = async () => {
        if (settled) return
        try {
          const cached = await this.storage?.get('mf:index')
          if (cached) {
            const list = JSON.parse(cached)
            if (Array.isArray(list) && list.length) {
              if (!settled) {
                settled = true
                const merged = this.mergeWithBuiltin(list)
                this.index = merged
                resolve(merged)
              }
              return
            }
          }
        } catch {
          // ignore
        }
        if (!settled) {
          settled = true
          this.index = this.mergeWithBuiltin([])
          resolve(this.index)
        }
      }
      for (const url of urls) {
        this.fetchIndexFromUrl(url)
          .then(async (filtered) => {
            if (settled) return
            if (filtered.length) {
              settled = true
              const merged = this.mergeWithBuiltin(filtered)
              this.index = merged
              try {
                await this.storage?.set('mf:index', JSON.stringify(merged))
              } catch {
                // ignore storage errors
              }
              resolve(merged)
              return
            }
            pendingCount -= 1
            if (pendingCount <= 0) await finishWithCache()
          })
          .catch(async () => {
            pendingCount -= 1
            if (pendingCount <= 0) await finishWithCache()
          })
      }
      setTimeout(() => {
        if (!settled) finishWithCache().catch(() => undefined)
      }, 7000)
    })
    ;(this as any)._indexRefresh = task
    task.finally(() => {
      if ((this as any)._indexRefresh === task) (this as any)._indexRefresh = undefined
    }).catch(() => undefined)
    return task
  }

  async getPlugin(platform: string): Promise<LoadedPlugin | null> {
    const ready = this.plugins.get(platform)
    if (ready) return ready
    const running = this.loadingPlugins.get(platform)
    if (running) return running
    const promise = this.loadPlugin(platform)
      .then((plugin) => {
        if (plugin) this.plugins.set(platform, plugin)
        return plugin
      })
      .finally(() => this.loadingPlugins.delete(platform))
    this.loadingPlugins.set(platform, promise)
    return promise
  }

  private buildPlugin(info: MusicFreePluginInfo, code: string): LoadedPlugin | null {
    try {
      const module: any = { exports: {} }
      const requireShim = (name: string) => {
        if (name === 'axios') return this.axios
        if (name === 'crypto-js') return CryptoJS
        throw new Error(`MusicFree 插件依赖不支持：${name}`)
      }
      const fn = new Function('module', 'exports', 'require', 'global', 'globalThis', 'Buffer', 'process', code)
      fn(
        module,
        module.exports,
        requireShim,
        globalThis,
        globalThis,
        undefined,
        { env: {}, version: '', platform: 'browser', nextTick: (cb: () => void) => setTimeout(cb, 0) }
      )
      const api = module.exports?.default || module.exports
      if (!api || typeof api.search !== 'function') {
        this.pluginDebug[info.platform] = 'no-api'
        return null
      }
      return { ...info, api }
    } catch (err: any) {
      this.pluginDebug[info.platform] = `build:${String(err?.message || err)}`
      return null
    }
  }

  private fetchPluginCode(info: MusicFreePluginInfo): Promise<string> {
    const candidates = pluginUrlCandidates(info)
    return new Promise<string>((resolve) => {
      let pendingCount = candidates.length
      let settled = false
      const finish = (code: string) => {
        if (settled) return
        settled = true
        if (code) {
          Promise.resolve(this.storage?.set(`mf:plugin:${info.platform}`, code))
            .catch(() => undefined)
            .then(() => resolve(code))
          return
        }
        resolve('')
      }
      for (const url of candidates) {
        this.adapter
          .request({ url, method: 'GET', timeout: 8000 })
          .then((res) => {
            if (res.status >= 200 && res.status < 300 && res.text && res.text.length > 40) {
              finish(res.text)
              return
            }
            pendingCount -= 1
            if (pendingCount <= 0) finish('')
          })
          .catch(() => {
            pendingCount -= 1
            if (pendingCount <= 0) finish('')
          })
      }
      setTimeout(() => finish(''), 8500)
    })
  }

  private async loadPlugin(platform: string): Promise<LoadedPlugin | null> {
    const builtinCode = MUSICFREE_BUILTIN_PLUGINS[platform]
    if (builtinCode) {
      const list = await this.loadIndex().catch(() => [] as MusicFreePluginInfo[])
      const info = list.find((p) => p.platform === platform) || MUSICFREE_BUILTIN_INDEX.find((p) => p.platform === platform)
      if (info) {
        const built = this.buildPlugin(info as MusicFreePluginInfo, builtinCode)
        if (built) {
          this.pluginDebug[platform] = 'builtin-ok'
          return built
        }
        this.pluginDebug[platform] = this.pluginDebug[platform] || 'builtin-null'
      } else {
        this.pluginDebug[platform] = 'no-info'
      }
    } else {
      this.pluginDebug[platform] = 'no-builtin-code'
    }
    const list = await this.loadIndex().catch(() => [] as MusicFreePluginInfo[])
    const info = list.find((p) => p.platform === platform)
    if (!info) return null
    let cached = ''
    try {
      cached = (await this.storage?.get(`mf:plugin:${platform}`)) || ''
    } catch {
      cached = ''
    }
    if (cached) {
      const built = this.buildPlugin(info, cached)
      if (built) {
        this.fetchPluginCode(info)
          .then((fresh) => {
            if (!fresh || fresh === cached) return
            const rebuilt = this.buildPlugin(info, fresh)
            if (rebuilt) this.plugins.set(platform, rebuilt)
          })
          .catch(() => undefined)
        return built
      }
    }
    const code = await this.fetchPluginCode(info)
    if (!code) return null
    return this.buildPlugin(info, code)
  }

  async warmup(platforms?: string[]): Promise<void> {
    try {
      const list = await this.loadIndex()
      const targets = list.filter((p) => !platforms || platforms.includes(p.platform))
      await Promise.all(targets.map((p) => this.getPlugin(p.platform).catch(() => null)))
    } catch {
      // best effort
    }
  }

  /**
   * 下载/播放跨源回退专用的快速平台列表：只包含内置、快速、已验证可用的音源平台，
   * 排除 QQ 等慢插件与外部未知插件，避免任一慢源把完整搜索拖到超时。
   */
  getFallbackSearchPlatforms(): string[] {
    return MUSICFREE_BUILTIN_INDEX.map((p) => p.platform).filter((p) => !isSlowMusicFreePlatform(p))
  }

  async search(keyword: string, limit = 24, platforms?: string[], complete = false): Promise<Track[]> {
    const q = (keyword || '').trim()
    if (!q) return []
    const key = `${normalize(q)}|${platforms && platforms.length ? [...platforms].sort().join(',') : '*'}|${complete ? 'full' : 'fast'}`
    const cached = this.searchCache.get(key)
    if (cached && cached.expiresAt > Date.now()) return cached.tracks.slice(0, limit)
    const running = this.searchInflight.get(key)
    if (running) return (await running).slice(0, limit)
    const task = this.runSearch(q, platforms, complete)
    this.searchInflight.set(key, task)
    try {
      const tracks = await task
      if (tracks.length) {
        this.searchCache.set(key, { expiresAt: Date.now() + 30_000, tracks })
        if (this.searchCache.size > 40) {
          const first = this.searchCache.keys().next().value
          if (first) this.searchCache.delete(first)
        }
      }
      return tracks.slice(0, limit)
    } finally {
      if (this.searchInflight.get(key) === task) this.searchInflight.delete(key)
    }
  }

  private async runSearch(q: string, platforms?: string[], complete = false): Promise<Track[]> {
    this.lastSearchErrors = {}
    const list = await this.loadIndex()
    const targets = list.filter((p) => !platforms || platforms.includes(p.platform))
    if (!targets.length) return []
    const collected: Track[][] = targets.map(() => [])
    const mergedResults = await new Promise<Track[][]>((resolve) => {
      let settled = false
      let pending = targets.length
      let graceTimer: ReturnType<typeof setTimeout> | null = null
      let softTimer: ReturnType<typeof setTimeout> | null = null
      let hardTimer: ReturnType<typeof setTimeout> | null = null
      const finish = () => {
        if (settled) return
        settled = true
        if (graceTimer) clearTimeout(graceTimer)
        if (softTimer) clearTimeout(softTimer)
        if (hardTimer) clearTimeout(hardTimer)
        resolve(collected)
      }
      const scheduleGrace = (ms = 350) => {
        if (settled || graceTimer) return
        graceTimer = setTimeout(finish, ms)
      }
      const check = () => {
        if (settled) return
        if (pending <= 0) {
          finish()
          return
        }
        if (!complete && collected.some((list) => list.length > 0)) scheduleGrace(350)
      }
      // 界面搜索保持“任一源先返回就快速收尾”；下载/播放回退使用 complete 模式，
      // 必须等所有快速平台返回（或到软超时），否则 QQ 搜索最快会截断酷我/酷狗的正确结果。
      if (!complete) {
        softTimer = setTimeout(() => {
          if (settled) return
          if (collected.some((list) => list.length > 0)) finish()
        }, 3800)
      } else {
        softTimer = setTimeout(() => {
          if (settled) return
          if (collected.some((list) => list.length > 0)) finish()
        }, 5500)
      }
      hardTimer = setTimeout(finish, complete ? 9000 : 7500)
      targets.forEach((info, index) => {
        const run = async (): Promise<Track[]> => {
          const plugin = await withTimeout(
            this.getPlugin(info.platform).catch((err) => {
              this.lastSearchErrors[info.platform] = `load:${String(err?.message || err)}`
              return null
            }),
            4000,
            null
          )
          if (!plugin) {
            if (!this.lastSearchErrors[info.platform]) this.lastSearchErrors[info.platform] = 'plugin-null'
            return []
          }
          let res: any = null
          try {
            res = await withTimeout(Promise.resolve().then(() => plugin.api.search(q, 1, 'music')), 11000, null)
          } catch (err: any) {
            this.lastSearchErrors[info.platform] = `search:${String(err?.message || err)}`
            return []
          }
          if (res === null) {
            this.lastSearchErrors[info.platform] = 'search-timeout'
            return []
          }
          if (!Array.isArray(res?.data)) {
            this.lastSearchErrors[info.platform] = `no-data:${JSON.stringify(res).slice(0, 100)}`
            return []
          }
          const items: any[] = res.data
          const out: Track[] = []
          for (const item of items) {
            if (!item || item.id === undefined || item.id === null) continue
            const title = String(item.title || '').trim()
            if (!title) continue
            const artists = splitArtists(item.artist)
            const durationSec = Number(item.duration || 0)
            out.push({
              id: `mf:${info.platform}:${item.id}`,
              name: title,
              artist: artists.length ? artists : ['未知歌手'],
              album: String(item.album || '').trim(),
              pic: item.artwork || item.pic || null,
              source: 'musicfree',
              url_id: String(item.id),
              lyric_id: String(item.id),
              duration: durationSec > 0 ? Math.round(durationSec * 1000) : 0,
              fee: 0,
              mfPlatform: info.platform,
              mfId: String(item.id),
              mfRaw: item
            })
          }
          return out
        }
        run()
          .then((out) => {
            collected[index] = out
            pending--
            check()
          })
          .catch(() => {
            pending--
            check()
          })
      })
      setTimeout(finish, 13000)
    })
    const results = mergedResults
    const hitCounts = new Map<string, number>()
    for (const listTracks of results) {
      const platformKeys = new Set<string>()
      for (const track of listTracks) {
        platformKeys.add(`${normalize(track.name)}|${normalize(track.artist[0] || '')}`)
      }
      for (const key of platformKeys) hitCounts.set(key, (hitCounts.get(key) || 0) + 1)
    }
    const seenGroups: Array<{ base: string; durations: number[] }> = []
    const merged: Track[] = []
    for (const listTracks of results) {
      for (const track of listTracks) {
        const base = `${normalize(track.name)}|${normalize(track.artist[0] || '')}`
        const rawDur = Number(track.duration || 0)
        const durSec = rawDur > 0 ? Math.round(rawDur / 1000) : 0
        // 歌名+首位歌手相同但时长差 >3 秒的通常是不同版本（原版/串烧/热歌版），不能互相吞掉；
        // 之前只按「歌名|歌手」去重导致酷狗 157s 的正确版本被 205s 的同名版本挤掉。
        const dup = seenGroups.find(
          (g) =>
            g.base === base &&
            (durSec === 0 ||
              g.durations.length === 0 ||
              g.durations.some((d) => Math.abs(d - durSec) <= 3))
        )
        if (dup) {
          if (durSec > 0) dup.durations.push(durSec)
          continue
        }
        const durations = durSec > 0 ? [durSec] : []
        seenGroups.push({ base, durations })
        track.popularity = hitCounts.get(base) || 1
        merged.push(track)
      }
    }
    const sourceOrder = new Map<string, number>()
    merged.forEach((track, index) => {
      const key = `${track.source}:${track.id}`
      if (!sourceOrder.has(key)) sourceOrder.set(key, index)
    })
    return rankTracks(merged, q, { sourceOrder })
  }

  private rawItem(track: Track): any {
    if (track.mfRaw && typeof track.mfRaw === 'object') return track.mfRaw
    return {
      id: track.mfId || track.id,
      title: track.name,
      artist: (track.artist || []).join(' / '),
      album: track.album || '',
      duration: track.duration ? track.duration / 1000 : 0,
      artwork: track.pic || ''
    }
  }

  async resolveMedia(
    track: Track,
    br = 320,
    forceRefresh = false,
    shouldAbort?: () => boolean
  ): Promise<MusicFreeMediaResult | null> {
    if (!track.mfPlatform) return null
    if (shouldAbort?.()) return null
    const key = `${track.mfPlatform}:${track.mfId || track.id}:${br}`
    if (!forceRefresh) {
      const hit = this.mediaCache.get(key)
      if (hit && hit.expiresAt > Date.now()) return hit.value
    }
    const plugin = await this.getPlugin(track.mfPlatform).catch(() => null)
    if (!plugin || typeof plugin.api.getMediaSource !== 'function') return null
    const raw = this.rawItem(track)
    const supported: string[] = Array.isArray(plugin.api.supportedQualities) && plugin.api.supportedQualities.length
      ? plugin.api.supportedQualities
      : ['low', 'standard', 'high', 'super']
    const desired = br >= 740 ? ['super', 'high', 'standard', 'low'] : br >= 192 ? ['high', 'standard', 'low'] : ['standard', 'low']
    const qualities = desired.filter((q) => supported.includes(q))
    let lastReason = ''
    // 单个 MusicFree 音源必须有明确时间预算：慢插件/慢探测不能把整次播放或下载拖到超时。
    const deadline = Date.now() + 8000
    for (const quality of qualities) {
      if (shouldAbort?.()) break
      const remaining = deadline - Date.now()
      if (remaining < 1000) break
      try {
        const media: any = await withTimeout(
          Promise.resolve().then(() => plugin.api.getMediaSource(raw, quality)),
          Math.min(5200, remaining),
          null
        )
        if (shouldAbort?.()) break
        if (!media || Date.now() >= deadline) continue
        const url = String(media?.url || '').trim()
        if (!url) continue
        if (media?.trial || media?.isTrial || media?.is_trial) continue
        let mediaHeaders: Record<string, string> | undefined
        if (media?.headers && typeof media.headers === 'object') {
          const clean: Record<string, string> = {}
          for (const [key, value] of Object.entries(media.headers)) {
            if (typeof value === 'string' && key) clean[key] = value
          }
          if (Object.keys(clean).length) mediaHeaders = clean
        }
        const probeBudget = Math.max(1000, Math.min(3500, deadline - Date.now()))
        const validation = await validateAudioUrl(this.adapter, url, track, mediaHeaders, probeBudget)
        if (!validation.ok) {
          lastReason = validation.reason || '音频校验未通过'
          continue
        }
        // 以插件实际返回的音质为准：插件降档（如酷狗移动端只给 128k）时不能冒充请求档位。
        const returnedQuality = String(media?.quality || quality || '').trim().toLowerCase()
        const effectiveQuality =
          returnedQuality === 'super' || returnedQuality.includes('lossless') || returnedQuality === '无损'
            ? 'super'
            : returnedQuality === 'low' || returnedQuality === 'standard' || returnedQuality === '128' || returnedQuality === '标准'
              ? 'standard'
              : returnedQuality === 'high' || returnedQuality === '320' || returnedQuality === '极高'
                ? 'high'
                : quality
        const actualBr = effectiveQuality === 'super' ? 740 : effectiveQuality === 'standard' ? 128 : 320
        const lowerUrl = url.toLowerCase()
        const actualType =
          effectiveQuality === 'super' || lowerUrl.includes('.flac')
            ? 'flac'
            : lowerUrl.includes('.m4a') || lowerUrl.includes('.mp4')
              ? 'm4a'
              : 'mp3'
        const result: MusicFreeMediaResult = {
          url,
          br: actualBr,
          quality: effectiveQuality === 'super' ? '无损' : actualBr >= 320 ? '极高' : '标准',
          type: actualType,
          size: validation.totalBytes,
          headers: mediaHeaders,
          validation
        }
        this.mediaCache.set(key, { expiresAt: Date.now() + 5 * 60_000, value: result })
        return result
      } catch {
        continue
      }
    }
    // 不写入失败负缓存：批量下载并发失败后，用户立即重试或其它批次不应被几十秒内直接拒绝。
    if (lastReason) {
      // reason retained for callers through null; detailed error is surfaced by validation logs if needed
    }
    return null
  }

  /** 复用当前播放刚解析/缓存过的 MusicFree 直链（任意音质），避免播放成功但下载强制刷新失败。 */
  peekCachedMedia(track: Track, preferredBr?: number): MusicFreeMediaResult | null {
    if (!track.mfPlatform) return null
    const id = String(track.mfId || track.id || '')
    if (!id) return null
    const prefix = `${track.mfPlatform}:${id}:`
    const now = Date.now()
    let best: MusicFreeMediaResult | null = null
    for (const [key, entry] of this.mediaCache) {
      if (!key.startsWith(prefix)) continue
      if (!entry.value || entry.expiresAt <= now + 20_000) continue
      const value = entry.value
      if (!best) {
        best = value
        continue
      }
      if (preferredBr && value.br === preferredBr && best.br !== preferredBr) best = value
      else if ((!preferredBr || value.br !== preferredBr) && value.br > best.br) best = value
    }
    return best
  }

  /**
   * QQ 音乐直链快速通道：vkeys 已失效（2027-01 实测长期超时/无数据），改为多后端救援链：
   * ① 回响 QQ 解析（实测 14/14 首 0.1~1.1s 出 320kbps AAC 直链）→ ② QQ 官方 vkey（免费曲 128k mp3）
   * → ③ cyapi 聚合 → ④ 长青直连。每个后端有独立超时与连续失败冷却，正常情况不到 1 秒即可出链。
   */
  async resolveQqFast(
    track: Track,
    br = 320,
    shouldAbort?: () => boolean
  ): Promise<MusicFreeMediaResult | null> {
    if (shouldAbort?.()) return null
    const mid = String(track.mfId || track.url_id || '').trim()
    if (!mid) return null
    const key = `${SLOW_MUSICFREE_PLATFORM}:${mid}:fast:${br}`
    const cached = this.mediaCache.get(key)
    if (cached && cached.expiresAt > Date.now() && cached.value) return cached.value
    const ua =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
    const headers: Record<string, string> = { Referer: 'https://y.qq.com/', 'User-Agent': ua }
    const trialPattern = /\/RS\d{2}[0-9A-Za-z]+\.(?:mp3|flac|m4a|aac)/i
    const deadline = Date.now() + 12_000
    const budget = (max: number) => Math.min(max, Math.max(800, deadline - Date.now()))
    const isReady = (name: string) => (qqBackendCooldown.get(name) || 0) <= Date.now()
    const noteNetworkFail = (name: string) => {
      const streak = (qqBackendFailStreak.get(name) || 0) + 1
      qqBackendFailStreak.set(name, streak)
      if (streak >= 2) qqBackendCooldown.set(name, Date.now() + 45_000)
    }
    const noteOk = (name: string) => {
      qqBackendFailStreak.delete(name)
      qqBackendCooldown.delete(name)
    }

    const accept = async (
      rawUrl: string,
      opts: { backend: string; br?: number; headerOverride?: Record<string, string>; artwork?: string }
    ): Promise<MusicFreeMediaResult | null> => {
      const url = String(rawUrl || '').trim()
      if (!/^https?:\/\//i.test(url) || trialPattern.test(url)) return null
      const remaining = deadline - Date.now()
      if (remaining < 700 || shouldAbort?.()) return null
      const validation = await validateAudioUrl(
        this.adapter,
        url,
        { duration: track.duration },
        { ...headers, ...(opts.headerOverride || {}) },
        Math.min(3200, remaining)
      )
      if (!validation.ok) {
        if (validation.durationSec && validation.reason && validation.reason.includes('时长')) {
          qqRejectedBackend.set(`${opts.backend}:${mid}`, Date.now() + 10 * 60_000)
        }
        return null
      }
      const expectedSec = track.duration && track.duration > 0 ? track.duration / 1000 : 0
      const measuredBr =
        validation.totalBytes && expectedSec > 0
          ? Math.round((validation.totalBytes * 8) / expectedSec / 1000)
          : 0
      let actualBr = opts.br || 0
      if (!actualBr && measuredBr) {
        actualBr = measuredBr >= 256 ? 320 : measuredBr >= 160 ? 192 : 128
      }
      if (!actualBr) actualBr = 128
      actualBr = actualBr >= 740 ? 740 : actualBr >= 256 ? 320 : actualBr >= 160 ? 192 : 128
      const lower = url.toLowerCase()
      const type = /\.flac(?:\?|$)/i.test(lower)
        ? 'flac'
        : lower.includes('.m4a') || lower.includes('.mp4')
          ? 'm4a'
          : lower.includes('.aac')
            ? 'aac'
            : 'mp3'
      const media: MusicFreeMediaResult = {
        url,
        br: actualBr,
        quality: actualBr >= 740 ? '无损' : actualBr >= 192 ? '极高' : '标准',
        type,
        size: validation.totalBytes,
        headers,
        artwork: opts.artwork || undefined,
        validation
      }
      noteOk(opts.backend)
      this.mediaCache.set(key, { expiresAt: Date.now() + 5 * 60_000, value: media })
      return media
    }

    // ③ cyapi 按需提前启动：回响成功时完全不请求；只有回响缺失/被校验拒绝时才在后台并行拉取，
    // 这样 120s 试听片段被拒后，cyapi 的完整版本已在准备或已就绪，不必再串行等 1~7 秒。
    let cyapiProbePromise: Promise<{ rawUrl: string; artwork?: string } | null> | null = null
    const startCyapiProbe = (): Promise<{ rawUrl: string; artwork?: string } | null> => {
      if (cyapiProbePromise) return cyapiProbePromise
      if (!isReady('cyapi') || shouldAbort?.()) {
        cyapiProbePromise = Promise.resolve(null)
        return cyapiProbePromise
      }
      cyapiProbePromise = (async () => {
        try {
          const res = await withTimeout(
            this.adapter.request({
              url: `https://cyapi.top/API/qq_music.php?apikey=1ffdf5733f5d538760e63d7e46ba17438d9f7b9dfc18c51be1109386fd74c3a1&type=json&mid=${encodeURIComponent(mid)}`,
              method: 'GET',
              headers: { ...headers, Accept: 'application/json' },
              timeout: budget(7200)
            }),
            budget(7600),
            null
          )
          if (!res || res.status < 200 || res.status >= 300) {
            noteNetworkFail('cyapi')
            return null
          }
          let body: any = null
          try {
            body = JSON.parse(res.text || '')
          } catch {
            body = null
          }
          const rawUrl = String(body?.url || '').trim()
          if (!rawUrl) return null
          const cover =
            typeof body?.cover === 'string'
              ? body.cover
              : body?.cover?.large || body?.cover?.medium || body?.cover?.small || ''
          return { rawUrl, artwork: String(cover || '').trim() || undefined }
        } catch {
          noteNetworkFail('cyapi')
          return null
        }
      })()
      return cyapiProbePromise
    }

    // ① 回响 QQ 解析（首选：速度快、音质高，单曲直接按 songmid 取 320k AAC）
    if (
      isReady('xunhui') &&
      (qqRejectedBackend.get(`xunhui:${mid}`) || 0) <= Date.now() &&
      !shouldAbort?.() &&
      deadline - Date.now() > 800
    ) {
      try {
        const res = await withTimeout(
          this.adapter.request({
            url: `https://api.xunhuisi.store/API/QQMusic/Song.php?mid=${encodeURIComponent(mid)}&type=json`,
            method: 'GET',
            headers: { ...headers, Accept: 'application/json' },
            timeout: budget(4200)
          }),
          budget(4500),
          null
        )
        if (!res) {
          noteNetworkFail('xunhui')
        } else if (res.status < 200 || res.status >= 300) {
          noteNetworkFail('xunhui')
        } else {
          let body: any = null
          try {
            body = JSON.parse(res.text || '')
          } catch {
            body = null
          }
          const rawUrl = String(body?.music_url || '').trim()
          if (body && Number(body?.code ?? 200) === 200 && rawUrl) {
            const qMatch = /(\d+)\s*kbps/i.exec(String(body?.quality || ''))
            const hintRaw = qMatch ? Number(qMatch[1]) : 0
            const hintBr = hintRaw >= 256 ? 320 : hintRaw >= 160 ? 192 : hintRaw >= 64 ? 128 : undefined
            const media = await accept(rawUrl, {
              backend: 'xunhui',
              br: hintBr,
              artwork: String(body?.cover || '').trim() || undefined
            })
            if (media) return media
          }
        }
      } catch {
        noteNetworkFail('xunhui')
      }
    }

    // ② QQ 官方 vkey（无需第三方；对免费曲 M500 规格可匿名取 128k mp3）
    if (isReady('official') && !shouldAbort?.() && deadline - Date.now() > 800) {
      try {
        const filename = `M500${mid}.mp3`
        const payload = {
          req_0: {
            module: 'vkey.GetVkeyServer',
            method: 'CgiGetVkey',
            param: {
              guid: '10000',
              songmid: [mid],
              songtype: [0],
              uin: '0',
              loginflag: 1,
              platform: '20',
              filename: [filename]
            }
          },
          comm: { uin: 0, format: 'json', ct: 24, cv: 0 }
        }
        const res = await withTimeout(
          this.adapter.request({
            url: 'https://u.y.qq.com/cgi-bin/musicu.fcg?format=json',
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            timeout: budget(3000)
          }),
          budget(3300),
          null
        )
        if (!res) {
          noteNetworkFail('official')
        } else if (res.status < 200 || res.status >= 300) {
          noteNetworkFail('official')
        } else {
          let body: any = null
          try {
            body = JSON.parse(res.text || '')
          } catch {
            body = null
          }
          const data = body?.req_0?.data
          const purl = String(data?.midurlinfo?.[0]?.purl || '').trim()
          if (purl) {
            const sip =
              Array.isArray(data?.sip) && data.sip[0]
                ? String(data.sip[0])
                : 'https://dl.stream.qqmusic.qq.com/'
            const url = `${sip.endsWith('/') ? sip : `${sip}/`}${purl.replace(/^\//, '')}`
            const media = await accept(url, { backend: 'official', br: 128 })
            if (media) return media
          }
        }
      } catch {
        noteNetworkFail('official')
      }
    }

    // ③ cyapi 聚合 QQ 解析（回响与官方 vkey 都失败后启动；已对 120s 试听/错歌做时长校验）
    if (!shouldAbort?.()) {
      const cyapiHit = await startCyapiProbe()
      if (cyapiHit?.rawUrl) {
        const media = await accept(cyapiHit.rawUrl, { backend: 'cyapi', artwork: cyapiHit.artwork })
        if (media) return media
      }
    }

    // ④ 长青直连（最终兜底：直接返回音频字节流）
    if (isReady('changqing') && !shouldAbort?.() && deadline - Date.now() > 700) {
      try {
        const url = `http://175.27.166.236/kgqq1/qq.php?type=mp3&id=${encodeURIComponent(mid)}`
        const media = await accept(url, { backend: 'changqing', br: 128 })
        if (media) return media
      } catch {
        noteNetworkFail('changqing')
      }
    }
    return null
  }

  async getLyric(track: Track): Promise<{ lyric: string; tlyric: string }> {
    if (!track.mfPlatform) return { lyric: '', tlyric: '' }
    const plugin = await this.getPlugin(track.mfPlatform).catch(() => null)
    if (!plugin || typeof plugin.api.getLyric !== 'function') return { lyric: '', tlyric: '' }
    try {
      const res: any = await withTimeout(
        Promise.resolve().then(() => plugin.api.getLyric(this.rawItem(track))),
        7000,
        null
      )
      if (!res) return { lyric: '', tlyric: '' }
      if (typeof res === 'string') return { lyric: res, tlyric: '' }
      return {
        lyric: String(res.lyric || res.rawLrc || res.lrc || ''),
        tlyric: String(res.tlyric || res.translation || '')
      }
    } catch {
      return { lyric: '', tlyric: '' }
    }
  }
}
