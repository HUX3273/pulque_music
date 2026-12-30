import { describe, expect, it } from 'vitest'
import type { Track } from '@shared/types'
import {
  buildDailyMix,
  buildDiscoveryMix,
  buildRedTracks,
  trackIdentity
} from '@/lib/recommendMix'

function makeTrack(prefix: string, i: number, artist = `歌手${i % 10}`): Track {
  return {
    id: `${prefix}-${i}`,
    source: 'musicfree',
    name: `${prefix}歌曲${i}`,
    artist: [artist],
    album: '',
    duration: 200_000
  }
}

function makeList(prefix: string, n: number): Track[] {
  return Array.from({ length: n }, (_, i) => makeTrack(prefix, i))
}

describe('首页推荐多样性', () => {
  it('红心 9 宫格最多保留 3 首已收藏，其余为未收藏新歌', () => {
    const favorites = makeList('fav', 20)
    const discovery = makeList('new', 30)
    const red = buildRedTracks(favorites, [], discovery, 'red:test', 9)
    expect(red).toHaveLength(9)
    const favKeys = new Set(favorites.map(trackIdentity))
    const freshCount = red.filter((t) => !favKeys.has(trackIdentity(t))).length
    const favCount = red.length - freshCount
    expect(favCount).toBeLessThanOrEqual(3)
    expect(freshCount).toBeGreaterThanOrEqual(6)
    expect(new Set(red.map(trackIdentity)).size).toBe(red.length)
  })

  it('发现池为空时回退到未收藏的历史歌曲', () => {
    const favorites = makeList('fav', 12)
    const history = makeList('hist', 9)
    const red = buildRedTracks(favorites, history, [], 'red:test', 9)
    expect(red).toHaveLength(9)
    const favKeys = new Set(favorites.map(trackIdentity))
    expect(red.filter((t) => !favKeys.has(trackIdentity(t)))).toHaveLength(6)
  })

  it('For You / 心情电台混合队列限制收藏与历史占比，主体为新歌', () => {
    const discovery = makeList('new', 80)
    const favorites = makeList('fav', 60)
    const history = makeList('hist', 40)
    const mix = buildDiscoveryMix(discovery, favorites, history, 50, 'foryou:test')
    expect(mix).toHaveLength(50)
    const favKeys = new Set(favorites.map(trackIdentity))
    const histKeys = new Set(history.map(trackIdentity))
    const favCount = mix.filter((t) => favKeys.has(trackIdentity(t))).length
    const histCount = mix.filter((t) => !favKeys.has(trackIdentity(t)) && histKeys.has(trackIdentity(t))).length
    expect(favCount).toBeLessThanOrEqual(12)
    expect(histCount).toBeLessThanOrEqual(8)
    expect(50 - favCount - histCount).toBeGreaterThanOrEqual(30)
    expect(new Set(mix.map(trackIdentity)).size).toBe(50)
  })

  it('每日 30 首优先全是未收藏新歌，新歌不足时再补足到 30 首', () => {
    const favorites = makeList('fav', 40)
    const plenty = buildDailyMix(favorites, makeList('new', 50), 'daily:test', 30)
    expect(plenty).toHaveLength(30)
    expect(plenty.every((t) => t.id.startsWith('new-'))).toBe(true)

    const few = buildDailyMix(favorites, [...makeList('new', 10), ...favorites], 'daily:test', 30)
    expect(few).toHaveLength(30)
    expect(few.filter((t) => t.id.startsWith('new-'))).toHaveLength(10)
  })

  it('过滤试听/片段/伴奏等低质量候选和重复曲目', () => {
    const favorites = makeList('fav', 12)
    const bad: Track[] = [
      { ...makeTrack('bad', 1), name: '某歌 DJ版' },
      { ...makeTrack('bad', 2), name: '某歌 片段' },
      { ...makeTrack('bad', 3), duration: 20_000 },
      makeTrack('new', 1),
      makeTrack('new', 1)
    ]
    const red = buildRedTracks(favorites, [], bad, 'red:bad', 9)
    expect(red.some((t) => t.id.startsWith('bad-'))).toBe(false)
    expect(red.filter((t) => t.id === 'new-1')).toHaveLength(1)
  })
})