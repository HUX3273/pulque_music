/**
 * AI 实验室与歌词翻译共用的模型配置常量。
 *
 * 默认不再绑定单个公共模型：OpenCode Zen / Pollinations 等免费通道随时可能限流或返回 402，
 * 默认 'auto' 由渲染端多模型池（aiPool.ts）自动选择当时可用、中文表达自然的高质量通道，
 * 并支持自定义 OpenAI 兼容模型作为优先通道。
 */
export const DEFAULT_AI_MODEL = 'auto'
export const DEFAULT_AI_BASE_URL = 'auto'
export const DEFAULT_AI_API_KEY = ''
export const LEGACY_DEFAULT_AI_MODEL = 'nemotron-3.5-lightning-free'

/** 历史版本内置过的模型 ID；旧设置/云端同步下来的这些值统一迁移为智能自动模式 */
const LEGACY_AI_MODELS = new Set<string>([
  LEGACY_DEFAULT_AI_MODEL,
  'hy3-free',
  'deepseek-v4.1-flash-free',
  'mimo-v2.6-flash-free',
  'big-pickle',
  'muse-ember-1.1-free',
  'iceman-free'
])

export const AI_MODEL_PRESETS = [
  { id: DEFAULT_AI_MODEL, label: '智能自动', hint: '自动选择当前可用、中文表达更自然的高质量模型' }
] as const

/** 历史默认/已下线模型自动升级为智能自动；自定义模型保持不变 */
export function normalizeAiModelSelection(model?: string | null): string {
  const value = String(model || '').trim()
  if (!value || LEGACY_AI_MODELS.has(value)) return DEFAULT_AI_MODEL
  return value
}

interface AiSettingsLike {
  aiBaseUrl?: string
  aiApiKey?: string
  aiModel?: string
}

/**
 * 把旧版默认 OpenCode（baseUrl=opencode.ai/zen/v1 + apiKey=public）迁移为智能自动模式；
 * 用户手动填写的第三方 Base URL / Key / 模型完整保留。
 */
export function normalizeAiSettings<T extends AiSettingsLike>(settings: T): T {
  const base = String(settings.aiBaseUrl || '').trim()
  const key = String(settings.aiApiKey || '').trim()
  const model = String(settings.aiModel || '').trim()
  const legacyDefaultBase =
    !base || base === 'auto' || base.replace(/\/+$/, '') === 'https://opencode.ai/zen/v1'
  if (legacyDefaultBase && (!key || key === 'public')) {
    return { ...settings, aiBaseUrl: DEFAULT_AI_BASE_URL, aiApiKey: DEFAULT_AI_API_KEY, aiModel: DEFAULT_AI_MODEL }
  }
  return {
    ...settings,
    aiBaseUrl: base || DEFAULT_AI_BASE_URL,
    aiApiKey: key,
    aiModel: model || DEFAULT_AI_MODEL
  }
}

/** 当前设置是否应走用户自定义模型（默认智能自动不算自定义） */
export function hasCustomAiConfig(settings?: AiSettingsLike | null): boolean {
  if (!settings) return false
  const normalized = normalizeAiSettings(settings)
  const base = String(normalized.aiBaseUrl || '').trim()
  const model = String(normalized.aiModel || '').trim()
  return Boolean(base && base !== DEFAULT_AI_BASE_URL && model && model !== DEFAULT_AI_MODEL)
}
