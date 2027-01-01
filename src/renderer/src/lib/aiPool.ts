/**
 * 歌词翻译 / AI 实验室共用的多模型免费通道池。
 *
 * 背景：单个公共免费模型（OpenCode Zen / Pollinations）随时可能限流或返回 HTTP 402，
 * 一旦主通道不可用，翻译就整体失败。这里维护一组实测可用、中文能力强的 OpenAI 兼容免费通道，
 * 按「上次成功通道优先 + 质量顺序」自动选路；遇到 402/429/5xx/超时/译文质量不合格自动切换下一个，
 * 并按 Retry-After 或经验冷却时间记住失败通道，后续分段不再重复撞墙。
 */

export type AiPoolChannel = 'configured' | 'free'

export interface AiPoolMessage {
  role: string
  content: string
}

export interface AiPoolProvider {
  id: string
  name: string
  baseUrl: string
  apiKey: string
  model: string
  timeoutMs: number
  maxTokensCap: number
  /** 两次请求之间的最小间隔（Pollinations 免费通道要求 45s 一次） */
  minimumIntervalMs?: number
}

export const AUTO_AI_PROVIDERS: readonly AiPoolProvider[] = [
  {
    id: 'vireonix',
    name: 'Vireonix Qwen',
    baseUrl: 'https://vireonix.ai/v1',
    apiKey: '',
    model: 'auto',
    timeoutMs: 38_000,
    maxTokensCap: 4096
  },
  {
    id: 'blockrun',
    name: 'BlockRun MiniMax',
    baseUrl: 'https://blockrun.ai/api/v1',
    apiKey: '',
    model: 'nvidia/minimax-m3.1-flash',
    timeoutMs: 32_000,
    maxTokensCap: 4096
  },
  {
    id: 'flm',
    name: 'flm 智能路由',
    baseUrl: 'https://flm.stonech.at/v1',
    apiKey: 'flm_anonymous',
    model: 'auto',
    timeoutMs: 38_000,
    maxTokensCap: 4096
  },
  {
    id: 'apisfree',
    name: 'APIsFreeLLM',
    baseUrl: 'https://api.apisfreellm.com/v1',
    apiKey: '',
    model: 'free-ai',
    timeoutMs: 32_000,
    maxTokensCap: 4096
  },
  {
    id: 'freeai',
    name: 'Free.ai Qwen',
    baseUrl: 'https://api.free.ai/v1',
    apiKey: '',
    model: 'mistral',
    timeoutMs: 32_000,
    maxTokensCap: 4096
  },
  {
    id: 'pollinations',
    name: 'Pollinations',
    baseUrl: 'https://text.pollinations.ai/v1',
    apiKey: '',
    model: 'openai-fast',
    timeoutMs: 45_000,
    maxTokensCap: 1500,
    minimumIntervalMs: 46_000
  }
] as const

export const AUTO_AI_PROVIDER_LABELS: string[] = AUTO_AI_PROVIDERS.map((p) => p.name)

export interface CustomAiChatConfig {
  baseUrl: string
  apiKey?: string
  model: string
  timeoutMs?: number
  maxTokensCap?: number
}

export interface PoolValidationOk<T> {
  ok: true
  data: T
}

export interface PoolValidationFail {
  ok: false
  reason: string
}

export interface PooledChatOptions<T = string> {
  messages: AiPoolMessage[]
  temperature?: number
  maxTokens?: number
  signal?: AbortSignal
  preferCustom?: CustomAiChatConfig | null
  validate?: (text: string) => PoolValidationOk<T> | PoolValidationFail
}

export interface PoolAttempt {
  providerId: string
  providerName: string
  error: string
  status?: number
  kind?: 'network' | 'http' | 'empty' | 'quality'
}

export type PooledChatResult<T = string> =
  | {
      ok: true
      text: string
      data: T
      providerId: string
      providerName: string
      channel: AiPoolChannel
    }
  | {
      ok: false
      error: string
      attempts: PoolAttempt[]
      allQuotaLimited: boolean
      soonestRetrySec?: number
    }

interface ProviderHealth {
  cooldownUntil: number
  nextAllowedAt: number
  failures: number
  lastStatus?: number
  lastSuccessAt: number
}

const healthMap = new Map<string, ProviderHealth>()
let stickyProviderId = ''
let customProviderKey = ''
const DEFAULT_COOLDOWN_MS = 20_000
const QUALITY_COOLDOWN_MS = 25_000
const QUOTA_COOLDOWN_MS = 90_000
const PAYMENT_COOLDOWN_MS = 10 * 60_000
const AUTH_COOLDOWN_MS = 5 * 60_000
const SERVER_COOLDOWN_MS = 30_000
const MAX_PROVIDER_COOLDOWN_MS = 30 * 60_000

function createAbortError(): Error {
  const err = new Error('翻译已取消')
  err.name = 'AbortError'
  return err
}

function getHealth(key: string): ProviderHealth {
  let health = healthMap.get(key)
  if (!health) {
    health = { cooldownUntil: 0, nextAllowedAt: 0, failures: 0, lastSuccessAt: 0 }
    healthMap.set(key, health)
  }
  return health
}

function parseRetryAfterMs(value: unknown): number | null {
  if (value == null) return null
  const raw = String(value).trim()
  if (!raw) return null
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const sec = Number(raw)
    if (Number.isFinite(sec) && sec > 0) return Math.min(MAX_PROVIDER_COOLDOWN_MS, Math.max(1000, Math.round(sec * 1000)))
    return null
  }
  const at = Date.parse(raw)
  if (Number.isFinite(at)) {
    const diff = at - Date.now()
    if (diff > 0) return Math.min(MAX_PROVIDER_COOLDOWN_MS, diff)
  }
  return null
}

function statusFromResult(res: any): number | undefined {
  const direct = Number(res?.status)
  if (Number.isFinite(direct) && direct >= 400) return direct
  const match = String(res?.error || '').match(/\bHTTP\s+(\d{3})\b/i)
  if (match) {
    const code = Number(match[1])
    if (Number.isFinite(code)) return code
  }
  return undefined
}

function cooldownForFailure(status: number | undefined, kind: PoolAttempt['kind']): number {
  if (status === 402) return PAYMENT_COOLDOWN_MS
  if (status === 429) return QUOTA_COOLDOWN_MS
  if (status === 401 || status === 403) return AUTH_COOLDOWN_MS
  if (status && status >= 500) return SERVER_COOLDOWN_MS
  if (kind === 'quality') return QUALITY_COOLDOWN_MS
  if (kind === 'empty') return 30_000
  return DEFAULT_COOLDOWN_MS
}

function isEligible(key: string, now: number): boolean {
  const health = getHealth(key)
  return health.cooldownUntil <= now && health.nextAllowedAt <= now
}

function markSuccess(key: string, provider: AiPoolProvider | null, isCustom: boolean, now: number): void {
  const health = getHealth(key)
  health.cooldownUntil = 0
  health.failures = 0
  health.lastStatus = undefined
  health.lastSuccessAt = now
  health.nextAllowedAt = provider?.minimumIntervalMs ? now + provider.minimumIntervalMs : 0
  if (!isCustom && provider) stickyProviderId = provider.id
}

function markFailure(
  key: string,
  provider: AiPoolProvider | null,
  isCustom: boolean,
  info: { status?: number; kind: PoolAttempt['kind']; retryAfter?: unknown },
  now: number
): void {
  const health = getHealth(key)
  health.failures += 1
  health.lastStatus = info.status
  let cooldown = cooldownForFailure(info.status, info.kind)
  const retryAfterMs = parseRetryAfterMs(info.retryAfter)
  if (retryAfterMs != null) cooldown = Math.max(cooldown, retryAfterMs)
  if (provider?.minimumIntervalMs) {
    cooldown = Math.max(cooldown, provider.minimumIntervalMs)
    health.nextAllowedAt = now + provider.minimumIntervalMs
  }
  if (isCustom) {
    // 用户自定义配置失败后短暂避开即可，避免刚改完 Key 重试仍被长期冷却拦住
    cooldown = Math.min(cooldown, 45_000)
    customProviderKey = ''
  }
  health.cooldownUntil = Math.max(health.cooldownUntil, now + cooldown)
}

function soonestEligibleWaitMs(now: number): number {
  let soonest = Number.POSITIVE_INFINITY
  for (const provider of AUTO_AI_PROVIDERS) {
    const health = getHealth(provider.id)
    const wait = Math.max(health.cooldownUntil, health.nextAllowedAt) - now
    if (wait < soonest) soonest = wait
  }
  return Number.isFinite(soonest) ? Math.max(0, soonest) : 0
}

function extractErrorMessage(res: any): string {
  const raw = String(res?.error || '').trim()
  return raw || 'AI 请求失败'
}

function extractContent(res: any): string {
  return String(res?.text || '').trim()
}

function buildFailureError(attempts: PoolAttempt[], soonestWaitMs: number): { error: string; allQuotaLimited: boolean } {
  const allQuotaLimited =
    attempts.length > 0 &&
    attempts.every(
      (a) =>
        a.status === 402 ||
        a.status === 429 ||
        /额度|limit|quota|402|429|too many/i.test(a.error)
    )
  if (allQuotaLimited) {
    const waitSec = Math.ceil(soonestWaitMs / 1000)
    return {
      error: `所有翻译模型额度暂时受限${waitSec > 0 ? `（约 ${waitSec} 秒后可重试）` : ''}，请稍后重试`,
      allQuotaLimited: true
    }
  }
  const quality = [...attempts].reverse().find((a) => a.kind === 'quality')
  if (quality) {
    return { error: `AI 返回的译文质量不合格（${quality.error || '未通过校验'}）`, allQuotaLimited: false }
  }
  const last = attempts[attempts.length - 1]
  const detail = last?.error ? `：${last.error.slice(0, 96)}` : ''
  return { error: `翻译服务暂时不可用${detail}`, allQuotaLimited: false }
}

async function attemptCall<T>(
  identity: { key: string; id: string; name: string },
  provider: AiPoolProvider | null,
  custom: CustomAiChatConfig | null,
  isCustom: boolean,
  options: PooledChatOptions<T>,
  chat: (opts: any) => Promise<any>,
  now: number
): Promise<{ ok: true; text: string; data: T } | { ok: false; attempt: PoolAttempt }> {
  const temperature = Number.isFinite(Number(options.temperature)) ? Math.max(0, Math.min(2, Number(options.temperature))) : 0.25
  const requestedMax = Number.isFinite(Number(options.maxTokens)) ? Math.max(128, Math.round(Number(options.maxTokens))) : 1600
  const maxTokensCap = custom?.maxTokensCap ?? provider?.maxTokensCap ?? 4096
  const maxTokens = Math.min(requestedMax, maxTokensCap)
  const timeoutMs = custom?.timeoutMs ?? provider?.timeoutMs ?? 35_000
  let res: any
  try {
    res = await chat({
      baseUrl: custom?.baseUrl ?? provider!.baseUrl,
      apiKey: custom?.apiKey ?? provider!.apiKey,
      model: custom?.model ?? provider!.model,
      messages: options.messages,
      temperature,
      maxTokens,
      timeoutMs
    })
  } catch (err: any) {
    if (err?.name === 'AbortError') throw err
    const message = String(err?.message || err || '请求异常')
    markFailure(identity.key, provider, isCustom, { kind: 'network' }, now)
    return { ok: false, attempt: { providerId: identity.id, providerName: identity.name, error: message, kind: 'network' } }
  }
  if (options.signal?.aborted) throw createAbortError()
  if (!res?.ok) {
    const status = statusFromResult(res)
    const message = extractErrorMessage(res)
    markFailure(identity.key, provider, isCustom, { status, kind: 'http', retryAfter: res?.retryAfter }, now)
    return {
      ok: false,
      attempt: { providerId: identity.id, providerName: identity.name, error: message, status, kind: 'http' }
    }
  }
  const text = extractContent(res)
  if (!text) {
    markFailure(identity.key, provider, isCustom, { kind: 'empty' }, now)
    return {
      ok: false,
      attempt: { providerId: identity.id, providerName: identity.name, error: '返回内容为空', kind: 'empty' }
    }
  }
  const validation = options.validate ? options.validate(text) : ({ ok: true, data: text as unknown as T } as PoolValidationOk<T>)
  if (!validation.ok) {
    markFailure(identity.key, provider, isCustom, { kind: 'quality' }, now)
    return {
      ok: false,
      attempt: { providerId: identity.id, providerName: identity.name, error: validation.reason || '内容校验未通过', kind: 'quality' }
    }
  }
  markSuccess(identity.key, provider, isCustom, now)
  return { ok: true, text, data: validation.data }
}

/** 以自动多模型池发起一次请求；自动按通道健康度故障转移，不会因单个 402/429 整体失败。 */
export async function pooledChat<T = string>(options: PooledChatOptions<T>): Promise<PooledChatResult<T>> {
  if (options.signal?.aborted) throw createAbortError()
  const chat = (window as any)?.pulque?.ai?.chat
  if (typeof chat !== 'function') {
    return {
      ok: false,
      error: '当前环境未提供 AI 接口',
      attempts: [],
      allQuotaLimited: false
    }
  }
  const attempts: PoolAttempt[] = []
  const now = Date.now()

  // 1) 用户自定义模型优先；失败自动降级到内置免费模型池，不再让整个翻译直接失败
  const custom = options.preferCustom
  if (custom && custom.baseUrl && custom.model) {
    const customKey = `custom:${custom.baseUrl}|${custom.model}`
    if (customProviderKey && customProviderKey !== customKey) {
      // 用户更换了自定义配置，清掉旧的冷却记录
      healthMap.delete(customKey)
    }
    customProviderKey = customKey
    if (isEligible(customKey, now)) {
      try {
        const result = await attemptCall(
          { key: customKey, id: 'custom', name: '自定义模型' },
          null,
          custom,
          true,
          options,
          chat,
          now
        )
        if (result.ok) {
          return {
            ok: true,
            text: result.text,
            data: result.data,
            providerId: 'custom',
            providerName: '自定义模型',
            channel: 'configured'
          }
        }
        attempts.push(result.attempt)
      } catch (err) {
        if ((err as any)?.name === 'AbortError') throw err
      }
    }
  }

  // 2) 内置免费模型池：上次成功通道粘性优先，其余按质量/配额顺序
  const eligibleNow = AUTO_AI_PROVIDERS.filter((p) => isEligible(p.id, now))
  const sticky = eligibleNow.find((p) => p.id === stickyProviderId)
  const ordered = sticky ? [sticky, ...eligibleNow.filter((p) => p.id !== sticky.id)] : eligibleNow

  if (!ordered.length) {
    const waitMs = soonestEligibleWaitMs(Date.now())
    const waitSec = Math.ceil(waitMs / 1000)
    return {
      ok: false,
      error: `所有翻译模型正在冷却限流中${waitSec > 0 ? `，约 ${waitSec} 秒后自动恢复` : '，请稍后重试'}`,
      attempts,
      allQuotaLimited: true,
      soonestRetrySec: waitSec
    }
  }

  for (const provider of ordered) {
    if (options.signal?.aborted) throw createAbortError()
    const attemptAt = Date.now()
    if (!isEligible(provider.id, attemptAt)) continue
    try {
      const result = await attemptCall(
        { key: provider.id, id: provider.id, name: provider.name },
        provider,
        null,
        false,
        options,
        chat,
        attemptAt
      )
      if (result.ok) {
        return {
          ok: true,
          text: result.text,
          data: result.data,
          providerId: provider.id,
          providerName: provider.name,
          channel: 'free'
        }
      }
      attempts.push(result.attempt)
    } catch (err) {
      if ((err as any)?.name === 'AbortError') throw err
      attempts.push({
        providerId: provider.id,
        providerName: provider.name,
        error: String((err as any)?.message || err || '请求异常'),
        kind: 'network'
      })
      markFailure(provider.id, provider, false, { kind: 'network' }, attemptAt)
    }
  }

  const waitMs = soonestEligibleWaitMs(Date.now())
  const { error, allQuotaLimited } = buildFailureError(attempts, waitMs)
  return {
    ok: false,
    error,
    attempts,
    allQuotaLimited,
    soonestRetrySec: Math.ceil(waitMs / 1000)
  }
}

/** 设置页保存/切换自定义配置或测试时清理冷却状态 */
export function resetAiPoolHealth(): void {
  healthMap.clear()
  stickyProviderId = ''
  customProviderKey = ''
}
