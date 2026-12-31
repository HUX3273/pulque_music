import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const MAX_COVER_BYTES = 8 * 1024 * 1024
const IMAGE_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif'
}

interface CacheCoverOptions {
  key: string
  url?: string
  dataBase64?: string
  mime?: string
}

interface CacheCoverResult {
  ok: boolean
  filePath: string
  localUrl: string
  bytes: number
  mime: string
}

function sniffMime(bytes: Buffer, fallback = 'image/jpeg'): string {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  if (bytes.length >= 12 && bytes.slice(0, 4).toString('ascii') === 'RIFF' && bytes.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  if (bytes.length >= 6 && bytes.slice(0, 4).toString('ascii') === 'GIF8') return 'image/gif'
  return IMAGE_EXT[fallback] ? fallback : 'image/jpeg'
}

export class CoverDiskCache {
  private dir: string

  constructor(baseDir: string) {
    this.dir = path.join(baseDir, 'cover-cache')
  }

  private ensureDir(): void {
    fs.mkdirSync(this.dir, { recursive: true })
  }

  private hashKey(key: string): string {
    return crypto.createHash('sha256').update(key).digest('hex').slice(0, 32)
  }

  private removeByPrefix(prefix: string): void {
    try {
      for (const name of fs.readdirSync(this.dir)) {
        if (name.startsWith(prefix)) {
          try {
            fs.rmSync(path.join(this.dir, name), { force: true })
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore
    }
  }

  private async download(url: string): Promise<Buffer> {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      throw new Error('无效的封面地址')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('不支持的封面地址协议')
    const headers: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
    }
    const host = parsed.hostname.toLowerCase()
    if (host.endsWith('music.126.net') || host.endsWith('126.net')) headers.Referer = 'https://music.163.com/'
    else if (host.includes('joox.com')) headers.Referer = 'https://www.joox.com/'
    else if (host.includes('kuwo.cn')) headers.Referer = 'https://www.kuwo.cn/'
    else if (host.includes('kugou.com')) headers.Referer = 'https://www.kugou.com/'
    else if (host.includes('y.qq.com') || host.includes('gtimg.cn') || host.includes('qq.com')) headers.Referer = 'https://y.qq.com/'
    const res = await fetch(parsed.toString(), { headers, redirect: 'follow', signal: AbortSignal.timeout(20_000) })
    if (!res.ok) throw new Error(`封面下载失败 (${res.status})`)
    const length = Number(res.headers.get('content-length') || 0)
    if (length > MAX_COVER_BYTES) throw new Error('封面文件过大')
    const arrayBuffer = await res.arrayBuffer()
    if (arrayBuffer.byteLength > MAX_COVER_BYTES) throw new Error('封面文件过大')
    return Buffer.from(arrayBuffer)
  }

  async cache(options: CacheCoverOptions): Promise<CacheCoverResult> {
    const key = String(options?.key || '').trim()
    if (!key) throw new Error('缺少封面缓存键')
    let bytes: Buffer
    let fallbackMime = String(options.mime || 'image/jpeg')
    if (options.dataBase64) {
      bytes = Buffer.from(String(options.dataBase64), 'base64')
      if (!bytes.length || bytes.length > MAX_COVER_BYTES) throw new Error('封面数据无效或过大')
    } else if (options.url) {
      bytes = await this.download(String(options.url))
    } else {
      throw new Error('缺少封面地址')
    }
    const mime = sniffMime(bytes, fallbackMime)
    const ext = IMAGE_EXT[mime] || 'jpg'
    this.ensureDir()
    const prefix = `${this.hashKey(key)}.`
    this.removeByPrefix(prefix)
    const target = path.join(this.dir, `${this.hashKey(key)}.${ext}`)
    const tmp = `${target}.${process.pid}.tmp`
    fs.writeFileSync(tmp, bytes)
    fs.renameSync(tmp, target)
    const filePath = path.resolve(target)
    const encoded = Buffer.from(filePath, 'utf8').toString('base64url')
    return {
      ok: true,
      filePath,
      localUrl: `pulque://cover/${encoded}`,
      bytes: bytes.length,
      mime
    }
  }

  delete(options: { key?: string; filePath?: string }): { deleted: boolean } {
    let deleted = false
    if (options?.filePath) {
      try {
        const target = path.resolve(String(options.filePath))
        const rel = path.relative(this.dir, target)
        if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
          if (fs.existsSync(target)) {
            fs.rmSync(target, { force: true })
            deleted = true
          }
        }
      } catch {
        // ignore
      }
    }
    if (options?.key) {
      try {
        const prefix = `${this.hashKey(String(options.key))}.`
        for (const name of fs.readdirSync(this.dir)) {
          if (name.startsWith(prefix)) {
            fs.rmSync(path.join(this.dir, name), { force: true })
            deleted = true
          }
        }
      } catch {
        // ignore
      }
    }
    return { deleted }
  }

  stats(): { count: number; bytes: number } {
    try {
      if (!fs.existsSync(this.dir)) return { count: 0, bytes: 0 }
      let count = 0
      let bytes = 0
      for (const name of fs.readdirSync(this.dir)) {
        if (name.endsWith('.tmp')) continue
        try {
          const stat = fs.statSync(path.join(this.dir, name))
          if (stat.isFile()) {
            count += 1
            bytes += stat.size
          }
        } catch {
          // ignore
        }
      }
      return { count, bytes }
    } catch {
      return { count: 0, bytes: 0 }
    }
  }

  clear(): { ok: boolean } {
    try {
      if (fs.existsSync(this.dir)) {
        for (const name of fs.readdirSync(this.dir)) {
          try {
            fs.rmSync(path.join(this.dir, name), { force: true, recursive: true })
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore
    }
    return { ok: true }
  }
}
