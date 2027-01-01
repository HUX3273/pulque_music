import type { Track } from './types';
import { toSimplified } from './tradSimp';

export type LocalCleanupReasonCode =
  | 'duplicate'
  | 'duplicate-keep'
  | 'preview'
  | 'low-bitrate'
  | 'small-file'
  | 'low-sample-rate'
  | 'corrupt'
  | 'whitelist';

export type LocalCleanupWhitelistInput = Iterable<string> | Record<string, unknown> | null | undefined;

export interface LocalCleanupOptions {
  /** 本地音乐体检白名单：只跳过低质/片段/损坏检测，查重仍然生效 */
  whitelist?: LocalCleanupWhitelistInput;
}

/** 白名单主键：优先使用本地曲目 id（持久化到 localCleanupWhitelist 的 key） */
export function localCleanupTrackKey(track: Pick<Track, 'id' | 'filePath'> | null | undefined): string {
  const id = String(track?.id || '').trim();
  if (id) return id;
  const path = String(track?.filePath || '').trim().replace(/\\/g, '/').toLowerCase();
  return path ? `path:${path}` : '';
}

export function buildLocalCleanupWhitelistSet(input: LocalCleanupWhitelistInput): Set<string> {
  const set = new Set<string>();
  if (!input) return set;
  if (typeof input === 'string') {
    const key = input.trim();
    if (key) set.add(key);
    return set;
  }
  if (typeof (input as Iterable<string>)[Symbol.iterator] === 'function') {
    for (const item of input as Iterable<string>) {
      const key = String(item || '').trim();
      if (key) set.add(key);
    }
    return set;
  }
  for (const key of Object.keys(input as Record<string, unknown>)) {
    const trimmed = String(key || '').trim();
    if (trimmed) set.add(trimmed);
  }
  return set;
}

export function isLocalCleanupWhitelisted(
  track: Pick<Track, 'id' | 'filePath' | 'source'> | null | undefined,
  whitelist: LocalCleanupWhitelistInput
): boolean {
  if (!track || track.source !== 'local') return false;
  if (whitelist instanceof Set && whitelist.size === 0) return false;
  const set = whitelist instanceof Set ? (whitelist as Set<string>) : buildLocalCleanupWhitelistSet(whitelist);
  if (!set.size) return false;
  const key = localCleanupTrackKey(track);
  if (key && set.has(key)) return true;
  if (String(track.id || '').trim() && set.has(String(track.id).trim())) return true;
  const path = String(track.filePath || '').trim();
  if (path && (set.has(path) || set.has(`path:${path.replace(/\\/g, '/').toLowerCase()}`))) return true;
  return false;
}

export interface LocalCleanupReason {
  code: LocalCleanupReasonCode;
  label: string;
  detail: string;
}

export interface LocalCleanupItem {
  key: string;
  track: Track;
  reasons: LocalCleanupReason[];
  suggestedDelete: boolean;
  duplicateOf?: string;
  groupSize?: number;
  qualityScore: number;
  qualityGrade?: string;
}

export interface LocalCleanupSummary {
  scanned: number;
  flagged: number;
  duplicates: number;
  previews: number;
  lowQuality: number;
  reclaimable: number;
  cleanScore: number;
  totalBytes: number;
}

export interface LocalCleanupReport {
  items: LocalCleanupItem[];
  summary: LocalCleanupSummary;
}

const LOSSY_FORMATS = /^(MP3|AAC|M4A|OGG|OPUS|WMA|WEBM|AMR|MID|M4B)$/i;
const LOSSLESS_FORMATS = /^(FLAC|ALAC|WAV|AIFF|AIF|APE|WV|WAVPACK|DSF|DFF|TAK|TTA)$/i;
const UNKNOWN_ARTISTS = new Set(['未知歌手', '未知艺术家', 'unknown', '<unknown>', 'va', '群星', '未知']);

/** 拉丁字母去重音：Walküre → walkure，避免日文假名/英文转写与变音符号导致同一歌手失配 */
function foldLatinDiacritics(input: string): string {
  return String(input || '').replace(/[À-ÖØ-öø-ÿĀ-ž]/g, (ch) =>
    ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  );
}

/** 归一化文本：全角转半角、小写、繁转简、去重音、去常见标点与空白 */
function norm(input: string): string {
  return toSimplified(
    foldLatinDiacritics(String(input || '').normalize('NFKC').toLowerCase())
  ).replace(/[\s\-_·・.,，。!！?？'"“”‘’()（）[\]【】《》<>/\\|:：;；~～〜&＆+＋]/g, '');
}

/** 歌手名拆分：支持 / & 、 , ; × × feat. 等合作标记；括号内别名（如 Walküre（ワルキューレ））会保留为独立歌手别名。 */
export function splitArtistNames(artists: string[]): string[] {
  const tokens: string[] = [];
  const addPart = (rawPart: string) => {
    const parts = String(rawPart || '')
      .normalize('NFKC')
      .split(/\s*(?:\/|&|＆|、|，|,|;|；|×|\+|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bx\b|\band\b|与|和)\s*/i);
    for (const part of parts) {
      const cleaned = norm(part);
      if (!cleaned || UNKNOWN_ARTISTS.has(cleaned)) continue;
      if (!tokens.includes(cleaned)) tokens.push(cleaned);
    }
  };
  for (const raw of artists || []) {
    const text = String(raw || '').normalize('NFKC');
    // 括号外主体
    addPart(text.replace(/[（(【\[][^()（）[\]【】]*[)）\]】]/g, ' '));
    // 括号内别名（跳过 feat./ft. 合作说明，避免把客串歌手误当主歌手）
    const innerRe = /[（(【\[]([^()（）[\]【】]*)[)）\]】]/g;
    let m: RegExpExecArray | null;
    while ((m = innerRe.exec(text)) !== null) {
      const inner = String(m[1] || '').trim();
      if (!inner || /^(?:feat\.?|ft\.?|featuring)\b/i.test(inner)) continue;
      addPart(inner);
    }
  }
  return tokens;
}

/** 判断两组歌手是否有交集（支持一人包含另一人别名/乐队后缀、括号别名、繁简与拉丁重音差异） */
export function artistsCompatible(a: string[] | undefined, b: string[] | undefined): boolean {
  const la = splitArtistNames(a || []);
  const lb = splitArtistNames(b || []);
  if (!la.length || !lb.length) return true;
  return la.some((x) =>
    lb.some((y) => x === y || (x.length >= 2 && y.length >= 2 && (x.includes(y) || y.includes(x))))
  );
}

/** 时长容差：短歌 4 秒起，随歌曲长度放宽到最多 12 秒 */
export function durationWithinTolerance(aMs?: number, bMs?: number): boolean {
  const a = Number(aMs || 0);
  const b = Number(bMs || 0);
  if (!a || !b) return true;
  const min = Math.min(a, b);
  const tolerance = Math.max(4000, Math.min(12000, min * 0.05));
  return Math.abs(a - b) <= tolerance;
}

const EDITION_RULES: Array<{ tag: string; re: RegExp }> = [
  { tag: 'live', re: /\blive\b|现场|演唱会|音乐节|unplugged/i },
  { tag: 'instrumental', re: /伴奏|伴唱|消音|卡拉ok|karaoke|off\s*vocal|纯音乐版|\binstrumental\b/i },
  { tag: 'remix', re: /remix|混音|\bdj\b|dj版|mashup|电音版/i },
  { tag: 'acoustic', re: /acoustic|不插电|吉他版|钢琴版|piano\s*版|piano\s*version/i },
  { tag: 'cover', re: /\bcover\b|翻唱/i },
  { tag: 'demo', re: /\bdemo\b|小样|试唱/i },
  { tag: 'spedup', re: /sped\s*up|加速版|变速版/i },
  { tag: 'slowed', re: /slowed|降速版|慢速版|慢放版/i },
  { tag: 'rerecord', re: /taylor'?s version|重录|2024版|2023版/i }
];

export interface TitleInfo {
  /** 归一化后的核心歌名 */
  base: string;
  /** 版本/演绎标记，如 live / remix / instrumental；不同版本不会被误合并 */
  edition: string;
  rawBase: string;
  /** 括号内译名/原名、连字符分隔的别名等候选歌名，用于识别跨语言/译名重复 */
  aliases: string[];
}

function cleanTitlePiece(input: string): string {
  let base = String(input || '').normalize('NFKC');
  base = base.replace(/\s*(?:\bfeat\.?|\bft\.?|\bfeaturing\b)\s+[^()（）[\]【】]*/gi, ' ');
  base = base
    .replace(
      /\b(?:live|remix|acoustic|instrumental|karaoke|demo|cover|sped\s*up|slowed|remaster(?:ed)?|version)\b/gi,
      ' '
    )
    .replace(
      /(?:现场版?|演唱会版?|伴奏版?|伴唱版?|纯音乐版?|消音版?|混音版?|dj版?|翻唱版?|吉他版?|钢琴版?|不插电版?|加速版?|降速版?|慢速版?|慢放版?|重制版?|重录版?|试听版?|片段版?|铃声版?|高潮版?)/g,
      ' '
    )
    // 常见音质/版本/宣传噪声后缀：无损版、完整版、高清版、官方版等，不该让同一首歌查不出重复
    .replace(
      /(?:无损音质版?|无损版?|无损音乐|高音质版?|高品音质版?|高品质版?|标准音质版?|流畅音质版?|超清版?|高清版?|杜比全景声版?|全景声版?|完整版?|正式版?|官方版?|原唱版?|原版|纯享版?|精选版?|珍藏版?|经典版?|热门版?|热歌版?|免费版?|歌词版?|动态歌词版?|带歌词版?|加长版|车载版?)/g,
      ' '
    )
    // 影视/节目 attribution 后缀：如「-电视剧片尾曲」「电影主题曲」「电视剧《xx》片尾曲」等，不属于歌名本身
    .replace(
      /(?:(?:电视剧|电影|影视剧|影视|动画|动漫|网剧|剧集|广播剧|游戏|综艺|纪录片)(?:版)?)?(?:片头曲|片尾曲|主题曲|主题歌|插曲|推广曲|宣传曲|概念曲|印象曲|角色歌|原声带|原声音乐)|\b(?:ost|ed|op)\b/gi,
      ' '
    )
    .replace(/\b(?:sq|hq|hires|hi-?res)\b/gi, ' ');
  return norm(base);
}

/** 从歌名/文件名提取核心歌名、别名与版本标记 */
export function getTitleInfo(rawName: string): TitleInfo {
  let text = String(rawName || '').normalize('NFKC').trim();
  // 去音频扩展名
  text = text.replace(/\.(?:mp3|flac|m4a|aac|ogg|opus|wav|wma|ape|aiff?|webm|dsf|dff)$/i, '');
  // 去开头音轨编号：01. / 01 - / 01_
  text = text.replace(/^\s*\d{1,3}\s*[._\-、)]\s*(?=\S)/, '');

  const editions = new Set<string>();
  for (const rule of EDITION_RULES) {
    if (rule.re.test(text)) editions.add(rule.tag);
  }

  // 去掉复制文件后缀：(1)、(2)、副本、copy、复件
  text = text.replace(/[（(\[【]\s*(?:\d{1,2}|副本|复件|copy(?:\s*\d+)?)\s*[)）\]】]/gi, ' ');
  text = text.replace(/\s*[-_—–]\s*(?:副本|复件|copy)(?:\s*\d+)?\s*$/gi, ' ');
  // 去掉尾部重复下载编号：如「爱如潮水-8」「爱如潮水_3」「晴天 - 12」（仅分隔符+短数字，避免误伤歌名本身）
  text = text.replace(/\s*[-_—–~]\s*\d{1,3}\s*(?=$|[（(\[【])/g, ' ');

  // 去合作艺人标记（feat. / ft. / featuring ...），直到括号/结尾
  text = text.replace(/\s*(?:\bfeat\.?|\bft\.?|\bfeaturing\b)\s+[^()（）[\]【】]*/gi, ' ');

  // 括号里可能是译名/原名（如「破滅の純情 (破灭的纯情)」），先提取为别名再从主歌名中移除
  const aliases: string[] = [];
  // 书名号在歌名里通常是影视剧/节目名（如「幸福不是情歌-《两个爸爸》电视剧片尾曲」），先单独剥离，
  // 这样外层的「（电视剧《...》片尾曲）」也能被后续括号规则完整识别，不会残留说明文字
  let outsideText = text.replace(/《([^《》]*)》/g, (_match, inner: string) => {
    const alias = cleanTitlePiece(inner);
    if (alias && alias.length >= 2) aliases.push(alias);
    return ' ';
  });
  outsideText = outsideText.replace(
    /[（(\[【{]([^()（）[\]【】{}]*)[)）\]】}]/g,
    (_match, inner: string) => {
      const alias = cleanTitlePiece(inner);
      if (alias && alias.length >= 2) aliases.push(alias);
      return ' ';
    }
  );
  // 波浪号包起来的副标题/版本说明（如「風は予告なく吹く ~Freyja Solo~」）同样是别名，不能干扰主歌名匹配
  outsideText = outsideText.replace(/[~～〜]([^~～〜]{1,60})[~～〜]/g, (_match, inner: string) => {
    const alias = cleanTitlePiece(inner);
    if (alias && alias.length >= 2) aliases.push(alias);
    return ' ';
  });

  // 连字符/斜杠分隔的译名或副标题也作为候选别名（如「破滅の純情 - 破灭的纯情」）
  const base = cleanTitlePiece(outsideText);
  for (const segment of outsideText.split(/\s+[-–—]\s+|\s*[\/|｜]\s*/)) {
    const alias = cleanTitlePiece(segment);
    if (alias && alias.length >= 2) aliases.push(alias);
  }
  // 「歌名-《电视剧》片尾曲」「歌名-电影主题曲」等无空格连字符 + 影视说明：
  // 把连字符前的歌名单独提取为主歌名候选（仅后缀含影视/节目说明时拆分，避免误拆英文连字符歌名）
  const mediaTailMatch = outsideText.match(/^(.{2,}?)\s*[-–—]\s*(.+)$/);
  if (
    mediaTailMatch &&
    /(?:片头曲|片尾曲|主题曲|主题歌|插曲|推广曲|宣传曲|概念曲|印象曲|原声|ost|电视剧|电影|影视|动画|动漫|网剧|剧集|广播剧|游戏|综艺|纪录片)/i.test(
      mediaTailMatch[2]
    )
  ) {
    const prefixAlias = cleanTitlePiece(mediaTailMatch[1]);
    if (prefixAlias && prefixAlias.length >= 2) aliases.push(prefixAlias);
  }

  const rawBase = base || norm(text);
  const uniqueAliases = [...new Set(aliases)].filter((a) => a && a !== rawBase);
  return { base: rawBase, edition: [...editions].sort().join('+'), rawBase, aliases: uniqueAliases };
}

/** 从标题中剥离歌手名（解决「晴天 周杰伦」「周杰伦-晴天」等标题多带歌手名导致查重漏检） */
function stripArtistNoiseFromTitle(variant: string, artists?: string[]): string[] {
  const out: string[] = [];
  const tokens = splitArtistNames(artists || []).filter((t) => t.length >= 2);
  if (!tokens.length) return out;
  // 歌手名可能彼此包含，优先剥离更长的名字
  tokens.sort((a, b) => b.length - a.length);
  for (const artist of tokens) {
    let remaining = variant;
    // 允许歌手名出现在开头/结尾/中间任意位置，但剥离后必须仍保留至少 2 个字的核心歌名
    if (remaining.includes(artist) && remaining.length - artist.length >= 2) {
      remaining = remaining.split(artist).join('');
    }
    if (remaining && remaining !== variant && remaining.length >= 2) out.push(remaining);
  }
  return out;
}

/** 获取某首歌的可比较歌名变体：核心歌名 + 括号/连字符别名 + 剔除标题内歌手名后的歌名 */
function titleVariantsForCompare(rawName: string, artists?: string[]): { edition: string; variants: string[] } {
  const info = getTitleInfo(rawName);
  const variants = new Set<string>();
  for (const v of [info.base, ...info.aliases]) {
    if (v) variants.add(v);
  }
  for (const v of [...variants]) {
    for (const stripped of stripArtistNoiseFromTitle(v, artists)) variants.add(stripped);
  }
  variants.delete('');
  return { edition: info.edition, variants: [...variants] };
}

/** 歌名查重桶键：精确桶 + 双字模糊锚点桶（标题多几个字时也能召回候选，再交给歌手/时长校验） */
export function getTitleLookupKeys(rawName: string, artists?: string[]): string[] {
  const { edition, variants } = titleVariantsForCompare(rawName, artists);
  if (!variants.length) return [];
  const keys = new Set<string>();
  for (const variant of variants) {
    keys.add(`${variant}|${edition}`);
    if (variant.length >= 2) {
      // 一字标题无法生成二元组；两字及以上生成所有相邻二元组作为模糊候选召回键
      const grams = Math.min(variant.length - 1, 12);
      for (let i = 0; i < grams; i++) {
        const gram = variant.slice(i, i + 2);
        if (gram.length === 2) keys.add(`~${gram}|${edition}`);
      }
    }
  }
  return [...keys];
}

/** 两个歌名是否属于同一首歌（同版本、同核心歌名或互为括号译名/别名；支持标题内夹带歌手名/音质噪声） */
export function titlesCompatible(a: string, b: string, artistsA?: string[], artistsB?: string[]): boolean {
  const va = titleVariantsForCompare(a, artistsA);
  const vb = titleVariantsForCompare(b, artistsB);
  if (!va.variants.length || !vb.variants.length) return false;
  // 版本标记必须一致：现场版/伴奏/Remix 等不会被误当原版
  if (va.edition !== vb.edition) return false;
  const aKeys = new Set(va.variants);
  return vb.variants.some((key) => aKeys.has(key));
}

/**
 * 受控包含式歌名匹配：一个歌名是另一个歌名的子串时也认为可比较
 * （例如「幸福不是情歌」与「幸福不是情歌-《两个爸爸》电视剧片尾曲」）。
 * 必须同版本；多余部分为纯影视/版本说明词时直接放行，否则限制长度，调用方还需用歌手与时长做二次确认。
 */
const DECORATIVE_TITLE_EXTRA_RE =
  /^(?:(?:电视剧|电影|影视|动画|动漫|网剧|剧集|广播剧|游戏|综艺|纪录片|主题曲|主题歌|片头曲|片尾曲|插曲|推广曲|宣传曲|概念曲|印象曲|角色歌|原声带|原声音乐|原声|ost|ed|op|完整版|无损音质版|无损版|高音质版|高品质版|高清版|超清版|官方版|正式版|原唱版|纯享版|歌词版|动态歌词|伴奏|现场|版|版本|主题|歌曲|曲))+$/i

export function titlesFuzzyCompatible(a: string, b: string, artistsA?: string[], artistsB?: string[]): boolean {
  const va = titleVariantsForCompare(a, artistsA);
  const vb = titleVariantsForCompare(b, artistsB);
  if (!va.variants.length || !vb.variants.length) return false;
  if (va.edition !== vb.edition) return false;
  for (const x of va.variants) {
    for (const y of vb.variants) {
      if (x === y) return true;
      const shorter = x.length <= y.length ? x : y;
      const longer = x.length <= y.length ? y : x;
      if (shorter.length < 2) continue;
      if (!longer.includes(shorter)) continue;
      const extra = longer.length - shorter.length;
      if (extra <= 0) continue;
      // 多出来的只是影视剧/音质/版本说明（如「电视剧片尾曲」）时，即使说明较长也应视为同一首歌
      const extraText = longer.replace(shorter, '');
      if (DECORATIVE_TITLE_EXTRA_RE.test(extraText)) return true;
      // 其他多余部分最多 6 个字，且不超过短标题长度的 60%（最少 4 字），避免「晴天」误吞「晴天娃娃」类不同歌名
      if (extra > 6 || extra > Math.max(4, Math.ceil(shorter.length * 0.6))) continue;
      return true;
    }
  }
  return false;
}

/** 综合歌名匹配（精确变体或受控包含），供下载/播放跨源匹配复用 */
export function trackTitlesMatch(a: string, b: string, artistsA?: string[], artistsB?: string[]): boolean {
  return titlesCompatible(a, b, artistsA, artistsB) || titlesFuzzyCompatible(a, b, artistsA, artistsB);
}

export function shouldUseLossless(track: Track): boolean {
  const fmt = String(track.format || '').toUpperCase();
  return Boolean(track.lossless || LOSSLESS_FORMATS.test(fmt));
}

/** 估算有效码率（bps）：优先元数据，其次由文件大小/时长推算 */
export function effectiveBitrate(track: Track): number {
  if (shouldUseLossless(track)) return Math.max(Number(track.bitrate || 0), 1411200);
  const bitrate = Number(track.bitrate || 0);
  if (bitrate > 0) return bitrate;
  const size = Number(track.size || 0);
  const duration = Number(track.duration || 0);
  if (size > 0 && duration > 1000) return Math.max(0, (size * 8) / (duration / 1000));
  return 0;
}

export function isLossyFormat(track: Track): boolean {
  if (shouldUseLossless(track)) return false;
  const fmt = String(track.format || '').toUpperCase();
  if (!fmt) return !track.lossless;
  return LOSSY_FORMATS.test(fmt) || !LOSSLESS_FORMATS.test(fmt);
}

export function localTrackQualityScore(track: Track): number {
  let score = 0;
  const lossless = shouldUseLossless(track);
  const bitrate = effectiveBitrate(track);
  const sampleRate = Number(track.sampleRate || 0);

  if (lossless) {
    score += 40000;
    // Hi-Res 采样率加成
    if (sampleRate > 48000) score += Math.min(6000, ((sampleRate - 48000) / 1000) * 240);
    else if (sampleRate > 0) score += (sampleRate / 44100) * 800;
    // 无损格式优先级：FLAC/ALAC/WAV 等稍微区分
    const fmt = String(track.format || '').toUpperCase();
    if (fmt === 'FLAC' || fmt === 'ALAC' || fmt === 'WAV' || fmt === 'AIFF' || fmt === 'APE') score += 600;
  } else {
    score += Math.min(20000, (bitrate / 1000) * 80);
    if (sampleRate > 0) score += Math.min(1600, (sampleRate / 44100) * 600);
  }
  if (track.size && track.size > 0) score += Math.min(400, (track.size / 1024 / 1024) * 2);
  if (track.metaVerified) score += 80;
  if (track.pic) score += 30;
  // 完整歌曲相对片段略优先
  if (track.duration && track.duration > 70000) score += 40;
  return score;
}

export interface QualityGrade {
  label: string;
  level: 'hires' | 'lossless' | 'high' | 'standard' | 'low';
}

export function localTrackQualityGrade(track: Track): QualityGrade {
  const lossless = shouldUseLossless(track);
  const sampleRate = Number(track.sampleRate || 0);
  const bitrate = effectiveBitrate(track);
  if (lossless) {
    if (sampleRate > 48000) return { label: 'Hi-Res', level: 'hires' };
    return { label: track.format ? String(track.format).toUpperCase() : '无损', level: 'lossless' };
  }
  if (bitrate >= 256000) return { label: `${Math.round(bitrate / 1000)}K`, level: 'high' };
  if (bitrate >= 128000) return { label: `${Math.round(bitrate / 1000)}K`, level: 'standard' };
  if (bitrate > 0) return { label: `${Math.round(bitrate / 1000)}K`, level: 'low' };
  return { label: String(track.format || '音频').toUpperCase(), level: 'standard' };
}

function qualityLabel(track: Track): string {
  const grade = localTrackQualityGrade(track);
  if (grade.level === 'hires') {
    return `${grade.label} 超清母带${track.sampleRate ? `（${Math.round(track.sampleRate / 100) / 10} kHz）` : ''}`;
  }
  if (grade.level === 'lossless') return `${grade.label} 无损`;
  const bitrate = effectiveBitrate(track);
  if (bitrate > 0) return `${track.format || '音频'} ${Math.round(bitrate / 1000)} kbps`;
  return track.format || '音频';
}

function formatSize(bytes?: number): string {
  const v = Number(bytes || 0);
  if (v <= 0) return '0 B';
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(0)} KB`;
  return `${(v / 1024 / 1024).toFixed(1)} MB`;
}

function formatDuration(ms?: number): string {
  const total = Math.max(0, Math.round((ms || 0) / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

const TRIAL_PATTERN =
  /试听|片段|预览|preview|sample|trial|铃声|ringtone|剪辑|高潮版|试听版|广告|snippet|teaser|\b30s\b|\b60s\b/i;

/** 规范化本地文件路径，便于发现重复扫描的同一文件 */
function pathKey(track: Track): string {
  return String(track.filePath || '').trim().replace(/\\/g, '/').toLowerCase();
}

function fileNameKey(track: Track): string {
  return String(track.fileName || '').trim().toLowerCase();
}

function samePhysicalFile(a: Track, b: Track): boolean {
  const pa = pathKey(a);
  const pb = pathKey(b);
  if (pa && pb && pa === pb) return true;
  const fa = fileNameKey(a);
  const fb = fileNameKey(b);
  if (fa && fb && fa === fb) {
    // 同名文件需时长或体积接近，避免不同文件夹里同名但不同的歌被误判
    const durationOk = durationWithinTolerance(a.duration, b.duration);
    const sizeOk = Boolean(a.size && b.size && a.size === b.size);
    if (durationOk && (sizeOk || (a.duration && b.duration))) return true;
  }
  return false;
}

/** 本地曲目是否重复：同文件，或同歌名（同版本）+ 兼容歌手 + 兼容时长 */
export function areLocalTracksDuplicate(a: Track, b: Track): boolean {
  if (!a || !b) return false;
  if (samePhysicalFile(a, b)) return true;
  if (!artistsCompatible(a.artist, b.artist)) return false;
  if (!durationWithinTolerance(a.duration, b.duration)) return false;
  const exactTitle = titlesCompatible(a.name, b.name, a.artist, b.artist);
  if (!exactTitle) {
    if (!titlesFuzzyCompatible(a.name, b.name, a.artist, b.artist)) return false;
    // 标题包含式模糊匹配额外要求双方时长都已知且接近，允许同一录音在影视原声/精选集中的几秒片头片尾差异
    if (!a.duration || !b.duration) return false;
    const fuzzyTolerance = Math.max(4000, Math.min(10000, Math.min(a.duration, b.duration) * 0.04));
    if (Math.abs(a.duration - b.duration) > fuzzyTolerance) return false;
  }
  // 专辑不同不直接否定：同一首歌在单曲、影视原声带、精选集中的条目时长可能相差几秒；
  // 明显时长差异已在上面 durationWithinTolerance 中拒绝。
  return true;
}

/**
 * 复用本地音乐查重规则为任意曲目列表（歌单/收藏等）查找重复项：
 * 保留每组重复中的第一首，返回其余重复项在列表中的下标。
 */
export interface DuplicateTrackScanOptions {
  /**
   * 同组重复中优先保留该曲目的判定/权重（数值越大越优先；true 视作 1）。
   * 例如：本地实际文件优先于仅匹配到本地资源的在线条目，两者又优先于无本地资源的条目。
   */
  preferKeep?: (track: Track, index: number) => boolean | number;
}

/**
 * 复用本地音乐查重规则为任意曲目列表（歌单/收藏等）查找重复项：
 * 默认保留每组重复中的第一首；传入 preferKeep 时优先保留符合条件的曲目（同组同等条件下仍保留靠前者）。
 * 返回需要移除的重复项在列表中的下标（升序）。
 */
export function findDuplicateTrackIndices(tracks: Track[], options: DuplicateTrackScanOptions = {}): number[] {
  const list = tracks || [];
  const priorities = options.preferKeep
    ? list.map((t, i) => {
        if (!t) return 0;
        const value = options.preferKeep!(t, i);
        return typeof value === 'number' ? value : value ? 1 : 0;
      })
    : null;
  const duplicateIndices = new Set<number>();
  const clusterByExactId = new Map<string, number>();
  const clusters: Track[][] = [];
  const keepIndexByCluster: number[] = [];
  const titleBuckets = new Map<string, number[]>();
  for (let index = 0; index < list.length; index++) {
    const track = list[index];
    if (!track) continue;
    let clusterIndex = -1;
    const exactId = track.id != null ? `${track.source || ''}:${String(track.id)}` : '';
    if (exactId && clusterByExactId.has(exactId)) clusterIndex = clusterByExactId.get(exactId) as number;
    const lookupKeys = getTitleLookupKeys(track.name || '', track.artist || []);
    if (clusterIndex < 0) {
      for (const bucketKey of lookupKeys) {
        const candidates = titleBuckets.get(bucketKey) || [];
        for (const ci of candidates) {
          if (clusters[ci].some((member) => areLocalTracksDuplicate(member, track))) {
            clusterIndex = ci;
            break;
          }
        }
        if (clusterIndex >= 0) break;
      }
    }
    if (clusterIndex < 0) {
      clusterIndex = clusters.length;
      clusters.push([track]);
      keepIndexByCluster.push(index);
    } else {
      clusters[clusterIndex].push(track);
      const currentKeep = keepIndexByCluster[clusterIndex];
      if (priorities && priorities[index] > priorities[currentKeep]) {
        duplicateIndices.add(currentKeep);
        keepIndexByCluster[clusterIndex] = index;
      } else {
        duplicateIndices.add(index);
      }
    }
    for (const bucketKey of lookupKeys) {
      const bucket = titleBuckets.get(bucketKey);
      if (bucket) {
        if (!bucket.includes(clusterIndex)) bucket.push(clusterIndex);
      } else {
        titleBuckets.set(bucketKey, [clusterIndex]);
      }
    }
    if (exactId) clusterByExactId.set(exactId, clusterIndex);
  }
  return Array.from(duplicateIndices).sort((a, b) => a - b);
}

export interface DuplicateCleanupMember {
  index: number;
  track: Track;
}

export interface DuplicateCleanupGroup {
  keep: DuplicateCleanupMember;
  duplicates: DuplicateCleanupMember[];
}

export interface DuplicateCleanupPlan {
  /** 去重后建议保留的曲目下标（按原列表顺序） */
  keepIndices: number[];
  /** 所有检测到的重复曲目下标（按原列表顺序） */
  duplicateIndices: number[];
  /** 按“保留项 + 待移除重复项”分组，供确认弹层展示；与 findDuplicateTrackIndices 使用同一套本地查重规则 */
  groups: DuplicateCleanupGroup[];
  scanned: number;
}

/**
 * 生成可供界面预览、勾选确认的重复歌曲清理方案。
 * 收藏、歌单等所有“清除重复歌曲”入口都复用本地音乐体检查重规则（areLocalTracksDuplicate），
 * 与本地页 analyzeLocalTracks 保持同一判定口径。
 */
export function buildDuplicateCleanupPlan(
  tracks: Track[],
  options: DuplicateTrackScanOptions = {}
): DuplicateCleanupPlan {
  const list = tracks || [];
  const duplicateIndices = new Set(findDuplicateTrackIndices(list, options));
  const keepIndices = list
    .map((_, index) => index)
    .filter((index) => Boolean(list[index]) && !duplicateIndices.has(index));
  const groupsByKeep = new Map<number, DuplicateCleanupGroup>();
  for (const index of Array.from(duplicateIndices).sort((a, b) => a - b)) {
    const track = list[index];
    if (!track) continue;
    let keepIndex = keepIndices.find((candidate) => list[candidate] && areLocalTracksDuplicate(list[candidate], track));
    if (keepIndex === undefined) {
      // 兜底：极少数情况下聚类保留项被后续更高优先级项替换，仍从非重复项中找兼容项用于展示
      keepIndex = list.findIndex(
        (candidate, candidateIndex) =>
          candidateIndex !== index &&
          candidate &&
          areLocalTracksDuplicate(candidate, track)
      );
    }
    if (keepIndex === undefined || keepIndex < 0) continue;
    let group = groupsByKeep.get(keepIndex);
    if (!group) {
      group = { keep: { index: keepIndex, track: list[keepIndex] }, duplicates: [] };
      groupsByKeep.set(keepIndex, group);
    }
    group.duplicates.push({ index, track });
  }
  const groups = Array.from(groupsByKeep.values()).sort((a, b) => a.keep.index - b.keep.index);
  return {
    keepIndices: groups.map((group) => group.keep.index).sort((a, b) => a - b),
    duplicateIndices: groups.flatMap((group) => group.duplicates.map((item) => item.index)).sort((a, b) => a - b),
    groups,
    scanned: list.length
  };
}

function addReason(
  reasonsMap: Map<string, LocalCleanupReason[]>,
  suggested: Map<string, boolean>,
  key: string,
  reason: LocalCleanupReason,
  suggestDelete: boolean
): void {
  const list = reasonsMap.get(key) || [];
  if (!list.some((r) => r.code === reason.code && r.detail === reason.detail)) list.push(reason);
  reasonsMap.set(key, list);
  if (suggestDelete) suggested.set(key, true);
  else if (!suggested.has(key)) suggested.set(key, false);
}

function compareQuality(a: Track, b: Track): number {
  const scoreDiff = localTrackQualityScore(b) - localTrackQualityScore(a);
  if (scoreDiff !== 0) return scoreDiff;
  const bitrateDiff = effectiveBitrate(b) - effectiveBitrate(a);
  if (bitrateDiff !== 0) return bitrateDiff;
  const sizeDiff = (b.size || 0) - (a.size || 0);
  if (sizeDiff !== 0) return sizeDiff;
  return (b.metaVerified ? 1 : 0) - (a.metaVerified ? 1 : 0);
}

export function analyzeLocalTracks(tracks: Track[], options: LocalCleanupOptions = {}): LocalCleanupReport {
  const whitelistSet = buildLocalCleanupWhitelistSet(options.whitelist);
  const locals = (tracks || []).filter((t) => t && t.source === 'local');
  const reasonsMap = new Map<string, LocalCleanupReason[]>();
  const suggested = new Map<string, boolean>();
  const duplicateOf = new Map<string, string>();
  const groupSizeMap = new Map<string, number>();
  const scores = new Map<string, number>();

  const keyOf = (t: Track) => `${t.source}:${t.id}`;
  for (const t of locals) scores.set(keyOf(t), localTrackQualityScore(t));

  // 重复聚类：按核心歌名 + 版本分桶，桶内再用歌手/时长/文件路径做兼容性聚类
  interface Cluster {
    members: Track[];
  }
  const clusters: Cluster[] = [];
  const buckets = new Map<string, number[]>();
  const pathToCluster = new Map<string, number>();

  for (const track of locals) {
    const lookupKeys = getTitleLookupKeys(track.name, track.artist || []);
    let clusterIndex = -1;
    const pKey = pathKey(track);
    if (pKey && pathToCluster.has(pKey)) clusterIndex = pathToCluster.get(pKey) as number;
    if (clusterIndex < 0) {
      for (const bucketKey of lookupKeys) {
        const candidates = buckets.get(bucketKey) || [];
        for (const ci of candidates) {
          if (clusters[ci].members.some((member) => areLocalTracksDuplicate(member, track))) {
            clusterIndex = ci;
            break;
          }
        }
        if (clusterIndex >= 0) break;
      }
    }
    if (clusterIndex < 0) {
      clusters.push({ members: [track] });
      clusterIndex = clusters.length - 1;
    } else {
      clusters[clusterIndex].members.push(track);
    }
    for (const bucketKey of lookupKeys) {
      const list = buckets.get(bucketKey);
      if (list) {
        if (!list.includes(clusterIndex)) list.push(clusterIndex);
      } else {
        buckets.set(bucketKey, [clusterIndex]);
      }
    }
    if (pKey) pathToCluster.set(pKey, clusterIndex);
  }

  for (const cluster of clusters) {
    const members = cluster.members;
    if (members.length < 2) continue;
    const sorted = [...members].sort(compareQuality);
    const keep = sorted[0];
    const keepKey = keyOf(keep);
    const totalSize = members.reduce((sum, t) => sum + (t.size || 0), 0);
    groupSizeMap.set(keepKey, members.length);
    addReason(
      reasonsMap,
      suggested,
      keepKey,
      {
        code: 'duplicate-keep',
        label: '重复组 · 建议保留',
        detail: `同组共 ${members.length} 个文件（共 ${formatSize(totalSize)}），此版本音质最佳（${qualityLabel(keep)}）`
      },
      false
    );
    for (const other of sorted.slice(1)) {
      const otherKey = keyOf(other);
      const sameFile = samePhysicalFile(keep, other);
      groupSizeMap.set(otherKey, members.length);
      duplicateOf.set(otherKey, keep.name);
      const sizeNote = other.size ? `，可释放 ${formatSize(other.size)}` : '';
      addReason(
        reasonsMap,
        suggested,
        otherKey,
        {
          code: 'duplicate',
          label: sameFile ? '重复文件（同一文件）' : '重复文件',
          detail: sameFile
            ? `与「${keep.name}」指向同一音频文件${sizeNote}`
            : `与「${keep.name}」同歌名同版本/歌手，保留 ${qualityLabel(keep)} 版本（${formatSize(keep.size)}）${sizeNote}`
        },
        true
      );
    }
  }

  // 试听片段 / 低质 / 损坏检测；白名单曲目跳过这些质量检测，但仍保留上方查重结果
  for (const t of locals) {
    if (whitelistSet.size && isLocalCleanupWhitelisted(t, whitelistSet)) continue;
    const key = keyOf(t);
    const nameText = `${t.name || ''} ${t.fileName || ''} ${t.album || ''}`;
    const hasTrialKeyword = TRIAL_PATTERN.test(nameText);
    const duration = Number(t.duration || 0);
    const shortDuration = duration > 0 && duration <= 65_000;
    const ultraShort = duration > 0 && duration <= 15_000;
    const isPreview = hasTrialKeyword || shortDuration;
    if (isPreview) {
      const parts: string[] = [];
      if (ultraShort) parts.push(`时长仅 ${formatDuration(duration)}，极短`);
      else if (shortDuration) parts.push(`时长仅 ${formatDuration(duration)}`);
      if (hasTrialKeyword) parts.push('标题/文件名含试听、片段或铃声特征');
      addReason(
        reasonsMap,
        suggested,
        key,
        {
          code: 'preview',
          label: '疑似试听/片段',
          detail: `${parts.join('，')}，可能不是完整歌曲`
        },
        true
      );
    }

    // 无法读取时长且文件异常小：疑似损坏或未扫描完整（仅提示，不建议一键删除）
    if ((!duration || duration <= 0) && t.size && t.size > 0 && t.size < 200_000) {
      addReason(
        reasonsMap,
        suggested,
        key,
        {
          code: 'corrupt',
          label: '疑似损坏/不完整',
          detail: `无法读取时长且仅 ${formatSize(t.size)}，建议试听后手动处理`
        },
        false
      );
    }

    if (isLossyFormat(t)) {
      const bitrate = effectiveBitrate(t);
      const estimated = !(Number(t.bitrate || 0) > 0);
      if (bitrate > 0 && bitrate < 128_000) {
        addReason(
          reasonsMap,
          suggested,
          key,
          {
            code: 'low-bitrate',
            label: bitrate < 64_000 ? '极低码率' : '低码率',
            detail: `${estimated ? '约 ' : ''}${Math.round(bitrate / 1000)} kbps${estimated ? '（按文件体积估算）' : ''}，低于 128 kbps 标准音质`
          },
          true
        );
      }
      const sampleRate = Number(t.sampleRate || 0);
      if (sampleRate > 0 && sampleRate < 32_000) {
        addReason(
          reasonsMap,
          suggested,
          key,
          {
            code: 'low-sample-rate',
            label: '低采样率',
            detail: `${Math.round(sampleRate / 100) / 10} kHz，低于 32 kHz，高频细节损失明显`
          },
          true
        );
      }
      if (!isPreview && duration > 0 && t.size && t.size > 0 && t.size < 1_200_000) {
        addReason(
          reasonsMap,
          suggested,
          key,
          {
            code: 'small-file',
            label: '文件体积偏小',
            detail: `仅 ${formatSize(t.size)}，可能是低音质或短片段`
          },
          true
        );
      }
    }
  }

  const items: LocalCleanupItem[] = [];
  for (const t of locals) {
    const key = keyOf(t);
    const reasons = reasonsMap.get(key);
    if (!reasons || !reasons.length) continue;
    items.push({
      key,
      track: t,
      reasons,
      suggestedDelete: Boolean(suggested.get(key)),
      duplicateOf: duplicateOf.get(key),
      groupSize: groupSizeMap.get(key),
      qualityScore: scores.get(key) || 0,
      qualityGrade: localTrackQualityGrade(t).label
    });
  }

  const severity = (item: LocalCleanupItem): number => {
    const codes = item.reasons.map((r) => r.code);
    if (codes.includes('preview') || codes.includes('corrupt')) return 0;
    if (codes.includes('duplicate')) return 1;
    if (codes.includes('low-bitrate') || codes.includes('low-sample-rate')) return 2;
    return 3;
  };

  items.sort((a, b) => {
    if (a.suggestedDelete !== b.suggestedDelete) return a.suggestedDelete ? -1 : 1;
    const sev = severity(a) - severity(b);
    if (sev !== 0) return sev;
    const sizeDiff = (b.track.size || 0) - (a.track.size || 0);
    if (sizeDiff !== 0) return sizeDiff;
    return (a.track.name || '').localeCompare(b.track.name || '', 'zh-CN');
  });

  const deleteItems = items.filter((i) => i.suggestedDelete);
  const totalBytes = locals.reduce((sum, t) => sum + (t.size || 0), 0);
  const reclaimable = deleteItems.reduce((sum, i) => sum + (i.track.size || 0), 0);
  const wastePenalty = totalBytes > 0 ? (reclaimable / totalBytes) * 60 : 0;
  const flaggedPenalty = locals.length > 0 ? Math.min(30, (deleteItems.length / locals.length) * 30) : 0;
  const cleanScore = locals.length
    ? Math.max(0, Math.min(100, Math.round(100 - wastePenalty - flaggedPenalty)))
    : 100;

  const summary: LocalCleanupSummary = {
    scanned: locals.length,
    flagged: deleteItems.length,
    duplicates: deleteItems.filter((i) => i.reasons.some((r) => r.code === 'duplicate')).length,
    previews: items.filter((i) => i.reasons.some((r) => r.code === 'preview')).length,
    lowQuality: deleteItems.filter((i) =>
      i.reasons.some((r) => r.code === 'low-bitrate' || r.code === 'small-file' || r.code === 'low-sample-rate')
    ).length,
    reclaimable,
    cleanScore,
    totalBytes
  };

  return { items, summary };
}
