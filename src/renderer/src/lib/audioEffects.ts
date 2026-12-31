import { audioEngine } from './audio'

export interface AudioEffectPreset {
  id: string
  name: string
  short: string
  desc: string
  /** 桌面端 WebAudio 五段均衡增益（dB）：低频搁架 / 低中 / 中频 / 中高 / 高频搁架 */
  eq: [number, number, number, number, number]
  preamp: number
  /** 现场混响湿度 0-1（仅 WebAudio 生效） */
  wet?: number
  /** 安卓 AudioFx 参数：preset 用于 PresetReverb，virtual 用于 Virtualizer（0-1000） */
  nativeReverb?: string
  nativeVirtual?: number
}

/**
 * 参考 QQ 音乐「听感音效」、网易云「鲸云音效」与 Spotify Equalizer 常见预设，
 * 全部通过真实 DSP（WebAudio BiquadFilter/Convolver 或 Android AudioFx Equalizer）处理，
 * 不是仅切换 UI 文案。
 */
export const AUDIO_EFFECT_PRESETS: AudioEffectPreset[] = [
  { id: 'off', name: '原声', short: '原声', desc: '关闭全部处理，还原录制原貌', eq: [0, 0, 0, 0, 0], preamp: 0 },
  { id: 'vocal', name: '清澈人声', short: '人声', desc: '削弱低频浑浊，突出人声细节与齿音', eq: [-2.5, -2, 0.5, 3.5, 2.5], preamp: -0.8 },
  { id: 'bass', name: '超重低音', short: '低音', desc: '增强鼓点与贝斯下潜，节奏更有冲击力', eq: [7, 3, 0, -0.5, 1.5], preamp: -2 },
  { id: 'live', name: '现场环绕', short: '现场', desc: '拉开声场并加入轻微空间混响，宛如 Live', eq: [2.5, 0.5, 1.2, 2, 1.5], preamp: -1, wet: 0.2, nativeReverb: 'large', nativeVirtual: 650 },
  { id: 'rock', name: '摇滚', short: '摇滚', desc: '强化低频与高频，吉他和鼓更富穿透力', eq: [4, 2, -1.5, 2.5, 3.5], preamp: -1.4 },
  { id: 'classical', name: '古典', short: '古典', desc: '均衡通透，保留乐器泛音与厅堂层次', eq: [2, 0, 0.5, 1.5, 2.5], preamp: -0.6 },
  { id: 'electronic', name: '动感电音', short: '电音', desc: '加重 Sub Bass 与高频亮度，派对氛围拉满', eq: [5.5, 1.5, -1, 1, 4], preamp: -1.6 },
  { id: 'pop', name: '流行', short: '流行', desc: '人声居中靠前，适合华语流行与女声', eq: [1.5, -1, 2.5, 1.5, 1], preamp: -0.6 }
]

export function getAudioEffectPreset(id: string | undefined | null): AudioEffectPreset {
  return AUDIO_EFFECT_PRESETS.find((p) => p.id === id) || AUDIO_EFFECT_PRESETS[0]
}

function isAndroidApp(): boolean {
  try {
    return (window as any).pulque?.platform === 'android'
  } catch {
    return false
  }
}

/**
 * 应用音效预设。桌面端使用 WebAudio 实时处理；安卓端调用原生 AudioFx
 * （Equalizer + BassBoost + Virtualizer + PresetReverb，绑定全局混音会话）。
 */
export async function applyAudioEffect(id: string | undefined | null): Promise<{ ok: boolean; message?: string }> {
  const preset = getAudioEffectPreset(id)
  if (isAndroidApp()) {
    const native = (window as any).pulque?.app?.setAudioEffect
    if (typeof native !== 'function') {
      return { ok: false, message: '当前安装包不支持音效处理' }
    }
    try {
      const res = await native({ preset: preset.id })
      if (res && res.supported === false) {
        return { ok: false, message: '当前设备不支持系统音效' }
      }
      return { ok: true }
    } catch (err: any) {
      return { ok: false, message: String(err?.message || err || '音效设置失败') }
    }
  }
  audioEngine.setEqEffect(preset.eq, preset.preamp, preset.wet || 0)
  return { ok: true }
}
