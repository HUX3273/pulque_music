import type { Track } from './types'

/**
 * 封面画质打分 + 同曲匹配（主进程 / 移动端 API 共用）
 * 目标：同首歌在多个音源里挑出分辨率最高、最可靠的封面，用于显示与下载。
 */

/** 已知封面 URL 的画质/可靠度打分（base 为音源基准分） */
export function coverQualityScore(url: string | null | undefined, base = 0): number {
  if (!url) return -1
  const u = url.trim()
  if (!/^(https?:)?\/\//i.test(u) && !u.startsWith('data:')) return -1
  let score = base
  const lower = u.toLowerCase()
  // 网易云图片：参数越大越清晰
  if (lower.includes('music.126.net') || lower.includes('126.net')) {
    if (/param=\d+y\d+/i.test(lower)) {
      const m = lower.match(/param=(\d+)y(\d+)/i)
      const size = m ? Math.min(Number(m[1]), Number(m[2])) : 0
      score += size >= 1000 ? 46 : size >= 640 ? 38 : size >= 400 ? 30 : size >= 200 ? 18 : 4
    } else {
      score += 20
    }
  }
  // 常见尺寸后缀/路径关键字
  if (/(3000|2000|1400|1200|1080|1000|800|640|500)/.test(lower)) score += 10
  if (/(^|[\/_\-=])(120|130|150|200)([\/_\-.]|$)/.test(lower)) score -= 14
  if (/(cover|album|albumcover|starphoto)/i.test(lower)) score += 4
  if (/\.(png|webp)(\?|$)/i.test(lower)) score += 3
  // https 更稳（Android WebView 可能拦截混合内容）
  if (lower.startsWith('https://')) score += 2
  // 占位图/默认图
  if (/(default|placeholder|no[_-]?cover|nopic)/i.test(lower)) score -= 40
  return score
}

function normName(input: unknown): string {
  return String(input || '')
    .toLowerCase()
    .replace(/[\s\-_·.,，。!！?？'"“”‘’()（）\[\]【】《》<>/\\|:：;；~～&+]/g, '')
    .trim()
}

/** 两首歌是否大概率同一首（宽松但避免同名不同曲） */
export function isSameSongForCover(a: { name?: string; artist?: string[]; duration?: number }, b: { name?: string; artist?: string[]; duration?: number }): boolean {
  const an = normName(a.name)
  const bn = normName(b.name)
  if (!an || !bn) return false
  const nameEqual = an === bn
  const nameClose = nameEqual || an.includes(bn) || bn.includes(an)
  if (!nameClose) return false
  const aa = (a.artist || []).map(normName).filter(Boolean)
  const ba = (b.artist || []).map(normName).filter(Boolean)
  if (aa.length && ba.length) {
    const overlap = aa.some((x) => ba.some((y) => x === y || (x.length >= 2 && y.length >= 2 && (x.includes(y) || y.includes(x)))))
    if (!overlap) return false
  }
  if (!nameEqual) {
    // 名称只部分包含时要求时长接近，避免把“晴天”和“晴天(伴奏)”等错误配对
    const ad = Number(a.duration || 0)
    const bd = Number(b.duration || 0)
    if (ad > 0 && bd > 0 && Math.abs(ad - bd) > 8000) return false
  }
  return true
}

/** 从候选列表里对应"同歌"的曲目提取封面 */
export function pickCoverFromCandidates(
  target: Pick<Track, 'name' | 'artist' | 'duration'>,
  candidates: Track[],
  baseScore: number
): { url: string; score: number } | null {
  let best: { url: string; score: number } | null = null
  for (const c of candidates) {
    const url = c.pic
    if (!url) continue
    if (!isSameSongForCover(target, c)) continue
    const score = coverQualityScore(url, baseScore)
    if (score < 0) continue
    if (!best || score > best.score) best = { url, score }
  }
  return best
}

/** 网易云封面 URL 升采样到指定尺寸（不改动非网易云 URL） */
export function upgradeNeteaseCover(url: string, size = 1000): string {
  try {
    const u = new URL(url.replace(/^http:\/\//i, 'https://'))
    if (u.hostname.endsWith('126.net')) {
      u.searchParams.set('param', `${size}y${size}`)
      return u.toString()
    }
  } catch {
    // ignore
  }
  return url
}