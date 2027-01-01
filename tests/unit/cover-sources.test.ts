import { describe, expect, it } from 'vitest'
import { describeCoverResolution } from '@shared/cover'
import {
  coverMatchScore,
  fetchExtraCoverSources,
  isCompilationAlbum,
  isPlaceholderCoverUrl,
  parseDeezerCoverItems,
  parseItunesCoverItems,
  parseKugouCoverItems,
  parseMiguCoverItems,
  parseQqCoverItems
} from '@shared/coverSources'

const target = {
  name: 'Bang Bang',
  artist: ['Jessie J', 'Ariana Grande', 'Nicki Minaj'],
  album: 'Sweet Talker (Deluxe Version)',
  duration: 199_000
}

describe('封面候选质量治理', () => {
  it('剔除歌手头像/默认占位图 URL', () => {
    expect(isPlaceholderCoverUrl('http://singerimg.kugou.com/uploadpic/softhead/{size}/a.jpg')).toBe(true)
    expect(isPlaceholderCoverUrl('https://img.example/default_cover.jpg')).toBe(true)
    expect(isPlaceholderCoverUrl('https://img1.kuwo.cn/star/albumcover/500/27/13/2133601065.jpg')).toBe(false)
    expect(isPlaceholderCoverUrl('https://y.gtimg.cn/music/photo_new/T002R800x800M000000xBKWh0qhhPS.jpg')).toBe(false)
  })

  it('剔除伴奏/Karaoke/Remix 与热歌合集专辑', () => {
    const karaoke = coverMatchScore(
      target,
      { name: 'Bang Bang', artist: ['Jessie J', 'Ariana Grande', 'Nicki Minaj'], album: 'Bang Bang (Karaoke)', duration: 199_000 },
      60,
      'https://img1.kuwo.cn/star/albumcover/500/s4s7/99/2416041717.jpg'
    )
    expect(karaoke).toBe(-1)
    const compilation = coverMatchScore(
      target,
      { name: 'Bang Bang', artist: ['Jessie J'], album: 'Best Road Trip Songs (Explicit)', duration: 199_000 },
      60,
      'https://img1.kuwo.cn/star/albumcover/500/s4s91/63/1485046214.jpg'
    )
    expect(compilation).toBe(-1)
    expect(isCompilationAlbum('最新热歌慢摇103')).toBe(true)
  })

  it('保留同曲原创专辑封面，精确匹配得分高于普通匹配', () => {
    const exact = coverMatchScore(
      target,
      { name: 'Bang Bang', artist: ['Jessie J', 'Ariana Grande', 'Nicki Minaj'], album: 'Bang Bang', duration: 199_000 },
      90,
      'https://y.gtimg.cn/music/photo_new/T002R800x800M000000xBKWh0qhhPS.jpg'
    )
    const loose = coverMatchScore(
      target,
      { name: 'Bang Bang-《完美音调2》电影插曲', artist: ['Jessie J', 'Ariana Grande', 'Nicki Minaj'], album: '', duration: 199_000 },
      60,
      'https://img1.kuwo.cn/star/albumcover/500/s4s90/56/3117739734.jpg'
    )
    expect(exact).toBeGreaterThan(loose)
    expect(loose).toBeGreaterThan(0)
  })
})

describe('新增封面候选来源解析', () => {
  it('QQ 音乐返回专辑封面并升到 800', () => {
    const items = parseQqCoverItems({
      data: { song: { list: [{ songname: 'Bang Bang', albumname: 'Bang Bang', albummid: '000xBKWh0qhhPS', singer: [{ name: 'Jessie J' }], interval: 199 }] } }
    })
    expect(items[0].url).toBe('https://y.gtimg.cn/music/photo_new/T002R800x800M000000xBKWh0qhhPS.jpg')
    expect(items[0].duration).toBe(199_000)
  })

  it('酷狗模板尺寸替换并跳过歌手头像', () => {
    const items = parseKugouCoverItems({
      data: {
        lists: [
          { SongName: 'Bang Bang', SingerName: 'Jessie J、Ariana Grande', AlbumName: 'Bang Bang', Duration: 199, Image: 'http://imge.kugou.com/stdmusic/{size}/20250228/a.jpg' },
          { SongName: "Bang Bang (Live on AMA's 2014)", SingerName: 'Jessie J', AlbumName: '', Duration: 187, Image: 'http://singerimg.kugou.com/uploadpic/softhead/{size}/b.jpg' }
        ]
      }
    })
    expect(items[0].url).toBe('https://imge.kugou.com/stdmusic/480/20250228/a.jpg')
    expect(isPlaceholderCoverUrl(items[1].url)).toBe(true)
    expect(coverMatchScore(target, items[1], 86, items[1].url)).toBe(-1)
  })

  it('咪咕优先选大图 webp', () => {
    const items = parseMiguCoverItems({
      songResultData: {
        result: [
          {
            name: 'Bang Bang',
            singers: [{ name: 'Jessie J' }],
            albums: [{ name: 'Sweet Talker' }],
            duration: 199000,
            imgItems: [
              { imgSizeType: '01', img: 'https://d.musicapp.migu.cn/small.webp' },
              { imgSizeType: '03', img: 'https://d.musicapp.migu.cn/lg.webp' }
            ]
          }
        ]
      }
    })
    expect(items[0].url).toBe('https://d.musicapp.migu.cn/lg.webp')
    expect(items[0].artist).toEqual(['Jessie J'])
  })

  it('iTunes 升采样到 1000×1000 并可识别分辨率', () => {
    const items = parseItunesCoverItems({
      results: [
        {
          trackName: 'Bang Bang',
          artistName: 'Jessie J, Ariana Grande & Nicki Minaj',
          collectionName: 'Sweet Talker (Deluxe Version)',
          trackTimeMillis: 200000,
          artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/Music114/a.rgb.jpg/100x100bb.jpg'
        }
      ]
    })
    expect(items[0].url).toContain('/1000x1000bb.jpg')
    expect(describeCoverResolution(items[0].url)).toBe('1000×1000')
    expect(items[0].artist).toContain('Jessie J')
  })

  it('Deezer 解析 cover_xl', () => {
    const items = parseDeezerCoverItems({
      data: [{ title: 'Bang Bang', artist: { name: 'Jessie J' }, album: { title: 'Sweet Talker', cover_xl: 'https://cdn-images.dzcdn.net/images/cover/x/1000x1000-000000-80-0-0.jpg' }, duration: 199 }]
    })
    expect(items[0].url).toContain('1000x1000')
    expect(items[0].duration).toBe(199_000)
  })
})

describe('多源封面并发拉取', () => {
  it('汇总各来源并过滤无效候选', async () => {
    const fetcher = async (url: string) => {
      if (url.includes('itunes.apple.com')) {
        return {
          results: [
            { trackName: 'Bang Bang', artistName: 'Jessie J', collectionName: 'Sweet Talker', trackTimeMillis: 199000, artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/a.jpg/100x100bb.jpg' }
          ]
        }
      }
      if (url.includes('client_search_cp')) {
        return { data: { song: { list: [{ songname: 'Bang Bang', albumname: 'Bang Bang', albummid: '000xBKWh0qhhPS', singer: [{ name: 'Jessie J' }], interval: 199 }] } } }
      }
      return {}
    }
    const list = await fetchExtraCoverSources(target, fetcher, 1000)
    const sources = new Set(list.map((c) => c.source))
    expect(sources.has('itunes')).toBe(true)
    expect(sources.has('qq')).toBe(true)
    expect(list.every((c) => c.score > 0)).toBe(true)
  })
})
