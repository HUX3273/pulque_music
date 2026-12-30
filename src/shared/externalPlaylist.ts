export type ExternalPlaylistPlatform = 'netease' | 'qq'

export interface ExternalPlaylistRef {
  platform: ExternalPlaylistPlatform
  id: string
  url: string
  needsResolve: boolean
}

const URL_RE = /https?:\/\/[^\s，。,'"<>）)】]+/i

function cleanUrl(raw: string): string {
  return String(raw || '').trim().replace(/[)\]}>，。'"】]+$/g, '')
}

function idFromPathOrQuery(url: string): { platform: ExternalPlaylistPlatform | null; id: string } {
  let host = ''
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    host = ''
  }
  if (host.includes('163cn.tv') || host.endsWith('music.163.com')) {
    const m =
      url.match(/[?&#](?:id|playlistId|disstid)=(\d{4,})/i) ||
      url.match(/\/playlist\/(\d{4,})/i) ||
      url.match(/\/(\d{5,})(?:\.html)?(?:[?#]|$)/)
    return { platform: 'netease', id: m ? m[1] : '' }
  }
  if (host.endsWith('qq.com')) {
    const m =
      url.match(/[?&#](?:disstid|id)=(\d{4,})/i) ||
      url.match(/\/playlist\/(\d{4,})/i) ||
      url.match(/\/(\d{5,})\.html/i) ||
      url.match(/[?&#]__=[^&#]*/i)
    const short = /c6\.y\.qq\.com\/base\/fcgi-bin\/u/i.test(url) && /[?&#]__=/i.test(url)
    return { platform: 'qq', id: short ? '' : m && /^\d+$/.test(m[1]) ? m[1] : '' }
  }
  const generic = url.match(/[?&#](?:disstid|playlistId|id)=(\d{4,})/i)
  return { platform: null, id: generic ? generic[1] : '' }
}

export function parseExternalPlaylistInput(input: string): ExternalPlaylistRef | null {
  const text = String(input || '').trim()
  if (!text) return null
  if (/^\d{5,}$/.test(text)) {
    return { platform: 'netease', id: text, url: '', needsResolve: false }
  }
  const urlMatch = text.match(URL_RE)
  if (!urlMatch) return null
  const url = cleanUrl(urlMatch[0])
  const parsed = idFromPathOrQuery(url)
  if (!parsed.platform) return null
  if (parsed.id) return { platform: parsed.platform, id: parsed.id, url, needsResolve: false }
  return { platform: parsed.platform, id: '', url, needsResolve: true }
}

/** 从短链跳转后的最终 URL 或页面内容中继续提取歌单 ID */
export function resolveExternalPlaylistFromResponse(
  platform: ExternalPlaylistPlatform,
  finalUrl: string,
  body: string
): string {
  const candidates = [finalUrl, body]
  for (const source of candidates) {
    if (!source) continue
    const text = String(source)
    const patterns =
      platform === 'qq'
        ? [
            /\/playlist\/(\d{4,})/i,
            /[?&#](?:disstid|id)=(\d{4,})/i,
            /"dissid"\s*:\s*"?(\d{4,})"?/i,
            /"disstid"\s*:\s*"?(\d{4,})"?/i,
            /playlist\/(\d{4,})\.html/i
          ]
        : [
            /\/playlist\/(\d{4,})/i,
            /[?&#](?:id|playlistId)=(\d{4,})/i,
            /"playlistId"\s*:\s*"?(\d{4,})"?/i,
            /playlist\/(\d{4,})\.html/i
          ]
    for (const re of patterns) {
      const m = text.match(re)
      if (m && m[1]) return m[1]
    }
  }
  return ''
}