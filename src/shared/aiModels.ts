/**
 * AI 实验室与歌词翻译共用的模型常量。
 * 旧版默认模型 nemotron-3.5-lightning-free 对歌词语境/中文表达质量较差，
 * 保留归一化函数用于自动升级历史设置与云端同步下来的旧模型选择。
 */
export const DEFAULT_AI_MODEL = 'deepseek-v4.1-flash-free'
export const LEGACY_DEFAULT_AI_MODEL = 'nemotron-3.5-lightning-free'
const LEGACY_AI_MODELS = new Set<string>([LEGACY_DEFAULT_AI_MODEL, 'hy3-free'])

/** 用户可快速选择的免费高质量模型（OpenCode Zen 公共模型列表） */
export const AI_MODEL_PRESETS = [
  { id: DEFAULT_AI_MODEL, label: 'DeepSeek V4.1 Flash', hint: '推荐 · 中文表达自然，语境理解强' },
  { id: 'mimo-v2.6-flash-free', label: 'MiMo V2.6 Flash', hint: '长上下文，速度快' },
  { id: 'big-pickle', label: 'Big Pickle', hint: '推理型模型，细腻稳定' },
  { id: 'muse-ember-1.1-free', label: 'Muse Ember 1.1', hint: 'Meta 推理模型' },
  { id: 'iceman-free', label: 'Iceman Free', hint: '限时免费推理模型' }
] as const

/** 历史默认/已下线模型自动升级为当前默认模型；自定义模型保持不变 */
export function normalizeAiModelSelection(model?: string | null): string {
  const value = String(model || '').trim()
  if (!value || LEGACY_AI_MODELS.has(value)) return DEFAULT_AI_MODEL
  return value
}
