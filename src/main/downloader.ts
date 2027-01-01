import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import https from 'node:https'
import type { IncomingMessage } from 'node:http'
import type { DownloadQuality, DownloadTask, PlayUrlResult, Settings, Track } from '@shared/types'
import { qualityLabel } from '@shared/quality'
import type { MusicApi } from './api'
import type { JsonStore } from './store'
import { detectAudioContainer, detectImageMime, embedTags, type CoverData } from './tagger'

const AUDIO_EXTS = ['.mp3', '.flac', '.m4a', '.aac', '.ogg', '.opus', '.wav']
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

interface ActiveState {
  pauseRequested: boolean
  cancelRequested: boolean
  req?: http.ClientRequest
  res?: IncomingMessage
  writeStream?: fs.WriteStream
}

function sanitizeFileName(input: string): string {
  let name = (input || '未知歌曲')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
  if (!name) name = '未知歌曲'
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name)) name = `_${name}`
  if (name.length > 110) name = name.slice(0, 110).trim()
  return name
}

function extFromType(type?: string): string | null {
  const t = (type || '').toLowerCase()
  if (!t) return null
  if (t.includes('flac')) return '.flac'
  if (t.includes('mpeg') || t === 'mp3') return '.mp3'
  if (t.includes('mp4') || t.includes('m4a') || t.includes('aac')) return '.m4a'
  if (t.includes('ogg') || t.includes('opus')) return '.ogg'
  if (t.includes('wav')) return '.wav'
  return null
}

function extFromUrl(url: string): string | null {
  try {
    const ext = path.extname(new URL(url).pathname).toLowerCase()
    return AUDIO_EXTS.includes(ext) ? ext : null
  } catch {
    return null
  }
}

function guessExt(resolved: PlayUrlResult): string {
  return extFromType(resolved.type) || extFromUrl(resolved.url) || (resolved.br >= 740 ? '.flac' : '.mp3')
}

function uniquePath(dir: string, base: string, ext: string): string {
  let candidate = path.join(dir, `${base}${ext}`)
  let n = 2
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${base} (${n})${ext}`)
    n++
  }
  return candidate
}

function requestStream(
  url: string,
  headers: Record<string, string>,
  redirects = 0
): Promise<{ res: IncomingMessage; finalUrl: string; req: http.ClientRequest }> {
  return new Promise((resolve, reject) => {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      reject(new Error('无效的下载地址'))
      return
    }
    const lib = parsed.protocol === 'http:' ? http : https
    const req = lib.request(
      parsed,
      { method: 'GET', headers },
      (res) => {
        const status = res.statusCode || 0
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location && redirects < 6) {
          const next = new URL(res.headers.location, parsed).toString()
          res.resume()
          requestStream(next, headers, redirects + 1).then(resolve).catch(reject)
          return
        }
        resolve({ res, finalUrl: parsed.toString(), req })
      }
    )
    req.setTimeout(30_000, () => {
      req.destroy(new Error('连接超时，请检查网络'))
    })
    req.on('error', (err) => reject(err))
    req.end()
  })
}

async function downloadBuffer(url: string, maxBytes = 8 * 1024 * 1024): Promise<Buffer> {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'image/*,*/*' },
    signal: AbortSignal.timeout(20_000),
    redirect: 'follow'
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const len = Number(res.headers.get('content-length') || 0)
  if (len > maxBytes) throw new Error('封面文件过大')
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > maxBytes) throw new Error('封面文件过大')
  return buf
}

export class DownloadManager extends EventEmitter {
  private tasks: DownloadTask[] = []
  private active = new Map<string, ActiveState>()
  private pumping = false
  private persistTimer: NodeJS.Timeout | null = null

  constructor(
    private api: MusicApi,
    private store: JsonStore,
    private getSettings: () => Settings
  ) {
    super()
    this.load()
  }

  private load(): void {
    const saved = this.store.get<DownloadTask[]>('downloads', [])
    const settings = this.getSettings()
    const activeStatuses = new Set(['queued', 'resolving', 'downloading', 'processing'])
    this.tasks = (Array.isArray(saved) ? saved : []).map((task) => {
      const t: DownloadTask = { ...task, speed: 0, eta: undefined }
      if (activeStatuses.has(t.status)) {
        t.status = settings.autoResumeDownloads ? 'queued' : 'paused'
        t.error = settings.autoResumeDownloads ? undefined : '上次下载已中断，点击继续'
      }
      if (t.status === 'completed' && t.filePath && !fs.existsSync(t.filePath)) {
        t.status = 'error'
        t.error = '文件已被移动或删除，可重新下载'
      }
      return t
    })
    this.persist()
  }

  start(): void {
    setTimeout(() => this.pump(), 800)
  }

  getTasks(): DownloadTask[] {
    return [...this.tasks].sort((a, b) => b.createdAt - a.createdAt)
  }

  private emitUpdate(task?: DownloadTask): void {
    if (task) this.emit('update', { ...task })
    this.emit('tasks', this.getTasks())
  }

  private persist(): void {
    try {
      this.store.set('downloads', this.tasks)
    } catch {
      // ignore persistence errors
    }
  }

  private schedulePersist(): void {
    if (this.persistTimer) return
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      this.persist()
    }, 1500)
  }

  add(
    track: Track,
    quality: DownloadQuality,
    options?: { replaceLocalPath?: string; replaceLocalTrackId?: string }
  ): DownloadTask {
    if (track.source === 'local') throw new Error('本地歌曲无需下载')
    const replaceLocalPath = options?.replaceLocalPath ? String(options.replaceLocalPath).trim() : ''
    if (replaceLocalPath) {
      // 手动换源后替换本地文件：即使同音源之前已下载完成，也必须重新下载当前新音源
      const active = this.tasks.find(
        (t) =>
          t.track.id === track.id &&
          t.quality === quality &&
          ['queued', 'resolving', 'downloading', 'processing', 'paused'].includes(t.status)
      )
      if (active) {
        if (active.replaceLocalPath !== replaceLocalPath || active.replaceLocalTrackId !== options?.replaceLocalTrackId) {
          active.replaceLocalPath = replaceLocalPath
          active.replaceLocalTrackId = options?.replaceLocalTrackId
          this.persist()
          this.emitUpdate(active)
          this.pump()
        }
        return active
      }
    } else {
      const existing = this.tasks.find(
        (t) =>
          t.track.id === track.id &&
          t.quality === quality &&
          (t.status === 'completed' ||
            t.status === 'queued' ||
            t.status === 'resolving' ||
            t.status === 'downloading' ||
            t.status === 'processing' ||
            t.status === 'paused' ||
            t.status === 'error')
      )
      if (existing) {
        if (existing.status === 'completed' && existing.filePath && fs.existsSync(existing.filePath)) {
          return existing
        }
        if (existing.status === 'paused' || existing.status === 'error') {
          existing.status = 'queued'
          existing.error = undefined
          this.persist()
          this.emitUpdate(existing)
          this.pump()
          return existing
        }
        if (existing.status !== 'completed') return existing
        this.tasks = this.tasks.filter((t) => t.id !== existing.id)
      }
    }
    const task: DownloadTask = {
      id: `dl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      track: {
        ...track,
        artist: [...(track.artist || [])],
        source: track.source,
        url_id: track.url_id || track.id,
        lyric_id: track.lyric_id || track.id
      },
      quality,
      status: 'queued',
      progress: 0,
      receivedBytes: 0,
      totalBytes: 0,
      speed: 0,
      createdAt: Date.now(),
      ...(replaceLocalPath
        ? { replaceLocalPath, replaceLocalTrackId: options?.replaceLocalTrackId }
        : {})
    }
    this.tasks.unshift(task)
    this.persist()
    this.emitUpdate(task)
    this.pump()
    return task
  }

  addMany(tracks: Track[], quality: DownloadQuality): number {
    let count = 0
    for (const track of tracks) {
      try {
        if (track.source === 'local') continue
        const existing = this.tasks.find(
          (t) => t.track.id === track.id && t.quality === quality && t.status !== 'error' && t.status !== 'paused'
        )
        if (existing) continue
        this.add(track, quality)
        count++
      } catch {
        // skip invalid tracks
      }
    }
    return count
  }

  private pump(): void {
    if (this.pumping) return
    this.pumping = true
    try {
      const concurrency = Math.max(1, Math.min(5, Number(this.getSettings().downloadConcurrency) || 2))
      while (this.active.size < concurrency) {
        const next = this.tasks
          .filter((t) => t.status === 'queued')
          .sort((a, b) => a.createdAt - b.createdAt)[0]
        if (!next) break
        const state: ActiveState = { pauseRequested: false, cancelRequested: false }
        this.active.set(next.id, state)
        this.runTask(next, state)
          .catch(() => undefined)
          .finally(() => {
            this.active.delete(next.id)
            this.pump()
          })
      }
    } finally {
      this.pumping = false
    }
  }

  private async runTask(task: DownloadTask, state: ActiveState): Promise<void> {
    const settings = this.getSettings()
    try {
      task.status = 'resolving'
      task.error = undefined
      task.speed = 0
      this.emitUpdate(task)
      this.persist()

      let resolved = await this.api.getPlayUrl(task.track, task.quality, { forceRefresh: true })
      if (state.cancelRequested) throw new Error('__cancelled__')
      if (state.pauseRequested) throw new Error('__paused__')
      if (resolved.trial) {
        throw new Error('该歌曲仅提供试听片段，无法下载完整版')
      }
      task.resolvedTrack = resolved.resolvedTrack

      const dir = settings.downloadDir
      await fs.promises.mkdir(dir, { recursive: true })

      let ext = guessExt(resolved)
      if (!task.filePath) {
        const base = sanitizeFileName(`${(task.track.artist || []).join('、') || '未知歌手'} - ${task.track.name}`)
        task.filePath = uniquePath(dir, base, ext)
        task.fileName = path.basename(task.filePath)
      } else if (path.extname(task.filePath).toLowerCase() !== ext) {
        const base = task.filePath.slice(0, -path.extname(task.filePath).length)
        const oldPart = `${task.filePath}.part`
        task.filePath = `${base}${ext}`
        task.fileName = path.basename(task.filePath)
        if (fs.existsSync(oldPart)) {
          await fs.promises.rename(oldPart, `${task.filePath}.part`).catch(() => undefined)
        }
      }
      let finalPath = task.filePath
      let partPath = `${finalPath}.part`

      let existingBytes = 0
      try {
        existingBytes = (await fs.promises.stat(partPath)).size
      } catch {
        existingBytes = 0
      }

      const buildHeaders = (result: PlayUrlResult): Record<string, string> => {
        const out: Record<string, string> = {
          'User-Agent': UA,
          Accept: '*/*',
          'Accept-Encoding': 'identity',
          Referer:
            task.track.source === 'joox'
              ? 'https://www.joox.com/'
              : task.track.source === 'flac'
                ? 'https://www.kuwo.cn/'
                : 'https://music.163.com/'
        }
        if (result.headers && typeof result.headers === 'object') {
          for (const [k, v] of Object.entries(result.headers)) {
            if (typeof v === 'string' && k) out[k] = v
          }
        }
        if (existingBytes > 0) out.Range = `bytes=${existingBytes}-`
        return out
      }
      let headers = buildHeaders(resolved)

      let streamResult = await requestStream(resolved.url, headers)
      if ([401, 403, 410].includes(streamResult.res.statusCode || 0)) {
        streamResult.res.resume()
        resolved = await this.api.getPlayUrl(task.track, task.quality, { forceRefresh: true })
        task.resolvedTrack = resolved.resolvedTrack
        headers = buildHeaders(resolved)
        streamResult = await requestStream(resolved.url, headers)
      }
      const { res, req } = streamResult
      state.req = req
      state.res = res
      const status = res.statusCode || 0

      if (status === 416 && existingBytes > 0) {
        res.resume()
        // Server says range is not satisfiable; assume the part file is complete.
        await fs.promises.rename(partPath, finalPath).catch(async () => {
          await fs.promises.rm(finalPath, { force: true })
          await fs.promises.rename(partPath, finalPath)
        })
        task.receivedBytes = existingBytes
        task.totalBytes = existingBytes
        task.progress = 100
        task.actualBr = resolved.br
        task.fallback = resolved.fallback
        await this.finalize(task, finalPath, settings)
        return
      }

      if (status !== 200 && status !== 206) {
        res.resume()
        throw new Error(`下载地址返回异常（HTTP ${status}）`)
      }

      let totalBytes = 0
      let startBytes = 0
      if (status === 206) {
        const range = String(res.headers['content-range'] || '')
        const m = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(range)
        if (m) {
          startBytes = Number(m[1])
          totalBytes = m[3] === '*' ? 0 : Number(m[3])
        } else {
          startBytes = existingBytes
          totalBytes = Number(res.headers['content-length'] || 0) + existingBytes
        }
        if (startBytes !== existingBytes) {
          // Server returned a different range; restart cleanly.
          res.destroy()
          await fs.promises.rm(partPath, { force: true }).catch(() => undefined)
          throw new Error('下载分片不匹配，请重试')
        }
      } else {
        startBytes = 0
        totalBytes = Number(res.headers['content-length'] || 0)
      }

      task.actualBr = resolved.br
      task.fallback = resolved.fallback
      task.totalBytes = totalBytes
      task.receivedBytes = startBytes
      task.progress = totalBytes > 0 ? Math.min(99.9, (startBytes / totalBytes) * 100) : 0
      task.status = 'downloading'
      this.emitUpdate(task)

      const writeStream = fs.createWriteStream(partPath, { flags: status === 206 ? 'a' : 'w' })
      state.writeStream = writeStream
      let received = startBytes
      let lastEmit = 0
      let lastTime = Date.now()
      let lastBytes = received

      await new Promise<void>((resolve, reject) => {
        let settled = false
        const fail = (err: Error) => {
          if (settled) return
          settled = true
          reject(err)
        }
        res.on('data', (chunk: Buffer) => {
          received += chunk.length
          const now = Date.now()
          if (now - lastEmit >= 280) {
            const dt = (now - lastTime) / 1000
            if (dt > 0) {
              task.speed = Math.max(0, (received - lastBytes) / dt)
              lastTime = now
              lastBytes = received
            }
            task.receivedBytes = received
            if (totalBytes > 0) {
              task.progress = Math.min(99.9, (received / totalBytes) * 100)
              task.eta = task.speed > 0 ? Math.max(0, (totalBytes - received) / task.speed) : undefined
            }
            lastEmit = now
            this.emitUpdate(task)
            this.schedulePersist()
          }
        })
        res.on('aborted', () => fail(new Error('下载连接被中断')))
        res.on('error', (err) => fail(err))
        res.on('end', () => {
          if (settled) return
          settled = true
          resolve()
        })
        res.pipe(writeStream)
        writeStream.on('error', (err) => fail(err))
      })

      await new Promise<void>((resolve) => {
        if (writeStream.writableFinished) return resolve()
        writeStream.end(() => resolve())
      })
      state.writeStream = undefined

      if (state.cancelRequested) throw new Error('__cancelled__')
      if (state.pauseRequested) throw new Error('__paused__')

      if (received <= 0) throw new Error('下载内容为空')
      if (totalBytes > 0 && received < totalBytes) {
        throw new Error(`下载未完成（${received}/${totalBytes} 字节），可点击继续重试`)
      }

      task.receivedBytes = received
      task.totalBytes = totalBytes || received
      task.progress = 100
      task.speed = 0
      task.eta = 0
      task.status = 'processing'
      this.emitUpdate(task)

      try {
        await fs.promises.rm(finalPath, { force: true })
        await fs.promises.rename(partPath, finalPath)
      } catch (err: any) {
        throw new Error(`保存文件失败：${err?.message || err}`)
      }

      let resolvedPath = finalPath
      try {
        const container = await detectAudioContainer(finalPath)
        const extMap: Record<string, string> = {
          flac: '.flac',
          mp3: '.mp3',
          m4a: '.m4a',
          ogg: '.ogg',
          wav: '.wav'
        }
        const actualExt = extMap[container]
        if (actualExt && path.extname(finalPath).toLowerCase() !== actualExt) {
          const base = finalPath.slice(0, -path.extname(finalPath).length)
          let corrected = `${base}${actualExt}`
          let n = 2
          while (fs.existsSync(corrected)) {
            corrected = `${base} (${n})${actualExt}`
            n++
          }
          await fs.promises.rename(finalPath, corrected)
          resolvedPath = corrected
          task.filePath = corrected
          task.fileName = path.basename(corrected)
        }
      } catch {
        // keep the original extension if container detection fails
      }
      await this.finalize(task, resolvedPath, settings)
    } catch (err: any) {
      const message = String(err?.message || err || '下载失败')
      if (state.writeStream) {
        try {
          state.writeStream.end()
        } catch {
          // ignore
        }
        state.writeStream = undefined
      }
      if (state.cancelRequested || message === '__cancelled__') {
        if (task.filePath) {
          await fs.promises.rm(`${task.filePath}.part`, { force: true }).catch(() => undefined)
        }
        this.tasks = this.tasks.filter((t) => t.id !== task.id)
        this.persist()
        this.emitUpdate(task)
        return
      }
      if (state.pauseRequested || message === '__paused__') {
        task.status = 'paused'
        task.speed = 0
        task.eta = undefined
        task.error = undefined
        this.persist()
        this.emitUpdate(task)
        return
      }
      task.status = 'error'
      task.speed = 0
      task.eta = undefined
      task.error = message
      this.persist()
      this.emitUpdate(task)
    }
  }

  private async finalize(task: DownloadTask, finalPath: string, settings: Settings): Promise<void> {
    task.coverEmbedded = false
    task.lyricsEmbedded = false
    task.tagError = undefined
    let cover: CoverData | null = null
    let lyric = ''
    try {
      if (settings.embedCover) {
        // 默认直接使用音源自带图片；只有音源没有封面时才回退单源接口，不再自动多源换优
        let picUrl = task.track.pic || null
        if (!picUrl) picUrl = await this.api.getPic(task.track, 500).catch(() => null)
        if (picUrl) {
          const buffer = await downloadBuffer(picUrl)
          cover = { buffer, mime: detectImageMime(buffer) }
        }
      }
    } catch {
      cover = null
    }
    try {
      if (settings.embedLyrics || settings.saveLrcFile) {
        const res = await this.api.getLyric(task.track)
        lyric = res.lyric || ''
      }
    } catch {
      lyric = ''
    }
    if (settings.saveLrcFile && lyric) {
      try {
        const lrcPath = finalPath.replace(/\.[^.]+$/, '.lrc')
        await fs.promises.writeFile(lrcPath, lyric, 'utf8')
      } catch {
        // sidecar is optional
      }
    }
    if (settings.embedCover || settings.embedLyrics) {
      try {
        const result = await embedTags(finalPath, {
          title: task.track.name,
          artist: (task.track.artist || []).join(' / ') || '未知歌手',
          album: task.track.album || '未知专辑',
          cover,
          lyric,
          embedCover: settings.embedCover,
          embedLyrics: settings.embedLyrics
        })
        task.coverEmbedded = result.coverEmbedded
        task.lyricsEmbedded = result.lyricsEmbedded
        if (result.note) task.tagError = result.note
      } catch (err: any) {
        task.tagError = `标签写入失败：${err?.message || err}`
      }
    }
    // 手动换源后替换本地文件：新文件打标完成后再删除旧文件，删除失败则保留新旧两份
    if (task.replaceLocalPath && task.filePath) {
      const oldPath = task.replaceLocalPath
      if (task.filePath === oldPath) {
        task.replacedLocalPath = oldPath
        task.replaceLocalPath = undefined
      } else {
        let removed = false
        try {
          await fs.promises.unlink(oldPath)
          removed = true
        } catch (err: any) {
          if (err?.code === 'ENOENT') removed = true
        }
        if (removed) {
          task.replacedLocalPath = oldPath
          task.replaceLocalPath = undefined
          try {
            const lrcPath = oldPath.replace(/\.[^.]+$/, '.lrc')
            await fs.promises.unlink(lrcPath).catch(() => undefined)
          } catch {
            // ignore
          }
          const staleIds = new Set(
            this.tasks
              .filter((t) => t !== task && t.status === 'completed' && t.filePath === oldPath)
              .map((t) => t.id)
          )
          if (staleIds.size) this.tasks = this.tasks.filter((t) => !staleIds.has(t.id))
        } else {
          task.replaceLocalPath = undefined
          const note = '新音源已下载，但旧本地文件删除失败，已在下载目录保留新文件'
          task.tagError = task.tagError ? `${task.tagError}；${note}` : note
        }
      }
    }
    task.status = 'completed'
    task.progress = 100
    task.completedAt = Date.now()
    task.speed = 0
    task.eta = 0
    task.error = undefined
    this.persist()
    this.emitUpdate(task)
    this.emit('completed', { ...task })
  }

  pause(id: string): void {
    const task = this.tasks.find((t) => t.id === id)
    if (!task) return
    if (task.status === 'queued') {
      task.status = 'paused'
      task.error = undefined
      this.persist()
      this.emitUpdate(task)
      return
    }
    const state = this.active.get(id)
    if (state) {
      state.pauseRequested = true
      state.req?.destroy(new Error('__paused__'))
      state.res?.destroy(new Error('__paused__'))
    }
  }

  resume(id: string): void {
    const task = this.tasks.find((t) => t.id === id)
    if (!task) return
    if (task.status !== 'paused' && task.status !== 'error') return
    if (task.status === 'error' && task.error?.includes('试听片段')) {
      // allow retry anyway
    }
    task.status = 'queued'
    task.error = undefined
    this.persist()
    this.emitUpdate(task)
    this.pump()
  }

  retry(id: string): void {
    this.resume(id)
  }

  cancel(id: string): void {
    const task = this.tasks.find((t) => t.id === id)
    if (!task) return
    const state = this.active.get(id)
    if (state) {
      state.cancelRequested = true
      state.req?.destroy(new Error('__cancelled__'))
      state.res?.destroy(new Error('__cancelled__'))
      return
    }
    if (task.filePath) {
      fs.promises.rm(`${task.filePath}.part`, { force: true }).catch(() => undefined)
    }
    this.tasks = this.tasks.filter((t) => t.id !== id)
    this.persist()
    this.emitUpdate(task)
  }

  remove(id: string, deleteFile = false): void {
    const task = this.tasks.find((t) => t.id === id)
    if (!task) return
    const state = this.active.get(id)
    if (state) {
      state.cancelRequested = true
      state.req?.destroy(new Error('__cancelled__'))
      state.res?.destroy(new Error('__cancelled__'))
    }
    if (task.filePath) {
      fs.promises.rm(`${task.filePath}.part`, { force: true }).catch(() => undefined)
      if (deleteFile) {
        fs.promises.rm(task.filePath, { force: true }).catch(() => undefined)
        const lrc = task.filePath.replace(/\.[^.]+$/, '.lrc')
        fs.promises.rm(lrc, { force: true }).catch(() => undefined)
      }
    }
    this.tasks = this.tasks.filter((t) => t.id !== id)
    this.persist()
    this.emitUpdate(task)
  }

  clearCompleted(): void {
    this.tasks = this.tasks.filter((t) => t.status !== 'completed')
    this.persist()
    this.emitUpdate()
  }

  pauseMany(ids: string[]): void {
    for (const id of ids) this.pause(id)
  }

  resumeMany(ids: string[]): void {
    for (const id of ids) this.resume(id)
    this.pump()
  }

  removeMany(ids: string[], deleteFile = false): void {
    for (const id of ids) this.remove(id, deleteFile)
  }

  notifySettingsChanged(): void {
    this.pump()
  }

  shutdown(): void {
    for (const [id, state] of this.active) {
      const task = this.tasks.find((t) => t.id === id)
      if (task && (task.status === 'downloading' || task.status === 'resolving' || task.status === 'processing')) {
        task.status = 'queued'
        task.speed = 0
      }
      state.pauseRequested = true
      state.req?.destroy(new Error('__paused__'))
      state.res?.destroy(new Error('__paused__'))
    }
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    this.persist()
  }
}

export function describeQuality(br: number): string {
  return qualityLabel(br)
}
