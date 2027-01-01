import { describe, expect, it } from 'vitest'
import type { Track } from '@shared/types'
import { parseLyrics } from '@/lib/lrc'
import {
  buildTranslatedTlyric,
  countTranslatedLines,
  describeAiTranslateError,
  isLikelyForeignLyric,
  parseTranslationArray
} from '@/lib/lyricAiTranslate'

const englishTrack: Track = {
  source: 'local',
  id: 'hello',
  name: 'Hello World',
  artist: ['Example Singer']
}

const chineseTrack: Track = {
  source: 'netease',
  id: 'cn',
  name: '晴天',
  artist: ['周杰伦']
}

describe('AI 歌词翻译：外文原词判定', () => {
  it('识别英文、日文、韩文原词为外文歌词', () => {
    expect(isLikelyForeignLyric('[00:01.00]Hello world, it is me\n[00:03.00]I was wondering if after all these years', '', englishTrack)).toBe(true)
    expect(isLikelyForeignLyric('[00:01.00]夢ならばどれほどよかったでしょう\n[00:03.00]未だにあなたのことを夢にみる', '', { source: 'local', id: 'j', name: 'Lemon', artist: ['米津玄師'] })).toBe(true)
    expect(isLikelyForeignLyric('[00:01.00]안녕하세요 나는 너를 사랑해\n[00:03.00]오늘도 좋은 하루', '', { source: 'local', id: 'k', name: '사랑', artist: ['가수'] })).toBe(true)
  })

  it('中文歌词和少量英文点缀不误判为外文', () => {
    expect(isLikelyForeignLyric('[00:01.00]故事的小黄花\n[00:03.00]从出生那年就飘着\n[00:05.00]童年的荡秋千', '', chineseTrack)).toBe(false)
    expect(
      isLikelyForeignLyric(
        '我们相爱在雨季\nOh baby 请不要离开\n一起走过漫长岁月\n把所有温柔都留给你\n风吹过我们的从前',
        '',
        { source: 'netease', id: 'mix', name: '雨季', artist: ['歌手'] }
      )
    ).toBe(false)
  })

  it('纯音乐文案与空歌词不触发 AI 翻译', () => {
    expect(isLikelyForeignLyric('此歌曲为没有填词的纯音乐，请您欣赏', '', { source: 'local', id: 'x', name: '纯音乐', artist: [] })).toBe(false)
    expect(isLikelyForeignLyric('', '', englishTrack)).toBe(false)
  })
})

describe('AI 歌词翻译：译文数组解析与容错', () => {
  it('解析标准 JSON 数组与 Markdown 代码块', () => {
    expect(parseTranslationArray('["你好，世界","我想你"]', 2)).toEqual(['你好，世界', '我想你'])
    expect(parseTranslationArray('```json\n["你好，世界", "我想你"]\n```', 2)).toEqual(['你好，世界', '我想你'])
    expect(parseTranslationArray('{ "translations": ["第一句", "第二句"] }', 2)).toEqual(['第一句', '第二句'])
  })

  it('容忍尾逗号与多行文本模型输出', () => {
    expect(parseTranslationArray('["你好", "世界",]', 2)).toEqual(['你好', '世界'])
    expect(parseTranslationArray('1. 你好\n2. 世界', 2)).toEqual(['你好', '世界'])
    expect(parseTranslationArray('["你好",\n"世界"\n]', 2)).toEqual(['你好', '世界'])
  })

  it('行数不一致或为空时返回 null 让上层重试', () => {
    expect(parseTranslationArray('["只有一行"]', 2)).toBeNull()
    expect(parseTranslationArray('', 2)).toBeNull()
    expect(parseTranslationArray('["一","二","三"]', 2)).toBeNull()
  })
})

describe('AI 歌词翻译：tlyric 逐行对齐', () => {
  it('逐行歌词保留原时间戳，可被 parseLyrics 正确配对', () => {
    const raw = '[00:01.00]Hello world\n[00:03.50]I miss you\n[00:06.00]Every day'
    const parsed = parseLyrics(raw, '', englishTrack)
    const tlyric = buildTranslatedTlyric(parsed, ['你好世界', '我想你', '每一天'])
    expect(tlyric).toBe('[00:01.00]你好世界\n[00:03.50]我想你\n[00:06.00]每一天')
    const merged = parseLyrics(raw, tlyric, englishTrack)
    expect(merged.hasTranslation).toBe(true)
    expect(merged.lines.map((line) => line.translation)).toEqual(['你好世界', '我想你', '每一天'])
    expect(countTranslatedLines(merged)).toBe(3)
  })

  it('分钟级时间戳与纯文本歌词保持行序对齐', () => {
    const raw = '[01:02.34]First line\n[02:05.00]Second line'
    const parsed = parseLyrics(raw, '', englishTrack)
    expect(buildTranslatedTlyric(parsed, ['第一行', '第二行'])).toBe('[01:02.34]第一行\n[02:05.00]第二行')

    const plain = parseLyrics('Hello\nWorld', '', englishTrack)
    expect(plain.synced).toBe(false)
    const tlyric = buildTranslatedTlyric(plain, ['你好', '世界'])
    expect(tlyric).toBe('你好\n世界')
    expect(parseLyrics('Hello\nWorld', tlyric, englishTrack).lines.map((line) => line.translation)).toEqual(['你好', '世界'])
  })

  it('漏译行用原文占位，不破坏后续行配对', () => {
    const raw = '[00:01.00]One\n[00:02.00]Two\n[00:03.00]Three'
    const parsed = parseLyrics(raw, '', englishTrack)
    const tlyric = buildTranslatedTlyric(parsed, ['一', '', '三'])
    const merged = parseLyrics(raw, tlyric, englishTrack)
    expect(merged.lines[1].translation).toBeUndefined()
    expect(merged.lines[2].translation).toBe('三')
  })
})

describe('AI 歌词翻译：错误提示映射', () => {
  it('把额度、繁忙、超时与鉴权错误转成可读中文提示', () => {
    expect(describeAiTranslateError(new Error('HTTP 429 FreeUsageLimit'))).toContain('额度暂不可用')
    expect(describeAiTranslateError(new Error('免费模型 HTTP 503'))).toContain('服务暂时繁忙')
    expect(describeAiTranslateError(new Error('免费模型请求超时'))).toContain('响应超时')
    expect(describeAiTranslateError(new Error('HTTP 401 unauthorized'))).toContain('鉴权失败')
    expect(describeAiTranslateError(new Error('配置模型返回的译文行数与原文不一致'))).toContain('行数不一致')
    expect(describeAiTranslateError(new Error('在线翻译今日额度已用完'))).toContain('在线翻译今日额度已用完')
    expect(describeAiTranslateError(new Error('在线翻译请求超时'))).toContain('在线翻译响应超时')
  })
})
