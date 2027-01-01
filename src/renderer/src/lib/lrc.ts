export interface LyricLine {
  time: number
  text: string
  translation?: string
}

export interface ParsedLyrics {
  lines: LyricLine[]
  synced: boolean
  hasTranslation: boolean
  raw: string
  /** 解析器版本：用于让旧版持久化歌词缓存自动按新规则重排（缺省视为旧版） */
  parserVersion?: number
}

export const LYRICS_PARSER_VERSION = 2

const TIME_TAG = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g

function parseTimestampLines(raw: string): { lines: { time: number; text: string }[]; offset: number } {
  const lines: { time: number; text: string }[] = []
  let offset = 0
  const offsetMatch = /\[offset:\s*([+-]?\d+)\s*\]/i.exec(raw)
  if (offsetMatch) offset = Number(offsetMatch[1]) || 0
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    TIME_TAG.lastIndex = 0
    const stamps: number[] = []
    let match: RegExpExecArray | null
    while ((match = TIME_TAG.exec(line))) {
      const min = Number(match[1])
      const sec = Number(match[2])
      const fracRaw = match[3] || ''
      let ms = 0
      if (fracRaw.length === 1) ms = Number(fracRaw) * 100
      else if (fracRaw.length === 2) ms = Number(fracRaw) * 10
      else if (fracRaw.length >= 3) ms = Number(fracRaw.slice(0, 3))
      stamps.push(min * 60_000 + sec * 1000 + ms)
    }
    if (!stamps.length) continue
    const text = line.replace(TIME_TAG, '').replace(/\s+/g, ' ').trim()
    if (!text) continue
    for (const time of stamps) lines.push({ time: Math.max(0, time + offset), text })
  }
  lines.sort((a, b) => a.time - b.time)
  return { lines, offset }
}

type LyricScript = 'ja' | 'ko' | 'zh' | 'latin' | 'other'

function detectLyricScript(text: string): LyricScript {
  if (/[\u3040-\u30ff\u31f0-\u31ff]/.test(text)) return 'ja'
  if (/[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]/.test(text)) return 'ko'
  if (/[\u4e00-\u9fff\u3400-\u4dbf]/.test(text)) return 'zh'
  if (/[A-Za-z\u00c0-\u024f\u0400-\u04ff]/.test(text)) return 'latin'
  return 'other'
}

export function parseLyrics(raw: string, translationRaw = ''): ParsedLyrics {
  const source = (raw || '').trim()
  if (!source) return { lines: [], synced: false, hasTranslation: false, raw: '', parserVersion: LYRICS_PARSER_VERSION }
  const main = parseTimestampLines(source)
  if (!main.lines.length) {
    const staticLines = source
      .split(/\r?\n/)
      .map((l) => l.replace(TIME_TAG, '').trim())
      .filter((l) => l && !/^\[(ti|ar|al|by|offset|re|ve|length):/i.test(l))
    const staticTrans = translationRaw
      .split(/\r?\n/)
      .map((l) => l.replace(TIME_TAG, '').trim())
      .filter((l) => l && !/^\[(ti|ar|al|by|offset|re|ve|length):/i.test(l))
    const lines = staticLines.map((text, index) => ({
      time: -1,
      text,
      translation: staticTrans[index] && staticTrans[index] !== text ? staticTrans[index] : undefined
    }))
    return {
      lines,
      synced: false,
      hasTranslation: lines.some((l) => Boolean(l.translation)),
      raw: source,
      parserVersion: LYRICS_PARSER_VERSION
    }
  }

  // 部分音源（尤其双语 LRC / KRC / 酷我转换后的文本）会把原文和翻译内嵌在同一份歌词里：
  // 1) 同一时间戳（或相差几十毫秒）的「原文 + 译文」两行；
  // 2) 另一种更隐蔽的错位结构：原文 A、译文 A 与下句原文 B 共用同一时间戳、译文 B 与下句原文 C 共用时间戳……
  //    例如 Lemon：`[01.54]夢ならば` / `[02.88]如果只是一场梦` / `[02.88]どれほどよかったでしょう`。
  // 旧逻辑会把译文行当成正文，并把下一句原文当成它的翻译，导致主歌词变成译文且整体错位一行。
  const slots: { time: number; texts: string[] }[] = []
  for (const line of main.lines) {
    const slot = slots[slots.length - 1]
    if (slot && line.time - slot.time <= 60) {
      if (slot.texts[slot.texts.length - 1] !== line.text) slot.texts.push(line.text)
      continue
    }
    slots.push({ time: line.time, texts: [line.text] })
  }
  const scriptCache = new Map<string, LyricScript>()
  const scriptOf = (text: string): LyricScript => {
    let s = scriptCache.get(text)
    if (!s) {
      s = detectLyricScript(text)
      scriptCache.set(text, s)
    }
    return s
  }
  const inlineMerged: LyricLine[] = []
  let shiftedTranslationScripts: Set<LyricScript> | null = null
  for (const slot of slots) {
    const texts = slot.texts
    const prev = inlineMerged[inlineMerged.length - 1]
    if (texts.length >= 2) {
      const first = texts[0]
      const second = texts[1]
      const sFirst = scriptOf(first)
      const sSecond = scriptOf(second)
      const sPrev = prev ? scriptOf(prev.text) : null
      // 错位双语：当前时间戳第一行其实是上一句的译文，第二行才是本时间戳的原文
      const firstIsPrevTranslation =
        Boolean(prev && !prev.translation) &&
        sPrev !== null &&
        sFirst !== sPrev &&
        sSecond === sPrev &&
        sFirst !== sSecond
      if (firstIsPrevTranslation && prev) {
        prev.translation = first
        shiftedTranslationScripts = shiftedTranslationScripts || new Set<LyricScript>()
        shiftedTranslationScripts.add(sFirst)
        inlineMerged.push({ time: slot.time, text: second, translation: texts.length > 2 ? texts.slice(2).join(' / ') : undefined })
      } else {
        inlineMerged.push({ time: slot.time, text: first, translation: texts.slice(1).join(' / ') })
      }
      continue
    }
    const only = texts[0]
    // 错位双语的最后一句译文可能没有下句原文与之共用时间戳，按已识别出的译语脚本归并到上一句
    if (
      prev &&
      !prev.translation &&
      shiftedTranslationScripts &&
      shiftedTranslationScripts.has(scriptOf(only)) &&
      scriptOf(only) !== scriptOf(prev.text)
    ) {
      prev.translation = only
      continue
    }
    inlineMerged.push({ time: slot.time, text: only })
  }

  const trans = translationRaw ? parseTimestampLines(translationRaw).lines : []
  const lines: LyricLine[] = inlineMerged.map((line, index) => {
    let translation: string | undefined = line.translation
    if (trans.length) {
      let best: { time: number; text: string } | null = null
      let bestDiff = Infinity
      for (const t of trans) {
        const diff = Math.abs(t.time - line.time)
        if (diff < bestDiff) {
          bestDiff = diff
          best = t
        }
      }
      if (best && bestDiff <= 1200 && best.text !== line.text) {
        translation = best.text
      } else if (trans.length === inlineMerged.length && trans[index]?.text !== line.text) {
        translation = trans[index]?.text
      }
    }
    return { time: line.time, text: line.text, translation }
  })
  // Deduplicate identical timestamps + text
  const deduped: LyricLine[] = []
  for (const line of lines) {
    const prev = deduped[deduped.length - 1]
    if (prev && prev.time === line.time && prev.text === line.text) {
      if (!prev.translation && line.translation) prev.translation = line.translation
      continue
    }
    deduped.push(line)
  }
  return {
    lines: deduped,
    synced: true,
    hasTranslation: deduped.some((l) => Boolean(l.translation)),
    raw: source,
    parserVersion: LYRICS_PARSER_VERSION
  }
}

export function findActiveLine(lines: LyricLine[], timeMs: number): number {
  if (!lines.length) return -1
  if (lines[0].time < 0) return -1
  const target = timeMs + 60
  let lo = 0
  let hi = lines.length - 1
  let ans = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (lines[mid].time <= target) {
      ans = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return ans
}

export interface LyricWindow {
  index: number
  current: string
  next: string
  translation: string
}

export function getLyricWindow(parsed: ParsedLyrics | null, timeMs: number): LyricWindow {
  if (!parsed || !parsed.lines.length) {
    return { index: -1, current: '', next: '', translation: '' }
  }
  if (!parsed.synced) {
    return {
      index: -1,
      current: parsed.lines[0]?.text || '',
      next: parsed.lines[1]?.text || '',
      translation: ''
    }
  }
  const index = findActiveLine(parsed.lines, timeMs)
  if (index < 0) {
    return {
      index: -1,
      current: '♪ 前奏',
      next: parsed.lines[0]?.text || '',
      translation: ''
    }
  }
  const line = parsed.lines[index]
  return {
    index,
    current: line.text,
    next: parsed.lines[index + 1]?.text || '',
    translation: line.translation || ''
  }
}
