import { describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  ;(globalThis as any).Audio = class {
    preload = ''
    crossOrigin = ''
    volume = 1
    addEventListener() {}
    removeEventListener() {}
    pause() {}
  }
})

import { AUDIO_EFFECT_PRESETS, getAudioEffectPreset } from '../../src/renderer/src/lib/audioEffects'

describe('音效预设', () => {
  it('包含原声与 7 种真实听感预设，每个预设都有 5 段 EQ 与前置增益', () => {
    expect(AUDIO_EFFECT_PRESETS.length).toBeGreaterThanOrEqual(8)
    expect(AUDIO_EFFECT_PRESETS[0].id).toBe('off')
    for (const preset of AUDIO_EFFECT_PRESETS) {
      expect(preset.eq).toHaveLength(5)
      expect(preset.eq.every((v) => Number.isFinite(v) && Math.abs(v) <= 12)).toBe(true)
      expect(Number.isFinite(preset.preamp)).toBe(true)
      expect(preset.preamp).toBeLessThanOrEqual(0)
      expect(preset.short.length).toBeGreaterThan(0)
      expect(preset.name.length).toBeGreaterThan(0)
    }
    expect(new Set(AUDIO_EFFECT_PRESETS.map((p) => p.id)).size).toBe(AUDIO_EFFECT_PRESETS.length)
  })

  it('未知音效回退到原声', () => {
    expect(getAudioEffectPreset('bass').id).toBe('bass')
    expect(getAudioEffectPreset('not-exist').id).toBe('off')
    expect(getAudioEffectPreset(undefined).id).toBe('off')
  })
})
