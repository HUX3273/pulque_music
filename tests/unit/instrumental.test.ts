import { describe, expect, it } from 'vitest'
import {
  INSTRUMENTAL_LYRICS_TEXT,
  isInstrumentalLyric,
  isInstrumentalLyricResult,
  isInstrumentalTrack
} from '@shared/instrumental'

describe('instrumental detection', () => {
  it('识别常见纯音乐标题', () => {
    expect(isInstrumentalTrack({ name: '卡农 (钢琴版)', artist: ['帕赫贝尔'], album: '' })).toBe(true)
    expect(isInstrumentalTrack({ name: 'River Flows in You (Instrumental)', artist: ['Yiruma'], album: '' })).toBe(true)
    expect(isInstrumentalTrack({ name: '晴天 伴奏', artist: ['周杰伦'], album: '' })).toBe(true)
    expect(isInstrumentalTrack({ name: '纯音乐，请欣赏', artist: ['未知'], album: '' })).toBe(true)
    expect(isInstrumentalTrack({ name: '夜曲', artist: ['钢琴曲合集'], album: '轻音乐' })).toBe(true)
  })

  it('不误判普通演唱歌曲', () => {
    expect(isInstrumentalTrack({ name: '晴天', artist: ['周杰伦'], album: '叶惠美' })).toBe(false)
    expect(isInstrumentalTrack({ name: '钢琴课', artist: ['某歌手'], album: '流行合集' })).toBe(false)
    expect(isInstrumentalTrack({ name: '稻香 (Live)', artist: ['周杰伦'], album: '演唱会' })).toBe(false)
    expect(isInstrumentalTrack(null)).toBe(false)
  })

  it('识别歌词接口返回的纯音乐占位文本', () => {
    expect(isInstrumentalLyric('纯音乐，请欣赏')).toBe(true)
    expect(isInstrumentalLyric('[00:00.00]此歌曲为没有填词的纯音乐，请您欣赏')).toBe(true)
    expect(isInstrumentalLyric('[00:00.00]Instrumental')).toBe(true)
    expect(isInstrumentalLyric('[00:12.00]故事的小黄花\n[00:16.00]从出生那年就飘着')).toBe(false)
    expect(isInstrumentalLyric('')).toBe(false)
    expect(isInstrumentalLyricResult('', '纯音乐，请欣赏')).toBe(true)
  })

  it('导出统一展示文案', () => {
    expect(INSTRUMENTAL_LYRICS_TEXT).toBe('纯音乐，请欣赏')
  })
})
