import { describe, expect, it } from 'vitest'
import type { SyncPayload, Track } from '@shared/types'
import { describeCoverResolution, effectiveCoverOverride, songIdentityKey, upgradeMusicSourceCover } from '@shared/cover'
import { mergePayloads } from '@/store/sync'

function online(id: string, source: Track['source'], partial: Partial<Track> = {}): Track {
  return {
    source,
    id,
    name: '晴天',
    artist: ['周杰伦'],
    album: '叶惠美',
    pic: `https://img.example/${source}-${id}.jpg`,
    ...partial
  }
}

function payload(partial: Partial<SyncPayload> = {}): SyncPayload {
  return {
    version: 1,
    updatedAt: Date.now(),
    deviceId: 'device-a',
    settingsUpdatedAt: 0,
    data: { favorites: [], playlists: [], history: [], searchHistory: [], settings: {} },
    tombstones: { deletedPlaylists: {}, favoriteMeta: {} },
    ...partial
  }
}

describe('歌曲手动改动跨端同步', () => {
  it('同一首歌换音源后歌曲身份键不变，不同歌手不会串歌', () => {
    const a = online('1', 'netease')
    const b = online('2', 'flac', { pic: 'https://img.example/flac.jpg' })
    const c = online('3', 'netease', { artist: ['其他歌手'] })
    expect(songIdentityKey(a)).toBe(songIdentityKey(b))
    expect(songIdentityKey(a)).not.toBe(songIdentityKey(c))
  })

  it('封面分辨率文案解析', () => {
    expect(describeCoverResolution('https://p1.music.126.net/x.jpg?param=1000y1000')).toBe('1000×1000')
    expect(describeCoverResolution('https://img.example/a_640x640.jpg')).toBe('640×640')
    expect(describeCoverResolution('https://y.gtimg.cn/music/photo_new/T002R800x800M000abc.jpg')).toBe('800×800')
    expect(describeCoverResolution('')).toBe('')
  })

  it('其他音源候选封面升采样：QQ 音乐 / 酷我 / 酷狗缩略图换成高清尺寸', () => {
    expect(upgradeMusicSourceCover('https://y.gtimg.cn/music/photo_new/T002R300x300M000abc.jpg', 1000)).toBe(
      'https://y.gtimg.cn/music/photo_new/T002R800x800M000abc.jpg'
    )
    expect(upgradeMusicSourceCover('https://img1.kuwo.cn/star/albumcover/120/s3s94/93/211513640.jpg', 1000)).toBe(
      'https://img1.kuwo.cn/star/albumcover/500/s3s94/93/211513640.jpg'
    )
    expect(upgradeMusicSourceCover('https://imge.kugou.com/stdmusic/240/20200101/x.jpg', 1000)).toBe(
      'https://imge.kugou.com/stdmusic/480/20200101/x.jpg'
    )
    expect(upgradeMusicSourceCover('https://p1.music.126.net/x.jpg?param=500y500', 1000)).toBe(
      'https://p1.music.126.net/x.jpg?param=1000y1000'
    )
  })

  it('本地歌曲自带封面优先于旧版自动匹配/缓存的封面覆盖，用户手动更换的封面仍最高优先', () => {
    const localCover = online('local:1', 'local', {
      pic: 'https://localhost/_capacitor_file_/data/user/0/com.qiyin.music/files/local-covers/1.jpg'
    })
    const key = songIdentityKey(localCover)
    const legacy = { [key]: { url: 'https://img.example/old-auto.jpg', sourceLabel: '网易云音乐', updatedAt: 1000 } }
    expect(effectiveCoverOverride(localCover, legacy, key)).toBeUndefined()
    const auto = {
      [key]: { url: 'https://img.example/auto.jpg', sourceLabel: '网易云音乐', updatedAt: 2000, manual: false }
    }
    expect(effectiveCoverOverride(localCover, auto, key)).toBeUndefined()
    const manual = {
      [key]: { url: 'https://img.example/manual.jpg', sourceLabel: '网易云音乐', updatedAt: 3000, manual: true }
    }
    expect(effectiveCoverOverride(localCover, manual, key)?.url).toBe('https://img.example/manual.jpg')
    const onlineTrack = online('1', 'netease')
    expect(effectiveCoverOverride(onlineTrack, { [songIdentityKey(onlineTrack)]: legacy[key] }, songIdentityKey(onlineTrack))?.url).toBe(
      'https://img.example/old-auto.jpg'
    )
  })

  it('封面覆盖按 updatedAt 新者生效，恢复默认的空值墓碑不会被旧设备盖回来', () => {
    const key = songIdentityKey(online('1', 'netease'))
    const local = payload({
      data: {
        favorites: [],
        playlists: [],
        history: [],
        searchHistory: [],
        settings: {},
        coverOverrides: { [key]: { url: '', sourceLabel: '', updatedAt: 3000 } }
      }
    })
    const remote = payload({
      deviceId: 'device-b',
      data: {
        favorites: [],
        playlists: [],
        history: [],
        searchHistory: [],
        settings: {},
        coverOverrides: { [key]: { url: 'https://img.example/cover-hq.jpg', sourceLabel: '网易云音乐', updatedAt: 2000 } }
      }
    })
    const merged = mergePayloads(local, remote)
    expect(merged.payload.data.coverOverrides?.[key]?.url).toBe('')
    expect(merged.payload.data.coverOverrides?.[key]?.updatedAt).toBe(3000)
  })

  it('音源覆盖跨端同步：旧的网易云收藏与本地换源后的无损收藏合并为同一首并采用新音源', () => {
    const oldTrack = online('1', 'netease')
    const newTrack = online('2', 'flac', { name: '晴天', artist: ['周杰伦'] })
    const key = songIdentityKey(oldTrack)
    const local = payload({
      data: {
        favorites: [newTrack],
        playlists: [],
        history: [],
        searchHistory: [],
        settings: {},
        sourceOverrides: { [key]: { track: newTrack, updatedAt: 5000 } }
      }
    })
    const remote = payload({
      deviceId: 'device-b',
      data: {
        favorites: [oldTrack],
        playlists: [],
        history: [],
        searchHistory: [],
        settings: {},
        sourceOverrides: { [key]: { track: oldTrack, updatedAt: 1000 } }
      }
    })
    const merged = mergePayloads(local, remote)
    expect(merged.payload.data.favorites).toHaveLength(1)
    expect(merged.payload.data.favorites[0].source).toBe('flac')
    expect(merged.payload.data.sourceOverrides?.[key]?.track.id).toBe('2')
  })
})
