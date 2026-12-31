import type { Track } from './types'

export const INSTRUMENTAL_LYRICS_TEXT = '纯音乐，请欣赏'

const STRONG_INSTRUMENTAL_PATTERNS: RegExp[] = [
  /纯音乐|純音樂/,
  /instrumental/i,
  /(?:^|[\s([【（|_-])inst\.?(?:$|[\s)\]】）|_-])/i,
  /off\s*vocal|karaoke|卡拉\s*ok|消音/i,
  /伴奏/,
  /\bbgm\b|背景音乐|背景音樂/i,
  /演奏版|演奏曲|器乐|器樂|轻音乐|輕音樂/,
  /白噪音|助眠|雨声|雨聲|海浪声|海浪聲/,
  /piano\s*(?:ver|version|instrumental)|guitar\s*(?:ver|version|instrumental)/i
]

const WEAK_INSTRUMENTAL_PATTERNS: RegExp[] = [
  /钢琴曲|钢琴版|钢琴演奏|吉他曲|吉他版|吉他演奏|古筝|古箏|二胡|竹笛|琵琶|小提琴|大提琴|萨克斯|八音盒|音乐盒/
]

/** 根据歌曲元信息判断是否大概率是纯音乐（不依赖网络）。 */
export function isInstrumentalTrack(
  track:
    | (Pick<Track, 'name' | 'album' | 'artist'> & {
        fileName?: string
        online?: Track['online'] | { name?: string; album?: string; artist?: string[] | string } | null
      })
    | null
    | undefined
): boolean {
  if (!track) return false
  const name = String(track.name || '').trim()
  const album = String(track.album || '').trim()
  const artists = Array.isArray(track.artist) ? track.artist.join(' ') : String(track.artist || '')
  const fileName = String(track.fileName || '')
    .replace(/\.(mp3|flac|m4a|aac|ogg|opus|wav|wma|ape|aiff|webm)$/i, '')
    .replace(/[_]+/g, ' ')
  const onlineInfo = (track.online || {}) as { name?: string; album?: string; artist?: string[] | string }
  const onlineName = String(onlineInfo.name || '')
  const onlineAlbum = String(onlineInfo.album || '')
  const onlineArtist = Array.isArray(onlineInfo.artist) ? onlineInfo.artist.join(' ') : String(onlineInfo.artist || '')
  const fullText = `${name} ${album} ${artists} ${fileName} ${onlineName} ${onlineAlbum} ${onlineArtist}`.trim()
  if (!fullText) return false
  if (STRONG_INSTRUMENTAL_PATTERNS.some((re) => re.test(fullText))) {
    // “伴奏”字样极高概率是纯音乐；其余强特征同样直接判定
    return true
  }
  // 仅出现乐器名时，排除明确带演唱/混音标记的普通歌曲，避免误判
  if (/(live|现场|演唱会|翻唱|cover|dj|remix|mix)/i.test(`${name} ${album} ${fileName}`)) return false
  return WEAK_INSTRUMENTAL_PATTERNS.some((re) => re.test(fullText))
}

/** 判断歌词接口返回的是否只是“纯音乐”占位文本。 */
export function isInstrumentalLyric(raw: string | null | undefined): boolean {
  const text = String(raw || '').trim()
  if (!text) return false
  // 去掉 LRC 时间标签后统计有效文本行
  const plain = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\[[^\]]*\]/g, '').trim())
    .filter(Boolean)
  if (plain.length > 2) return false
  const joined = plain.join(' ')
  return /纯音乐|純音樂|没有填词|沒有填詞|instrumental|请欣赏|請欣賞/i.test(joined)
}

export function isInstrumentalLyricResult(raw: string | null | undefined, tlyric?: string | null): boolean {
  return isInstrumentalLyric(raw) || isInstrumentalLyric(tlyric)
}
