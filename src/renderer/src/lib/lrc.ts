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

export const LYRICS_PARSER_VERSION = 5

/** 仅用于判断双语歌词方向的曲目元信息（Track 可直接传入） */
export interface LyricDirectionHint {
  name?: string
  artist?: string[] | string
  album?: string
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

type LyricScript = 'ja' | 'ko' | 'zh' | 'latin' | 'other'

function detectLyricScript(text: string): LyricScript {
  if (/[\u3040-\u30ff\u31f0-\u31ff]/.test(text)) return 'ja'
  if (/[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]/.test(text)) return 'ko'
  if (/[\u4e00-\u9fff\u3400-\u4dbf]/.test(text)) return 'zh'
  if (/[A-Za-z\u00c0-\u024f\u0400-\u04ff]/.test(text)) return 'latin'
  return 'other'
}

function countScriptChars(text: string): { zh: number; ja: number; ko: number; latin: number } {
  let zh = 0
  let ja = 0
  let ko = 0
  let latin = 0
  for (const ch of text || '') {
    const code = ch.codePointAt(0) || 0
    if ((code >= 0x3040 && code <= 0x30ff) || (code >= 0x31f0 && code <= 0x31ff)) ja++
    else if ((code >= 0xac00 && code <= 0xd7af) || (code >= 0x1100 && code <= 0x11ff) || (code >= 0x3130 && code <= 0x318f)) ko++
    else if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf)) zh++
    else if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 0xc0 && code <= 0x24f) || (code >= 0x400 && code <= 0x4ff)) latin++
  }
  return { zh, ja, ko, latin }
}

function isChineseDominantLine(text: string): boolean {
  const s = countScriptChars(text)
  return s.zh > 0 && s.ja === 0 && s.ko === 0 && s.zh >= s.latin * 2
}

function isLatinDominantLine(text: string): boolean {
  const s = countScriptChars(text)
  return s.latin > 0 && s.zh === 0 && s.ja === 0 && s.ko === 0
}

/** 日文行：包含假名即认定为日文（纯汉字日文行无法与中文区分，交由曲目元信息/未翻译行证据判断） */
function isJapaneseDominantLine(text: string): boolean {
  const s = countScriptChars(text)
  return s.ja > 0 && s.ko === 0 && s.ja + s.zh >= s.latin * 1.5
}

function isKoreanDominantLine(text: string): boolean {
  const s = countScriptChars(text)
  return s.ko > 0
}

type ForeignScript = 'latin' | 'ja' | 'ko' | 'foreign'

function foreignScriptOf(text: string): ForeignScript | null {
  if (isJapaneseDominantLine(text)) return 'ja'
  if (isKoreanDominantLine(text)) return 'ko'
  if (isLatinDominantLine(text)) return 'latin'
  const s = countScriptChars(text)
  if (s.latin > 0 || s.ja > 0 || s.ko > 0) return 'foreign'
  return null
}

/**
 * 判断曲目是否明显是拉丁字母（英文）歌曲。
 * 必须标题为纯拉丁字母歌名，歌手名不能是中文/日韩文；
 * 避免把《Mojito》《Super Star》这类英文歌名的华语歌曲误判成英文歌而把中英互换。
 */
const UNKNOWN_ARTIST_RE = /^(未知歌手|未知艺术家|未知艺人|未知|unknown|<unknown>|va|群星)$/i
const UNKNOWN_ALBUM_RE = /^(未知专辑|未知唱片|未知|单曲|unknown|<unknown>)$/i

function splitArtistHints(input?: string[] | string): string[] {
  if (Array.isArray(input)) return input.map((item) => String(item || '').trim()).filter(Boolean)
  return String(input || '')
    .split(/\s*(?:\/|、|,|;|&)\s*/)
    .map((item) => item.trim())
    .filter(Boolean)
}

function isLatinTrackHint(hint?: LyricDirectionHint | null): boolean {
  if (!hint) return false
  const title = String(hint.name || '').trim()
  const album = String(hint.album || '').trim()
  const artistNames = splitArtistHints(hint.artist).filter((name) => !UNKNOWN_ARTIST_RE.test(name))
  const artist = artistNames.join(' ')
  const titleStats = countScriptChars(title)
  const titleEast = titleStats.zh + titleStats.ja + titleStats.ko
  if (titleStats.latin < 2 || titleEast > 0) return false
  const artistUnknown = !artist
  if (!artistUnknown) {
    const artistStats = countScriptChars(artist)
    const artistEast = artistStats.zh + artistStats.ja + artistStats.ko
    if (artistEast > 0 || artistStats.latin < 1) return false
  }
  // 本地歌曲没有专辑标签时，扫描器会写入“未知专辑”/“单曲”等占位值；
  // 它不是歌曲语言证据，不能因此把英文歌的双语校正关掉。
  const albumUnknown = !album || UNKNOWN_ALBUM_RE.test(album)
  if (!albumUnknown && artistUnknown) {
    const albumStats = countScriptChars(album)
    const albumEast = albumStats.zh + albumStats.ja + albumStats.ko
    if (albumEast > 0 && albumEast >= albumStats.latin) return false
  }
  return true
}

/** 从 LRC 文件头 [ti:]/[ar:]/[al:] 中补充曲目语言线索（本地 LRC 常带这些标签） */
function extractLrcMetaHint(raw: string): LyricDirectionHint | null {
  const pick = (tag: string): string => {
    const match = new RegExp(`\\[${tag}:([^\\]]*)\\]`, 'i').exec(raw || '')
    return match ? match[1].trim() : ''
  }
  const name = pick('ti')
  const artistRaw = pick('ar')
  const album = pick('al')
  if (!name && !artistRaw && !album) return null
  return {
    name: name || undefined,
    artist: artistRaw ? splitArtistHints(artistRaw) : undefined,
    album: album || undefined
  }
}

function resolveDirectionHint(hint: LyricDirectionHint | null | undefined, raw: string): LyricDirectionHint | null {
  const meta = extractLrcMetaHint(raw)
  if (!hint && !meta) return null
  if (!hint) return meta
  if (!meta) return hint
  const hintArtist = splitArtistHints(hint.artist).filter((name) => !UNKNOWN_ARTIST_RE.test(name))
  const metaArtist = splitArtistHints(meta.artist).filter((name) => !UNKNOWN_ARTIST_RE.test(name))
  const hintAlbum = String(hint.album || '').trim()
  const metaAlbum = String(meta.album || '').trim()
  return {
    name: String(hint.name || '').trim() || meta.name,
    artist: hintArtist.length ? hintArtist : metaArtist.length ? metaArtist : hint.artist || meta.artist,
    album:
      hintAlbum && !UNKNOWN_ALBUM_RE.test(hintAlbum)
        ? hintAlbum
        : metaAlbum && !UNKNOWN_ALBUM_RE.test(metaAlbum)
          ? metaAlbum
          : hintAlbum || metaAlbum
  }
}

/**
 * 曲目主要语言提示：
 * - 歌名/歌手/专辑任意一处出现假名 → 日文；
 * - 出现谚文 → 韩文；
 * - 歌名是拉丁字母且歌手不是中日韩文字 → 拉丁语系（英文等）；
 * - 歌名是汉字且歌手/专辑也偏中文 → 中文；
 * - 歌名是汉字但歌手/专辑是纯拉丁（如日文汉字歌名 + 英文歌手）→ 不强行判定，交给行内证据决定。
 */
function primaryScriptOfHint(hint?: LyricDirectionHint | null): LyricScript | null {
  if (!hint) return null
  const title = String(hint.name || '').trim()
  const artistNames = splitArtistHints(hint.artist).filter((name) => !UNKNOWN_ARTIST_RE.test(name))
  const artist = artistNames.join(' ')
  const albumRaw = String(hint.album || '').trim()
  const album = albumRaw && !UNKNOWN_ALBUM_RE.test(albumRaw) ? albumRaw : ''
  const titleStats = countScriptChars(title)
  const artistStats = countScriptChars(artist)
  const albumStats = countScriptChars(album)
  if (titleStats.ja > 0 || artistStats.ja > 0 || albumStats.ja > 0) return 'ja'
  if (titleStats.ko > 0 || artistStats.ko > 0 || albumStats.ko > 0) return 'ko'
  if (!title) return null
  if (titleStats.zh > 0 && titleStats.latin === 0) {
    const artistKnown = Boolean(artist)
    const artistHasEast = artistStats.zh > 0 || artistStats.ja > 0 || artistStats.ko > 0
    const artistHasLatin = artistStats.latin > 0
    const albumHasEast = albumStats.zh > 0 || albumStats.ja > 0 || albumStats.ko > 0
    const albumHasLatin = albumStats.latin > 0
    if (artistKnown) {
      if (artistHasEast) return 'zh'
      // 汉字歌名 + 纯拉丁歌手：可能是华语歌手英文名（会与中文名并列而命中 artistHasEast），
      // 也可能是日文汉字歌名（如 YOASOBI《群青》），返回 null 由未翻译行/配对行证据裁决。
      if (artistHasLatin) return album && albumHasEast && !albumHasLatin ? 'zh' : null
    }
    if (!artistKnown) {
      if (!album) return null
      if (albumHasEast && !albumHasLatin) return 'zh'
      return null
    }
    return null
  }
  if (titleStats.latin > 0) {
    const artistHasEast = artistStats.zh > 0 || artistStats.ja > 0 || artistStats.ko > 0
    if (artistHasEast) return null
    if (artist && artistStats.latin === 0) return null
    return 'latin'
  }
  return null
}

function hasUntranslatedForeignEvidence(
  lines: Pick<LyricLine, 'text' | 'translation'>[],
  script: 'latin' | 'ja' | 'ko'
): boolean {
  let foreign = 0
  let chinese = 0
  for (const line of lines || []) {
    if (!line?.text || line.translation) continue
    const stats = countScriptChars(line.text)
    if (script === 'ja' && isJapaneseDominantLine(line.text)) foreign += 1
    else if (script === 'ko' && stats.ko > 0) foreign += 1
    else if (script === 'latin' && isLatinDominantLine(line.text)) foreign += 1
    else if (isChineseDominantLine(line.text)) chinese += 1
  }
  return foreign > 0 && foreign >= chinese
}

function hasLatinUntranslatedEvidence(lines: Pick<LyricLine, 'text' | 'translation'>[]): boolean {
  return hasUntranslatedForeignEvidence(lines, 'latin')
}

/**
 * 双语歌词是否整体呈「中文在原文位、外文在翻译位」的反向排布。
 * 覆盖英文/拉丁、日文（假名）、韩文等外文译文，避免日文歌本地 LRC 把中文当大字、日文当小字。
 */
export function hasReversedBilingual(lines: Pick<LyricLine, 'text' | 'translation'>[] | null | undefined): boolean {
  const translated = (lines || []).filter((line) => line && line.text && line.translation)
  if (!translated.length) return false
  let reversed = 0
  let normal = 0
  for (const line of translated) {
    const text = line.text || ''
    const trans = line.translation || ''
    if (isChineseDominantLine(text) && !isChineseDominantLine(trans) && foreignScriptOf(trans)) reversed++
    else if (!isChineseDominantLine(text) && isChineseDominantLine(trans)) normal++
  }
  return reversed > 0 && reversed / translated.length >= 0.6 && reversed > normal
}

/** 兼容旧调用名：实际已支持任意外文译文反向排布检测 */
export function hasReversedChineseEnglishBilingual(lines: Pick<LyricLine, 'text' | 'translation'>[] | null | undefined): boolean {
  return hasReversedBilingual(lines)
}

function applyBilingualDirection(parsed: ParsedLyrics, hint?: LyricDirectionHint | null): ParsedLyrics {
  if (!parsed.hasTranslation) return parsed
  const translated = parsed.lines.filter((line) => line && line.text && line.translation)
  if (!translated.length) return parsed
  const hintScript = primaryScriptOfHint(hint)
  let revLatin = 0
  let revJa = 0
  let revKo = 0
  let revOther = 0
  let normal = 0
  for (const line of translated) {
    const text = line.text || ''
    const trans = line.translation || ''
    if (isChineseDominantLine(text) && !isChineseDominantLine(trans)) {
      const script = foreignScriptOf(trans)
      if (script === 'ja') revJa++
      else if (script === 'ko') revKo++
      else if (script === 'latin') revLatin++
      else if (script) revOther++
    } else if (!isChineseDominantLine(text) && isChineseDominantLine(trans)) {
      normal++
    }
  }
  const total = translated.length
  const foreignTotal = revLatin + revJa + revKo + revOther
  const foreignHint = hintScript === 'ja' || hintScript === 'ko' || hintScript === 'latin'
  const swapAllReversed =
    foreignHint && foreignTotal > 0 && foreignTotal / total >= 0.6 && foreignTotal > normal

  // 中文歌（元信息明确为中文）保持中文原文；只有未翻译行几乎全是外文时才按外文证据翻转。
  // 元信息不明确（如日文汉字歌名 + 英文歌手）时：日文/韩文配对本身带假名/谚文即可作为强证据。
  const swapJapanese =
    revJa > 0 &&
    revJa / total >= 0.6 &&
    revJa > normal &&
    (hintScript !== 'zh' || hasUntranslatedForeignEvidence(parsed.lines, 'ja'))
  const swapKorean =
    revKo > 0 &&
    revKo / total >= 0.6 &&
    revKo > normal &&
    (hintScript !== 'zh' || hasUntranslatedForeignEvidence(parsed.lines, 'ko'))
  const swapLatin =
    revLatin > 0 &&
    revLatin / total >= 0.6 &&
    revLatin > normal &&
    (hintScript === 'latin' || isLatinTrackHint(hint) || hasLatinUntranslatedEvidence(parsed.lines))
  if (!swapAllReversed && !swapJapanese && !swapKorean && !swapLatin) return parsed

  let changed = false
  const lines = parsed.lines.map((line) => {
    if (!line.text || !line.translation) return line
    const text = line.text
    const trans = line.translation
    if (!isChineseDominantLine(text) || isChineseDominantLine(trans)) return line
    const script = foreignScriptOf(trans)
    if (!script) return line
    let shouldSwap = false
    if (swapAllReversed) {
      shouldSwap = true
    } else if (script === 'ja') shouldSwap = swapJapanese
    else if (script === 'ko') shouldSwap = swapKorean
    else if (script === 'latin') shouldSwap = swapLatin
    if (!shouldSwap) return line
    changed = true
    return { ...line, text: trans, translation: text }
  })
  if (!changed) return parsed
  return {
    ...parsed,
    lines,
    hasTranslation: lines.some((line) => Boolean(line.translation)),
    parserVersion: LYRICS_PARSER_VERSION
  }
}

type InlineShiftMode = 'translation-first' | 'original-first' | 'translation-early'

interface InlineShiftInfo {
  mode: InlineShiftMode
  firstScript: LyricScript
  secondScript: LyricScript
}

/**
 * 识别「译文与原词错位共用时间戳」的双语 LRC：
 * - translation-first: 上一句译文在前、当前原词在后（酷我 LRC 常见：[T_prev, O_cur]）
 * - original-first: 当前原词在前、上一句译文在后（部分工具导出：[O_cur, T_prev]）
 * - translation-early: 译文抢占前一个时间戳、原词与下一句译文成对（少见的工具导出：[T_{k-1}] / [O_k, T_k] ... [O_n]）
 * 三种结构都有「首行单语 + 若干双语槽 + 尾行单语」的稳定边界，
 * 用首尾单语脚本与双语槽内顺序比对，且用曲目语言确认原词脚本，不会把普通同时间戳双语误判成错位。
 */
function detectShiftedBilingualMode(
  slots: { time: number; texts: string[] }[],
  scriptOf: (text: string) => LyricScript,
  originalScript: LyricScript | null
): InlineShiftInfo | null {
  const multiIdx: number[] = []
  for (let i = 0; i < slots.length; i++) {
    const texts = slots[i].texts
    if (texts.length >= 2 && scriptOf(texts[0]) !== scriptOf(texts[1])) multiIdx.push(i)
  }
  if (multiIdx.length < 2) return null
  const firstIdx = multiIdx[0]
  const firstScript = scriptOf(slots[firstIdx].texts[0])
  const secondScript = scriptOf(slots[firstIdx].texts[1])
  let consistent = 0
  for (const idx of multiIdx) {
    if (scriptOf(slots[idx].texts[0]) === firstScript && scriptOf(slots[idx].texts[1]) === secondScript) consistent += 1
  }
  if (consistent / multiIdx.length < 0.6) return null
  let leadScript: LyricScript | null = null
  for (let i = firstIdx - 1; i >= 0; i--) {
    if (slots[i].texts.length === 1) {
      leadScript = scriptOf(slots[i].texts[0])
      break
    }
  }
  const lastIdx = multiIdx[multiIdx.length - 1]
  let trailScript: LyricScript | null = null
  for (let i = lastIdx + 1; i < slots.length; i++) {
    if (slots[i].texts.length === 1) {
      trailScript = scriptOf(slots[i].texts[0])
      break
    }
  }
  if (!leadScript || !trailScript) return null
  const leadIsSecond = leadScript === secondScript
  const trailIsFirst = trailScript === firstScript
  const leadIsFirst = leadScript === firstScript
  const trailIsSecond = trailScript === secondScript
  if (leadIsSecond && trailIsFirst) {
    if (originalScript === firstScript) {
      // [O_k, T_k] 成对但译文整体前移一位：首行是上一句译文、尾行是最后一句原词
      return { mode: 'translation-early', firstScript, secondScript }
    }
    if (originalScript && originalScript !== secondScript) return null
    return { mode: 'translation-first', firstScript, secondScript }
  }
  if (leadIsFirst && trailIsSecond) {
    if (originalScript && originalScript !== firstScript) return null
    return { mode: 'original-first', firstScript, secondScript }
  }
  return null
}

export function parseLyrics(raw: string, translationRaw = '', directionHint?: LyricDirectionHint | null): ParsedLyrics {
  const source = (raw || '').trim()
  if (!source) return { lines: [], synced: false, hasTranslation: false, raw: '', parserVersion: LYRICS_PARSER_VERSION }
  const effectiveHint = resolveDirectionHint(directionHint, source)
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
    const staticParsed: ParsedLyrics = {
      lines,
      synced: false,
      hasTranslation: lines.some((l) => Boolean(l.translation)),
      raw: source,
      parserVersion: LYRICS_PARSER_VERSION
    }
    return applyBilingualDirection(staticParsed, effectiveHint)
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
  const shifted = detectShiftedBilingualMode(slots, scriptOf, primaryScriptOfHint(effectiveHint))
  if (shifted) {
    if (shifted.mode === 'translation-early') {
      // 译文整体前移一位：leading single 是首句译文，每个 [当前原词, 下一句译文] 成对，末尾 single 是最后一句原词
      let pendingTranslation = ''
      for (const slot of slots) {
        const texts = slot.texts
        if (texts.length >= 2) {
          const original = texts[0]
          const nextTranslation = texts.slice(1).join(' / ')
          inlineMerged.push({ time: slot.time, text: original, translation: pendingTranslation || undefined })
          pendingTranslation = nextTranslation
          continue
        }
        const only = texts[0]
        if (scriptOf(only) === shifted.secondScript) {
          pendingTranslation = only
          continue
        }
        inlineMerged.push({ time: slot.time, text: only, translation: pendingTranslation || undefined })
        pendingTranslation = ''
      }
    } else {
      const translationScript = shifted.mode === 'translation-first' ? shifted.firstScript : shifted.secondScript
      const originalScriptResolved = shifted.mode === 'translation-first' ? shifted.secondScript : shifted.firstScript
      for (const slot of slots) {
        const texts = slot.texts
        const prev = inlineMerged[inlineMerged.length - 1]
        if (texts.length >= 2) {
          const first = texts[0]
          const rest = texts.slice(1).join(' / ')
          if (shifted.mode === 'translation-first') {
            // [上一句译文, 当前原词]：译文归到上一句，当前原词作为新行
            if (prev && !prev.translation && scriptOf(first) === translationScript) prev.translation = first
            inlineMerged.push({ time: slot.time, text: rest })
          } else {
            // [当前原词, 上一句译文]：原词进入当前行，译文回填到上一句
            if (prev && !prev.translation && scriptOf(rest) === translationScript) prev.translation = rest
            inlineMerged.push({ time: slot.time, text: first })
          }
          continue
        }
        const only = texts[0]
        // 最后一句译文可能独占末尾时间戳：按已识别的译文脚本回填到上一句，不额外生成中文行
        if (
          prev &&
          !prev.translation &&
          scriptOf(only) === translationScript &&
          scriptOf(only) !== scriptOf(prev.text)
        ) {
          prev.translation = only
          continue
        }
        inlineMerged.push({ time: slot.time, text: only })
      }
    }
  } else {
    // 普通同时间戳双语（原文在前或译文在前）直接保留槽内配对；
    // 角色方向交由后续 applyBilingualDirection 按曲目语言统一校正，避免把未翻译的英文行误认成下一句原词。
    for (const slot of slots) {
      const texts = slot.texts
      if (texts.length >= 2) {
        inlineMerged.push({ time: slot.time, text: texts[0], translation: texts.slice(1).join(' / ') })
      } else {
        inlineMerged.push({ time: slot.time, text: texts[0] })
      }
    }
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
  const dedupedResult: ParsedLyrics = {
    lines: deduped,
    synced: true,
    hasTranslation: deduped.some((l) => Boolean(l.translation)),
    raw: source,
    parserVersion: LYRICS_PARSER_VERSION
  }
  return applyBilingualDirection(dedupedResult, effectiveHint)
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
