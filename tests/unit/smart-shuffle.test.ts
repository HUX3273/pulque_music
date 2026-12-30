import { describe, expect, it } from 'vitest'
import type { Track } from '@shared/types'
import {
  scoreShuffleSequence,
  shuffleTrackKey,
  smartShuffle,
  smartShuffleRemaining
} from '@/lib/smartShuffle'

function track(id: string, artist: string, extra: Partial<Track> = {}): Track {
  return {
    id,
    name: `歌曲${id}`,
    artist: [artist],
    source: 'netease',
    album: `专辑${id}`,
    duration: 200000,
    ...extra
  }
}

describe('智能随机播放（Spotify 风格）', () => {
  it('生成完整排列：不重复、不遗漏任何歌曲', () => {
    const list = Array.from({ length: 60 }, (_, i) => track(`t${i}`, `歌手${i % 6}`))
    const result = smartShuffle(list, { seed: 20261230 })
    expect(result).toHaveLength(list.length)
    expect(new Set(result.map(shuffleTrackKey))).toEqual(new Set(list.map(shuffleTrackKey)))
  })

  it('同一歌手的歌曲被均匀分散，避免随机扎堆', () => {
    const list = Array.from({ length: 30 }, (_, i) => track(`t${i}`, `歌手${i % 3}`, { album: `专辑${i}` }))
    let adjacent = 0
    let total = 0
    for (let seed = 1; seed <= 20; seed++) {
      const result = smartShuffle(list, { seed, candidates: 1 })
      for (let i = 1; i < result.length; i++) {
        total++
        if (result[i].artist[0] === result[i - 1].artist[0]) adjacent++
      }
    }
    // 纯随机 3 个歌手相邻同歌手概率约 1/3；Balanced Shuffle 应显著更低
    expect(adjacent / total).toBeLessThan(0.1)
  })

  it('Fewer Repeats：最近听过的歌被后移，优先排未听的歌', () => {
    const list = Array.from({ length: 30 }, (_, i) => track(`t${i}`, `歌手${i}`))
    const recent = list.slice(0, 8)
    const result = smartShuffle(list, { seed: 4242, recent, candidates: 24 })
    const recentKeys = new Set(recent.map(shuffleTrackKey))
    const recentPositions = result
      .map((t, idx) => (recentKeys.has(shuffleTrackKey(t)) ? idx : -1))
      .filter((idx) => idx >= 0)
    const freshPositions = result
      .map((t, idx) => (recentKeys.has(shuffleTrackKey(t)) ? -1 : idx))
      .filter((idx) => idx >= 0)
    const recentAvg = recentPositions.reduce((a, b) => a + b, 0) / recentPositions.length
    const freshAvg = freshPositions.reduce((a, b) => a + b, 0) / freshPositions.length
    expect(recentAvg).toBeGreaterThan(freshAvg + 5)
    // 刚听过的第一首歌不应排在最前面
    expect(shuffleTrackKey(result[0])).not.toBe(shuffleTrackKey(recent[0]))
    expect(shuffleTrackKey(result[0])).not.toBe(shuffleTrackKey(recent[1]))
  })

  it('新鲜度评分：最近听过的歌越早出现扣分越多', () => {
    const list = Array.from({ length: 10 }, (_, i) => track(`t${i}`, `歌手${i}`))
    const recent = [list[0], list[1]]
    const bad = [list[0], list[1], ...list.slice(2)]
    const good = [...list.slice(2), list[0], list[1]]
    expect(scoreShuffleSequence(bad, recent)).toBeGreaterThan(scoreShuffleSequence(good, recent))
  })

  it('跨音源同名同歌手视为最近听过', () => {
    const local = track('local-1', '周杰伦', { name: '晴天', source: 'local' })
    const online = track('online-1', '周杰伦', { name: '晴天', source: 'netease' })
    const list = [online, ...Array.from({ length: 15 }, (_, i) => track(`x${i}`, `歌手${i}`))]
    const result = smartShuffle(list, { seed: 7, recent: [local], candidates: 16 })
    expect(shuffleTrackKey(result[0])).not.toBe(shuffleTrackKey(online))
  })

  it('中途开启随机播放：当前歌曲固定首位且其余歌曲不重复', () => {
    const list = Array.from({ length: 20 }, (_, i) => track(`t${i}`, `歌手${i % 4}`))
    const current = list[7]
    const result = smartShuffleRemaining(current, list, { seed: 99, recent: list.slice(0, 6) })
    expect(result).toHaveLength(list.length)
    expect(shuffleTrackKey(result[0])).toBe(shuffleTrackKey(current))
    expect(new Set(result.map(shuffleTrackKey)).size).toBe(list.length)
  })
})
