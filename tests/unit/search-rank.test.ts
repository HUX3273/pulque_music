import { describe, expect, it } from 'vitest'
import type { Track } from '@shared/types'
import { detectSearchIntent, rankTracks } from '@shared/searchRank'

function track(partial: Partial<Track> & Pick<Track, 'id' | 'name' | 'artist'>): Track {
  return { source: 'netease', duration: 269000, album: '', ...partial }
}

describe('搜索意图与智能排序', () => {
  it('歌名 + 歌手查询优先精确原唱，翻唱与现场版靠后', () => {
    const tracks = [
      track({ id: 'cover', name: '晴天 (原唱 周杰伦)', artist: ['RyaVocal'], album: '翻唱合集' }),
      track({ id: 'live', name: '晴天 (Live)', artist: ['周杰伦'], album: '演唱会' }),
      track({ id: 'piano', name: '晴天 (钢琴版)', artist: ['周杰伦'], album: '钢琴曲' }),
      track({ id: 'orig', name: '晴天', artist: ['周杰伦'], album: '叶惠美', source: 'musicfree', popularity: 3 })
    ]
    const ranked = rankTracks(tracks, '晴天 周杰伦')
    expect(ranked[0].id).toBe('orig')
    expect(ranked[ranked.length - 1].id).toBe('cover')
  })

  it('识别歌手意图，避免同名歌曲压过歌手作品', () => {
    const tracks = [
      track({ id: 'other', name: '周杰伦的稻香', artist: ['翻唱歌手'], album: '' }),
      track({ id: 'jay1', name: '稻香', artist: ['周杰伦'], album: '魔杰座' }),
      track({ id: 'jay2', name: '晴天', artist: ['周杰伦'], album: '叶惠美' })
    ]
    expect(detectSearchIntent('周杰伦', tracks)).toBe('artist')
    const ranked = rankTracks(tracks, '周杰伦')
    expect(ranked[ranked.length - 1].id).toBe('other')
  })

  it('支持无空格连写查询与专辑意图', () => {
    const tracks = [
      track({ id: 'live', name: '晴天 (Live)', artist: ['周杰伦'], album: '演唱会' }),
      track({ id: 'orig', name: '晴天', artist: ['周杰伦'], album: '叶惠美' })
    ]
    expect(rankTracks(tracks, '周杰伦晴天')[0].id).toBe('orig')
    const albumTracks = [
      track({ id: 'a', name: '以父之名', artist: ['周杰伦'], album: '叶惠美' }),
      track({ id: 'b', name: '叶惠美', artist: ['其他歌手'], album: '单曲' })
    ]
    expect(detectSearchIntent('叶惠美', albumTracks)).toBe('album')
    expect(rankTracks(albumTracks, '叶惠美')[0].id).toBe('a')
  })

  it('用户明确搜索版本时不再惩罚对应版本', () => {
    const tracks = [
      track({ id: 'orig', name: '晴天', artist: ['周杰伦'], album: '叶惠美' }),
      track({ id: 'piano', name: '晴天 (钢琴版)', artist: ['周杰伦'], album: '钢琴曲' })
    ]
    expect(rankTracks(tracks, '晴天 钢琴版')[0].id).toBe('piano')
  })

  it('繁体歌手名可按简体查询命中，且 Joox 原唱在网易云翻唱缺原唱时靠前', () => {
    const tracks = [
      track({ id: 'ne-cover', name: '晴天', artist: ['Lucky小爱'], album: '晴天', source: 'netease', popularity: 1 }),
      track({ id: 'joox-orig', name: '晴天', artist: ['周杰倫'], album: '葉惠美', source: 'joox', popularity: 1 })
    ]
    const ranked = rankTracks(tracks, '晴天 周杰伦', { sourceBonus: { musicfree: 8, joox: 6 } })
    expect(ranked[0].id).toBe('joox-orig')
    const rankedSimple = rankTracks(tracks, '晴天', { sourceBonus: { musicfree: 8, joox: 6 } })
    expect(rankedSimple[0].id).toBe('joox-orig')
  })
})
