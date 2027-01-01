import { describe, expect, it } from 'vitest'
import { resolveFirstAvailable } from '@shared/sourceFallback'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('多音源快速切换', () => {
  it('主音源可用时直接使用主音源', async () => {
    const result = await resolveFirstAvailable(
      async () => 'primary',
      [async () => 'fallback'],
      { graceMs: 50, timeoutMs: 500 }
    )
    expect(result).toBe('primary')
  })

  it('主音源明确失败时立即并行切换，并采用最先成功的备用源', async () => {
    const started = Date.now()
    const result = await resolveFirstAvailable(
      async () => {
        throw new Error('unavailable')
      },
      [
        async () => {
          await sleep(80)
          return 'slow-fallback'
        },
        async () => {
          await sleep(20)
          return 'fast-fallback'
        }
      ],
      { graceMs: 2000, timeoutMs: 1000 }
    )
    expect(result).toBe('fast-fallback')
    expect(Date.now() - started).toBeLessThan(500)
  })

  it('主音源卡住超过宽限期后，不等它返回就由更快的备用源接管', async () => {
    const started = Date.now()
    const result = await resolveFirstAvailable(
      async () => {
        await sleep(2000)
        return 'slow-primary'
      },
      [async () => 'fast-fallback'],
      { graceMs: 40, timeoutMs: 1000 }
    )
    expect(result).toBe('fast-fallback')
    expect(Date.now() - started).toBeLessThan(300)
  })

  it('试听片段不算可用结果；全部只有试听时保留主音源降级结果', async () => {
    const trial = { url: 'https://example.com/trial.mp3', trial: true }
    const result = await resolveFirstAvailable(
      async () => trial,
      [
        async () => ({ url: 'https://example.com/trial2.mp3', trial: true }),
        async () => null
      ],
      { isValid: (value) => Boolean(value?.url) && !value?.trial, graceMs: 10, timeoutMs: 500 }
    )
    expect(result).toBe(trial)
  })

  it('慢音源不会拖过整体超时上限', async () => {
    const started = Date.now()
    const result = await resolveFirstAvailable(
      async () => {
        await sleep(3000)
        return 'late'
      },
      [],
      { graceMs: 20, timeoutMs: 60 }
    )
    expect(result).toBeNull()
    expect(Date.now() - started).toBeLessThan(300)
  })

  it('备用源全部失败后不会一直等卡死的主源返回', async () => {
    const started = Date.now()
    const signal = { aborted: false }
    const result = await resolveFirstAvailable(
      async () => {
        await sleep(2000)
        return 'late-primary'
      },
      [async () => null],
      { graceMs: 30, timeoutMs: 1500, settleAfterAlternatesFailMs: 30, signal }
    )
    expect(result).toBeNull()
    expect(signal.aborted).toBe(true)
    expect(Date.now() - started).toBeLessThan(400)
  })

  it('备用源失败后主源在收尾窗口内成功仍优先使用主源', async () => {
    const result = await resolveFirstAvailable(
      async () => {
        await sleep(70)
        return 'primary-in-window'
      },
      [async () => null],
      { graceMs: 30, timeoutMs: 1500, settleAfterAlternatesFailMs: 200 }
    )
    expect(result).toBe('primary-in-window')
  })
})
