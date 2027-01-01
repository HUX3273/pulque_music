import { beforeEach, describe, expect, it, vi } from 'vitest'
import { pooledChat, resetAiPoolHealth } from '@/lib/aiPool'

beforeEach(() => {
  resetAiPoolHealth()
})

describe('AI 多模型免费通道池', () => {
  it('主通道 402、次通道 429 时自动切换可用通道，并粘性复用成功通道', async () => {
    const g = globalThis as any
    const prevWindow = g.window
    const calls: Array<{ baseUrl: string; model: string }> = []
    const chat = vi.fn(async (options: any) => {
      calls.push({ baseUrl: options.baseUrl, model: options.model })
      if (options.baseUrl.includes('vireonix.ai')) return { ok: false, status: 402, error: 'HTTP 402：Payment Required' }
      if (options.baseUrl.includes('blockrun.ai')) return { ok: false, status: 429, error: 'HTTP 429：Too Many Requests', retryAfter: '120' }
      return { ok: true, status: 200, text: '译文 OK' }
    })
    g.window = { pulque: { ai: { chat } } }
    try {
      const first = await pooledChat({ messages: [{ role: 'user', content: 'hi' }] })
      expect(first.ok).toBe(true)
      if (!first.ok) return
      expect(first.providerId).toBe('flm')
      expect(calls.map((c) => c.baseUrl)).toEqual([
        'https://vireonix.ai/v1',
        'https://blockrun.ai/api/v1',
        'https://flm.stonech.at/v1'
      ])

      const second = await pooledChat({ messages: [{ role: 'user', content: 'hi again' }] })
      expect(second.ok).toBe(true)
      if (!second.ok) return
      expect(second.providerId).toBe('flm')
      // 第二次直接命中上次成功通道，不再重复撞已冷却的 402/429 通道
      expect(calls).toHaveLength(4)
      expect(calls[3].baseUrl).toBe('https://flm.stonech.at/v1')
    } finally {
      g.window = prevWindow
    }
  })

  it('全部通道额度受限时返回明确提示，冷却期内不重复无效请求', async () => {
    const g = globalThis as any
    const prevWindow = g.window
    const chat = vi.fn(async () => ({ ok: false, status: 402, error: 'HTTP 402：Payment Required' }))
    g.window = { pulque: { ai: { chat } } }
    try {
      const first = await pooledChat({ messages: [{ role: 'user', content: 'hi' }] })
      expect(first.ok).toBe(false)
      if (first.ok) return
      expect(first.allQuotaLimited).toBe(true)
      expect(first.error).toContain('额度')
      const callsAfterFirst = chat.mock.calls.length
      expect(callsAfterFirst).toBeGreaterThanOrEqual(5)

      const second = await pooledChat({ messages: [{ role: 'user', content: 'again' }] })
      expect(second.ok).toBe(false)
      if (second.ok) return
      expect(second.allQuotaLimited).toBe(true)
      expect(chat.mock.calls.length).toBe(callsAfterFirst)
    } finally {
      g.window = prevWindow
    }
  })

  it('某路返回的译文校验不通过时继续尝试下一路，直到拿到合格译文', async () => {
    const g = globalThis as any
    const prevWindow = g.window
    const chat = vi.fn(async (options: any) => {
      if (options.baseUrl.includes('vireonix.ai')) return { ok: true, status: 200, text: 'bad-output' }
      return { ok: true, status: 200, text: 'good-output' }
    })
    g.window = { pulque: { ai: { chat } } }
    try {
      const res = await pooledChat<string>({
        messages: [{ role: 'user', content: 'translate' }],
        validate: (text) =>
          text === 'good-output' ? { ok: true, data: '合格译文' } : { ok: false, reason: '译文质量不合格（测试）' }
      })
      expect(res.ok).toBe(true)
      if (!res.ok) return
      expect(res.providerId).toBe('blockrun')
      expect(res.data).toBe('合格译文')
      expect(chat).toHaveBeenCalledTimes(2)
    } finally {
      g.window = prevWindow
    }
  })

  it('用户自定义模型优先，返回 402 时自动降级到免费池', async () => {
    const g = globalThis as any
    const prevWindow = g.window
    const called: string[] = []
    const chat = vi.fn(async (options: any) => {
      called.push(options.baseUrl)
      if (options.baseUrl.includes('custom.example.com')) return { ok: false, status: 402, error: 'HTTP 402：quota' }
      return { ok: true, status: 200, text: 'OK' }
    })
    g.window = { pulque: { ai: { chat } } }
    try {
      const res = await pooledChat({
        messages: [{ role: 'user', content: 'hi' }],
        preferCustom: { baseUrl: 'https://custom.example.com/v1', apiKey: 'sk-x', model: 'my-model' }
      })
      expect(res.ok).toBe(true)
      if (!res.ok) return
      expect(res.channel).toBe('free')
      expect(res.providerId).toBe('vireonix')
      expect(called[0]).toBe('https://custom.example.com/v1')
      expect(called[1]).toBe('https://vireonix.ai/v1')
    } finally {
      g.window = prevWindow
    }
  })
})
