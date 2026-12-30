import { describe, expect, it } from 'vitest'
import type { Track } from '@shared/types'
import { dedupeSameTracks, isSameTrack } from '@/lib/localSync'

function track(partial: Partial<Track> & Pick<Track, 'id' | 'name' | 'artist'>): Track {
  return { source: 'netease', duration: 240_000, album: '', ...partial }
}

describe('歌曲查重升级', () => {
  it('忽略全角括号、feat.、音轨编号与复制后缀', () => {
    const a = track({ id: '1', name: '晴天（feat. 某人）', artist: ['周杰伦'] })
    const b = track({ id: '2', name: '01. 晴天 (1)', artist: ['周杰伦'], source: 'flac' })
    const c = track({ id: '3', name: '晴天 (Remastered)', artist: ['周杰伦'], source: 'joox' })
    expect(isSameTrack(a, b)).toBe(true)
    expect(isSameTrack(a, c)).toBe(true)
  })

  it('区分 Live/伴奏/Remix 等不同版本，不把不同演绎误合并', () => {
    const studio = track({ id: '1', name: '晴天', artist: ['周杰伦'] })
    const live = track({ id: '2', name: '晴天 (Live)', artist: ['周杰伦'], duration: 300_000 })
    const instrumental = track({ id: '3', name: '晴天 伴奏', artist: ['周杰伦'], source: 'flac' })
    expect(isSameTrack(studio, live)).toBe(false)
    expect(isSameTrack(studio, instrumental)).toBe(false)
  })

  it('按歌手交集判断合作歌曲，不被歌手顺序影响', () => {
    const a = track({ id: '1', name: '千里之外', artist: ['周杰伦', '费玉清'] })
    const b = track({ id: '2', name: '千里之外', artist: ['费玉清 / 周杰伦'], source: 'flac' })
    expect(isSameTrack(a, b)).toBe(true)
    const other = track({ id: '3', name: '千里之外', artist: ['某翻唱歌手'] })
    expect(isSameTrack(a, other)).toBe(false)
  })

  it('时长容差随歌曲长度自适应，明显不同的版本不算重复', () => {
    const a = track({ id: '1', name: '晴天', artist: ['周杰伦'], duration: 240_000 })
    const b = track({ id: '2', name: '晴天', artist: ['周杰伦'], duration: 248_000, source: 'flac' })
    const shortEdit = track({ id: '3', name: '晴天', artist: ['周杰伦'], duration: 200_000, source: 'joox' })
    expect(isSameTrack(a, b)).toBe(true)
    expect(isSameTrack(a, shortEdit)).toBe(false)
  })

  it('去重时保留无损/高码率版本并合并封面、专辑等元数据', () => {
    const mp3 = track({ id: '1', name: '晴天', artist: ['周杰伦'], source: 'local', filePath: '/Music/晴天.mp3', bitrate: 128_000, format: 'MP3', album: '', pic: '/cover.jpg' })
    const flac = track({ id: '2', name: '晴天', artist: ['周杰伦'], source: 'flac', bitrate: 900_000, lossless: true, format: 'FLAC', album: '叶惠美', pic: 'https://img/cover.jpg' })
    const result = dedupeSameTracks([mp3, flac])
    expect(result).toHaveLength(1)
    expect(result[0].source).toBe('flac')
    expect(result[0].lossless).toBe(true)
    expect(result[0].album).toBe('叶惠美')
  })
})
