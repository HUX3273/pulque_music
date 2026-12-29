import { protocol } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'

const AUDIO_EXT = new Set(['.mp3', '.flac', '.m4a', '.aac', '.ogg', '.opus', '.wav', '.wma', '.ape', '.webm'])
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp'])

const MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wav': 'audio/wav',
  '.wma': 'audio/x-ms-wma',
  '.ape': 'audio/x-ape',
  '.webm': 'audio/webm',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp'
}

function decodeTarget(url: URL): string {
  const raw = url.pathname.replace(/^\/+/, '')
  try {
    return Buffer.from(raw, 'base64url').toString('utf8')
  } catch {
    return ''
  }
}

function corsHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Range, Content-Type, Accept, Origin',
    'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges, Content-Type',
    'Access-Control-Max-Age': '86400',
    ...extra
  }
}

function parseRange(header: string | null, size: number): { start: number; end: number } | null {
  if (!header) return null
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim())
  if (!match) return null
  const [, s, e] = match
  if (s === '' && e === '') return null
  let start: number
  let end: number
  if (s === '') {
    const suffix = Number(e)
    if (!Number.isFinite(suffix) || suffix <= 0) return null
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(s)
    end = e === '' ? size - 1 : Math.min(Number(e), size - 1)
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return null
  return { start, end }
}

async function serveLocalFile(request: Request, filePath: string, allowed: Set<string>): Promise<Response> {
  if (!filePath) return new Response('Bad request', { status: 400, headers: corsHeaders() })
  const ext = path.extname(filePath).toLowerCase()
  if (!allowed.has(ext)) return new Response('Unsupported file type', { status: 415, headers: corsHeaders() })
  let stat: fs.Stats
  try {
    stat = await fs.promises.stat(filePath)
  } catch {
    return new Response('File not found', { status: 404, headers: corsHeaders() })
  }
  if (!stat.isFile()) return new Response('Not a file', { status: 404, headers: corsHeaders() })
  const size = stat.size
  const mime = MIME[ext] || 'application/octet-stream'
  const rangeHeader = request.headers.get('range')
  const range = parseRange(rangeHeader, size)
  const isHead = request.method === 'HEAD'

  if (rangeHeader && !range) {
    return new Response(null, {
      status: 416,
      headers: corsHeaders({ 'Content-Range': `bytes */${size}` })
    })
  }

  const start = range ? range.start : 0
  const end = range ? range.end : size - 1
  const length = end - start + 1
  const headers = corsHeaders({
    'Content-Type': mime,
    'Content-Length': String(length),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
    ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {})
  })

  if (isHead) return new Response(null, { status: range ? 206 : 200, headers })

  const nodeStream = fs.createReadStream(filePath, { start, end })
  const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream
  return new Response(webStream, { status: range ? 206 : 200, headers })
}

async function serveRemoteStream(request: Request, target: string): Promise<Response> {
  let parsed: URL
  try {
    parsed = new URL(target)
  } catch {
    return new Response('Bad url', { status: 400, headers: corsHeaders() })
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return new Response('Unsupported protocol', { status: 400, headers: corsHeaders() })
  }
  const headers: Record<string, string> = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Accept: '*/*',
    'Accept-Encoding': 'identity'
  }
  const encodedHeaders = new URL(request.url).searchParams.get('h')
  if (encodedHeaders) {
    try {
      const extra = JSON.parse(Buffer.from(encodedHeaders, 'base64url').toString('utf8'))
      if (extra && typeof extra === 'object') {
        for (const [key, value] of Object.entries(extra)) {
          if (typeof value !== 'string' || !key) continue
          const lower = key.toLowerCase()
          for (const existing of Object.keys(headers)) {
            if (existing.toLowerCase() === lower) delete headers[existing]
          }
          if (lower === 'range' || lower === 'host' || lower === 'content-length') continue
          headers[key] = value
        }
      }
    } catch {
      // ignore malformed headers
    }
  }
  const range = request.headers.get('range')
  if (range) headers.Range = range
  if (!headers.Referer) {
    if (parsed.hostname.endsWith('music.126.net')) headers.Referer = 'https://music.163.com/'
    if (parsed.hostname.includes('joox.com')) headers.Referer = 'https://www.joox.com/'
    if (parsed.hostname.includes('kuwo.cn')) headers.Referer = 'https://www.kuwo.cn/'
  }

  try {
    const upstream = await fetch(parsed.toString(), {
      method: request.method === 'HEAD' ? 'HEAD' : 'GET',
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(30_000)
    })
    const outHeaders = new Headers()
    for (const key of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag']) {
      const value = upstream.headers.get(key)
      if (value) outHeaders.set(key, value)
    }
    for (const [k, v] of Object.entries(corsHeaders())) outHeaders.set(k, v)
    outHeaders.set('Cache-Control', 'no-cache')
    return new Response(request.method === 'HEAD' ? null : upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: outHeaders
    })
  } catch (err: any) {
    return new Response(`Upstream error: ${err?.message || err}`, { status: 502, headers: corsHeaders() })
  }
}

export function registerPulqueProtocol(): void {
  const handler = async (request: Request): Promise<Response> => {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() })
    }
    let url: URL
    try {
      url = new URL(request.url)
    } catch {
      return new Response('Bad request', { status: 400, headers: corsHeaders() })
    }
    const host = url.hostname
    const target = decodeTarget(url)
    if (host === 'stream') return serveRemoteStream(request, target)
    if (host === 'media') return serveLocalFile(request, target, AUDIO_EXT)
    if (host === 'cover') return serveLocalFile(request, target, IMAGE_EXT)
    return new Response('Not found', { status: 404, headers: corsHeaders() })
  }
  protocol.handle('pulque', handler)
  protocol.handle('qiyin', handler)
}
