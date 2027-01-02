import { describe, expect, it } from 'vitest'
import type { CloudMusicEntry, CloudMusicManifest, Track } from '@shared/types'
import {
  CloudMusicIndex,
  cloudMusicEntryId,
  cloudMusicObjectPath,
  emptyCloudMusicManifest,
  materializeCloudTrack,
  mergeCloudMusicEntry,
  sanitizeCloudMusicEntry,
  totalCloudMusicBytes,
  validateCloudMusicManifest
} from '@shared/cloudMusic'
import { isCloudAdminAccount } from '@shared/cloudAccounts'
import { sanitizeTrack } from '@shared/syncProtocol'
import { localSyncId } from '@/lib/localSync'

const HASH_A = 'a'.repeat(64)
const HASH_B = 'b'.repeat(64)
const B64_48 = Buffer.alloc(48, 7).toString('base64')
const B64_12 = Buffer.alloc(12, 3).toString('base64')

function makeEntry(over: Partial<CloudMusicEntry> & { contentHash?: string } = {}): CloudMusicEntry {
  const contentHash = over.contentHash || HASH_A
  const plainSize = over.size || over.enc?.plainSize || 123456
  const base: CloudMusicEntry = {
    id: cloudMusicEntryId(contentHash),
    contentHash,
    objectPath: cloudMusicObjectPath(contentHash),
    enc: {
      alg: 'AES-256-GCM',
      keyWrapped: B64_48,
      keyIv: B64_12,
      iv: B64_12,
      plainSize,
      encSize: plainSize + 16
    },
    name: 'Snow halation',
    artist: ['μ\'s'],
    album: 'Snow halation',
    duration: 256000,
    format: 'flac',
    bitrate: 1000,
    lossless: true,
    size: plainSize,
    syncId: 'cloud-sync-fixed-1',
    uploadedAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...over
  }
  return base
}

function makeManifest(entries: CloudMusicEntry[], accountId = 'acc-admin'): CloudMusicManifest {
  return {
    version: 1,
    accountId,
    revision: 3,
    updatedAt: 1_700_000_000_000,
    entries
  }
}

describe('自建云端曲库协议与校验', () => {
  it('路径与条目 ID 基于校验后的内容哈希，拒绝非法哈希', () => {
    expect(cloudMusicEntryId(HASH_A)).toBe(`cm_${HASH_A.slice(0, 24)}`)
    expect(cloudMusicObjectPath(HASH_A)).toBe(`music/objects/${HASH_A}.pqm`)
    expect(() => cloudMusicObjectPath('../evil')).toThrow()
    expect(() => cloudMusicEntryId('xyz')).toThrow()
  })

  it('清单校验按 contentHash 去重并保留较新元数据，拒绝错误账号与无效条目', () => {
    const oldEntry = makeEntry({ updatedAt: 1_700_000_000_000 })
    const newEntry = makeEntry({ updatedAt: 1_700_000_100_000, name: 'Snow halation (新)', aliases: ['src:new'] })
    const badEntry = { ...makeEntry({ contentHash: HASH_B }), enc: { ...makeEntry().enc, encSize: 10 } }
    const manifest = makeManifest([oldEntry, newEntry, badEntry as unknown as CloudMusicEntry])
    const res = validateCloudMusicManifest(manifest, 'acc-admin')
    expect(res.ok).toBe(false)
    expect(res.manifest?.entries).toHaveLength(1)
    expect(res.manifest?.entries[0].name).toBe('Snow halation (新)')
    expect(validateCloudMusicManifest(manifest, 'other-account').errors.join()).toContain('不匹配')
  })

  it('条目规范化处理加密参数、远程封面与相对路径，拒绝相对路径伪造', () => {
    const entry = makeEntry({ pic: 'https://img.example/cover.jpg', fileName: 'snow.flac' })
    const parsed = sanitizeCloudMusicEntry(entry)
    expect(parsed?.id).toBe(entry.id)
    expect(parsed?.pic).toBe('https://img.example/cover.jpg')
    expect(sanitizeCloudMusicEntry({ ...entry, objectPath: 'music/objects/other.pqm' })).toBeNull()
    // AES-GCM 包裹 32 字节内容密钥 = 48 字节（32 密文 + 16 tag）；长度不符或非规范 base64 一律拒绝
    expect(sanitizeCloudMusicEntry({ ...entry, enc: { ...entry.enc, keyWrapped: Buffer.alloc(60, 7).toString('base64') } })).toBeNull()
    expect(sanitizeCloudMusicEntry({ ...entry, enc: { ...entry.enc, keyWrapped: Buffer.alloc(32, 7).toString('base64') } })).toBeNull()
    expect(sanitizeCloudMusicEntry({ ...entry, enc: { ...entry.enc, keyWrapped: 'not-base64!' } })).toBeNull()
    expect(sanitizeCloudMusicEntry({ ...entry, pic: 'file:///etc/passwd' })?.pic).toBeNull()
    expect(sanitizeCloudMusicEntry({ ...entry, pic: 'data:image/png;base64,AAAA' })?.pic).toBeNull()
  })

  it('同步协议保留合法 cloud 引用，丢弃非法引用', () => {
    const track: Track = {
      id: 'local-1',
      name: 'Snow halation',
      artist: ['μ\'s'],
      album: 'Snow halation',
      duration: 256000,
      source: 'local',
      cloud: { entryId: cloudMusicEntryId(HASH_A), contentHash: HASH_A, syncId: 'cloud-sync-fixed-1' }
    }
    const clean = sanitizeTrack(track)
    expect(clean?.cloud).toEqual(track.cloud)
    const bad = sanitizeTrack({ ...track, cloud: { entryId: 'bad', contentHash: 'bad' } })
    expect(bad?.cloud).toBeUndefined()
  })
})

describe('云端曲库匹配索引', () => {
  const entryA = makeEntry()
  const entryB = makeEntry({
    contentHash: HASH_B,
    name: '我不想忘记你',
    artist: ['郭静'],
    album: '下一个天亮',
    duration: 240000,
    syncId: 'cloud-sync-fixed-2'
  })
  const index = new CloudMusicIndex(makeManifest([entryA, entryB]))

  it('已绑定 cloud 引用走 O(1) 直接命中；失效绑定时不误配其他歌曲', () => {
    const bound: Track = {
      id: 'x',
      name: '任意名字',
      artist: ['未知'],
      source: 'local',
      cloud: { entryId: entryA.id, contentHash: HASH_A, syncId: entryA.syncId }
    }
    expect(index.find(bound)?.id).toBe(entryA.id)
    const stale: Track = {
      ...bound,
      cloud: { entryId: cloudMusicEntryId('f'.repeat(64)), contentHash: 'f'.repeat(64), syncId: 'gone' }
    }
    expect(index.find(stale)).toBeNull()
  })

  it('支持 overrideKey/来源引用别名匹配，以及同名同歌手按时长消歧', () => {
    const aliased = makeEntry({ ...entryA, aliases: ['logical-123'] })
    const idx = new CloudMusicIndex(makeManifest([aliased]))
    const byOverride: Track = {
      id: 'net-1',
      name: '另一个标题',
      artist: ['其他'],
      source: 'netease',
      overrideKey: 'logical-123'
    }
    expect(idx.find(byOverride)?.id).toBe(aliased.id)

    const liveVersion = makeEntry({
      contentHash: 'c'.repeat(64),
      name: '我不想忘记你',
      artist: ['郭静'],
      duration: 180000,
      syncId: 'cloud-live'
    })
    const idx2 = new CloudMusicIndex(makeManifest([entryB, liveVersion]))
    const studio: Track = { id: 'n', name: '我不想忘记你', artist: ['郭静'], duration: 241000, source: 'netease' }
    expect(idx2.find(studio)?.syncId).toBe(entryB.syncId)
  })

  it('同名不同歌手共享文件名时，不被 file: 弱别名误导到另一首云端音源（Superstar 场景）', () => {
    const entryByOther = makeEntry({
      contentHash: 'd'.repeat(64),
      name: 'Superstar',
      artist: ['Mandy Moore'],
      album: 'Cover Album',
      duration: 229000,
      fileName: 'Superstar.flac',
      syncId: 'cloud-superstar-mandy'
    })
    const entryByTarget = makeEntry({
      contentHash: 'e'.repeat(64),
      name: 'Superstar',
      artist: ['Jamelia'],
      album: 'Thank You',
      duration: 215000,
      fileName: 'Superstar.flac',
      syncId: 'cloud-superstar-jamelia'
    })
    const idx = new CloudMusicIndex(makeManifest([entryByOther, entryByTarget]))
    const target: Track = {
      id: 'netease-superstar',
      name: 'Superstar',
      artist: ['Jamelia'],
      album: 'Thank You',
      duration: 216000,
      fileName: 'Superstar.flac',
      source: 'netease'
    }
    expect(idx.find(target)?.syncId).toBe(entryByTarget.syncId)
    // 云端只有其他歌手的 Superstar 时也不能靠同名文件误配
    const onlyOther = new CloudMusicIndex(makeManifest([entryByOther]))
    expect(onlyOther.find(target)).toBeNull()
  })

  it('模糊匹配要求标题相似且歌手/时长兼容，不跨歌手或跨时长误匹配', () => {
    const fuzzy: Track = {
      id: 'n2',
      name: 'Snow halaton',
      artist: ['μ\'s'],
      duration: 255000,
      source: 'netease'
    }
    expect(index.find(fuzzy, { allowFuzzy: false })).toBeNull()
    expect(index.find(fuzzy)?.syncId).toBe(entryA.syncId)

    const wrongArtist: Track = {
      id: 'n3',
      name: 'Snow halation',
      artist: ['完全不同的歌手'],
      duration: 255000,
      source: 'netease'
    }
    expect(index.find(wrongArtist)).toBeNull()

    const wrongDuration: Track = {
      id: 'n4',
      name: 'Snow halation',
      artist: ['μ\'s'],
      duration: 120000,
      source: 'netease'
    }
    expect(index.find(wrongDuration)).toBeNull()
  })

  it('2000 条清单构建与查询在性能预算内', () => {
    const big: CloudMusicEntry[] = []
    for (let i = 0; i < 2000; i++) {
      const hash = i.toString(16).padStart(64, '0')
      big.push(makeEntry({ contentHash: hash, name: `歌曲 ${i}`, syncId: `sync-${i}`, duration: 180000 + (i % 60) * 1000 }))
    }
    const started = performance.now()
    const idx = new CloudMusicIndex(makeManifest(big))
    const buildMs = performance.now() - started
    expect(idx.size).toBe(2000)
    const queryStart = performance.now()
    const target = big[1500]
    const found = idx.find({
      id: 'q',
      name: target.name,
      artist: target.artist,
      duration: target.duration,
      source: 'netease'
    })
    const queryMs = performance.now() - queryStart
    expect(found?.syncId).toBe('sync-1500')
    expect(buildMs).toBeLessThan(2500)
    expect(queryMs).toBeLessThan(30)
    const again = idx.find({
      id: 'q',
      name: target.name,
      artist: target.artist,
      duration: target.duration,
      source: 'netease'
    })
    expect(again?.syncId).toBe('sync-1500')
  })
})

describe('云端曲目物化、合并与身份稳定', () => {
  it('物化后保持 source=local、固化 syncId 并写入 cloud 引用', () => {
    const entry = makeEntry({ pic: 'https://img.example/a.jpg' })
    const base: Track = {
      id: 'old-local-id',
      name: '旧名字',
      artist: ['旧歌手'],
      source: 'local',
      filePath: '/tmp/old.mp3',
      overrideKey: 'logical-keep',
      manualCoverUrl: 'data:image/png;base64,AAAA'
    }
    const track = materializeCloudTrack(entry, base, { filePath: '/cache/cloud.flac' })
    expect(track.source).toBe('local')
    expect(track.id).toBe(entry.syncId)
    expect(track.name).toBe(entry.name)
    expect(track.filePath).toBe('/cache/cloud.flac')
    expect(track.cloud).toEqual({ entryId: entry.id, contentHash: entry.contentHash, syncId: entry.syncId })
    expect(track.overrideKey).toBe('logical-keep')
    expect(track.manualCoverUrl).toBe('data:image/png;base64,AAAA')
    expect(track.pic).toBe('https://img.example/a.jpg')
  })

  it('绑定 cloud 后 localSyncId 不随标题/歌手/专辑/时长元数据修正而漂移', () => {
    const a = localSyncId({ name: '歌名 A', artist: ['甲'], album: '专辑', duration: 200000 })
    const b = localSyncId({
      name: '歌名 B',
      artist: ['乙'],
      album: '其他',
      duration: 180000,
      cloud: { entryId: makeEntry().id, contentHash: HASH_A, syncId: 'cloud-sync-fixed-1' }
    })
    const c = localSyncId({
      name: '完全不同的写法',
      artist: ['丙'],
      album: '',
      duration: 999000,
      cloud: { entryId: makeEntry().id, contentHash: HASH_A, syncId: 'cloud-sync-fixed-1' }
    })
    expect(b).toBe('cloud-sync-fixed-1')
    expect(b).toBe(c)
    expect(a).not.toBe(b)
  })

  it('清单合并同一 contentHash 只保留一条并合并别名，体积统计准确', () => {
    const e1 = makeEntry({ aliases: ['alias:a'] })
    const manifest = mergeCloudMusicEntry(emptyCloudMusicManifest('acc-admin'), e1, 1000)
    const e2 = makeEntry({ aliases: ['alias:b'], updatedAt: 5000 })
    const merged = mergeCloudMusicEntry(manifest, e2, 6000)
    expect(merged.entries).toHaveLength(1)
    expect(merged.entries[0].aliases?.sort()).toEqual(['alias:a', 'alias:b'])
    expect(merged.revision).toBe(2)
    expect(totalCloudMusicBytes(merged.entries)).toBe(e1.size)
  })

  it('管理员权限仅授予管理员账号', () => {
    expect(isCloudAdminAccount({ phone: '13554021363', accountId: 'u_4113d4980887ce32', role: 'admin' } as any)).toBe(true)
    expect(isCloudAdminAccount({ phone: '13800000000', accountId: 'u_x', role: 'user' } as any)).toBe(false)
    expect(isCloudAdminAccount(null)).toBe(false)
  })
})
