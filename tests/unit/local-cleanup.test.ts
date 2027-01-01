import { describe, expect, it } from 'vitest'
import type { Track } from '@shared/types'
import {
  analyzeLocalTracks,
  areLocalTracksDuplicate,
  buildDuplicateCleanupPlan,
  findDuplicateTrackIndices,
  localTrackQualityGrade,
  titlesCompatible,
  titlesFuzzyCompatible
} from '@shared/localCleanup'

function local(partial: Partial<Track> & Pick<Track, 'id' | 'name'>): Track {
  return {
    source: 'local',
    artist: ['周杰伦'],
    album: '叶惠美',
    duration: 240_000,
    format: 'MP3',
    bitrate: 320_000,
    size: 9_000_000,
    filePath: `/Music/${partial.name}.mp3`,
    ...partial
  }
}

describe('本地音乐体检', () => {
  it('按歌名与歌手识别重复文件并保留音质最好的版本', () => {
    const mp3 = local({ id: 'local:a', name: '晴天', bitrate: 128_000, size: 4_000_000, format: 'MP3' })
    const flac = local({ id: 'local:b', name: '晴天', bitrate: 900_000, size: 28_000_000, format: 'FLAC', lossless: true, duration: 241_000 })
    const report = analyzeLocalTracks([mp3, flac])
    const keep = report.items.find((i) => i.track.id === 'local:b')
    const dup = report.items.find((i) => i.track.id === 'local:a')
    expect(keep?.suggestedDelete).toBe(false)
    expect(keep?.reasons.some((r) => r.code === 'duplicate-keep')).toBe(true)
    expect(dup?.suggestedDelete).toBe(true)
    expect(dup?.reasons.some((r) => r.code === 'duplicate')).toBe(true)
    expect(dup?.duplicateOf).toBe('晴天')
    expect(report.summary.duplicates).toBe(1)
  })

  it('标出试听片段、低码率与小文件', () => {
    const preview = local({ id: 'local:c', name: '七里香 试听', duration: 30_000, bitrate: 128_000, size: 500_000 })
    const low = local({ id: 'local:d', name: '夜曲', artist: ['周杰伦'], duration: 230_000, bitrate: 64_000, size: 2_000_000 })
    const small = local({ id: 'local:e', name: '稻香', artist: ['周杰伦'], duration: 200_000, bitrate: 192_000, size: 900_000 })
    const report = analyzeLocalTracks([preview, low, small])
    const p = report.items.find((i) => i.track.id === 'local:c')
    const l = report.items.find((i) => i.track.id === 'local:d')
    const s = report.items.find((i) => i.track.id === 'local:e')
    expect(p?.reasons.some((r) => r.code === 'preview')).toBe(true)
    expect(l?.reasons.some((r) => r.code === 'low-bitrate')).toBe(true)
    expect(s?.reasons.some((r) => r.code === 'small-file')).toBe(true)
    expect(report.summary.previews).toBe(1)
    expect(report.summary.lowQuality).toBe(2)
    expect(report.summary.flagged).toBe(3)
  })

  it('不把不同版本或不同歌手误判为重复', () => {
    const studio = local({ id: 'local:f', name: '晴天', duration: 240_000 })
    const live = local({ id: 'local:g', name: '晴天 (Live)', duration: 300_000, artist: ['周杰伦'] })
    const cover = local({ id: 'local:h', name: '晴天', artist: ['某翻唱歌手'], duration: 240_000, filePath: '/Music/晴天-cover.mp3' })
    const report = analyzeLocalTracks([studio, live, cover])
    expect(report.summary.duplicates).toBe(0)
  })

  it('音质好的无损文件即使体积较大也不被标为低质', () => {
    const flac = local({ id: 'local:i', name: '以父之名', lossless: true, format: 'FLAC', bitrate: 700_000, size: 30_000_000 })
    const report = analyzeLocalTracks([flac])
    expect(report.items.length).toBe(0)
  })

  it('统一全角/括号/feat./复制后缀后仍能识别重复，并保留高质量版本', () => {
    const original = local({ id: 'local:j', name: '晴天（feat. 某人）', bitrate: 128_000, size: 4_000_000 })
    const copy = local({ id: 'local:k', name: '01. 晴天 (1)', bitrate: 128_000, size: 4_100_000, filePath: '/Music/晴天 (1).mp3' })
    const remaster = local({ id: 'local:l', name: '晴天 (Remastered)', bitrate: 320_000, size: 9_500_000, filePath: '/Music/晴天 remaster.mp3' })
    const report = analyzeLocalTracks([original, copy, remaster])
    expect(report.summary.duplicates).toBe(2)
    const kept = report.items.find((i) => i.track.id === 'local:l')
    expect(kept?.suggestedDelete).toBe(false)
    expect(kept?.reasons.some((r) => r.code === 'duplicate-keep')).toBe(true)
    expect(report.items.filter((i) => i.suggestedDelete).map((i) => i.track.id).sort()).toEqual(['local:j', 'local:k'])
  })

  it('同一文件路径被重复扫描会合并为重复项', () => {
    const a = local({ id: 'local:m', name: '夜曲', filePath: '/Music/夜曲.mp3' })
    const b = local({ id: 'local:n', name: '夜曲 (副本)', filePath: '/Music/夜曲.mp3', size: 9_000_000 })
    const report = analyzeLocalTracks([a, b])
    expect(report.summary.duplicates).toBe(1)
    expect(report.items.find((i) => i.suggestedDelete)?.reasons.some((r) => /同一音频文件/.test(r.detail))).toBe(true)
  })

  it('缺失码率时按文件体积估算低码率，时长缺失的小文件只提示不自动勾选', () => {
    const estimatedLow = local({ id: 'local:o', name: '估算低质', bitrate: undefined, size: 1_500_000, duration: 200_000 })
    const broken = local({ id: 'local:p', name: '损坏文件', bitrate: undefined, duration: 0, size: 120_000, filePath: '/Music/broken.mp3' })
    const report = analyzeLocalTracks([estimatedLow, broken])
    const low = report.items.find((i) => i.track.id === 'local:o')
    expect(low?.suggestedDelete).toBe(true)
    expect(low?.reasons.some((r) => r.code === 'low-bitrate' && /估算/.test(r.detail))).toBe(true)
    const corrupt = report.items.find((i) => i.track.id === 'local:p')
    expect(corrupt?.reasons.some((r) => r.code === 'corrupt')).toBe(true)
    expect(corrupt?.suggestedDelete).toBe(false)
    expect(report.summary.flagged).toBe(1)
  })

  it('末尾重复下载编号（爱如潮水-8 / -7 / 原曲）能被识别为重复', () => {
    const tracks = ['爱如潮水-8', '爱如潮水-7', '爱如潮水-6', '爱如潮水-2', '爱如潮水'].map((name, i) =>
      local({
        id: `local:ars-${i}`,
        name,
        artist: ['张信哲'],
        duration: 274_000,
        filePath: `/Music/张信哲 - ${name}.mp3`
      })
    )
    const report = analyzeLocalTracks(tracks)
    expect(report.summary.duplicates).toBe(4)
    expect([...findDuplicateTrackIndices(tracks)].length).toBe(4)
  })

  it('跨语言别名与歌手假名注音（破滅の純情 / 破灭的纯情、ワルキューレ / Walküre）也能查出重复', () => {
    const a: Track = {
      id: '1001',
      source: 'netease',
      name: '破滅の純情',
      artist: ['ワルキューレ'],
      album: 'Walküre Attack!',
      duration: 240_000
    }
    const b: Track = {
      id: '1002',
      source: 'netease',
      name: '破滅の純情 (破灭的纯情)',
      artist: ['Walküre (ワルキューレ)'],
      album: 'Walküre Attack!',
      duration: 241_000
    }
    expect([...findDuplicateTrackIndices([a, b])]).toEqual([1])
  })

  it('提供健康度评分与质量等级标签', () => {
    const flac = local({ id: 'local:q', name: '高质量', lossless: true, format: 'FLAC', sampleRate: 96_000, bitrate: 2_500_000, size: 60_000_000, filePath: '/Music/hq.flac' })
    const low = local({ id: 'local:r', name: '低质量', bitrate: 64_000, size: 2_000_000, filePath: '/Music/low.mp3' })
    const report = analyzeLocalTracks([flac, low])
    expect(report.summary.cleanScore).toBeLessThan(100)
    expect(report.summary.cleanScore).toBeGreaterThanOrEqual(0)
    expect(report.summary.totalBytes).toBe(62_000_000)
    expect(localTrackQualityGrade(flac)).toEqual({ label: 'Hi-Res', level: 'hires' })
    expect(localTrackQualityGrade(low)).toEqual({ label: '64K', level: 'low' })
    expect(report.items.find((i) => i.track.id === 'local:r')?.qualityGrade).toBe('64K')
  })

  it('歌单/收藏去重支持优先保留有本地资源的靠后条目', () => {
    const first: Track = { id: 'net-1', source: 'netease', name: '晴天', artist: ['周杰伦'], album: '叶惠美', duration: 240_000 }
    const second: Track = { ...first, id: 'net-2' }
    const localOne: Track = {
      id: 'local:1',
      source: 'local',
      name: '晴天',
      artist: ['周杰伦'],
      album: '叶惠美',
      duration: 240_000,
      filePath: '/Music/晴天.mp3'
    }
    expect(findDuplicateTrackIndices([first, second])).toEqual([1])
    expect(
      findDuplicateTrackIndices([first, localOne], {
        preferKeep: (track) => (track.source === 'local' && track.filePath ? 2 : 0)
      })
    ).toEqual([0])
    const third = { ...second, id: 'net-3', source: 'local' as const, filePath: undefined }
    expect(
      findDuplicateTrackIndices([first, second, localOne, third], {
        preferKeep: (track) => (track.source === 'local' && track.filePath ? 2 : track.source === 'local' ? 1 : 0)
      })
    ).toEqual([0, 1, 3])
  })

  it('歌名仅多出音质/版本/歌手等文字时仍能识别重复', () => {
    const base = local({ id: 'local:t1', name: '晴天', artist: ['周杰伦'], duration: 240_000 })
    const variants = [
      local({ id: 'local:t2', name: '晴天 完整版', artist: ['周杰伦'], duration: 240_500 }),
      local({ id: 'local:t3', name: '晴天（无损版）', artist: ['周杰伦'], duration: 239_400 }),
      local({ id: 'local:t4', name: '晴天 周杰伦', artist: ['周杰伦'], duration: 240_800 }),
      local({ id: 'local:t5', name: '周杰伦 - 晴天', artist: ['周杰伦'], duration: 240_600 }),
      local({ id: 'local:t6', name: '晴天主题曲', artist: ['周杰伦'], duration: 240_200 })
    ]
    const report = analyzeLocalTracks([base, ...variants])
    expect(report.summary.duplicates).toBe(variants.length)
    const indices = findDuplicateTrackIndices([base, ...variants])
    expect([...indices].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5])
  })

  it('近似标题在歌手不同、时长不同或版本不同时不被误合并', () => {
    const base = local({ id: 'local:u1', name: '晴天', artist: ['周杰伦'], duration: 240_000 })
    const differentArtist = local({ id: 'local:u2', name: '晴天主题曲', artist: ['其他歌手'], duration: 240_000 })
    const differentDuration = local({ id: 'local:u3', name: '晴天娃娃', artist: ['周杰伦'], duration: 180_000 })
    const live = local({ id: 'local:u4', name: '晴天 (Live)', artist: ['周杰伦'], duration: 240_000 })
    const remix = local({ id: 'local:u5', name: '晴天 Remix', artist: ['周杰伦'], duration: 240_000 })
    const report = analyzeLocalTracks([base, differentArtist, differentDuration, live, remix])
    expect(report.summary.duplicates).toBe(0)
  })

  it('一个歌名是另一个歌名的子串且多出影视剧说明时仍判定为同一首歌', () => {
    const full: Track = local({
      id: 'local:sub1',
      name: '幸福不是情歌-《两个爸爸》电视剧片尾曲',
      artist: ['刘若英'],
      album: '幸福不是情歌',
      duration: 270_000,
      filePath: '/Music/幸福不是情歌-《两个爸爸》电视剧片尾曲.mp3'
    })
    const short: Track = local({
      id: 'local:sub2',
      name: '幸福不是情歌',
      artist: ['刘若英'],
      album: '亲爱的路人',
      duration: 264_000,
      filePath: '/Music/幸福不是情歌.mp3'
    })
    expect(titlesCompatible(full.name, short.name, full.artist, short.artist)).toBe(true)
    expect(titlesFuzzyCompatible(full.name, short.name, full.artist, short.artist)).toBe(true)
    expect(areLocalTracksDuplicate(full, short)).toBe(true)
    expect(findDuplicateTrackIndices([full, short])).toEqual([1])
    expect(analyzeLocalTracks([full, short]).summary.duplicates).toBe(1)
    // 常见变体：片名在括号内、主题曲描述分开写、无连字符连续描述
    expect(titlesCompatible('幸福不是情歌（电视剧《两个爸爸》片尾曲）', '幸福不是情歌')).toBe(true)
    expect(titlesFuzzyCompatible('幸福不是情歌 电视剧片尾曲', '幸福不是情歌')).toBe(true)
    expect(titlesFuzzyCompatible('幸福不是情歌-电影爱情呼叫转移主题曲', '幸福不是情歌')).toBe(true)
  })

  it('子串匹配仍受歌手、版本与时长约束，避免误合并不同歌曲', () => {
    const base = local({ id: 'local:sub3', name: '幸福不是情歌', artist: ['刘若英'], duration: 264_000 })
    const otherArtist = local({ id: 'local:sub4', name: '幸福不是情歌-《两个爸爸》电视剧片尾曲', artist: ['其他歌手'], duration: 264_000 })
    const farDuration = local({ id: 'local:sub5', name: '幸福不是情歌-《两个爸爸》电视剧片尾曲', artist: ['刘若英'], duration: 240_000 })
    const live = local({ id: 'local:sub6', name: '幸福不是情歌 Live', artist: ['刘若英'], duration: 264_000 })
    expect(areLocalTracksDuplicate(base, otherArtist)).toBe(false)
    expect(areLocalTracksDuplicate(base, farDuration)).toBe(false)
    expect(areLocalTracksDuplicate(base, live)).toBe(false)
  })

  it('白名单歌曲跳过低质/试听/损坏检测，但仍参与查重', () => {
    const low = local({ id: 'local:wl-low', name: '夜曲', bitrate: 64_000, size: 2_000_000 })
    const preview = local({ id: 'local:wl-preview', name: '七里香 试听', duration: 30_000, bitrate: 128_000, size: 500_000 })
    const corrupt = local({ id: 'local:wl-corrupt', name: '损坏文件', duration: 0, size: 120_000, filePath: '/Music/损坏文件.mp3' })
    const whitelist = {
      [low.id]: { addedAt: 1 },
      [preview.id]: { addedAt: 1 },
      [corrupt.id]: { addedAt: 1 }
    }
    const cleanReport = analyzeLocalTracks([low, preview, corrupt], { whitelist })
    expect(cleanReport.items).toHaveLength(0)
    expect(cleanReport.summary.flagged).toBe(0)
    expect(cleanReport.summary.lowQuality).toBe(0)
    expect(cleanReport.summary.previews).toBe(0)

    const better = local({ id: 'local:wl-better', name: '夜曲', bitrate: 320_000, size: 9_000_000, format: 'FLAC', lossless: true, filePath: '/Music/夜曲-hq.flac' })
    const dupReport = analyzeLocalTracks([low, better], { whitelist: { [low.id]: { addedAt: 1 } } })
    const wlItem = dupReport.items.find((i) => i.track.id === low.id)
    expect(wlItem).toBeTruthy()
    expect(wlItem?.suggestedDelete).toBe(true)
    expect(wlItem?.reasons.some((r) => r.code === 'duplicate')).toBe(true)
    expect(wlItem?.reasons.some((r) => r.code === 'low-bitrate')).toBe(false)
    expect(dupReport.summary.duplicates).toBe(1)
    expect(dupReport.summary.lowQuality).toBe(0)
  })

  it('确认弹层方案与本地体检使用同一查重结果，并给出保留项与重复分组', () => {
    const full: Track = local({
      id: 'local:sub1',
      name: '幸福不是情歌-《两个爸爸》电视剧片尾曲',
      artist: ['刘若英'],
      album: '幸福不是情歌',
      duration: 270_000,
      filePath: '/Music/幸福不是情歌-《两个爸爸》电视剧片尾曲.mp3'
    })
    const short: Track = local({
      id: 'local:sub2',
      name: '幸福不是情歌',
      artist: ['刘若英'],
      album: '亲爱的路人',
      duration: 264_000,
      filePath: '/Music/幸福不是情歌.mp3'
    })
    const plan = buildDuplicateCleanupPlan([full, short])
    const report = analyzeLocalTracks([full, short])
    expect(plan.duplicateIndices).toEqual([1])
    expect(report.summary.duplicates).toBe(plan.duplicateIndices.length)
    expect(plan.groups).toHaveLength(1)
    expect(plan.groups[0].keep.track.id).toBe('local:sub1')
    expect(plan.groups[0].duplicates.map((item) => item.track.id)).toEqual(['local:sub2'])

    // 收藏/歌单等在线条目同样复用该规则：无本地资源时保留靠前者
    const onlineA: Track = { id: 'net-sub1', source: 'netease', name: '幸福不是情歌', artist: ['刘若英'], duration: 264_000 }
    const onlineB: Track = { id: 'net-sub2', source: 'netease', name: '幸福不是情歌-《两个爸爸》电视剧片尾曲', artist: ['刘若英'], duration: 270_000 }
    const onlinePlan = buildDuplicateCleanupPlan([onlineA, onlineB])
    expect(onlinePlan.duplicateIndices).toEqual([1])
    expect(onlinePlan.groups[0].keep.index).toBe(0)

    // 有本地实际文件时优先保留本地文件，即使它在后面
    const localPriority = buildDuplicateCleanupPlan([onlineA, full], {
      preferKeep: (track) => (track.source === 'local' && track.filePath ? 2 : 0)
    })
    expect(localPriority.duplicateIndices).toEqual([0])
    expect(localPriority.groups[0].keep.track.id).toBe('local:sub1')
  })
})
