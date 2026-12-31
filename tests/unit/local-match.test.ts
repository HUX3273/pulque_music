import { describe, expect, it } from 'vitest'
import type { Track } from '@shared/types'
import { isFavoriteTrack, isSameTrack } from '@/lib/localSync'

function track(partial: Partial<Track> & Pick<Track, 'id' | 'name' | 'artist'>): Track {
  return { source: 'netease', duration: 240000, album: '', ...partial }
}

describe('本地与线上歌曲匹配', () => {
  it('本地歌曲与匹配到的线上资源视为同一首歌', () => {
    const local = track({ id: 'local:1', source: 'local', name: '错觉', artist: ['孙燕姿'], duration: 238000, filePath: '/Music/错觉.mp3' })
    const online = track({ id: '123456', name: '错觉', artist: ['孙燕姿'], duration: 239000 })
    expect(isSameTrack(local, online)).toBe(true)
    expect(isSameTrack(online, local)).toBe(true)
    expect(isFavoriteTrack([local], online)).toBe(true)
    expect(isFavoriteTrack([online], local)).toBe(true)
  })

  it('通过本地歌曲保存的线上引用直接匹配', () => {
    const local = track({
      id: 'local:2',
      source: 'local',
      name: '错觉',
      artist: ['孙燕姿'],
      filePath: '/Music/a.mp3',
      online: { source: 'netease', id: '999', pic: null }
    })
    const online = track({ id: '999', name: '错觉 (Live)', artist: ['孙燕姿'], duration: 250000 })
    expect(isSameTrack(local, online)).toBe(true)
  })

  it('跨语言别名与歌手假名注音视为同一首歌', () => {
    const a = track({ id: '1', name: '破滅の純情', artist: ['ワルキューレ'], duration: 240000 })
    const b = track({ id: '2', name: '破滅の純情 (破灭的纯情)', artist: ['Walküre (ワルキューレ)'], duration: 241000 })
    expect(isSameTrack(a, b)).toBe(true)
    expect(isSameTrack(b, a)).toBe(true)
  })

  it('不同歌手或不同版本不误判为同一首', () => {
    const local = track({ id: 'local:3', source: 'local', name: '错觉', artist: ['孙燕姿'], duration: 238000 })
    expect(isSameTrack(local, track({ id: '1', name: '错觉', artist: ['其他歌手'], duration: 238000 }))).toBe(false)
    expect(isSameTrack(local, track({ id: '2', name: '错觉 (Live)', artist: ['孙燕姿'], duration: 238000 }))).toBe(false)
  })
})
