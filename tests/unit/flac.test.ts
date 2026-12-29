import { describe, it, expect } from 'vitest'
import { flacMinBytes, flacQualityPlan, parseFlacSize, splitArtistString, validateFlacUrlData } from '../../src/shared/flac'

describe('flac validation', () => {
  it('parses sizes and artists', () => {
    expect(parseFlacSize('9.35Mb')).toBeGreaterThan(9_000_000)
    expect(parseFlacSize('29.87Mb')).toBeGreaterThan(29_000_000)
    expect(parseFlacSize('bad')).toBeUndefined()
    expect(splitArtistString('孙燕姿&倉木麻衣')).toEqual(['孙燕姿', '倉木麻衣'])
    expect(splitArtistString('A / B、C')).toEqual(['A', 'B', 'C'])
  })

  it('rejects unrelated ad audio and preview clips', () => {
    const expected = { songid: '168322', durationMs: 246000, format: 'mp3' as const, bitrate: '320', sizeBytes: 9_800_000 }
    expect(validateFlacUrlData({ url: 'https://x/a.mp3', format: 'mp3', bitrate: 1, duration: 12, songid: '661178187' }, expected)).toBeTruthy()
    expect(validateFlacUrlData({ url: 'https://x/a.mp3', format: 'mp3', bitrate: 320, duration: 30, songid: '168322' }, expected)).toBeTruthy()
    expect(validateFlacUrlData({ url: 'https://x/a.mp3', format: 'mp3', bitrate: 320, duration: 246, songid: '168322' }, expected)).toBeNull()
    expect(validateFlacUrlData({ url: 'not-a-url', format: 'mp3', bitrate: 320, duration: 246, songid: '168322' }, expected)).toBeTruthy()
  })

  it('rejects quality downgrade on lossless request and builds fallback plan', () => {
    const expected = { songid: '168322', durationMs: 246000, format: 'flac' as const, bitrate: '2000', sizeBytes: 30_000_000 }
    expect(validateFlacUrlData({ url: 'https://x/a.mp3', format: 'mp3', bitrate: 320, duration: 246, songid: '168322' }, expected)).toBeTruthy()
    expect(validateFlacUrlData({ url: 'https://x/a.flac', format: 'flac', bitrate: 2000, duration: 246, songid: '168322' }, expected)).toBeNull()
    expect(flacQualityPlan(999)[0]).toMatchObject({ format: 'flac', bitrate: '2000' })
    expect(flacQualityPlan(320)[0]).toMatchObject({ format: 'mp3', bitrate: '320' })
    expect(flacQualityPlan(128)[0]).toMatchObject({ format: 'mp3', bitrate: '128' })
    expect(flacMinBytes({ ...expected, sizeBytes: 30_000_000 })).toBeGreaterThan(10_000_000)
  })
})
