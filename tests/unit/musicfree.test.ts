import { describe, expect, it } from 'vitest'
import {
  MUSICFREE_FALLBACK_INDEXES,
  MusicFreeService,
  parseMp4Duration,
  validateAudioUrl,
  type MusicFreeAdapter
} from '@shared/musicfree'

function mp3Header(bitrateIndex = 14): Uint8Array {
  const bytes = new Uint8Array(128)
  bytes.set([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], 0)
  bytes.set([0xff, 0xfb, (bitrateIndex << 4) | 0x00, 0x00], 10)
  return bytes
}

function m4aHeader(durationSec: number, timescale = 44100): Uint8Array {
  const bytes = new Uint8Array(32 + 8 + 108)
  const dv = new DataView(bytes.buffer)
  const ascii = (off: number, text: string) => {
    for (let i = 0; i < text.length; i++) bytes[off + i] = text.charCodeAt(i)
  }
  dv.setUint32(0, 32)
  ascii(4, 'ftyp')
  dv.setUint32(32, 8 + 108)
  ascii(36, 'moov')
  dv.setUint32(40, 108)
  ascii(44, 'mvhd')
  dv.setUint32(60, timescale)
  dv.setUint32(64, Math.round(durationSec * timescale))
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

  it('解析 M4A 时长并拒绝完整曲目对应的 120s 试听片段', async () => {
    expect(parseMp4Duration(m4aHeader(120.07))).toBeCloseTo(120.07, 1)
    const bad = await validateAudioUrl(
      adapter({
        probeAudio: async () => ({
          status: 206,
          contentType: 'audio/mp4',
          contentRange: 'bytes 0-147/2918327',
          bytes: m4aHeader(120.07)
        })
      }),
      'https://example.com/clip.m4a',
      { duration: 157000 }
    )
    expect(bad.ok).toBe(false)
    expect(bad.durationSec).toBeCloseTo(120.07, 1)
    expect(bad.reason).toContain('试听')
    const good = await validateAudioUrl(
      adapter({
        probeAudio: async () => ({
          status: 206,
          contentType: 'audio/mp4',
          contentRange: 'bytes 0-147/1942090',
          bytes: m4aHeader(157.78)
        })
      }),
      'https://example.com/full.m4a',
      { duration: 157000 }
    )
    expect(good.ok).toBe(true)
    expect(good.durationSec).toBeCloseTo(157.78, 1)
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

  it('同名同歌手但时长不同的版本不会被搜索结果去重吞掉', async () => {
    const pluginCode = `module.exports = {
      platform: '测试·版本保留',
      async search(q, page, type) {
        return { isEnd: true, data: [
          { id: 'long', title: '桜の廊下のあなた', artist: '春野杉卉', duration: 205 },
          { id: 'short', title: '桜の廊下のあなた', artist: '春野杉卉', duration: 157 }
        ] }
      },
      async getMediaSource() { return { url: 'https://example.com/full.mp3' } }
    }`
    const svc = new MusicFreeService(
      adapter({
        request: async (req) => {
          if (req.url === MUSICFREE_FALLBACK_INDEXES[0]) {
            return {
              status: 200,
              text: JSON.stringify({ plugins: [{ name: '测试·版本保留', url: 'https://example.com/version.js' }] }),
              headers: {}
            }
          }
          if (req.url === 'https://example.com/version.js') return { status: 200, text: pluginCode, headers: {} }
          return { status: 404, text: '', headers: {} }
        }
      }),
      { storage: { get: () => null, set: () => undefined } }
    )
    await svc.loadIndex(true)
    const tracks = await svc.search('桜の廊下のあなた', 10, ['测试·版本保留'], true)
    expect(tracks.map((t) => t.mfId).sort()).toEqual(['long', 'short'])
  })
})

describe('QQ 直链救援链', () => {
  const qqTrack = {
    id: 'mf:qq:002sDRV54XKFQj',
    name: '桜の廊下のあなた',
    artist: ['春野杉卉'],
    album: '春からの手紙',
    source: 'musicfree',
    url_id: '002sDRV54XKFQj',
    mfPlatform: '拾光·QQ音乐（夏·立夏）',
    mfId: '002sDRV54XKFQj',
    duration: 157000
  } as any

  it('回响后端可用时优先返回 320k m4a 完整直链', async () => {
    const calls: string[] = []
    const svc = new MusicFreeService(
      adapter({
        request: async (req) => {
          calls.push(req.url)
          if (req.url.includes('xunhuisi.store')) {
            return {
              status: 200,
              text: JSON.stringify({
                code: 200,
                quality: 'M4A高品质(320kbps AAC)',
                music_url: 'https://isure6.stream.qqmusic.qq.com/C600001Odaf44TiGvp.m4a?vkey=abc'
              }),
              headers: {}
            }
          }
          return { status: 404, text: '', headers: {} }
        },
        probeAudio: async () => {
          const bytes = new Uint8Array(64)
          bytes.set([0x66, 0x74, 0x79, 0x70], 4)
          return { status: 206, contentType: 'audio/mp4', contentRange: 'bytes 0-63/2918327', bytes }
        }
      })
    )
    const media = await svc.resolveQqFast(qqTrack, 320)
    expect(media).toBeTruthy()
    expect(media!.br).toBe(320)
    expect(media!.type).toBe('m4a')
    expect(media!.quality).toBe('极高')
    expect(media!.url).toContain('C600001Odaf44TiGvp.m4a')
    expect(calls.filter((u) => u.includes('xunhuisi.store'))).toHaveLength(1)
    expect(calls.some((u) => u.includes('cyapi.top'))).toBe(false)
  })

  it('回响只返回 120s 试听片段时自动拒绝并切换到 cyapi 完整版本', async () => {
    const calls: string[] = []
    const mid = '0099999999999999'
    const svc = new MusicFreeService(
      adapter({
        request: async (req) => {
          calls.push(req.url)
          if (req.url.includes('xunhuisi.store')) {
            return {
              status: 200,
              text: JSON.stringify({
                code: 200,
                quality: 'M4A高品质(320kbps AAC)',
                music_url: 'https://isure6.stream.qqmusic.qq.com/C600bad.m4a?vkey=abc'
              }),
              headers: {}
            }
          }
          if (req.url.includes('cyapi.top')) {
            return {
              status: 200,
              text: JSON.stringify({
                url: 'https://isure6.stream.qqmusic.qq.com/C400good.m4a?vkey=xyz',
                cover: { large: 'https://y.gtimg.cn/cover.jpg' }
              }),
              headers: {}
            }
          }
          return { status: 404, text: '', headers: {} }
        },
        probeAudio: async ({ url }) => {
          if (url.includes('bad.m4a')) {
            return { status: 206, contentType: 'audio/mp4', contentRange: 'bytes 0-147/2918327', bytes: m4aHeader(120.07) }
          }
          if (url.includes('good.m4a')) {
            return { status: 206, contentType: 'audio/mp4', contentRange: 'bytes 0-147/1942090', bytes: m4aHeader(157.78) }
          }
          return { status: 0 }
        }
      })
    )
    const track = { ...qqTrack, mfId: mid, url_id: mid, duration: 157000 }
    const media = await svc.resolveQqFast(track, 320)
    expect(media).toBeTruthy()
    expect(media!.url).toContain('good.m4a')
    expect(media!.type).toBe('m4a')
    expect(media!.validation?.durationSec).toBeCloseTo(157.78, 1)
    expect(media!.artwork).toBe('https://y.gtimg.cn/cover.jpg')
    expect(calls.some((u) => u.includes('cyapi.top'))).toBe(true)
  })

  it('回响无直链时回退到 QQ 官方 vkey 128k mp3', async () => {
    const calls: string[] = []
    const svc = new MusicFreeService(
      adapter({
        request: async (req) => {
          calls.push(req.url)
          if (req.url.includes('xunhuisi.store')) {
            return { status: 200, text: JSON.stringify({ code: 200, music_url: '' }), headers: {} }
          }
          if (req.url.includes('u.y.qq.com')) {
            return {
              status: 200,
              text: JSON.stringify({
                req_0: {
                  data: {
                    sip: ['http://aqqmusic.tc.qq.com/'],
                    midurlinfo: [{ purl: 'M500004WqgAz13UBCs004WqgAz13UBCs.mp3?vkey=xyz' }]
                  }
                }
              }),
              headers: {}
            }
          }
          return { status: 404, text: '', headers: {} }
        },
        probeAudio: async () => ({
          status: 206,
          contentType: 'audio/mpeg',
          contentRange: 'bytes 0-8191/2524685',
          bytes: mp3Header(9)
        })
      })
    )
    const media = await svc.resolveQqFast({ ...qqTrack, mfId: '004WqgAz13UBCs', url_id: '004WqgAz13UBCs' }, 320)
    expect(media).toBeTruthy()
    expect(media!.br).toBe(128)
    expect(media!.type).toBe('mp3')
    expect(media!.url).toContain('aqqmusic.tc.qq.com')
    expect(calls.some((u) => u.includes('u.y.qq.com'))).toBe(true)
    expect(calls.some((u) => u.includes('cyapi.top'))).toBe(false)
  })
})
