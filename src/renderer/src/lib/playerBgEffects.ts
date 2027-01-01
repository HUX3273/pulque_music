export const PLAYER_BG_EFFECT_OPTIONS = [
  { id: 'aurora', label: '流光极光', desc: '封面色彩沿柔光轨道缓慢流转' },
  { id: 'nebula', label: '星云漩涡', desc: '旋转星云与柔光星核层次' },
  { id: 'tide', label: '潮汐光带', desc: '随封面呼吸起伏的柔光潮汐' },
  { id: 'prism', label: '舞台棱镜', desc: '舞台追光与缓慢旋转的棱镜光晕' },
  { id: 'pulse', label: '琉璃光波', desc: '围绕中心扩散的环形光波' },
  { id: 'off', label: '无特效', desc: '仅保留静态模糊封面与暗角' }
] as const

export type PlayerBgEffectId = (typeof PLAYER_BG_EFFECT_OPTIONS)[number]['id']

export const DEFAULT_PLAYER_BG_EFFECT: PlayerBgEffectId = 'aurora'

export function normalizePlayerBgEffect(input?: string | null): PlayerBgEffectId {
  return PLAYER_BG_EFFECT_OPTIONS.some((option) => option.id === input)
    ? (input as PlayerBgEffectId)
    : DEFAULT_PLAYER_BG_EFFECT
}

export function playerBgEffectLabel(id: string): string {
  return PLAYER_BG_EFFECT_OPTIONS.find((option) => option.id === id)?.label || '流光极光'
}
