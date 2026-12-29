export const FLAC_BASE = 'https://flac.music.hi.cn'
export const FLAC_PLATFORM = 'kuwo'

export type FlacFormat = 'flac' | 'mp3'

export interface FlacQualityAttempt {
  format: FlacFormat
  bitrate: string
  label: string
}

export interface FlacUrlData {
  url?: string
  format?: string
  bitrate?: number | string
  duration?: number
  songid?: string | number
}

export interface FlacExpected {
  songid: string
  durationMs?: number
  format: FlacFormat
  bitrate: string
  sizeBytes?: number
}

export function splitArtistString(input: string): string[] {
  return (input || '')
    .split(/\s*(?:&|\/|、|,|，|;|；|\||feat\.?|ft\.?)\s*/i)
    .map((s) => s.trim())
    .filter(Boolean)
}

export function parseFlacSize(input?: string | null): number | undefined {
  if (!input) return undefined
  const m = /([\d.]+)\s*(TB|GB|MB|KB|B)/i.exec(String(input))
  if (!m) return undefined
  const value = Number(m[1])
  if (!Number.isFinite(value) || value <= 0) return undefined
  const unit = m[2].toUpperCase()
  const mult = unit === 'TB' ? 1024 ** 4 : unit === 'GB' ? 1024 ** 3 : unit === 'MB' ? 1024 ** 2 : unit === 'KB' ? 1024 : 1
  return Math.round(value * mult)
}

export function flacQualityPlan(br: number): FlacQualityAttempt[] {
  if (br >= 740) {
    return [
      { format: 'flac', bitrate: '2000', label: '无损' },
      { format: 'mp3', bitrate: '320', label: '极高' },
      { format: 'mp3', bitrate: '128', label: '标准' }
    ]
  }
  if (br >= 192) {
    return [
      { format: 'mp3', bitrate: '320', label: '极高' },
      { format: 'mp3', bitrate: '128', label: '标准' }
    ]
  }
  return [
    { format: 'mp3', bitrate: '128', label: '标准' },
    { format: 'mp3', bitrate: '320', label: '极高' }
  ]
}

function idTail(value: string | number | undefined): string {
  return String(value ?? '').trim().split(':').pop() || ''
}

export function validateFlacUrlData(data: FlacUrlData | null | undefined, expected: FlacExpected): string | null {
  if (!data || typeof data !== 'object') return '接口未返回播放地址'
  const url = String(data.url || '').trim()
  if (!/^https?:\/\//i.test(url)) return '播放地址无效'
  if (data.songid !== undefined && data.songid !== null && expected.songid) {
    const got = idTail(data.songid)
    const want = idTail(expected.songid)
    if (got && want && got !== want) return '接口返回了其他歌曲的音频'
  }
  const expectedSec = expected.durationMs && expected.durationMs > 0 ? expected.durationMs / 1000 : 0
  const duration = data.duration === undefined || data.duration === null ? 0 : Number(data.duration)
  if (data.duration !== undefined && data.duration !== null) {
    if (!Number.isFinite(duration) || duration <= 0) return '音频时长无效'
    if (expectedSec > 0) {
      if (duration < Math.min(35, expectedSec * 0.65)) return '返回的是过短的试听片段'
      if (Math.abs(duration - expectedSec) > Math.max(12, expectedSec * 0.12)) return '音频时长与歌曲不匹配'
    } else if (duration < 25) {
      return '返回的是过短的试听片段'
    }
  }
  const format = String(data.format || '').toLowerCase()
  const bitrate = data.bitrate === undefined || data.bitrate === null || data.bitrate === '' ? 0 : Number(data.bitrate)
  if (expected.format === 'flac') {
    if (format !== 'flac') return '无损接口返回了非无损音频'
    if (bitrate && bitrate < 700) return '无损接口返回了低码率音频'
  } else if (expected.bitrate === '320') {
    if (format !== 'mp3') return '高品接口返回了非 MP3 音频'
    if (bitrate && bitrate < 192) return '高品接口返回了低码率音频'
  } else {
    if (format && format !== 'mp3' && format !== 'aac') return '标准接口返回了未知格式'
    if (bitrate && bitrate < 64) return '标准接口返回了异常低码率音频'
  }
  return null
}

export function flacMinBytes(expected: FlacExpected): number {
  if (expected.sizeBytes && expected.sizeBytes > 0) return Math.max(220_000, Math.floor(expected.sizeBytes * 0.5))
  const sec = expected.durationMs && expected.durationMs > 0 ? expected.durationMs / 1000 : 180
  if (expected.format === 'flac') return 800_000
  const kbps = Number(expected.bitrate) || 128
  return Math.max(120_000, Math.floor((sec * kbps * 1000) / 8 * 0.45))
}
