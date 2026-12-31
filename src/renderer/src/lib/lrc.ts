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
}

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

export function parseLyrics(raw: string, translationRaw = ''): ParsedLyrics {
  const source = (raw || '').trim()
  if (!source) return { lines: [], synced: false, hasTranslation: false, raw: '' }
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
      raw: source
    }
  }

  // 部分音源（尤其双语 LRC / KRC 转换后的文本）把原文和翻译写成同一时间戳的两行：
  // 旧逻辑会把两行当成两条独立歌词，导致同一时刻高亮落在后一行（翻译）上，
  // 且翻译以正文大字号显示、翻译开关对其无效。这里先按时间戳合并为「原文 + 小字翻译」。
  const inlineMerged: LyricLine[] = []
  for (const line of main.lines) {
    const prev = inlineMerged[inlineMerged.length - 1]
    if (prev && line.time >= prev.time && line.time - prev.time <= 60) {
      // 同一句原文与译文可能完全同时间戳，也可能相差几十毫秒（KRC 逐句转换时常见）
      if (line.text === prev.text) continue
      prev.translation = prev.translation ? `${prev.translation} / ${line.text}` : line.text
      continue
    }
    inlineMerged.push({ time: line.time, text: line.text })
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
    raw: source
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
