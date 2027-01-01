import { memo } from 'react'

/**
 * 把歌词拆成可独立着色的最小单元：中文逐字、英文/数字连续词整体、空白保留为独立 token。
 * 每个 token 都是 inline-block，可自然换行，也支持逐 token 扫色与长句测量。
 */
export function tokenizeLyricText(text: string): string[] {
  const tokens: string[] = []
  let latin = ''
  const flush = () => {
    if (latin) {
      tokens.push(latin)
      latin = ''
    }
  }
  for (const ch of Array.from(text)) {
    if (/\s/.test(ch)) {
      flush()
      tokens.push(ch)
    } else if (/[A-Za-z0-9'’\-_&.]/u.test(ch)) {
      latin += ch
    } else {
      flush()
      tokens.push(ch)
    }
  }
  flush()
  return tokens.length ? tokens : [text]
}

/**
 * 扫色 token 结构：底层是暗色原文，上层用纯 transform 的裁切遮罩逐字显影。
 * 不使用 background-clip:text 渐变，避免每帧重绘整行字形导致卡顿。
 */
export const KaraokeTokens = memo(function KaraokeTokens({ tokens }: { tokens: string[] }) {
  return (
    <>
      {tokens.map((token, index) => (
        <span key={index} className="lyric-token">
          {token}
          <span className="lyric-token-fill" aria-hidden="true">
            <span className="lyric-token-fill-mask">
              <span className="lyric-token-fill-text">{token}</span>
            </span>
          </span>
        </span>
      ))}
    </>
  )
})
