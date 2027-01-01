import type { LyricCandidate, Track } from '@shared/types'
import { parseLyrics, type ParsedLyrics } from './lrc'

export type AiTranslateChannel = 'configured' | 'free' | 'fallback'

export interface AiTranslateSettings {
  aiBaseUrl?: string
  aiApiKey?: string
  aiModel?: string
}

export interface AiTranslateProgress {
  done: number
  total: number
  channel: AiTranslateChannel
}

export interface TranslateLyricOptions {
  settings?: AiTranslateSettings
  signal?: AbortSignal
  /** 忽略已缓存/部分完成的译文，从头重新生成（“重新生成”按钮） */
  force?: boolean
  onProgress?: (progress: AiTranslateProgress) => void
}

export interface AiLyricTranslationResult {
  tlyric: string
  lineCount: number
  translatedCount: number
  channel: AiTranslateChannel
}

const FREE_ENDPOINT = 'https://text.pollinations.ai/openai'
const MYMEMORY_ENDPOINT = 'https://api.mymemory.translated.net/get'
const MYMEMORY_BATCH_CHARS = 450
const CHUNK_SIZE = 24
const FREE_TIMEOUT_MS = 55_000
const FREE_RETRY_DELAYS = [1200, 2800]
const TRANSLATION_CACHE_LIMIT = 10
const CREDIT_RE = /^(作词|作曲|编曲|制作人|混音|母带|词|曲|OP|SP|出品|监制|录音|吉他|贝斯|鼓|和声|统筹|发行|策划|营销|封面|文案)\s*[:：]/i

/**
 * 以「曲名 + 原词全文」为键缓存逐行译文（含失败/中断前的已完成分段）。
 * 重试时从中断处继续，避免长歌词每次重头再来；重新生成会显式 force 清空。
 */
const translationProgressCache = new Map<string, { values: string[]; channel: AiTranslateChannel }>()

function translationCacheKey(track: Pick<Track, 'name'>, lyric: string): string {
  const source = `${track.name}\n${lyric}`
  let hash = 2166136261
  for (let i = 0; i < source.length; i++) {
    hash ^= source.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return `${source.length}:${(hash >>> 0).toString(36)}`
}

function rememberProgress(key: string, values: string[], channel: AiTranslateChannel): void {
  if (translationProgressCache.has(key)) translationProgressCache.delete(key)
  translationProgressCache.set(key, { values: [...values], channel })
  while (translationProgressCache.size > TRANSLATION_CACHE_LIMIT) {
    const oldest = translationProgressCache.keys().next().value
    if (oldest !== undefined) translationProgressCache.delete(oldest)
  }
}

const TRANSLATION_SYSTEM_PROMPT = [
  '你是 PQ 音乐的专业歌词翻译。把用户提供的外语歌词逐行翻译为自然、优美、忠于原意的简体中文，用于双语歌词对照。',
  '必须遵守以下规则：',
  '1. 只输出一个严格的 JSON 字符串数组，长度必须等于输入歌词数组长度（N 项）；不要 Markdown 代码块，不要解释，不要输出任何额外文字。',
  '2. 逐行一一对应：不合并不拆分，不遗漏不增行；每项只包含对应那一行的中文译文。',
  '3. 原文已经是中文的行请原样返回，不要翻译成其他语言。',
  '4. 保留人名、地名、品牌等专有名词；语气贴近歌曲语境，译文简洁，适合单行歌词展示。',
  '5. 每项不要添加序号、原文或额外说明；不要用引号包裹整句译文。'
].join('\n')

function abortError(): Error {
  const err = new Error('翻译已取消')
  err.name = 'AbortError'
  return err
}

function isAbortError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError')
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError()
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError())
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(abortError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function countMatches(text: string, re: RegExp): number {
  const matches = text.match(re)
  return matches ? matches.length : 0
}

function meaningfulLyricText(lyric: string, track: Pick<Track, 'name' | 'artist'>): string {
  const raw = String(lyric || '').trim()
  if (!raw) return ''
  let lines: string[] = []
  try {
    const parsed = parseLyrics(raw, '', track as Track)
    lines = parsed.lines.map((line) => line.text)
  } catch {
    lines = raw.split(/\r?\n/)
  }
  return lines
    .map((line) => String(line || '').replace(/\[[^\]]*\]/g, '').trim())
    .filter((line) => line && !CREDIT_RE.test(line))
    .join('\n')
}

/**
 * 判断候选歌词是否属于「外文原词」：拉丁/假名/谚文等非汉字字符占足够比例，
 * 或歌名/原文含明显假名/谚文线索。纯中文歌词、纯音乐文案不会被判定为外文。
 */
export function isLikelyForeignLyric(
  lyric: string,
  tlyric: string,
  track: Pick<Track, 'name' | 'artist'>
): boolean {
  const text = meaningfulLyricText(lyric, track)
  if (!text) return false
  const han = countMatches(text, /[\u3400-\u9fff]/g)
  const kana = countMatches(text, /[\u3040-\u30ff]/g)
  const hangul = countMatches(text, /[\uac00-\ud7af\u1100-\u11ff]/g)
  const latin = countMatches(text, /[A-Za-z\u00c0-\u024f\u0400-\u04ff]/g)
  const other = countMatches(text, /[\u0600-\u06ff\u0e00-\u0e7f\u0900-\u097f\u0590-\u05ff]/g)
  const nonHan = kana + hangul + latin + other
  const total = han + nonHan
  if (total < 4) return false
  if (kana > 0 && kana / total >= 0.08) return true
  if (hangul > 0 && hangul / total >= 0.15) return true
  if (nonHan / total >= 0.35) return true
  const title = String(track?.name || '')
  if (/[\u3040-\u30ff\uac00-\ud7af]/.test(title)) return true
  if (/[A-Za-z\u00c0-\u024f]/.test(title) && latin / total >= 0.2) return true
  return false
}

export function parseTranslationArray(text: string, expectedCount: number): string[] | null {
  const raw = String(text || '').trim()
  if (!raw || expectedCount <= 0) return null
  let body = raw
  const fenced = body.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced) body = fenced[1].trim()
  if (!body.startsWith('[')) {
    const start = body.indexOf('[')
    const end = body.lastIndexOf(']')
    if (start >= 0 && end > start) body = body.slice(start, end + 1)
  }

  const tryParse = (input: string): string[] | null => {
    const candidates = [input, input.replace(/,\s*([\]}])/g, '$1')]
    for (const candidate of candidates) {
      try {
        const data = JSON.parse(candidate)
        const arr = Array.isArray(data)
          ? data
          : data && typeof data === 'object'
            ? (data as any).translations || (data as any).lines || (data as any).result
            : null
        if (Array.isArray(arr)) return arr.map((item) => String(item ?? '').trim())
        if (typeof data === 'string') return [data.trim()]
      } catch {
        // try next candidate
      }
    }
    return null
  }

  let parsed = tryParse(body)
  if (parsed && parsed.length === expectedCount) return parsed.map(cleanTranslationItem)

  const fallbackLines = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && line !== '[' && line !== ']' && line !== '],')
    .map((line) =>
      line
        .replace(/^(?:[-*•]|\d+\s*[.)、:：])\s*/, '')
        .replace(/^\[|\]$/g, '')
        .replace(/,$/, '')
        .trim()
    )
    .map((line) => {
      if ((line.startsWith('"') && line.endsWith('"')) || (line.startsWith('“') && line.endsWith('”'))) {
        return line.slice(1, -1).replace(/\\"/g, '"').trim()
      }
      return line
    })
    .filter(Boolean)
  if (fallbackLines.length === expectedCount) return fallbackLines.map(cleanTranslationItem)
  return null
}

function cleanTranslationItem(value: string): string {
  return String(value || '')
    .replace(/\r?\n+/g, ' ')
    .replace(/^\s*\d+\s*[.)、:：]\s*/, '')
    .replace(/^["“]+|["”]+$/g, '')
    .trim()
}

function chunkContainsForeign(lines: string[]): boolean {
  return lines.some((line) => /[A-Za-z\u00c0-\u024f\u0400-\u04ff\u3040-\u30ff\uac00-\ud7af]/.test(line))
}

function hasUsefulTranslation(originals: string[], translations: string[]): boolean {
  if (!chunkContainsForeign(originals)) return translations.some((text) => Boolean(text.trim()))
  const hasChinese = translations.some((text) => /[\u3400-\u9fff]/.test(text))
  const differs = translations.some((text, index) => text.trim() && text.trim() !== (originals[index] || '').trim())
  return hasChinese && differs
}

function formatLrcTime(ms: number): string {
  const safe = Math.max(0, Math.round(ms))
  const minutes = Math.floor(safe / 60_000)
  const seconds = Math.floor((safe % 60_000) / 1000)
  const centis = Math.floor((safe % 1000) / 10)
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(centis).padStart(2, '0')}`
}

/** 把逐行译文按原歌词时间戳/行顺序写回 tlyric，保证 parseLyrics 能精确配对。 */
export function buildTranslatedTlyric(parsed: ParsedLyrics, translations: string[]): string {
  const lines = parsed.lines || []
  if (!lines.length) return ''
  if (parsed.synced) {
    return lines
      .map((line, index) => {
        const translated = cleanTranslationItem(translations[index] || '') || line.text
        return `[${formatLrcTime(line.time)}]${translated}`
      })
      .join('\n')
  }
  return lines
    .map((line, index) => {
      const translated = cleanTranslationItem(translations[index] || '') || line.text
      return translated
    })
    .join('\n')
}

function buildMessages(track: Pick<Track, 'name' | 'artist'>, chunk: string[], start: number, total: number, retryHint: string) {
  const artists = (track.artist || []).filter(Boolean).join(' / ')
  const context = [`歌曲：${track.name}${artists ? ` — ${artists}` : ''}`, '目标语言：简体中文', `待翻译歌词：第 ${start + 1}–${start + chunk.length} 行 / 共 ${total} 行，共 ${chunk.length} 项（JSON 数组）`, JSON.stringify(chunk)]
  if (retryHint) context.push(retryHint)
  return [
    { role: 'system', content: TRANSLATION_SYSTEM_PROMPT },
    { role: 'user', content: context.join('\n') }
  ]
}

async function requestConfigured(
  settings: AiTranslateSettings,
  messages: { role: string; content: string }[],
  signal?: AbortSignal
): Promise<string> {
  throwIfAborted(signal)
  const chat = window.pulque?.ai?.chat
  if (typeof chat !== 'function') throw new Error('当前环境未提供 AI 接口')
  const res = await chat({
    baseUrl: String(settings.aiBaseUrl || 'https://opencode.ai/zen/v1').trim().replace(/\/+$/, '') || 'https://opencode.ai/zen/v1',
    apiKey: String(settings.aiApiKey || 'public').trim() || 'public',
    model: String(settings.aiModel || 'nemotron-3.5-lightning-free').trim() || 'nemotron-3.5-lightning-free',
    messages
  })
  throwIfAborted(signal)
  if (!res?.ok) throw new Error(String(res?.error || 'AI 请求失败'))
  const text = String(res?.text || '').trim()
  if (!text) throw new Error('AI 返回为空')
  return text
}

async function requestFree(
  messages: { role: string; content: string }[],
  signal?: AbortSignal
): Promise<string> {
  let lastError: unknown = null
  for (let attempt = 0; attempt < 3; attempt++) {
    throwIfAborted(signal)
    const controller = new AbortController()
    const onAbort = () => controller.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => controller.abort('timeout'), FREE_TIMEOUT_MS)
    try {
      const res = await fetch(FREE_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'openai',
          messages,
          temperature: 0.2,
          max_tokens: 1800
        }),
        signal: controller.signal
      })
      const raw = await res.text()
      if (!res.ok) {
        const err = new Error(res.status === 429 ? '免费模型请求过于频繁（HTTP 429）' : `免费模型 HTTP ${res.status}`)
        lastError = err
        if ((res.status === 429 || res.status >= 500) && attempt < 2) {
          await abortableDelay(FREE_RETRY_DELAYS[Math.min(attempt, FREE_RETRY_DELAYS.length - 1)], signal)
          continue
        }
        throw err
      }
      let data: any = null
      try {
        data = JSON.parse(raw || '')
      } catch {
        throw new Error('免费模型返回格式异常')
      }
      const content = data?.choices?.[0]?.message?.content ?? data?.choices?.[0]?.text ?? data?.output_text ?? ''
      const text = String(content || '').trim()
      if (!text) throw new Error('免费模型返回为空')
      return text
    } catch (err) {
      if (signal?.aborted) throw abortError()
      if (isAbortError(err)) {
        lastError = new Error('免费模型请求超时')
        if (attempt === 0) continue
        throw lastError
      }
      lastError = err
      // 5xx/429 已在上方带退避重试；这里对网络错误/解析为空再给一次机会
      if (attempt < 1) {
        await abortableDelay(FREE_RETRY_DELAYS[Math.min(attempt, FREE_RETRY_DELAYS.length - 1)], signal)
        continue
      }
      throw err
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }
  throw lastError || new Error('免费模型不可用')
}

function splitMyMemoryBatches(lines: string[]): string[][] {
  const batches: string[][] = []
  let current: string[] = []
  let length = 0
  for (const raw of lines) {
    const line = String(raw || '').slice(0, MYMEMORY_BATCH_CHARS)
    if (current.length && length + 1 + line.length > MYMEMORY_BATCH_CHARS) {
      batches.push(current)
      current = []
      length = 0
    }
    current.push(line)
    length += (length ? 1 : 0) + line.length
  }
  if (current.length) batches.push(current)
  return batches
}

async function requestMyMemoryBatch(lines: string[], signal?: AbortSignal): Promise<string[]> {
  throwIfAborted(signal)
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => controller.abort('timeout'), 20_000)
  try {
    const q = encodeURIComponent(lines.join('\n'))
    const langpair = encodeURIComponent('Autodetect|zh-CN')
    const res = await fetch(`${MYMEMORY_ENDPOINT}?q=${q}&langpair=${langpair}`, { signal: controller.signal })
    const raw = await res.text()
    if (!res.ok) throw new Error(`在线翻译 HTTP ${res.status}`)
    let data: any = null
    try {
      data = JSON.parse(raw || '')
    } catch {
      throw new Error('在线翻译返回格式异常')
    }
    const translated = String(data?.responseData?.translatedText || '').trim()
    if (data?.quotaFinished || /MYMEMORY WARNING|USED ALL AVAILABLE/i.test(translated)) {
      throw new Error('在线翻译今日额度已用完')
    }
    if (Number(data?.responseStatus) && Number(data.responseStatus) !== 200) {
      throw new Error(`在线翻译错误 ${data.responseStatus}`)
    }
    if (!translated) throw new Error('在线翻译返回为空')
    const parts = translated.split(/\r?\n/).map((line) => line.trim())
    if (parts.length !== lines.length) {
      throw new Error(`在线翻译返回行数与原文不一致（${parts.length}/${lines.length}）`)
    }
    return parts
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

/** 最后一道兜底：LLM 通道不可用时，用 MyMemory 机器翻译逐批补齐（保持逐行对齐）。 */
async function requestMyMemory(lines: string[], signal?: AbortSignal): Promise<string[]> {
  const batches = splitMyMemoryBatches(lines)
  const output: string[] = []
  for (const batch of batches) {
    let lastError: unknown = null
    for (let attempt = 0; attempt < 2; attempt++) {
      throwIfAborted(signal)
      try {
        const parts = await requestMyMemoryBatch(batch, signal)
        output.push(...parts)
        lastError = null
        break
      } catch (err) {
        if (signal?.aborted) throw abortError()
        lastError = isAbortError(err) ? new Error('在线翻译请求超时') : err
        if (attempt === 0) {
          await abortableDelay(900, signal)
          continue
        }
      }
    }
    if (lastError) throw lastError
  }
  return output
}

async function translateChunk(
  track: Pick<Track, 'name' | 'artist'>,
  chunk: string[],
  start: number,
  total: number,
  settings: AiTranslateSettings,
  state: { channel: AiTranslateChannel },
  signal?: AbortSignal
): Promise<string[]> {
  let lastError: unknown = null
  if (state.channel === 'configured') {
    for (let attempt = 0; attempt < 2; attempt++) {
      throwIfAborted(signal)
      const hint = attempt > 0 ? `上一次输出行数或格式不符合要求，请务必只返回长度为 ${chunk.length} 的 JSON 字符串数组。` : ''
      let text = ''
      try {
        text = await requestConfigured(settings, buildMessages(track, chunk, start, total, hint), signal)
      } catch (err) {
        if (signal?.aborted || isAbortError(err)) throw err
        lastError = err
        // 主模型额度不足/网络异常/鉴权失败时立即切换免费备用模型，不再重复等待
        break
      }
      const parsed = parseTranslationArray(text, chunk.length)
      if (parsed && hasUsefulTranslation(chunk, parsed)) return parsed
      lastError = new Error('配置模型返回的译文行数与原文不一致')
    }
    state.channel = 'free'
  }

  if (state.channel === 'free') {
    for (let attempt = 0; attempt < 2; attempt++) {
      throwIfAborted(signal)
      const hint = attempt > 0 ? `上一次输出行数或格式不符合要求，请务必只返回长度为 ${chunk.length} 的 JSON 字符串数组，逐行对应。` : ''
      let text = ''
      try {
        text = await requestFree(buildMessages(track, chunk, start, total, hint), signal)
      } catch (err) {
        if (signal?.aborted || isAbortError(err)) throw err
        lastError = err
        // 免费大模型通道繁忙/超时：由最后的在线翻译兜底，避免整首歌卡死
        break
      }
      const parsed = parseTranslationArray(text, chunk.length)
      if (parsed && hasUsefulTranslation(chunk, parsed)) return parsed
      lastError = new Error('备用模型返回的译文行数与原文不一致')
    }
    state.channel = 'fallback'
  }

  if (state.channel === 'fallback') {
    try {
      return await requestMyMemory(chunk, signal)
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) throw err
      // 若兜底通道也失败，优先保留更有用的额度/繁忙提示
      throw lastError && /HTTP 5\d\d|429|频繁|繁忙/.test(String((lastError as any)?.message || '')) ? lastError : err
    }
  }
  throw lastError || new Error('AI 翻译暂时不可用')
}

export function describeAiTranslateError(err: unknown): string {
  const message = String((err as any)?.message || err || '').trim()
  if (isAbortError(err) || /aborted|翻译已取消/i.test(message)) return 'AI 翻译已取消'
  if (/429|FreeUsageLimit|quota|limit|频繁/i.test(message)) return '免费模型额度暂不可用，请稍后重试或在 AI 实验室配置自己的模型'
  if (/在线翻译今日额度|MYMEMORY WARNING|USED ALL AVAILABLE/i.test(message)) return '在线翻译今日额度已用完，请稍后重试或在 AI 实验室配置自己的模型'
  if (/在线翻译请求超时/.test(message)) return '在线翻译响应超时，请检查网络后重试'
  if (/HTTP 5\d\d|503|502|504|繁忙/i.test(message)) return 'AI 翻译服务暂时繁忙，请稍后重试'
  if (/timeout|超时/i.test(message)) return 'AI 翻译响应超时，请检查网络后重试'
  if (/HTTP 401|HTTP 403|unauthorized|鉴权/i.test(message)) return 'AI 模型鉴权失败，请到 AI 实验室检查 API Key 与模型配置'
  if (/行数|不一致|格式/.test(message)) return 'AI 返回的译文与原文行数不一致，请重试'
  if (/Failed to fetch|NetworkError|网络|connect/i.test(message)) return 'AI 翻译网络不可用，请检查网络后重试'
  const trimmed = message.replace(/^Error:\s*/i, '').slice(0, 72)
  return trimmed ? `AI 翻译暂时不可用：${trimmed}` : 'AI 翻译暂时不可用，请稍后重试'
}

/**
 * 将候选歌词原文逐行翻译为简体中文并生成可直接配对的 tlyric。
 * 优先使用 AI 实验室设置中的模型；不可用时自动切换公共免费模型（Pollinations）。
 */
export async function translateLyricToChinese(
  candidate: Pick<LyricCandidate, 'lyric' | 'tlyric' | 'title' | 'artist'>,
  track: Track,
  options: TranslateLyricOptions = {}
): Promise<AiLyricTranslationResult> {
  const { signal, onProgress, force } = options
  throwIfAborted(signal)
  let parsed = parseLyrics(candidate.lyric || '', '', track)
  if (!parsed.lines.length) throw new Error('没有可翻译的歌词行')
  // 去掉空白行，防止模型看到空项无法对齐
  parsed = { ...parsed, lines: parsed.lines.filter((line) => String(line.text || '').trim()) }
  if (!parsed.lines.length) throw new Error('没有可翻译的歌词行')

  const lines = parsed.lines.map((line) => String(line.text || '').trim())
  const total = lines.length
  const settings: AiTranslateSettings = options.settings || {}
  const state: { channel: AiTranslateChannel } = { channel: 'configured' }
  const cacheKey = translationCacheKey(track, candidate.lyric || '')
  if (force) translationProgressCache.delete(cacheKey)
  const cached = translationProgressCache.get(cacheKey)
  if (cached) state.channel = cached.channel
  const translations: string[] =
    cached && cached.values.length === total ? [...cached.values] : new Array<string>(total).fill('')
  const hasPrefix = translations.some((text) => Boolean(text.trim()))
  let initialDone = 0
  while (initialDone < total && translations[initialDone].trim()) initialDone++
  onProgress?.({ done: initialDone, total, channel: state.channel })
  if (hasPrefix) {
    // 命中已完成缓存时无需再走网络；命中部分缓存则跳过已完成分段继续
    rememberProgress(cacheKey, translations, state.channel)
  }

  for (let start = 0; start < total; start += CHUNK_SIZE) {
    throwIfAborted(signal)
    const chunk = lines.slice(start, start + CHUNK_SIZE)
    if (chunk.every((_, index) => translations[start + index].trim())) continue
    try {
      const translated = await translateChunk(track, chunk, start, total, settings, state, signal)
      for (let i = 0; i < translated.length; i++) translations[start + i] = translated[i]
      rememberProgress(cacheKey, translations, state.channel)
      onProgress?.({ done: Math.min(total, start + chunk.length), total, channel: state.channel })
    } catch (err) {
      if (!isAbortError(err)) rememberProgress(cacheKey, translations, state.channel)
      throw err
    }
  }

  const tlyric = buildTranslatedTlyric(parsed, translations)
  const translatedCount = translations.filter((text, index) => text.trim() && text.trim() !== lines[index]).length
  if (!tlyric || translatedCount === 0) throw new Error('AI 未返回有效的中文译文')
  rememberProgress(cacheKey, translations, state.channel)
  return {
    tlyric,
    lineCount: total,
    translatedCount,
    channel: state.channel
  }
}

export function countTranslatedLines(parsed: ParsedLyrics): number {
  return (parsed.lines || []).filter((line) => Boolean(line.translation && line.translation.trim())).length
}
