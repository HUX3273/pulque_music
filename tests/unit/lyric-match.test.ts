import { describe, expect, it } from 'vitest'
import type { LyricCandidate, Track } from '@shared/types'
import { candidateHasTranslation, hasSyncedLyrics, scoreLyricCandidate } from '@/lib/lyricMatch'

const track: Track = {
  source: 'netease',
  id: '1',
  name: '晴天',
  artist: ['周杰伦'],
  album: '叶惠美',
  duration: 269_000
}

function candidate(partial: Partial<LyricCandidate>): LyricCandidate {
  return {
    id: 'c1',
    channel: 'lrclib',
    sourceLabel: 'LRCLIB',
    title: '晴天',
    artist: '周杰伦',
    lyric: '[00:01.00]故事的小黄花',
    synced: true,
    ...partial
  }
}

describe('多源歌词候选排序', () => {
  it('歌名、歌手与时长匹配且有逐行时间轴的候选得分更高', () => {
    const exact = candidate({ id: 'a', title: '晴天', artist: '周杰伦', duration: 269_000, synced: true })
    const wrong = candidate({ id: 'b', title: '晴天 (翻唱)', artist: '其他歌手', duration: 180_000, synced: false, channel: 'musicfree' })
    expect(scoreLyricCandidate(exact, track)).toBeGreaterThan(scoreLyricCandidate(wrong, track))
  })

  it('识别逐行歌词与纯文本', () => {
    expect(hasSyncedLyrics('[00:12.34]第一句\n[00:15.00]第二句')).toBe(true)
    expect(hasSyncedLyrics('只有纯文本歌词\n没有时间轴')).toBe(false)
  })

  it('歌词源翻译标注：独立 tlyric 与内嵌双语均判定为含翻译，仅原文为 false', () => {
    expect(candidateHasTranslation('[00:01.00]Hello', '[00:01.00]你好', track)).toBe(true)
    expect(candidateHasTranslation('[00:01.00]Hello\n[00:01.00]你好', '', track)).toBe(true)
    expect(candidateHasTranslation('[00:01.00]故事的小黄花', '', track)).toBe(false)
  })
})
