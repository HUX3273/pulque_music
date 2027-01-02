import { beforeEach, describe, expect, it, vi } from 'vitest'
import cryptoNode, { webcrypto } from 'node:crypto'
import type { CloudMusicEntry, CloudMusicManifest, CloudMusicUploadRequest, Track } from '@shared/types'
import { cloudMusicEntryId, cloudMusicObjectPath, validateCloudMusicManifest } from '@shared/cloudMusic'

if (!globalThis.crypto?.subtle) {
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
}

const prefStore = new Map<string, string>()
vi.mock('@capacitor/preferences', () => ({
  Preferences: {
    get: async ({ key }: { key: string }) => ({ value: prefStore.get(key) ?? null }),
    set: async ({ key, value }: { key: string; value: string }) => {
      prefStore.set(key, value)
    },
    remove: async ({ key }: { key: string }) => {
      prefStore.delete(key)
    }
  }
}))

const files = new Map<string, Buffer>()
const remote = new Map<string, string>()
const objectSizes = new Map<string, number>()
const objectsEnc = new Map<string, { cipher: Buffer; iv: Buffer; plainHash: string }>()
let remoteEtagSeq = 1
let forceConflictOnce = false
let forceWrongObjectHeadSize = false
let hashDelayMs = 0
let uploadInvokeCount = 0
let davCalls: Array<{ url: string; method: string; headers?: Record<string, string> }> = []
const DOWNLOAD_CACHE_DIR = '/data/user/0/com.qiyin.music/files/cloud-music-cache'
const BASE = 'https://cloud.test/'
const ACCOUNT = 'acc-admin-test'
const MANIFEST_PATH = `Qiyin/accounts/${ACCOUNT}/music/manifest.json`

function pathOf(url: string): string {
  const u = new URL(url)
  return u.pathname.replace(/^\/+/, '')
}

function b64ToBuf(b64: string): Buffer {
  return Buffer.from(b64, 'base64')
}

function makeAuthHeader(): string {
  return 'Basic ' + Buffer.from('u:p').toString('base64')
}

function parseDavBody(opts: any): string {
  if (typeof opts.body === 'string') return opts.body
  if (typeof opts.data === 'string') return opts.data
  if (opts.data == null) return ''
  return String(opts.data)
}

async function fakeDav(url: string, opts: any = {}): Promise<any> {
  const method = String(opts.method || 'GET').toUpperCase()
  const path = pathOf(url)
  davCalls.push({ url, method, headers: opts.headers })
  const headers = opts.headers || {}
  if (method === 'MKCOL') return { status: 201, text: '' }
  if (method === 'HEAD') {
    if (path.endsWith('/manifest.json')) {
      if (!remote.has(path)) return { status: 404, text: '' }
      return { status: 200, text: '', etag: `"m-${remoteEtagSeq}"`, contentLength: String(remote.get(path)!.length) }
    }
    return remote.has(path)
      ? {
          status: 200,
          text: '',
          contentLength: forceWrongObjectHeadSize
            ? String((objectSizes.get(path) || 0) - 1)
            : objectSizes.has(path)
              ? String(objectSizes.get(path))
              : undefined
        }
      : { status: 404, text: '' }
  }
  if (method === 'GET') {
    if (!remote.has(path)) return { status: 404, text: '' }
    return { status: 200, text: remote.get(path)!, etag: `"m-${remoteEtagSeq}"` }
  }
  if (method === 'PUT') {
    if (path.endsWith('/manifest.json')) {
      if (forceConflictOnce) {
        forceConflictOnce = false
        return { status: 412, text: 'precondition failed' }
      }
      if (headers['If-None-Match'] === '*' && remote.has(path)) return { status: 412, text: '' }
      if (headers['If-Match'] && headers['If-Match'] !== `"m-${remoteEtagSeq}"`) return { status: 412, text: '' }
    }
    remote.set(path, parseDavBody(opts))
    remoteEtagSeq++
    return { status: 201, text: '', etag: `"m-${remoteEtagSeq}"` }
  }
  if (method === 'DELETE') {
    remote.delete(path)
    return { status: 204, text: '' }
  }
  return { status: 405, text: 'method not allowed' }
}

const session = {
  config: {
    provider: 'qiyin',
    url: BASE,
    username: '13800000000',
    accountId: ACCOUNT,
    remotePath: `${MANIFEST_PATH.replace('/music/manifest.json', '/qiyin-sync.json')}`,
    deviceId: 'device-test',
    deviceName: 'QA'
  },
  auth: makeAuthHeader(),
  passphrase: 'test-passphrase-0123456789',
  accountId: ACCOUNT,
  account: { phone: '13800000000', accountId: ACCOUNT, authSalt: '', authHash: '', encSalt: '', role: 'admin' },
  isAdmin: true,
  deviceId: 'device-test'
}

vi.mock('../../src/mobile/sync', async (importOriginal) => {
  const actual = await importOriginal<any>()
  return {
    ...actual,
    mobileCloudSession: async () => session,
    davRequest: (url: string, opts?: any) => fakeDav(url, opts),
    ensureParent: async () => undefined
  }
})

vi.mock('../../src/mobile/native', () => ({
  PulqueNative: {
    async cloudHashAudioFile({ path }: { path?: string }) {
      if (hashDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, hashDelayMs))
      const buf = files.get(String(path))
      if (!buf) throw new Error('missing file')
      return { sha256: cryptoNode.createHash('sha256').update(buf).digest('hex'), size: buf.length }
    },
    async cloudUploadAudioFile(opts: any) {
      uploadInvokeCount++
      const plain = files.get(String(opts.sourcePath))
      if (!plain) throw new Error('missing source')
      const key = b64ToBuf(opts.keyB64)
      const iv = b64ToBuf(opts.ivB64)
      const cipher = cryptoNode.createCipheriv('aes-256-gcm', key, iv)
      const encrypted = Buffer.concat([cipher.update(plain), cipher.final()])
      const tag = cipher.getAuthTag()
      objectsEnc.set(opts.url, { cipher: Buffer.concat([encrypted, tag]), iv, plainHash: cryptoNode.createHash('sha256').update(plain).digest('hex') })
      remote.set(pathOf(opts.url), 'encrypted-object')
      objectSizes.set(pathOf(opts.url), encrypted.length + tag.length)
      return { status: 201, etag: '"obj"', plainSize: plain.length, encryptedSize: plain.length + 16, errorText: '' }
    },
    async cloudDownloadAudioFile(opts: any) {
      const rec = objectsEnc.get(opts.url)
      if (!rec) throw new Error('object not found')
      if (!remote.has(pathOf(opts.url))) throw new Error('remote object deleted')
      const key = b64ToBuf(opts.keyB64)
      const iv = b64ToBuf(opts.ivB64)
      const data = rec.cipher
      const decipher = cryptoNode.createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAuthTag(data.subarray(data.length - 16))
      const plain = Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()])
      const hash = cryptoNode.createHash('sha256').update(plain).digest('hex')
      if (hash !== opts.contentHash) throw new Error('hash mismatch')
      const outPath = `${DOWNLOAD_CACHE_DIR}/${hash}.${opts.ext || 'mp3'}`
      files.set(outPath, plain)
      return { path: outPath, size: plain.length, cached: false }
    },
    async cloudAudioCacheStats() {
      return { count: 0, bytes: 0 }
    },
    async cloudCancelUpload() {
      return { cancelled: true }
    },
    async updateTransferNotification() {
      return undefined
    },
    async clearTransferNotification() {
      return undefined
    }
  }
}))

let mobileCloudMusic: typeof import('../../src/mobile/cloudMusic').mobileCloudMusic

function makeTrack(over: Partial<Track> = {}): Track {
  return {
    id: 'local-1',
    name: '测试云端歌曲',
    artist: ['测试歌手'],
    album: '测试专辑',
    duration: 96000,
    source: 'local',
    filePath: '/music/test.wav',
    fileName: 'test.wav',
    format: 'wav',
    bitrate: 705000,
    size: 4096,
    pic: 'https://img.example/cover.jpg',
    overrideKey: 'override-abc',
    ...over
  }
}

async function decryptManifestFile(): Promise<CloudMusicManifest> {
  const { decryptEnvelopeJson } = await import('../../src/mobile/sync')
  const raw = await decryptEnvelopeJson<any>(remote.get(MANIFEST_PATH)!, session.passphrase)
  const res = validateCloudMusicManifest(raw, ACCOUNT)
  if (!res.ok) {
    throw new Error('清单校验失败：' + JSON.stringify({ errors: res.errors, raw, keys: [...remote.keys()] }))
  }
  return res.manifest!
}

describe('移动端自建云端曲库服务', () => {
  beforeEach(async () => {
    files.clear()
    remote.clear()
    objectSizes.clear()
    objectsEnc.clear()
    prefStore.clear()
    davCalls = []
    remoteEtagSeq = 1
    forceConflictOnce = false
    forceWrongObjectHeadSize = false
    hashDelayMs = 0
    uploadInvokeCount = 0
    files.set('/music/test.wav', Buffer.from('PQ-CLOUD-TEST-AUDIO-DATA-'.repeat(150) + 'END'))
    mobileCloudMusic = (await import('../../src/mobile/cloudMusic')).mobileCloudMusic
    mobileCloudMusic.resetMemoryCache()
  })

  it('空清单读取可用；管理员上传加密对象、清单、封面 blob，重复上传去重合并并保留远端封面', async () => {
    const view = await mobileCloudMusic.manifest({ revalidate: true })
    expect(view.available).toBe(true)
    expect(view.isAdmin).toBe(true)
    expect(view.source).toBe('remote')
    expect(view.entries).toHaveLength(0)

    const coverDataUrl = 'data:image/png;base64,' + Buffer.from('fake-cover-bytes-for-test').toString('base64')
    const track = makeTrack()
    const req: CloudMusicUploadRequest = {
      track,
      syncId: 'sync-cloud-1',
      aliases: ['extra:alias1'],
      coverDataUrl,
      picUrl: 'https://img.example/cover.jpg',
      fileName: 'test.wav'
    }
    const result = await mobileCloudMusic.uploadTrack(req)
    expect(result.ok).toBe(true)
    expect(result.deduped).toBe(false)
    expect(result.uploadedBytes).toBe(files.get('/music/test.wav')!.length)
    const entry = result.entry
    expect(entry.id).toBe(cloudMusicEntryId(cryptoNode.createHash('sha256').update(files.get('/music/test.wav')!).digest('hex')))
    expect(entry.objectPath).toBe(cloudMusicObjectPath(entry.contentHash))
    expect(entry.enc.alg).toBe('AES-256-GCM')
    expect(entry.enc.encSize).toBe(entry.enc.plainSize + 16)
    expect(entry.cover?.hash).toBeTruthy()
    expect(entry.pic).toBe('https://img.example/cover.jpg')
    expect(entry.aliases).toContain('extra:alias1')
    expect(entry.aliases).toContain('override-abc')
    expect(entry.syncId).toBe('sync-cloud-1')

    const rawManifestText = remote.get(MANIFEST_PATH)!
    expect(rawManifestText).not.toContain('测试云端歌曲')
    expect(rawManifestText).not.toContain('test.wav')
    const manifest = await decryptManifestFile()
    expect(manifest.revision).toBe(1)
    expect(manifest.entries).toHaveLength(1)
    const coverPath = `Qiyin/accounts/${ACCOUNT}/music/covers/${entry.cover!.hash}.json`
    expect(remote.has(coverPath)).toBe(true)
    expect(remote.has(`Qiyin/accounts/${ACCOUNT}/${entry.objectPath}`)).toBe(true)

    // 相同内容再次上传：不重复上传音频，合并别名并补全条目
    const uploadCallsBefore = objectsEnc.size
    const second = await mobileCloudMusic.uploadTrack({
      track: makeTrack({ name: '新标题', artist: ['新歌手'], pic: null }),
      syncId: 'sync-cloud-2',
      aliases: ['extra:alias2']
    })
    expect(second.deduped).toBe(true)
    expect(second.uploadedBytes).toBe(0)
    expect(objectsEnc.size).toBe(uploadCallsBefore)
    expect(second.entry.aliases).toContain('extra:alias1')
    expect(second.entry.aliases).toContain('extra:alias2')
    expect(second.manifestRevision).toBe(2)
  })

  it('跨端下载：解包内容密钥、校验明文哈希并返回缓存路径；封面 blob 可读取', async () => {
    const coverDataUrl = 'data:image/jpeg;base64,' + Buffer.from('cover-jpeg-bytes').toString('base64')
    const uploaded = await mobileCloudMusic.uploadTrack({
      track: makeTrack(),
      syncId: 'sync-cloud-1',
      coverDataUrl
    })
    const audio = await mobileCloudMusic.ensureAudio(uploaded.entry.id)
    expect(audio.ok).toBe(true)
    expect(audio.size).toBe(files.get('/music/test.wav')!.length)
    expect(files.get(audio.path)?.toString()).toBe(files.get('/music/test.wav')!.toString())

    const cover = await mobileCloudMusic.cover(uploaded.entry.id)
    expect(cover.ok).toBe(true)
    expect(cover.dataUrl).toBe(coverDataUrl)
    const secondCover = await mobileCloudMusic.cover(uploaded.entry.id)
    expect(secondCover.dataUrl).toBe(coverDataUrl)
  })

  it('清单并发冲突 412 时拉取远端重新合并，最多 5 次后成功', async () => {
    await mobileCloudMusic.uploadTrack({ track: makeTrack(), syncId: 'sync-a' })
    // 模拟另一端上传另一份音频，修改远端清单与 ETag
    const otherTrack = makeTrack({ name: '另一首歌', filePath: '/music/other.wav', fileName: 'other.wav' })
    files.set('/music/other.wav', Buffer.from('OTHER-AUDIO-DATA-'.repeat(100)))
    // 直接走正常上传得到清单 revision 2，然后强制下一次 PUT 冲突一次
    await mobileCloudMusic.uploadTrack({ track: otherTrack, syncId: 'sync-b' })
    const before = await decryptManifestFile()
    expect(before.entries).toHaveLength(2)
    forceConflictOnce = true
    files.set('/music/third.wav', Buffer.from('THIRD-AUDIO-DATA-'.repeat(80)))
    const third = await mobileCloudMusic.uploadTrack({
      track: makeTrack({ name: '第三首', filePath: '/music/third.wav', fileName: 'third.wav' }),
      syncId: 'sync-c'
    })
    expect(third.ok).toBe(true)
    const after = await decryptManifestFile()
    expect(after.entries).toHaveLength(3)
    expect(after.revision).toBeGreaterThan(before.revision)
  })

  it('管理员删除条目后清单移除且对象被清理；缓存统计与清理桥接可用', async () => {
    const uploaded = await mobileCloudMusic.uploadTrack({ track: makeTrack(), syncId: 'sync-del' })
    const objectPath = `Qiyin/accounts/${ACCOUNT}/${uploaded.entry.objectPath}`
    expect([...remote.keys()]).toContain(objectPath)
    expect(remote.has(objectPath)).toBe(true)
    const view = await mobileCloudMusic.deleteEntry(uploaded.entry.id)
    expect(view.entries).toHaveLength(0)
    expect(remote.has(objectPath)).toBe(false)
    const manifest = await decryptManifestFile()
    expect(manifest.entries).toHaveLength(0)
    const stats = await mobileCloudMusic.cacheStats()
    expect(stats).toEqual({ count: 0, bytes: 0 })
  })

  it('上传前的哈希阶段收到取消请求会立即终止，不启动音频上传也不写清单', async () => {
    hashDelayMs = 80
    const task = mobileCloudMusic.uploadTrack({
      track: makeTrack(),
      syncId: 'sync-cancel',
      requestId: 'req-cancel-1'
    })
    await new Promise((resolve) => setTimeout(resolve, 15))
    const cancelled = await mobileCloudMusic.cancelUpload('req-cancel-1')
    expect(cancelled).toBe(true)
    await expect(task).rejects.toThrow(/上传已取消/)
    expect(uploadInvokeCount).toBe(0)
    expect(remote.has(MANIFEST_PATH)).toBe(false)
  })

  it('服务端返回 2xx 但对象大小校验不通过时不会写入坏清单', async () => {
    forceWrongObjectHeadSize = true
    await expect(mobileCloudMusic.uploadTrack({ track: makeTrack(), syncId: 'sync-bad-size' })).rejects.toThrow(/完整性校验失败|上传失败/)
    expect(uploadInvokeCount).toBe(3)
    expect(remote.has(MANIFEST_PATH)).toBe(false)
  })

  it('非管理员禁止上传与删除', async () => {
    const originalIsAdmin = session.isAdmin
    const originalRole = session.account.role
    try {
      session.isAdmin = false
      session.account.role = 'user'
      await expect(mobileCloudMusic.uploadTrack({ track: makeTrack(), syncId: 'x' })).rejects.toThrow(/仅管理员/)
      await expect(mobileCloudMusic.deleteEntry('cm_' + 'a'.repeat(24))).rejects.toThrow(/仅管理员/)
    } finally {
      session.isAdmin = originalIsAdmin
      session.account.role = originalRole
    }
  })
})
