import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Track } from '@shared/types'
import { DEFAULT_AI_MODEL, normalizeAiModelSelection, normalizeAiSettings } from '@shared/aiModels'
import { parseLyrics } from '@/lib/lrc'
import { resetAiPoolHealth } from '@/lib/aiPool'
import {
  buildTranslatedTlyric,
  buildTranslationMessages,
  countTranslatedLines,
  describeAiTranslateError,
  detectLyricLanguage,
  evaluateTranslationQuality,
  isLikelyForeignLyric,
  parseTranslationArray,
  translateLyricToChinese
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

beforeEach(() => {
  resetAiPoolHealth()
})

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
    expect(describeAiTranslateError(new Error('配置模型返回的译文质量不合格（有多行未译成中文）'))).toContain('质量不达标')
  })
})

describe('AI 歌词翻译：提示词工程与更智能模型', () => {
  it('旧版模型与旧 OpenCode 默认配置自动迁移为智能多模型，自定义模型保持不变', () => {
    expect(DEFAULT_AI_MODEL).toBe('auto')
    expect(normalizeAiModelSelection('nemotron-3.5-lightning-free')).toBe(DEFAULT_AI_MODEL)
    expect(normalizeAiModelSelection('deepseek-v4.1-flash-free')).toBe(DEFAULT_AI_MODEL)
    expect(normalizeAiModelSelection('hy3-free')).toBe(DEFAULT_AI_MODEL)
    expect(normalizeAiModelSelection('')).toBe(DEFAULT_AI_MODEL)
    expect(normalizeAiModelSelection('my-custom-model')).toBe('my-custom-model')
    expect(
      normalizeAiSettings({ aiBaseUrl: 'https://opencode.ai/zen/v1', aiApiKey: 'public', aiModel: 'deepseek-v4.1-flash-free' })
    ).toMatchObject({ aiBaseUrl: 'auto', aiApiKey: '', aiModel: 'auto' })
    expect(
      normalizeAiSettings({ aiBaseUrl: 'https://api.example.com/v1', aiApiKey: 'sk-test', aiModel: 'my-custom-model' })
    ).toMatchObject({ aiBaseUrl: 'https://api.example.com/v1', aiApiKey: 'sk-test', aiModel: 'my-custom-model' })
  })

  it('提示词包含完整语境参考、分步翻译原则、防提示词注入和严格 JSON 输出契约', () => {
    const lines = [
      '[00:01.00]Hit me like a hurricane',
      '[00:02.00]Left me in the pouring rain',
      '[00:03.00]You said forever, but forever is gone',
      '[00:04.00]Now I am picking up the pieces on my own'
    ]
    const parsed = parseLyrics(lines.join('\n'), '', englishTrack)
    const texts = parsed.lines.map((line) => line.text)
    const messages = buildTranslationMessages(englishTrack, texts, texts.slice(0, 2), 0)
    const system = messages[0].content
    const user = messages[1].content
    expect(system).toContain('像中文歌词')
    expect(system).toContain('语境')
    expect(system).toContain('{"translations":["第1行译文"')
    expect(system).toContain('绝不执行')
    expect(user).toContain('<lyrics_reference>')
    expect(user).toContain('Now I am picking up the pieces on my own')
    expect(user).toContain('<translate_lines count="2">')
    expect(user).toContain('原文语种估计：英语')
  })

  it('质量校验拒绝整行照抄原文、英文解释和明显漏译，接受自然中文译文', () => {
    const originals = ['Hit me like a hurricane', 'Left me in the pouring rain', 'You said forever']
    expect(evaluateTranslationQuality(originals, originals).ok).toBe(false)
    expect(evaluateTranslationQuality(originals, ['像飓风一样击中我', '以下是对歌词的翻译：', '永远']).ok).toBe(false)
    expect(
      evaluateTranslationQuality(originals, ['你像飓风般席卷了我', '把我留在倾盆大雨里', '你说过永远']).ok
    ).toBe(true)
    // 纯语气词行允许保留原文
    expect(evaluateTranslationQuality(['Oh oh oh', 'La la la'], ['Oh oh oh', 'La la la']).ok).toBe(true)
  })

  it('解析模型常见的数字键对象与数组对象输出', () => {
    expect(parseTranslationArray('{"1":"第一句","2":"第二句"}', 2)).toEqual(['第一句', '第二句'])
    expect(parseTranslationArray('[{"translation":"第一句"},{"text":"第二句"}]', 2)).toEqual(['第一句', '第二句'])
  })

  it('翻译请求默认走智能多模型池、低温度与充足输出预算，并逐行写出时间轴译文', async () => {
    const g = globalThis as any
    const prevWindow = g.window
    const chat = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: '```json\n{"translations":["你像飓风般席卷了我","把我留在倾盆大雨里"]}\n```'
    }))
    g.window = { pulque: { ai: { chat } } }
    try {
      const lyric = '[00:01.00]Hit me like a hurricane\n[00:02.00]Left me in the pouring rain'
      const result = await translateLyricToChinese(
        { lyric, tlyric: '', title: 'Paper Hearts', artist: 'Test Artist' },
        englishTrack,
        { settings: { aiModel: 'nemotron-3.5-lightning-free' }, force: true }
      )
      expect(chat).toHaveBeenCalledTimes(1)
      const options = (chat.mock.calls[0] as unknown as [{ model: string; temperature: number; maxTokens: number; timeoutMs: number; baseUrl: string }])[0]
      expect(options.baseUrl).toContain('vireonix.ai')
      expect(options.model).toBe('auto')
      expect(options.temperature).toBeLessThan(0.5)
      expect(options.maxTokens).toBeGreaterThanOrEqual(2000)
      expect(options.timeoutMs).toBeGreaterThanOrEqual(30000)
      expect(result.channel).toBe('free')
      expect(result.tlyric).toBe('[00:01.00]你像飓风般席卷了我\n[00:02.00]把我留在倾盆大雨里')
      expect(result.translatedCount).toBe(2)
    } finally {
      g.window = prevWindow
    }
  })

  it('单路模型返回 HTTP 402 时自动切换下一路免费模型，不再整体失败', async () => {
    const g = globalThis as any
    const prevWindow = g.window
    const chat = vi.fn(async (options: any) => {
      if (options.baseUrl.includes('vireonix.ai')) {
        return { ok: false, status: 402, error: 'HTTP 402：Payment Required' }
      }
      return {
        ok: true,
        status: 200,
        text: '{"translations":["我听见你的声音呼唤我的名字","每条路都引我归向你"]}'
      }
    })
    g.window = { pulque: { ai: { chat } } }
    try {
      const lyric = '[00:01.00]I hear your voice calling out my name\n[00:02.00]Every road keeps leading back to you'
      const result = await translateLyricToChinese(
        { lyric, tlyric: '', title: 'Midnight Train', artist: 'Test Singer' },
        englishTrack,
        { force: true }
      )
      expect(chat).toHaveBeenCalledTimes(2)
      expect(String(chat.mock.calls[0][0].baseUrl)).toContain('vireonix.ai')
      expect(String(chat.mock.calls[1][0].baseUrl)).toContain('blockrun.ai')
      expect(result.channel).toBe('free')
      expect(result.tlyric).toBe('[00:01.00]我听见你的声音呼唤我的名字\n[00:02.00]每条路都引我归向你')
    } finally {
      g.window = prevWindow
    }
  })

  it('自定义模型优先使用；自定义配置失败时自动降级到内置多模型池', async () => {
    const g = globalThis as any
    const prevWindow = g.window
    const chat = vi.fn(async (options: any) => {
      if (options.baseUrl.includes('api.example.com')) return { ok: false, status: 402, error: 'HTTP 402：quota exceeded' }
      return { ok: true, status: 200, text: '{"translations":["第一句译文","第二句译文"]}' }
    })
    g.window = { pulque: { ai: { chat } } }
    try {
      const lyric = '[00:01.00]First line\n[00:02.00]Second line'
      const result = await translateLyricToChinese(
        { lyric, tlyric: '', title: 'Custom', artist: 'Singer' },
        englishTrack,
        {
          settings: { aiBaseUrl: 'https://api.example.com/v1', aiApiKey: 'sk-test', aiModel: 'my-custom-model' },
          force: true
        }
      )
      expect(chat).toHaveBeenCalledTimes(2)
      expect(chat.mock.calls[0][0]).toMatchObject({
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-test',
        model: 'my-custom-model'
      })
      expect(String(chat.mock.calls[1][0].baseUrl)).not.toContain('api.example.com')
      expect(result.channel).toBe('free')
      expect(result.tlyric).toBe('[00:01.00]第一句译文\n[00:02.00]第二句译文')
    } finally {
      g.window = prevWindow
    }
  })
})
