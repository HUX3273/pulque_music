import { describe, expect, it } from 'vitest'
import {
  MUSICFREE_FALLBACK_INDEXES,
  MusicFreeService,
  validateAudioUrl,
  type MusicFreeAdapter
} from '@shared/musicfree'

function mp3Header(bitrateIndex = 14): Uint8Array {
  const bytes = new Uint8Array(128)
  bytes.set([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], 0)
  bytes.set([0xff, 0xfb, (bitrateIndex << 4) | 0x00, 0x00], 10)
  return bytes
}

function adapter(overrides: Partial<MusicFreeAdapter> = {}): MusicFreeAdapter {
  return {
    request: async () => ({ status: 404, text: '', headers: {} }),
    probeAudio: async () => ({ status: 0 }),
    ...overrides
  }
}

describe('MusicFree 音频校验', () => {
  it('拒绝网页/文本响应与无音频文件头的内容', async () => {
    const html = await validateAudioUrl(
      adapter({ probeAudio: async () => ({ status: 200, contentType: 'text/html', bytes: new TextEncoder().encode('<html>ad</html>') }) }),
      'https://example.com/a.mp3',
      { duration: 269000 }
    )
    expect(html.ok).toBe(false)
    const badMagic = await validateAudioUrl(
      adapter({ probeAudio: async () => ({ status: 200, contentType: 'audio/mpeg', bytes: new TextEncoder().encode('not audio at all') }) }),
      'https://example.com/a.mp3',
      { duration: 269000 }
    )
    expect(badMagic.ok).toBe(false)
  })

  it('拒绝大小与时长明显不匹配的试听片段', async () => {
    const result = await validateAudioUrl(
      adapter({
        probeAudio: async () => ({
          status: 206,
          contentType: 'audio/mpeg',
          contentRange: 'bytes 0-8191/329734',
          bytes: mp3Header()
        })
      }),
      'https://example.com/clip.mp3',
      { duration: 269000 }
    )
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('试听')
  })

  it('接受完整 320K MP3 并透传请求头', async () => {
    let seenHeaders: Record<string, string> | undefined
    const result = await validateAudioUrl(
      adapter({
        probeAudio: async ({ headers }) => {
          seenHeaders = headers
          return {
            status: 206,
            contentType: 'audio/mpeg',
            contentRange: 'bytes 0-8191/10792943',
            bytes: mp3Header()
          }
        }
      }),
      'https://example.com/full.mp3',
      { duration: 269000 },
      { Referer: 'https://music.163.com/' }
    )
    expect(result.ok).toBe(true)
    expect(result.totalBytes).toBe(10792943)
    expect(seenHeaders).toEqual({ Referer: 'https://music.163.com/' })
  })
})

describe('MusicFree 运行时', () => {
  it('主订阅失败时回退到备用订阅并按 music 类型搜索', async () => {
    const pluginCode = `module.exports = {
      platform: '拾光·酷我',
      supportedQualities: ['standard'],
      async search(q, page, type) {
        if (type !== 'music') return { isEnd: true, data: [] }
        return { isEnd: true, data: [
          { id: '2', title: '晴天+演唱会', artist: '周杰伦', duration: 268 },
          { id: '1', title: '晴天', artist: '周杰伦', duration: 269 },
          { id: '3', title: '晴天', artist: '周杰伦', duration: 269 }
        ] }
      },
      async getMediaSource() { return { url: 'https://example.com/full.mp3', headers: { Referer: 'https://music.163.com/' } } }
    }`
    const svc = new MusicFreeService(
      adapter({
        request: async (req) => {
          if (req.url.includes('index.json')) return { status: 503, text: '', headers: {} }
          if (req.url === MUSICFREE_FALLBACK_INDEXES[0]) {
            return {
              status: 200,
              text: JSON.stringify({ plugins: [{ name: '拾光·酷我', url: 'https://example.com/kw.js' }] }),
              headers: {}
            }
          }
          if (req.url === 'https://example.com/kw.js') return { status: 200, text: pluginCode, headers: {} }
          return { status: 404, text: '', headers: {} }
        }
      }),
      { storage: { get: () => null, set: () => undefined } }
    )
    const index = await svc.loadIndex(true)
    expect(index.length).toBeGreaterThanOrEqual(5)
    expect(index.some((p) => p.platform === '拾光·酷我')).toBe(true)
    const tracks = await svc.search('晴天 周杰伦', 5)
    expect(tracks).toHaveLength(2)
    expect(tracks[0].name).toBe('晴天')
    expect(tracks[0].source).toBe('musicfree')
    expect(tracks[0].mfPlatform).toBe('拾光·酷我')
  })
})
