import { describe, expect, it } from 'vitest'
import { isLikelyMojibake, repairMojibakeText } from '@shared/mojibake'

function makeGbkMojibake(text: string): string {
  const bytes = new TextEncoder().encode(text)
  return new TextDecoder('gbk').decode(bytes)
}

describe('repairMojibakeText', () => {
  it('修复 UTF-8 被按 GBK 解码的中文与日文歌手名', () => {
    for (const original of ['鎖那', '鎌田', '杰伦', '奕迅', '美郷あき', '铃木', '周杰伦的']) {
      const broken = makeGbkMojibake(original)
      expect(broken).not.toBe(original)
      expect(repairMojibakeText(broken)).toBe(original)
      expect(isLikelyMojibake(broken)).toBe(true)
    }
  })

  it('正常文本保持原样，不误伤', () => {
    for (const normal of ['Silent Hacker', 'Avril Lavigne', '周杰伦', '晴天', '美郷あき', '未知歌手', '']) {
      expect(repairMojibakeText(normal)).toBe(normal)
      expect(isLikelyMojibake(normal)).toBe(false)
    }
  })
})
