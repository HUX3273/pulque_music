import { describe, expect, it } from 'vitest'
import { findActiveLine, getLyricWindow, parseLyrics } from '@/lib/lrc'

describe('parseLyrics', () => {
  it('parses timestamps, multiple timestamps and translations', () => {
    const lrc = [
      '[ti:测试歌曲]',
      '[offset:0]',
      '[00:01.00]第一句',
      '[00:03.50][00:10.00]重复句',
      '[00:06.250]第三句'
    ].join('\n')
    const trans = ['[00:01.00]Line one', '[00:03.50]Repeated line', '[00:06.25]Line three'].join('\n')
    const parsed = parseLyrics(lrc, trans)
    expect(parsed.synced).toBe(true)
    expect(parsed.hasTranslation).toBe(true)
    expect(parsed.lines.map((l) => l.time)).toEqual([1000, 3500, 6250, 10000])
    expect(parsed.lines[0].translation).toBe('Line one')
    expect(parsed.lines[1].translation).toBe('Repeated line')
    expect(parsed.lines[3].text).toBe('重复句')
  })

  it('falls back to static lyrics when no timestamps exist', () => {
    const parsed = parseLyrics('第一行\n第二行\n\n第三行')
    expect(parsed.synced).toBe(false)
    expect(parsed.lines.map((l) => l.text)).toEqual(['第一行', '第二行', '第三行'])
  })

  it('returns empty lyrics for empty input', () => {
    const parsed = parseLyrics('')
    expect(parsed.lines).toEqual([])
    expect(parsed.synced).toBe(false)
  })

  it('merges bilingual lines sharing one timestamp into original text + small translation', () => {
    const lrc = [
      '[00:01.00]Hello world',
      '[00:01.00]你好世界',
      '[00:03.50]Second line',
      '[00:03.50]第二句'
    ].join('\n')
    const parsed = parseLyrics(lrc)
    expect(parsed.lines).toHaveLength(2)
    expect(parsed.lines[0]).toMatchObject({ time: 1000, text: 'Hello world', translation: '你好世界' })
    expect(parsed.lines[1]).toMatchObject({ time: 3500, text: 'Second line', translation: '第二句' })
    expect(parsed.hasTranslation).toBe(true)
    // 高亮必须落在原文行，而不是译文行
    expect(findActiveLine(parsed.lines, 1500)).toBe(0)
  })

  it('merges bilingual lines whose timestamps differ by a few dozen milliseconds', () => {
    const lrc = ['[00:01.00]Original', '[00:01.03]译文', '[00:04.00]Next', '[00:04.00]下一句'].join('\n')
    const parsed = parseLyrics(lrc)
    expect(parsed.lines).toHaveLength(2)
    expect(parsed.lines[0]).toMatchObject({ time: 1000, text: 'Original', translation: '译文' })
    expect(parsed.lines[1]).toMatchObject({ time: 4000, text: 'Next', translation: '下一句' })
  })

  it('re-aligns shifted inline bilingual lyrics where translation shares time with next original line', () => {
    const lrc = [
      '[00:01.54]夢ならば',
      '[00:02.88]如果只是一场梦',
      '[00:02.88]どれほどよかったでしょう',
      '[00:06.88]那该有多好',
      '[00:06.88]未だにあなたのことを夢にみる',
      '[00:12.41]你依旧出现在我梦里',
      '[00:12.41]忘れた物を取りに帰るように',
      '[00:17.91]就像取回遗忘的东西一样',
      '[00:17.91]古びた思い出の埃を払う',
      '[00:26.27]把陈旧回忆上的尘埃拂去'
    ].join('\n')
    const parsed = parseLyrics(lrc)
    expect(parsed.lines).toHaveLength(5)
    expect(parsed.lines[0]).toMatchObject({ time: 1540, text: '夢ならば', translation: '如果只是一场梦' })
    expect(parsed.lines[1]).toMatchObject({ time: 2880, text: 'どれほどよかったでしょう', translation: '那该有多好' })
    expect(parsed.lines[2]).toMatchObject({
      time: 6880,
      text: '未だにあなたのことを夢にみる',
      translation: '你依旧出现在我梦里'
    })
    expect(parsed.lines[4]).toMatchObject({ time: 17910, text: '古びた思い出の埃を払う', translation: '把陈旧回忆上的尘埃拂去' })
    expect(parsed.hasTranslation).toBe(true)
  })

  it('re-aligns shifted inline English/Chinese bilingual lyrics', () => {
    const lrc = [
      '[00:10.00]First line',
      '[00:13.00]第一句',
      '[00:13.00]Second line',
      '[00:16.00]第二句',
      '[00:16.00]Third line',
      '[00:19.00]第三句'
    ].join('\n')
    const parsed = parseLyrics(lrc)
    expect(parsed.lines.map((l) => [l.text, l.translation])).toEqual([
      ['First line', '第一句'],
      ['Second line', '第二句'],
      ['Third line', '第三句']
    ])
  })
})

describe('lyric timeline', () => {
  const parsed = parseLyrics('[00:02.00]第一句\n[00:05.00]第二句\n[00:09.00]第三句')

  it('finds the active line with binary search', () => {
    expect(findActiveLine(parsed.lines, 0)).toBe(-1)
    expect(findActiveLine(parsed.lines, 2000)).toBe(0)
    expect(findActiveLine(parsed.lines, 4900)).toBe(0)
    expect(findActiveLine(parsed.lines, 4950)).toBe(1)
    expect(findActiveLine(parsed.lines, 20000)).toBe(2)
  })

  it('returns intro window before the first line', () => {
    const win = getLyricWindow(parsed, 500)
    expect(win.index).toBe(-1)
    expect(win.current).toBe('♪ 前奏')
    expect(win.next).toBe('第一句')
  })

  it('returns current, next and translation', () => {
    const withTrans = parseLyrics('[00:02.00]第一句\n[00:05.00]第二句', '[00:02.00]First\n[00:05.00]Second')
    const win = getLyricWindow(withTrans, 5200)
    expect(win.index).toBe(1)
    expect(win.current).toBe('第二句')
    expect(win.next).toBe('')
    expect(win.translation).toBe('Second')
  })
})
