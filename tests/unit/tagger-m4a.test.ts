import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { embedTags } from '../../src/main/tagger'

const tmpFiles: string[] = []
afterEach(() => {
  for (const f of tmpFiles.splice(0)) {
    try {
      fs.rmSync(f, { force: true })
    } catch {
      // ignore
    }
  }
})

function box(type: string, payload: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(8 + payload.length, 0)
  head.write(type, 4, 4, 'latin1')
  return Buffer.concat([head, payload])
}

function makeSyntheticM4a(): { buffer: Buffer; oldMdatDataOffset: number } {
  const mvhdPayload = Buffer.alloc(100)
  mvhdPayload.writeUInt32BE(44100, 12)
  mvhdPayload.writeUInt32BE(157 * 44100, 16)
  const mvhd = box('mvhd', mvhdPayload)

  const ftyp = box('ftyp', Buffer.concat([Buffer.from('M4A '), Buffer.alloc(20)]))
  const stcoPayload = Buffer.alloc(12)
  stcoPayload.writeUInt32BE(1, 4) // entry_count
  // 先填占位，按当前 box 布局计算 mdat 数据区绝对偏移
  stcoPayload.writeUInt32BE(0, 8)
  const stco = box('stco', stcoPayload)
  const stbl = box('stbl', stco)
  const minf = box('minf', stbl)
  const mdia = box('mdia', minf)
  const trak = box('trak', mdia)
  const moov = box('moov', Buffer.concat([mvhd, trak]))
  const mdatDataOffset = ftyp.length + moov.length + 8
  const patchedStco = Buffer.from(stco)
  patchedStco.writeUInt32BE(mdatDataOffset, patchedStco.length - 4)
  const patchedMoov = box(
    'moov',
    Buffer.concat([mvhd, box('trak', box('mdia', box('minf', box('stbl', patchedStco))))])
  )
  const mdatPayload = Buffer.alloc(256, 0xab)
  const mdat = box('mdat', mdatPayload)
  return { buffer: Buffer.concat([ftyp, patchedMoov, mdat]), oldMdatDataOffset: mdatDataOffset }
}

function findBox(buf: Buffer, start: number, end: number, type: string): { start: number; end: number; header: number } | null {
  let p = start
  while (p + 8 <= end) {
    const size = buf.readUInt32BE(p)
    const t = buf.subarray(p + 4, p + 8).toString('latin1')
    if (size < 8 || p + size > end) break
    if (t === type) return { start: p, end: p + size, header: 8 }
    p += size
  }
  return null
}

describe('桌面端 M4A 标签写入', () => {
  it('写入标题/歌手/专辑/封面/歌词，并修正 moov 在 mdat 之前的 stco 偏移', async () => {
    const { buffer, oldMdatDataOffset } = makeSyntheticM4a()
    const file = path.join(os.tmpdir(), `pulque-m4a-${Date.now()}-${Math.random().toString(16).slice(2)}.m4a`)
    tmpFiles.push(file)
    fs.writeFileSync(file, buffer)
    const cover = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])
    const result = await embedTags(file, {
      title: '测试歌曲',
      artist: '测试歌手',
      album: '测试专辑',
      cover: { buffer: cover, mime: 'image/jpeg' },
      lyric: '[00:00.00]测试歌词',
      embedCover: true,
      embedLyrics: true
    })
    expect(result.tagged).toBe(true)
    expect(result.coverEmbedded).toBe(true)
    expect(result.lyricsEmbedded).toBe(true)

    const out = fs.readFileSync(file)
    const ftyp = findBox(out, 0, out.length, 'ftyp')!
    const moov = findBox(out, ftyp.end, out.length, 'moov')!
    const mdat = findBox(out, moov.end, out.length, 'mdat')!
    // moov 变大后，mdat 数据区以及 stco 偏移都要同步后移
    const delta = moov.end - moov.start - (oldMdatDataOffset - 8 - ftyp.end)
    expect(mdat.start + 8).toBe(oldMdatDataOffset + (moov.end - moov.start - (oldMdatDataOffset - 8 - ftyp.end)))

    const udta = findBox(out, moov.start + 8, moov.end, 'udta')!
    const meta = findBox(out, udta.start + 8, udta.end, 'meta')!
    const ilst = findBox(out, meta.start + 8 + 4, meta.end, 'ilst')!
    const ilstText = out.subarray(ilst.start, ilst.end).toString('latin1')
    expect(ilstText).toContain('©nam')
    expect(ilstText).toContain('©ART')
    expect(ilstText).toContain('©alb')
    expect(ilstText).toContain('©lyr')
    expect(ilstText).toContain('covr')
    expect(out.toString('utf8')).toContain('测试歌曲')
    expect(out.toString('utf8')).toContain('[00:00.00]测试歌词')
    expect(delta).toBeGreaterThan(0)

    // 递归找 stco，校验偏移指向新 mdat 数据区
    const findNested = (start: number, end: number, type: string): { start: number; end: number } | null => {
      let p = start
      while (p + 8 <= end) {
        const size = out.readUInt32BE(p)
        const t = out.subarray(p + 4, p + 8).toString('latin1')
        if (size < 8 || p + size > end) break
        if (t === type) return { start: p, end: p + size }
        if (['trak', 'mdia', 'minf', 'stbl'].includes(t)) {
          const nested = findNested(p + 8, p + size, type)
          if (nested) return nested
        }
        p += size
      }
      return null
    }
    const stco = findNested(moov.start + 8, moov.end, 'stco')!
    const newOffset = out.readUInt32BE(stco.start + 8 + 4 + 4)
    expect(newOffset).toBe(mdat.start + 8)
    expect(out.subarray(mdat.start + 8, mdat.end).every((b) => b === 0xab)).toBe(true)
  })
})
