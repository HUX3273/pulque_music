/**
 * 修复 UTF-8 文本被错误按 GBK/GB18030 解码后产生的乱码（例如「鎖那」→「閹?」类）。
 * 浏览器/Android WebView 原生带 GBK TextDecoder，这里惰性构建「GBK 字符 → 原始字节」反向表，
 * 把乱码还原为 GBK 字节后再按 UTF-8 严格解码，并用常用字评分避免误伤正常文本。
 */

let gbkCharToBytes: Map<string, number[]> | null = null

function getGbkCharToBytes(): Map<string, number[]> {
  if (gbkCharToBytes) return gbkCharToBytes
  const map = new Map<string, number[]>()
  try {
    const decoder = new TextDecoder('gbk', { fatal: false })
    for (let lead = 0x81; lead <= 0xfe; lead++) {
      for (let trail = 0x40; trail <= 0xfe; trail++) {
        if (trail === 0x7f) continue
        const ch = decoder.decode(new Uint8Array([lead, trail]))
        if (ch && ch !== '\uFFFD' && ch.length === 1 && !map.has(ch)) {
          map.set(ch, [lead, trail])
        }
      }
    }
  } catch {
    // 运行环境不支持 GBK 解码时退回空表，不影响正常文本
  }
  gbkCharToBytes = map
  return map
}

// 高频常用字 + 假名，用来区分「正常文本」与「乱码」
const COMMON_CHARS = new Set(
  (
    '的一是不了人我在有他这为之大来以个中上们到说国和地也子时道出而要于就下得可你年生自会那后能对着事其里所去行过家十用发天如然作方成者多日都三小军二无同么经法当起与好看学进种将还分此心前面又定见只主没公从' +
    '周杰伦林俊杰陈奕迅邓紫棋蔡依林孙燕姿王力宏薛之谦李荣浩毛不易华晨宇张杰五月天苏打绿田馥甄张惠妹梁静茹刘若英莫文蔚张学友郭富城黎明刘德华王菲那英刀郎许嵩汪苏泷徐良毛阿敏韩红孙楠' +
    '爱音乐歌曲专辑歌手作词作曲编曲演奏钢琴吉他纯器乐伴唱电影电视原声主题曲插曲片尾曲演唱合唱组合乐队乐团男声女声群星未知合集精选经典流行摇滚民谣电子说唱古风爵士蓝调灵魂轻快舒缓治愈' +
    '锁那鎌田铃木美乡秋叶原千本樱初音未来洛天依花泽香菜茅野爱衣早见沙织水濑祈内田真礼雨宫天高桥李依种田梨沙东山奈央悠木碧竹达彩奈佐仓绫音日高里菜小仓唯上坂堇南条爱乃新田惠海堀绘梨子' +
    '我爱你中国北京上海广州深圳杭州成都武汉南京西安重庆天津苏州长沙郑州东莞青岛沈阳宁波昆明福州无锡厦门南昌贵阳南宁海口兰州太原石家庄长春哈尔滨乌鲁木齐呼和浩特银川西宁拉萨' +
    'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをんアイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヲン'
  ).split('')
)

const KANA_RE = /[\u3040-\u30ff]/

function scoreNatural(text: string): number {
  if (!text) return 0
  let good = 0
  let total = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) || 0
    if (code <= 0x7f) {
      // 空格/标点不算分，字母数字算正常
      if (/[a-z0-9]/i.test(ch)) {
        good += 1
        total += 1
      }
      continue
    }
    total += 1
    if (COMMON_CHARS.has(ch) || KANA_RE.test(ch)) good += 1
  }
  if (!total) return 0
  // 假名/常用字占比高说明更像正常文本；出现极罕见扩展区字符扣分
  return good / total
}

function hasGoodScript(text: string): boolean {
  for (const ch of text) {
    const code = ch.codePointAt(0) || 0
    if (code >= 0x3040 && code <= 0x30ff) return true
    if (code >= 0x4e00 && code <= 0x9fff && COMMON_CHARS.has(ch)) return true
  }
  // 拉丁字母文本被误转的概率极低，仅当同时出现常用汉字/假名才认可
  return false
}

function tryRepairOnce(text: string, map: Map<string, number[]>): string | null {
  if (!text || /^[\x00-\x7f]*$/.test(text)) return null
  const bytes: number[] = []
  let hasTrailingWildcard = false
  const chars = Array.from(text)
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    const code = ch.codePointAt(0) || 0
    if (code <= 0x7f) {
      // GBK 解码失败时末尾可能出现 '?'，仅在最后一位且前面存在非 ASCII 字节时按残缺字节处理
      if (ch === '?' && i === chars.length - 1 && bytes.some((b) => b >= 0x80)) {
        hasTrailingWildcard = true
        continue
      }
      bytes.push(code)
      continue
    }
    if (ch === '\uFFFD' && i === chars.length - 1) {
      hasTrailingWildcard = true
      continue
    }
    const pair = map.get(ch)
    if (!pair) return null
    bytes.push(pair[0], pair[1])
  }
  const utf8Fatal = new TextDecoder('utf-8', { fatal: true })
  let candidate: string | null = null
  if (hasTrailingWildcard) {
    // UTF-8 中文/日文末字节通常是 0x80-0xBF 的续字节，尝试补齐被 GBK 解码器吞掉的最后一字节
    let bestScore = -1
    for (let tail = 0x80; tail <= 0xbf; tail++) {
      try {
        const decoded = utf8Fatal.decode(new Uint8Array([...bytes, tail]))
        if (!decoded || decoded.includes('\uFFFD') || !hasGoodScript(decoded)) continue
        const s = scoreNatural(decoded)
        if (s > bestScore) {
          bestScore = s
          candidate = decoded
        }
      } catch {
        // 不是合法的 UTF-8 结尾
      }
    }
    if (!candidate) return null
  } else {
    try {
      candidate = utf8Fatal.decode(new Uint8Array(bytes))
    } catch {
      return null
    }
  }
  if (!candidate || candidate === text || candidate.includes('\uFFFD')) return null
  if (candidate.length >= text.length) return null
  if (!hasGoodScript(candidate)) return null
  // 还原后必须明显更「像正常文本」
  if (scoreNatural(candidate) < scoreNatural(text) + 0.22) return null
  return candidate
}

/** 尝试把 UTF-8→GBK 乱码修复为原文；不是该类型乱码时原样返回。 */
export function repairMojibakeText(input: string | null | undefined): string {
  const source = String(input ?? '')
  if (!source.trim()) return source
  const map = getGbkCharToBytes()
  if (!map.size) return source
  let current = source
  for (let round = 0; round < 2; round++) {
    const fixed = tryRepairOnce(current, map)
    if (!fixed) break
    current = fixed
  }
  return current
}

/** 判断文本是否疑似编码乱码（用于触发本地曲库自动重扫修复）。 */
export function isLikelyMojibake(input: string | null | undefined): boolean {
  const source = String(input || '')
  if (!source || /^[\x00-\x7f]*$/.test(source)) return false
  return repairMojibakeText(source) !== source
}
