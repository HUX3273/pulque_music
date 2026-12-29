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
