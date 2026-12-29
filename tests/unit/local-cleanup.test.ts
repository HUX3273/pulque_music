import { describe, expect, it } from 'vitest'
import type { Track } from '@shared/types'
import { analyzeLocalTracks } from '@shared/localCleanup'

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
    const cover = local({ id: 'local:h', name: '晴天', artist: ['某翻唱歌手'], duration: 240_000 })
    const report = analyzeLocalTracks([studio, live, cover])
    expect(report.summary.duplicates).toBe(0)
  })

  it('音质好的无损文件即使体积较大也不被标为低质', () => {
    const flac = local({ id: 'local:i', name: '以父之名', lossless: true, format: 'FLAC', bitrate: 700_000, size: 30_000_000 })
    const report = analyzeLocalTracks([flac])
    expect(report.items.length).toBe(0)
  })
})
