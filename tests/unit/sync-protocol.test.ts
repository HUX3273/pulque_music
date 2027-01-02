import { describe, expect, it } from 'vitest'
import type { CoverOverride, Settings, SyncPayload, Track } from '@shared/types'
import {
  SYNC_SCHEMA_VERSION,
  coverBlobRemotePath,
  externalizeCoverOverrides,
  hydrateCoverOverrides,
  mergeSettingsByField,
  parseCoverBlobFile,
  parseCoverDataUrl,
  pruneSyncTombstones,
  sha256Hex,
  validateAndMigrateSyncPayload,
  validateBackupData,
  type CoverBlobFileContent
} from '@shared/syncProtocol'

const T = (source: string, id: string, name: string, artist = '歌手'): Track => ({
  source: source as any,
  id,
  name,
  artist: [artist],
  album: '专辑',
  duration: 200000
})

function minimalPayload(patch: Partial<SyncPayload> = {}): SyncPayload {
  return {
    version: 1,
    schemaVersion: SYNC_SCHEMA_VERSION,
    updatedAt: 1000,
    deviceId: 'dev-a',
    settingsUpdatedAt: 0,
    settingsMeta: {},
    data: {
      favorites: [],
      playlists: [],
      history: [],
      searchHistory: [],
      settings: {},
      lyricOverrides: {},
      coverOverrides: {},
      sourceOverrides: {},
      lyricOffsets: {}
    },
    tombstones: { deletedPlaylists: {}, favoriteMeta: {}, historyRemoved: {}, searchHistoryMeta: {} },
    ...patch
  }
}

function canonical(value: any): any {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    const out: Record<string, any> = {}
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = canonical(value[key])
    }
    return out
  }
  return value
}

function stableMergeResult(payload: SyncPayload) {
  const clone = JSON.parse(JSON.stringify(payload))
  delete clone.updatedAt
  delete clone.deviceId
  delete clone.deviceName
  return canonical(clone)
}

function rng(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}

function pick<T>(r: () => number, list: T[]): T {
  return list[Math.floor(r() * list.length) % list.length]
}

function randomPayload(seed: number, deviceId: string, withFavoriteEvents = true): SyncPayload {
  const r = rng(seed)
  const pool = [
    T('netease', '1', 'Lemon', '米津玄師'),
    T('flac', '2', 'Lemon-《Unnatural》日剧主题曲', '米津玄師'),
    T('netease', '3', '晴天', '周杰伦'),
    T('local', 'local:sync:c112828101909', '夜曲', '周杰伦')
  ]
  const favorites: Track[] = []
  const favoriteMeta: any = {}
  for (const track of pool) {
    const favCopy: Track = {
      ...track,
      ...(track.id === '3' && r() < 0.25 ? { overrideKey: '晴天|周杰伦' } : {})
    }
    if (r() < 0.5) favorites.push(favCopy)
    if (withFavoriteEvents && r() < 0.7) {
      const addedAt = Math.floor(r() * 5000)
      const removedAt = r() < 0.4 ? Math.floor(r() * 5000) : undefined
      const metaKey = track.source === 'local' ? track.id : `${track.source}:${track.id}`
      favoriteMeta[metaKey] = {
        addedAt,
        ...(removedAt ? { removedAt } : {}),
        track: favCopy
      }
    }
  }
  const historyClearedAt = r() < 0.15 ? Math.floor(r() * 5000) : undefined
  const history = []
  for (const track of pool) {
    if (r() < 0.5) {
      const playedAt = Math.floor(r() * 5000)
      if (historyClearedAt && playedAt <= historyClearedAt) continue
      history.push({
        id: `h-${deviceId}-${track.id}`,
        track: { ...track },
        playedAt,
        playCount: 1 + Math.floor(r() * 5)
      })
    }
  }
  const keywords = ['jay', 'yoasobi', '夜に駆ける', 'lemon']
  const searchHistoryMeta: any = {}
  const activeKeywords: string[] = []
  for (const k of keywords) {
    if (r() < 0.6) {
      const addedAt = Math.floor(r() * 5000)
      const removedAt = r() < 0.35 ? Math.floor(r() * 5000) : undefined
      searchHistoryMeta[k] = { ...(addedAt ? { addedAt } : {}), ...(removedAt ? { removedAt } : {}) }
      if (addedAt > (removedAt || 0)) activeKeywords.push(k)
    } else if (r() < 0.4) {
      activeKeywords.push(k)
    }
  }
  const searchHistory = activeKeywords
  const playlistBase = pool.slice(0, 2)
  const trackMeta: any = {}
  const tracks: Track[] = []
  for (const t of playlistBase) {
    if (r() < 0.6) {
      const addedAt = Math.floor(r() * 5000)
      const removedAt = r() < 0.3 ? Math.floor(r() * 5000) : undefined
      trackMeta[`${t.name}|${t.artist?.[0] || ''}`] = { addedAt, ...(removedAt ? { removedAt } : {}) }
      if (addedAt > (removedAt || 0)) tracks.push({ ...t })
    }
  }
  const playlist = {
    id: 'pl1',
    name: r() < 0.5 ? '通勤' : '夜跑',
    description: 'desc',
    cover: null,
    tracks,
    createdAt: 1000,
    updatedAt: Math.floor(r() * 5000),
    metaUpdatedAt: Math.floor(r() * 5000),
    order: 0,
    orderUpdatedAt: Math.floor(r() * 5000),
    trackMeta
  }
  const settings: Partial<Settings> = {}
  const settingsMeta: Record<string, number> = {}
  const keys: (keyof Settings)[] = ['theme', 'accent', 'lyricsFontSize', 'preferLocal', 'playQuality']
  for (const key of keys) {
    if (r() < 0.6) {
      if (key === 'theme') (settings as any)[key] = pick(r, ['dark', 'light'])
      else if (key === 'accent') (settings as any)[key] = pick(r, ['jade', 'blue'])
      else if (key === 'preferLocal') (settings as any)[key] = pick(r, [true, false])
      else (settings as any)[key] = pick(r, [320, 128, 999])
      settingsMeta[key] = Math.floor(r() * 5000)
    }
  }
  const coverOverrides: Record<string, CoverOverride> = {}
  if (r() < 0.5) {
    coverOverrides['lemon|米津玄師'] = {
      url: pick(r, ['https://a/1.jpg', 'https://b/2.jpg']),
      updatedAt: Math.floor(r() * 5000),
      manual: true
    }
  }
  const deletedPlaylists: Record<string, number> = {}
  if (r() < 0.3) deletedPlaylists['pl-deleted'] = Math.floor(r() * 5000)
  const historyRemoved: Record<string, number> = {}
  if (r() < 0.3) historyRemoved['lemon|米津玄師'] = Math.floor(r() * 5000)

  return minimalPayload({
    updatedAt: Math.floor(r() * 5000),
    deviceId,
    settingsUpdatedAt: Math.max(0, ...Object.values(settingsMeta)),
    settingsMeta,
    data: {
      favorites,
      playlists: [playlist],
      history,
      searchHistory,
      settings,
      lyricOverrides: {},
      coverOverrides,
      sourceOverrides: {},
      lyricOffsets: {}
    },
    tombstones: {
      deletedPlaylists,
      favoriteMeta,
      historyClearedAt,
      historyRemoved,
      searchHistoryClearedAt: r() < 0.15 ? Math.floor(r() * 5000) : undefined,
      searchHistoryMeta
    }
  })
}

describe('syncProtocol v2 内核', () => {
  it('SHA-256 与标准测试向量一致', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(sha256Hex('PQ音乐-跨端同步')).toHaveLength(64)
  })

  it('旧版 v1 载荷可校验并迁移到 schemaVersion 2，损坏字段被清理且不崩溃', () => {
    const legacy: any = {
      version: 1,
      updatedAt: 100,
      deviceId: 'old-device',
      settingsUpdatedAt: 500,
      data: {
        favorites: [T('netease', '1', 'Lemon'), { source: 'bad' }, null],
        playlists: [{ id: 'pl', name: '旧歌单', tracks: [T('netease', '1', 'Lemon')], createdAt: 1, updatedAt: 2 }],
        history: [{ id: 'h', track: T('netease', '1', 'Lemon'), playedAt: 10, playCount: 2 }, { track: null }],
        searchHistory: ['a', 'a', '', 3],
        settings: { theme: 'dark', lyricsFontSize: 27, unsupported: true },
        coverOverrides: {
          k: { url: 'data:image/png;base64,AAAA', updatedAt: 3, manual: true },
          bad: { url: '', updatedAt: 0 }
        }
      }
    }
    const result = validateAndMigrateSyncPayload(legacy)
    expect(result.ok).toBe(true)
    expect(result.migrated).toBe(true)
    const p = result.payload!
    expect(p.schemaVersion).toBe(2)
    expect(p.version).toBe(1)
    expect(p.data.favorites).toHaveLength(1)
    expect(p.data.history).toHaveLength(1)
    expect(p.data.searchHistory).toEqual(['a', '3'])
    expect((p.data.settings as any).unsupported).toBeUndefined()
    expect(p.settingsMeta).toEqual({ theme: 500, lyricsFontSize: 500 })
    expect(p.data.coverOverrides?.k.url).toContain('data:image/png')
    expect(p.tombstones.deletedPlaylists).toEqual({})
    expect(result.warnings.length).toBeGreaterThan(0)
  })

  it('拒绝完全损坏的载荷，不产生部分数据', () => {
    expect(validateAndMigrateSyncPayload(null).ok).toBe(false)
    expect(validateAndMigrateSyncPayload({ version: 1 }).ok).toBe(false)
    expect(validateAndMigrateSyncPayload({ data: 'oops' }).ok).toBe(false)
  })

  it('字段级设置合并：两端同时修改不同设置项都保留；同键按时间戳/稳定值决胜', () => {
    const local = minimalPayload({
      settingsUpdatedAt: 1000,
      settingsMeta: { theme: 1000, lyricsFontSize: 1000 },
      data: { ...minimalPayload().data, settings: { theme: 'dark', lyricsFontSize: 21 } }
    })
    const remote = minimalPayload({
      settingsUpdatedAt: 2000,
      settingsMeta: { accent: 2000, lyricsFontSize: 2000 },
      data: { ...minimalPayload().data, settings: { accent: 'blue', lyricsFontSize: 27 } }
    })
    const merged = mergeSettingsByField(local, remote)
    expect(merged.settings).toMatchObject({ theme: 'dark', accent: 'blue', lyricsFontSize: 27 })
    expect(merged.settingsMeta).toEqual({ theme: 1000, accent: 2000, lyricsFontSize: 2000 })
    expect(merged.remoteWonKeys.sort()).toEqual(['accent', 'lyricsFontSize'])

    // 时间戳完全相同时交换两端必须得到一致结果
    const a = minimalPayload({
      settingsMeta: { theme: 500 },
      data: { ...minimalPayload().data, settings: { theme: 'dark' } }
    })
    const b = minimalPayload({
      settingsMeta: { theme: 500 },
      data: { ...minimalPayload().data, settings: { theme: 'light' } }
    })
    expect(mergeSettingsByField(a, b).settings.theme).toBe(mergeSettingsByField(b, a).settings.theme)
    expect(mergeSettingsByField(a, a).settings.theme).toBe('dark')
  })

  it('手动封面 data URL 外置为独立 blob 并可完整还原，主载荷不携带大图', async () => {
    const dataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3ZOAAAAABJRU5ErkJggg=='
    const parsed = parseCoverDataUrl(dataUrl)!
    expect(parsed.mime).toBe('image/png')
    expect(parsed.size).toBeGreaterThan(10)
    const blobs = new Map<string, string>()
    const payload = minimalPayload({
      data: {
        ...minimalPayload().data,
        coverOverrides: {
          'lemon|米津玄師': { url: dataUrl, updatedAt: 100, manual: true, sourceLabel: '手动' }
        }
      }
    })
    const externalized = await externalizeCoverOverrides(payload, async (content, ref) => {
      blobs.set(coverBlobRemotePath('Qiyin/qiyin-sync.json', ref.hash), JSON.stringify(content))
    })
    expect(externalized.externalized).toBe(1)
    const cloudEntry = externalized.payload.data.coverOverrides!['lemon|米津玄師']
    expect(cloudEntry.url).toBe('')
    expect(cloudEntry.blob?.hash).toHaveLength(64)
    expect(JSON.stringify(externalized.payload).length).toBeLessThan(2000)

    const blobPath = coverBlobRemotePath('Qiyin/accounts/a/qiyin-sync.json', cloudEntry.blob!.hash)
    expect(blobPath).toBe(`Qiyin/accounts/a/covers/${cloudEntry.blob!.hash}.json`)
    const content = parseCoverBlobFile(blobs.get(coverBlobRemotePath('Qiyin/qiyin-sync.json', cloudEntry.blob!.hash))!, cloudEntry.blob!.hash)!
    expect(content.dataUrl).toBe(dataUrl)

    const hydrated = await hydrateCoverOverrides(externalized.payload, async (ref) => content)
    expect(hydrated.hydrated).toBe(1)
    expect(hydrated.missingHashes).toEqual([])
    expect(hydrated.payload.data.coverOverrides!['lemon|米津玄師'].url).toBe(dataUrl)
    expect(hydrated.payload.data.coverOverrides!['lemon|米津玄師'].blob?.hash).toBe(cloudEntry.blob?.hash)

    // 哈希不匹配的 blob 必须被拒绝，不能把损坏/篡改封面写入本地
    const tampered = await hydrateCoverOverrides(externalized.payload, async () => ({
      ...content,
      dataUrl: 'data:image/png;base64,AAAA'
    }))
    expect(tampered.hydrated).toBe(0)
    expect(tampered.missingHashes.length).toBe(1)
    expect(tampered.payload.data.coverOverrides!['lemon|米津玄師'].url).toBe('')
  })

  it('完整备份校验：旧版 v1 可升级到 v2 并保留同步覆盖/白名单/今日收听，损坏数据拒绝导入', () => {
    const backup = validateBackupData({
      version: 1,
      exportedAt: 123,
      settings: { theme: 'dark', lyricsFontSize: 27, unsupported: 'x' },
      library: {
        favorites: [T('netease', '1', 'Lemon')],
        playlists: [],
        history: [],
        searchHistory: ['a'],
        syncMeta: { settingsMeta: { theme: 100 }, favoriteMeta: { 'netease:1': { addedAt: 5 } } },
        lyricOverrides: { k: { candidateId: 'c', channel: 'local', sourceLabel: 's', title: 't', artist: 'a', lyric: '[00:01]x', updatedAt: 2 } },
        coverOverrides: { k: { url: 'https://x/a.jpg', updatedAt: 3, manual: true } },
        sourceOverrides: { k: { track: T('flac', '2', 'Lemon'), updatedAt: 4 } },
        lyricOffsets: { k: { offsetMs: 500, updatedAt: 5 } },
        localCleanupWhitelist: { f: { filePath: '/a.mp3', addedAt: 6 } },
        dailyPlays: { '2027-01-02': 3, bad: -1 }
      },
      player: { queue: [T('netease', '1', 'Lemon')], index: 0 }
    })
    expect(backup.ok).toBe(true)
    expect(backup.data?.version).toBe(2)
    expect(backup.data?.settings?.theme).toBe('dark')
    expect((backup.data?.settings as any)?.unsupported).toBeUndefined()
    const lib = backup.data?.library as any
    expect(lib.syncMeta.settingsMeta).toEqual({ theme: 100 })
    expect(lib.coverOverrides.k.manual).toBe(true)
    expect(lib.sourceOverrides.k.track.source).toBe('flac')
    expect(lib.lyricOffsets.k.offsetMs).toBe(500)
    expect(lib.localCleanupWhitelist.f.filePath).toBe('/a.mp3')
    expect(lib.dailyPlays).toEqual({ '2027-01-02': 3 })
    expect(validateBackupData('not-json').ok).toBe(false)
  })

  it('墓碑 TTL 压缩回收过期删除墓碑但保留活跃事件与未过期墓碑', () => {
    const DAY = 24 * 60 * 60 * 1000
    const now = 1_800_000_000_000
    const payload = minimalPayload({
      data: {
        ...minimalPayload().data,
        playlists: [
          {
            id: 'pl',
            name: 'pl',
            tracks: [],
            createdAt: 1,
            updatedAt: 2,
            trackMeta: {
              oldRemoved: { addedAt: now - 90 * DAY, removedAt: now - 70 * DAY },
              recentRemoved: { addedAt: now - 10 * DAY, removedAt: now - 5 * DAY }
            }
          }
        ]
      },
      tombstones: {
        deletedPlaylists: { old: now - 70 * DAY, recent: now - 5 * DAY },
        favoriteMeta: {
          oldRemove: { addedAt: now - 90 * DAY, removedAt: now - 70 * DAY, track: T('netease', '1', 'Old') },
          active: { addedAt: now - 90 * DAY, track: T('netease', '2', 'Active') },
          recentRemove: { addedAt: now - 5 * DAY, removedAt: now - 1 * DAY }
        },
        historyClearedAt: now - 70 * DAY,
        historyRemoved: { old: now - 70 * DAY, recent: now - 1 * DAY },
        searchHistoryClearedAt: now - 70 * DAY,
        searchHistoryMeta: {
          old: { addedAt: now - 80 * DAY },
          recent: { addedAt: now - 1 * DAY }
        }
      }
    })
    const pruned = pruneSyncTombstones(payload, now)
    expect(pruned.tombstones.deletedPlaylists).toEqual({ recent: now - 5 * DAY })
    expect(Object.keys(pruned.tombstones.favoriteMeta).sort()).toEqual(['active', 'recentRemove'])
    expect(Object.keys(pruned.tombstones.historyRemoved)).toEqual(['recent'])
    expect(pruned.tombstones.historyClearedAt).toBeUndefined()
    expect(pruned.tombstones.searchHistoryClearedAt).toBeUndefined()
    expect(Object.keys(pruned.tombstones.searchHistoryMeta!)).toEqual(['recent'])
    expect(Object.keys(pruned.data.playlists[0].trackMeta!)).toEqual(['recentRemoved'])
    // 压缩必须幂等且不改原对象
    expect(Object.keys(payload.tombstones.favoriteMeta)).toHaveLength(3)
    expect(JSON.stringify(pruneSyncTombstones(pruned, now))).toBe(JSON.stringify(pruned))
  })
})

describe('mergePayloads 属性测试（确定性伪随机）', async () => {
  const { mergePayloads } = await import('@/store/sync')

  it('随机多端载荷合并满足交换律与幂等性', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const a = randomPayload(seed * 2 + 1, 'dev-a')
      const b = randomPayload(seed * 2 + 2, 'dev-b')
      const ab = mergePayloads(a, b, { now: 1_000_000 }).payload
      const ba = mergePayloads(b, a, { now: 1_000_000 }).payload
      expect(stableMergeResult(ab), `commutativity seed=${seed}`).toEqual(stableMergeResult(ba))
      // 合并输出必须闭合：对合并结果再做一次合并不得产生任何变化
      const abab = mergePayloads(ab, ab, { now: 1_000_000 }).payload
      expect(stableMergeResult(abab), `idempotence seed=${seed}`).toEqual(stableMergeResult(ab))
    }
  })

  it('随机三端载荷合并满足结合律', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const a = randomPayload(seed * 3 + 1, 'dev-a', false)
      const b = randomPayload(seed * 3 + 2, 'dev-b', false)
      const c = randomPayload(seed * 3 + 3, 'dev-c', false)
      const left = mergePayloads(mergePayloads(a, b, { now: 1_000_000 }).payload, c, { now: 1_000_000 }).payload
      const right = mergePayloads(a, mergePayloads(b, c, { now: 1_000_000 }).payload, { now: 1_000_000 }).payload
      expect(stableMergeResult(left), `associativity seed=${seed}`).toEqual(stableMergeResult(right))
    }
  })
})
