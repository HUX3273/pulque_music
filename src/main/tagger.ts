import fs from 'node:fs'
import path from 'node:path'
import NodeID3 from 'node-id3'

export interface CoverData {
  buffer: Buffer
  mime: string
}

export interface TagOptions {
  title: string
  artist: string
  album: string
  cover?: CoverData | null
  lyric?: string
  embedCover: boolean
  embedLyrics: boolean
}

export interface TagResult {
  container: 'mp3' | 'flac' | 'm4a' | 'ogg' | 'wav' | 'unknown'
  tagged: boolean
  coverEmbedded: boolean
  lyricsEmbedded: boolean
  note?: string
}

export function detectImageMime(buffer: Buffer): string {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg'
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'image/png'
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp'
  }
  return 'image/jpeg'
}

export async function detectAudioContainer(filePath: string): Promise<TagResult['container']> {
  const ext = path.extname(filePath).toLowerCase()
  let head: Buffer
  try {
    const fh = await fs.promises.open(filePath, 'r')
    try {
      head = Buffer.alloc(16)
      await fh.read(head, 0, 16, 0)
    } finally {
      await fh.close()
    }
  } catch {
    head = Buffer.alloc(0)
  }
  if (head.length >= 4) {
    const magic = head.subarray(0, 4).toString('ascii')
    if (magic === 'fLaC') return 'flac'
    if (magic === 'OggS') return 'ogg'
    if (magic === 'RIFF') return 'wav'
    if (magic === 'ID3') return 'mp3'
    if (head.length >= 8 && head.subarray(4, 8).toString('ascii') === 'ftyp') return 'm4a'
    if (head[0] === 0xff && (head[1] & 0xe0) === 0xe0) return 'mp3'
  }
  if (ext === '.mp3') return 'mp3'
  if (ext === '.flac') return 'flac'
  if (ext === '.m4a' || ext === '.aac' || ext === '.mp4') return 'm4a'
  if (ext === '.ogg' || ext === '.opus') return 'ogg'
  if (ext === '.wav') return 'wav'
  return 'unknown'
}

// ---------------------------------------------------------------------------
// FLAC metadata block rewriting
// ---------------------------------------------------------------------------

interface FlacBlock {
  type: number
  data: Buffer
}

function parseVorbisComments(data: Buffer): { vendor: string; comments: string[] } {
  try {
    let offset = 0
    const vendorLen = data.readUInt32LE(offset)
    offset += 4
    const vendor = data.subarray(offset, offset + vendorLen).toString('utf8')
    offset += vendorLen
    const count = data.readUInt32LE(offset)
    offset += 4
    const comments: string[] = []
    for (let i = 0; i < count && offset + 4 <= data.length; i++) {
      const len = data.readUInt32LE(offset)
      offset += 4
      if (offset + len > data.length) break
      comments.push(data.subarray(offset, offset + len).toString('utf8'))
      offset += len
    }
    return { vendor, comments }
  } catch {
    return { vendor: 'Pulque Music 1.0', comments: [] }
  }
}

function buildVorbisComment(vendor: string, comments: string[]): Buffer {
  const vendorBuf = Buffer.from(vendor || 'Pulque Music 1.0', 'utf8')
  const parts: Buffer[] = []
  const vlen = Buffer.alloc(4)
  vlen.writeUInt32LE(vendorBuf.length, 0)
  parts.push(vlen, vendorBuf)
  const count = Buffer.alloc(4)
  count.writeUInt32LE(comments.length, 0)
  parts.push(count)
  for (const comment of comments) {
    const buf = Buffer.from(comment, 'utf8')
    const len = Buffer.alloc(4)
    len.writeUInt32LE(buf.length, 0)
    parts.push(len, buf)
  }
  return Buffer.concat(parts)
}

function buildPictureBlock(cover: CoverData): Buffer {
  const mime = Buffer.from(cover.mime || detectImageMime(cover.buffer), 'ascii')
  const desc = Buffer.alloc(0)
  const head = Buffer.alloc(4 + 4 + mime.length + 4 + desc.length + 16 + 4)
  let o = 0
  head.writeUInt32BE(3, o)
  o += 4
  head.writeUInt32BE(mime.length, o)
  o += 4
  mime.copy(head, o)
  o += mime.length
  head.writeUInt32BE(desc.length, o)
  o += 4
  desc.copy(head, o)
  o += desc.length
  head.writeUInt32BE(0, o)
  o += 4
  head.writeUInt32BE(0, o)
  o += 4
  head.writeUInt32BE(0, o)
  o += 4
  head.writeUInt32BE(0, o)
  o += 4
  head.writeUInt32BE(cover.buffer.length, o)
  return Buffer.concat([head, cover.buffer])
}

function makeBlockHeader(type: number, length: number, last: boolean): Buffer {
  const header = Buffer.alloc(4)
  header[0] = (last ? 0x80 : 0) | (type & 0x7f)
  header[1] = (length >> 16) & 0xff
  header[2] = (length >> 8) & 0xff
  header[3] = length & 0xff
  return header
}

async function writeFlacTags(filePath: string, options: TagOptions): Promise<TagResult> {
  const fh = await fs.promises.open(filePath, 'r')
  let blocks: FlacBlock[] = []
  let audioOffset = 0
  try {
    const head = Buffer.alloc(4)
    await fh.read(head, 0, 4, 0)
    if (head.toString('ascii') !== 'fLaC') throw new Error('不是有效的 FLAC 文件')
    let offset = 4
    let last = false
    let guard = 0
    while (!last && guard++ < 256) {
      const header = Buffer.alloc(4)
      const { bytesRead } = await fh.read(header, 0, 4, offset)
      if (bytesRead < 4) throw new Error('FLAC 元数据不完整')
      last = Boolean(header[0] & 0x80)
      const type = header[0] & 0x7f
      const length = (header[1] << 16) | (header[2] << 8) | header[3]
      offset += 4
      if (type === 127) throw new Error('FLAC 元数据块无效')
      const data = Buffer.alloc(length)
      if (length > 0) {
        const res = await fh.read(data, 0, length, offset)
        if (res.bytesRead < length) throw new Error('FLAC 元数据读取失败')
      }
      offset += length
      blocks.push({ type, data })
    }
    audioOffset = offset
  } finally {
    await fh.close()
  }

  const streamInfo = blocks.find((b) => b.type === 0)
  if (!streamInfo) throw new Error('FLAC 缺少 STREAMINFO')

  let vendor = 'Pulque Music 1.0'
  let existingComments: string[] = []
  const existingVorbis = blocks.find((b) => b.type === 4)
  if (existingVorbis) {
    const parsed = parseVorbisComments(existingVorbis.data)
    vendor = parsed.vendor || vendor
    existingComments = parsed.comments
  }

  const overrideKeys = new Set(['TITLE', 'ARTIST', 'ALBUM', 'ENCODER'])
  if (options.embedLyrics && options.lyric) overrideKeys.add('LYRICS')
  const keptComments = existingComments.filter((c) => {
    const idx = c.indexOf('=')
    if (idx <= 0) return false
    return !overrideKeys.has(c.slice(0, idx).toUpperCase())
  })
  const newComments = [
    `TITLE=${options.title}`,
    `ARTIST=${options.artist}`,
    `ALBUM=${options.album}`,
    'ENCODER=Pulque Music 1.0'
  ]
  if (options.embedLyrics && options.lyric) newComments.push(`LYRICS=${options.lyric}`)
  const vorbisBlock = buildVorbisComment(vendor, [...keptComments, ...newComments])

  const newBlocks: FlacBlock[] = []
  newBlocks.push({ type: 0, data: streamInfo.data })
  for (const block of blocks) {
    if (block.type === 0 || block.type === 1 || block.type === 4) continue
    if (block.type === 6 && options.embedCover && options.cover) continue
    newBlocks.push(block)
  }
  newBlocks.push({ type: 4, data: vorbisBlock })
  let coverEmbedded = false
  if (options.embedCover && options.cover) {
    newBlocks.push({ type: 6, data: buildPictureBlock(options.cover) })
    coverEmbedded = true
  }
  // Small padding block for future tag edits
  newBlocks.push({ type: 1, data: Buffer.alloc(1024) })

  const tmpPath = `${filePath}.pulque-tag-${process.pid}-${Date.now()}.tmp`
  const out = fs.createWriteStream(tmpPath)
  try {
    out.write(Buffer.from('fLaC', 'ascii'))
    for (let i = 0; i < newBlocks.length; i++) {
      const block = newBlocks[i]
      out.write(makeBlockHeader(block.type, block.data.length, i === newBlocks.length - 1))
      out.write(block.data)
    }
    await new Promise<void>((resolve, reject) => {
      const input = fs.createReadStream(filePath, { start: audioOffset })
      input.on('error', reject)
      out.on('error', reject)
      out.on('finish', () => resolve())
      input.pipe(out, { end: true })
    })
  } catch (err) {
    out.destroy()
    await fs.promises.rm(tmpPath, { force: true }).catch(() => undefined)
    throw err
  }
  try {
    await fs.promises.rename(tmpPath, filePath)
  } catch {
    await fs.promises.copyFile(tmpPath, filePath)
    await fs.promises.rm(tmpPath, { force: true }).catch(() => undefined)
  }
  return {
    container: 'flac',
    tagged: true,
    coverEmbedded,
    lyricsEmbedded: Boolean(options.embedLyrics && options.lyric)
  }
}

// ---------------------------------------------------------------------------
// MP3 ID3 tagging
// ---------------------------------------------------------------------------

async function writeMp3Tags(filePath: string, options: TagOptions): Promise<TagResult> {
  let existing: Record<string, any> = {}
  try {
    existing = (await NodeID3.Promise.read(filePath)) || {}
  } catch {
    existing = {}
  }
  const tags: Record<string, any> = {
    ...existing,
    title: options.title,
    artist: options.artist,
    album: options.album,
    encodedBy: 'Pulque Music 1.0'
  }
  let coverEmbedded = false
  if (options.embedCover && options.cover) {
    tags.image = {
      mime: options.cover.mime || detectImageMime(options.cover.buffer),
      type: { id: 3, name: 'front cover' },
      description: 'Cover',
      imageBuffer: options.cover.buffer
    }
    coverEmbedded = true
  }
  let lyricsEmbedded = false
  if (options.embedLyrics && options.lyric) {
    tags.unsynchronisedLyrics = { language: 'chi', text: options.lyric }
    lyricsEmbedded = true
  }
  // node-id3 may choke on complex existing frames; keep only known simple fields
  const safe: Record<string, any> = {}
  for (const key of [
    'title',
    'artist',
    'album',
    'albumArtist',
    'genre',
    'year',
    'trackNumber',
    'composer',
    'encodedBy',
    'image',
    'unsynchronisedLyrics'
  ]) {
    if (tags[key] !== undefined) safe[key] = tags[key]
  }
  await NodeID3.Promise.write(safe, filePath)
  return { container: 'mp3', tagged: true, coverEmbedded, lyricsEmbedded }
}

export async function embedTags(filePath: string, options: TagOptions): Promise<TagResult> {
  const container = await detectAudioContainer(filePath)
  if (container === 'flac') return writeFlacTags(filePath, options)
  if (container === 'mp3') return writeMp3Tags(filePath, options)
  return {
    container,
    tagged: false,
    coverEmbedded: false,
    lyricsEmbedded: false,
    note: '当前格式暂不支持内嵌标签，音频文件已完整保存'
  }
}
