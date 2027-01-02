export type MusicSource = 'netease' | 'joox' | 'flac' | 'musicfree' | 'local';
export type ApiSource = 'all' | 'netease' | 'joox' | 'flac' | 'musicfree';
export type PlayMode = 'order' | 'repeat-all' | 'repeat-one' | 'shuffle';
export type DownloadQuality = 128 | 192 | 320 | 740 | 999;
export type DownloadStatus =
  | 'queued'
  | 'resolving'
  | 'downloading'
  | 'paused'
  | 'processing'
  | 'completed'
  | 'error';

export interface TrackSourceRef {
  source: MusicSource;
  id: string;
  lyric_id?: string;
  url_id?: string;
  pic?: string | null;
  flacTime?: number;
  flacSign?: string;
  flacPlatform?: string;
  flacSize?: number;
  /** MusicFree 聚合音源平台标识：云端同步的本地收藏在新端还原下载来源时需要 */
  mfPlatform?: string;
  mfId?: string;
  /** MusicFree 插件解析直链所需的原始曲目字段精简快照 */
  sourceRaw?: Record<string, unknown>;
}

/** 曲目绑定的自建云端曲库资源（跨端稳定身份，不包含设备私有路径） */
export interface CloudMusicRef {
  entryId: string;
  contentHash: string;
  /** 跨端稳定的本地同步身份（上传时固化，避免元数据微调导致收藏键漂移） */
  syncId?: string;
}

export interface CloudMusicEntry {
  /** 内容寻址条目 ID：cm_<contentHash 前 24 位> */
  id: string;
  contentHash: string;
  /** 相对账号目录的对象路径：music/objects/<contentHash>.pqm */
  objectPath: string;
  enc: {
    alg: 'AES-256-GCM';
    /** 账号主密钥（由同步口令派生）包裹后的内容密钥（base64） */
    keyWrapped: string;
    keyIv: string;
    /** AES-GCM 12 字节随机 IV（base64） */
    iv: string;
    plainSize: number;
    encSize: number;
  };
  name: string;
  artist: string[];
  album: string;
  duration?: number;
  format?: string;
  bitrate?: number;
  sampleRate?: number;
  lossless?: boolean;
  size: number;
  pic?: string | null;
  cover?: SyncCoverBlobRef;
  fileName?: string;
  /** 上传时固化的稳定同步身份（localSyncId 算法，绑定 cloud 后 localSyncId 直接返回它） */
  syncId: string;
  /** 逻辑身份 / 换源键 / 在线来源引用 / 旧本地身份等别名，供 O(1) 匹配 */
  aliases?: string[];
  uploadedAt: number;
  uploadedBy?: string;
  updatedAt: number;
  /** 仅内部/兼容用：展示品质标签 */
  quality?: string;
}

export interface CloudMusicManifest {
  version: 1;
  accountId?: string;
  revision: number;
  updatedAt: number;
  entries: CloudMusicEntry[];
}

export interface CloudMusicManifestView {
  available: boolean;
  revision: number;
  updatedAt: number;
  entries: CloudMusicEntry[];
  isAdmin: boolean;
  source?: 'cache' | 'remote' | 'empty';
  error?: string;
}

export interface CloudMusicUploadRequest {
  track: Track;
  syncId: string;
  aliases?: string[];
  coverDataUrl?: string | null;
  /** 用户手动选择/歌曲自带的远端 https 封面地址（不重复上传 blob，直接写入清单条目） */
  picUrl?: string | null;
  fileName?: string;
  deviceId?: string;
  mime?: string;
  /** 单次上传请求标识，用于字节级进度事件与取消当前传输 */
  requestId?: string;
}

export interface CloudMusicUploadProgressEvent {
  requestId: string;
  uploadedBytes: number;
  totalBytes: number;
}

export interface CloudMusicUploadNotificationState {
  active: boolean;
  paused?: boolean;
  completed?: boolean;
  percent: number;
  text: string;
}

export interface CloudMusicUploadResult {
  ok: boolean;
  entry: CloudMusicEntry;
  deduped: boolean;
  uploadedBytes: number;
  manifestRevision: number;
  updatedAt: number;
}

export interface CloudMusicAudioResult {
  ok: boolean;
  path: string;
  size: number;
  cached: boolean;
}

export interface CloudMusicCoverResult {
  ok: boolean;
  dataUrl?: string | null;
}

export interface Track {
  id: string;
  name: string;
  artist: string[];
  album: string;
  pic?: string | null;
  /** 用户手动选定的封面；下载/换源时优先级高于音源自带封面 */
  manualCoverUrl?: string;
  source: MusicSource;
  url_id?: string;
  pic_id?: string;
  lyric_id?: string;
  duration?: number;
  albumId?: string;
  artistIds?: string[];
  fee?: number;
  flacTime?: number;
  flacSign?: string;
  flacPlatform?: string;
  flacSize?: number;
  flacSizes?: { flac?: number; mp3_320?: number; mp3_128?: number };
  filePath?: string;
  fileName?: string;
  format?: string;
  bitrate?: number;
  sampleRate?: number;
  lossless?: boolean;
  size?: number;
  mtimeMs?: number;
  metaVerified?: boolean;
  mfPlatform?: string;
  mfId?: string;
  mfRaw?: any;
  popularity?: number;
  /**
   * 跨端手动音源覆盖后的逻辑歌曲身份键（由 applySourceOverride 自动写入）。
   * 播放的是目标音源曲目，但封面/歌词/歌词偏移仍应使用原曲身份键查找。
   */
  overrideKey?: string;
  /** 仅表示歌词/封面等元数据关联到的在线曲目，可被自动补全更新，不代表本地音频的真实来源 */
  online?: TrackSourceRef;
  /**
   * 本地文件下载时实际写入音频文件的音源快照（下载解析自动回退时记录真正下载到的来源）。
   * 与 overrideKey（逻辑元信息键）和全局 sourceOverrides 分离；一旦写入视为该本地文件的真实来源，
   * 自动补全不会覆盖，跨端解析本地收藏时优先使用它。
   */
  downloadSource?: TrackSourceRef;
  /** 已上传到自建云端曲库后的稳定引用；有该字段时默认优先走自建云端音源 */
  cloud?: CloudMusicRef;
  /** 仅运行时标记：本次播放实际使用的是自建云端缓存音频（本地优先播放本地文件时不置位，不参与云同步） */
  cloudSource?: boolean;
}

export interface OnlinePlaylist {
  id: string;
  name: string;
  cover?: string | null;
  description?: string;
  creator?: string;
  creatorAvatar?: string | null;
  trackCount?: number;
  playCount?: number;
  updateFrequency?: string;
  tags?: string[];
  tracks?: Track[];
  isChart?: boolean;
  topTracks?: { name: string; artist: string }[];
  updateTime?: number;
  createTime?: number;
  isQuality?: boolean;
}

export interface SearchArtist {
  id: string;
  name: string;
  pic?: string | null;
  alias: string[];
  musicSize?: number;
  albumSize?: number;
}

export interface SearchProgram {
  id: string;
  name: string;
  cover?: string | null;
  creator?: string;
  trackCount?: number;
  playCount?: number;
  description?: string;
  category?: string;
}

export interface SearchVideo {
  id: string;
  title: string;
  cover?: string | null;
  creator?: string;
  duration?: number;
  playCount?: number;
}

export interface PlaylistTrackEvent {
  addedAt?: number;
  removedAt?: number;
}

export interface UserPlaylist {
  id: string;
  name: string;
  description?: string;
  cover?: string | null;
  tracks: Track[];
  createdAt: number;
  updatedAt: number;
  /** 名称/描述/封面的最近修改时间：与增删歌曲的 updatedAt 解耦，避免并发编辑互相覆盖 */
  metaUpdatedAt?: number;
  /** 歌单内每首歌最近一次添加/移除事件（键=逻辑歌曲身份），供跨端合并增删 */
  trackMeta?: Record<string, PlaylistTrackEvent>;
  order?: number;
  orderUpdatedAt?: number;
}

export interface LyricResult {
  lyric: string;
  tlyric: string;
}

export interface LyricCandidate {
  id: string;
  channel: 'current' | 'local' | 'lrclib' | 'netease' | 'musicfree' | string;
  sourceLabel: string;
  title: string;
  artist: string;
  album?: string;
  duration?: number;
  lyric: string;
  tlyric?: string;
  synced?: boolean;
  /** 该歌词源自身是否带有译文（独立 tlyric 或内嵌双语歌词）；不含 AI 补译 */
  hasTranslation?: boolean;
}

export interface LyricOverride {
  candidateId: string;
  channel: string;
  sourceLabel: string;
  title: string;
  artist: string;
  album?: string;
  lyric: string;
  tlyric?: string;
  /** 译文由重新搜词页的 AI 中文翻译生成（来源自身仅原文） */
  aiTranslation?: boolean;
  /** AI 翻译通道：configured=AI 实验室配置的模型；free=自动切换的公共免费模型；fallback=在线翻译备用 */
  aiChannel?: 'configured' | 'free' | 'fallback';
  /** true=用户清空/恢复默认歌词的删除墓碑；跨端合并时按 updatedAt 最新者生效，避免旧端复活 */
  removed?: boolean;
  updatedAt: number;
}

/** 多源封面检索候选（手动更换歌曲封面用） */
export interface CoverCandidate {
  url: string;
  /** current = 当前音源自带图片；其余为音源标识 */
  source: string;
  sourceLabel: string;
  score: number;
  resolution?: string;
}

/** 封面外置 blob 引用：整包同步只携带哈希与元信息，图片本体存独立加密/受保护对象 */
export interface SyncCoverBlobRef {
  hash: string;
  mime: string;
  size: number;
  /** v1 固定 base64 编码的数据 URL 文件，便于所有 WebDAV 服务无二进制兼容问题地存取 */
  encoding: 'base64';
}

/** 用户手动为某首歌指定的封面；url 为空字符串表示恢复音源默认封面（同时作为删除墓碑跨端同步） */
export interface CoverOverride {
  /** 本地使用的封面地址（data URL 或 http URL）；云端同步时 data URL 会外置为 blob，云端载荷中可为空 */
  url: string;
  /** 外置封面 blob 引用（1.9.0+），旧版客户端忽略该字段 */
  blob?: SyncCoverBlobRef;
  sourceLabel?: string;
  updatedAt: number;
  /** true=用户在封面选择器中手动指定；false/缺省=旧版自动匹配封面（本地自带封面优先于它） */
  manual?: boolean;
}

/** 用户手动为某首歌指定的播放音源；跨端同步后其他设备也优先使用该音源 */
export interface SourceOverride {
  track: Track;
  updatedAt: number;
}

/** 用户为某首歌调整的歌词快慢（毫秒，正值提前，负值延后）；跨端同步，0 也作为复位记录同步 */
export interface LyricOffsetOverride {
  offsetMs: number;
  updatedAt: number;
}

export interface HomeData {
  recommended: OnlinePlaylist[];
  hotPlaylists: OnlinePlaylist[];
  charts: OnlinePlaylist[];
  fetchedAt: number;
}

export interface AlbumSummary {
  id: string;
  name: string;
  cover?: string | null;
  publishTime?: number;
  trackCount?: number;
  artist?: string;
}

export interface ArtistExpertRole {
  id?: number
  name: string
  count: number
}

export interface ArtistDetail {
  id: string;
  name: string;
  pic?: string | null;
  alias: string[];
  briefDesc: string;
  musicSize: number;
  albumSize: number;
  /** 网易云歌手页资料（head/info）补充字段，部分老接口/降级源可能没有 */
  transNames?: string[];
  identities?: string[];
  identifyTag?: string[];
  rank?: number;
  videoCount?: number;
  expertRoles?: ArtistExpertRole[];
  hotSongs: Track[];
  albums: AlbumSummary[];
}

export interface AlbumDetail {
  id: string;
  name: string;
  pic?: string | null;
  artist: string;
  artistId?: string;
  publishTime?: number;
  description?: string;
  tracks: Track[];
}

export interface CommentItem {
  id: string;
  user: string;
  avatar?: string | null;
  content: string;
  time: number;
  timeStr?: string;
  likedCount: number;
  location?: string;
  repliedUser?: string;
  repliedContent?: string;
}

export interface CommentsResult {
  hot: CommentItem[];
  comments: CommentItem[];
  total: number;
  more: boolean;
}

export interface SearchResult {
  items: Track[];
  hasMore: boolean;
  total?: number;
  source: ApiSource;
}

export interface PlaylistPageResult {
  playlists: OnlinePlaylist[];
  hasMore: boolean;
}

export interface PlayUrlResult {
  url: string;
  streamUrl: string;
  br: number;
  size?: number;
  type?: string;
  source: MusicSource;
  quality: string;
  trial?: boolean;
  fallback?: boolean;
  fallbackFrom?: string;
  resolvedTrack?: Track;
  headers?: Record<string, string>;
  expiresAt: number;
}

export interface DownloadTask {
  id: string;
  track: Track;
  quality: DownloadQuality;
  actualBr?: number;
  status: DownloadStatus;
  progress: number;
  receivedBytes: number;
  totalBytes: number;
  speed: number;
  eta?: number;
  filePath?: string;
  fileName?: string;
  error?: string;
  fallback?: boolean;
  trial?: boolean;
  resolvedTrack?: Track;
  createdAt: number;
  completedAt?: number;
  tagError?: string;
  coverEmbedded?: boolean;
  lyricsEmbedded?: boolean;
  /** 下载完成后需要被替换掉的旧本地文件路径（手动换源后选择用新音源覆盖本地资源） */
  replaceLocalPath?: string;
  /** 旧本地文件对应的本地曲目 id，用于完成后迁移收藏/歌单引用 */
  replaceLocalTrackId?: string;
  /** 已完成替换时记录的旧文件路径，供界面清理旧本地曲目 */
  replacedLocalPath?: string;
}

export interface Settings {
  downloadDir: string;
  defaultQuality: DownloadQuality;
  playQuality: DownloadQuality;
  downloadConcurrency: number;
  embedCover: boolean;
  embedLyrics: boolean;
  saveLrcFile: boolean;
  closeToTray: boolean;
  autoPlayNext: boolean;
  preferLocal: boolean;
  theme: 'dark' | 'light';
  accent: 'jade' | 'amber' | 'coral' | 'violet';
  desktopLyricVisible: boolean;
  desktopLyricLocked: boolean;
  desktopLyricFontSize: number;
  desktopLyricColor: string;
  desktopLyricOpacity: number;
  desktopLyricShowTranslation: boolean;
  apiBase: string;
  showRightPanel: boolean;
  reduceMotion: boolean;
  autoResumeDownloads: boolean;
  /** 下载页是否显示已完成任务（跨页面/重启记忆） */
  downloadsShowCompleted?: boolean;
  avatar?: string;
  displayName?: string;
  lyricsFontSize?: number;
  lyricsAutoScroll?: boolean;
  /** 播放页歌词高亮颜色（随进度扫色的已唱部分） */
  lyricColor?: string;
  /** 听感音效预设 id（off / vocal / bass / live / rock / classical / electronic / pop） */
  audioEffect?: string;
  /** 播放页背景动效预设 id（aurora / flow / orbit / prism / off） */
  playerBgEffect?: string;
  enabledSources?: { netease?: boolean; joox?: boolean; flac?: boolean; musicfree?: boolean };
  musicFreeUrl?: string;
  aiLabEnabled?: boolean;
  aiBaseUrl?: string;
  aiApiKey?: string;
  aiModel?: string;
  /** 仅 Wi-Fi/有线网络下允许上传本地音乐到自建云端曲库（默认开启，仅本机生效） */
  cloudUploadWifiOnly?: boolean;
}

export interface HistoryEntry {
  id: string;
  track: Track;
  playedAt: number;
  playCount: number;
}

export interface FavoriteMetaEntry {
  addedAt: number;
  removedAt?: number;
  track?: Track;
}

/** 搜索历史跨端事件时间：同一关键词以最近一次添加/删除事件为准 */
export interface SearchHistoryMetaEntry {
  addedAt?: number;
  removedAt?: number;
}

export interface SyncMeta {
  settingsUpdatedAt?: number;
  /** 逐设置项的最后修改时间（毫秒），用于跨端并发修改不同设置时不互相覆盖 */
  settingsMeta?: Record<string, number>;
  deletedPlaylists?: Record<string, number>;
  favoriteMeta?: Record<string, FavoriteMetaEntry>;
  historyClearedAt?: number;
  /** 单条最近播放删除墓碑：键为逻辑歌曲身份，值为删除时间 */
  historyRemoved?: Record<string, number>;
  /** 搜索历史清空时间：早于等于该时间的关键词不再从旧端复活 */
  searchHistoryClearedAt?: number;
  /** 搜索历史逐条添加/删除事件 */
  searchHistoryMeta?: Record<string, SearchHistoryMetaEntry>;
}

export interface LocalCleanupWhitelistEntry {
  filePath?: string;
  name?: string;
  addedAt: number;
}

export interface LocalChangeEvent {
  upserted?: Track[];
  removedPaths?: string[];
  /** 完整快照（仅文件监听需要全量兜底时使用） */
  snapshot?: Track[];
  /** 无法局部对账，需要渲染层静默全量刷新 */
  full?: boolean;
}

export interface LibraryData {
  localCleanupWhitelist?: Record<string, LocalCleanupWhitelistEntry>;
  favorites: Track[];
  playlists: UserPlaylist[];
  history: HistoryEntry[];
  searchHistory: string[];
  localTracks: Track[];
  localFolders: string[];
  localFiles: string[];
  lastScanAt?: number;
  syncMeta?: SyncMeta;
  lyricOverrides?: Record<string, LyricOverride>;
  /** 手动指定的歌曲封面（键 = songIdentityKey，跨端同步） */
  coverOverrides?: Record<string, CoverOverride>;
  /** 手动指定的播放音源（键 = songIdentityKey，跨端同步） */
  sourceOverrides?: Record<string, SourceOverride>;
  /** 每首歌的歌词快慢调整（键 = songIdentityKey，跨端同步） */
  lyricOffsets?: Record<string, LyricOffsetOverride>;
  /** 按本地日期（YYYY-MM-DD）累计的真实播放次数，用于“今日收听”，与历史条目的累计 playCount 解耦 */
  dailyPlays?: Record<string, number>;
}

export interface PlayerPersist {
  queue: Track[];
  index: number;
  mode: PlayMode;
  volume: number;
  muted: boolean;
  rate: number;
  position: number;
  /** 退出时歌曲总时长（秒），用于重启后在没有音频源时也能正确显示进度条比例 */
  duration?: number;
  /** 最近一次写入完整快照的时间戳，用于与轻量进度记忆比较新旧 */
  savedAt?: number;
  currentTrack?: Track | null;
}

export interface DesktopLyricPayload {
  visible: boolean;
  locked: boolean;
  playing: boolean;
  current: string;
  next: string;
  translation: string;
  fontSize: number;
  color: string;
  opacity: number;
  showTranslation: boolean;
  /** 当前歌词行已播放进度（0-1），用于逐字卡拉OK高亮 */
  progress?: number;
  /** 当前歌词行总时长（毫秒） */
  lineDurationMs?: number;
  /** 当前行是否有逐字进度（无歌词/纯音乐/非同步歌词为 false） */
  hasKaraoke?: boolean;
  /** 行/跳转标识：同一行内仅当该值变化（如用户 seek）才允许进度回退，避免跨桥更新造成扫色抖动 */
  progressKey?: string;
}

export interface AppPaths {
  userData: string;
  downloads: string;
  music: string;
  cache: string;
}

export interface PlayerSyncPayload {
  isPlaying: boolean;
  trackName?: string;
  artist?: string;
  canNext?: boolean;
  canPrev?: boolean;
}

export interface LocalScanResult {
  tracks: Track[];
  scanned: number;
  skipped: number;
  durationMs: number;
}

export interface LocalScanProgress {
  current: number;
  total: number;
  file: string;
}

export interface ApiTestResult {
  ok: boolean;
  netease: boolean;
  joox: boolean;
  flac?: boolean;
  latencyMs: number;
  message: string;
}

export interface BackupData {
  version: number;
  exportedAt: number;
  settings?: Partial<Settings>;
  library?: LibraryData;
  player?: PlayerPersist;
}


export type SyncProvider = 'qiyin' | 'jianguoyun' | 'infini' | 'custom'

export interface SyncConfig {
  provider: SyncProvider;
  url: string;
  username: string;
  /** PQ云账号的不可变账号 ID（作用于独立云端目录与载荷归属校验） */
  accountId?: string;
  remotePath: string;
  autoSync: boolean;
  lastSyncAt?: number;
  deviceId: string;
  deviceName?: string;
}

export interface SyncLoginInput {
  phone: string;
  password: string;
}

export interface SyncLoginResult {
  status: SyncStatus;
  /** 是否从另一个已登录账号切换到当前账号（切换时隔离本机旧账号数据） */
  switched: boolean;
}

export interface SyncConfigInput {
  provider: SyncProvider;
  url: string;
  username: string;
  remotePath: string;
  autoSync: boolean;
  password?: string;
  passphrase?: string;
}

export interface SyncStatus {
  configured: boolean;
  hasPassword: boolean;
  hasPassphrase: boolean;
  config: SyncConfig;
  /** 当前 PQ 云账号是否具备管理员权限（可手动上传本地音频到自建云端曲库） */
  isAdmin?: boolean;
}

export interface SyncTombstones {
  deletedPlaylists: Record<string, number>;
  favoriteMeta: Record<string, FavoriteMetaEntry>;
  historyClearedAt?: number;
  historyRemoved?: Record<string, number>;
  searchHistoryClearedAt?: number;
  searchHistoryMeta?: Record<string, SearchHistoryMetaEntry>;
}

export interface SyncData {
  favorites: Track[];
  playlists: UserPlaylist[];
  history: HistoryEntry[];
  searchHistory: string[];
  settings: Partial<Settings>;
  lyricOverrides?: Record<string, LyricOverride>;
  coverOverrides?: Record<string, CoverOverride>;
  sourceOverrides?: Record<string, SourceOverride>;
  lyricOffsets?: Record<string, LyricOffsetOverride>;
}

export interface SyncPayload {
  /** 载荷格式版本（旧版固定为 1；1.9.0+ 写入 2 并保留 version 字段兼容旧客户端读取） */
  version: number;
  /** 协议 schema 版本：2=字段级设置时间戳 + 外置封面 blob + 墓碑压缩元信息 */
  schemaVersion?: number;
  updatedAt: number;
  deviceId: string;
  deviceName?: string;
  /** PQ云账号归属，用于阻止跨账号读取/写入（旧版 WebDAV 同步数据可缺失） */
  accountId?: string;
  settingsUpdatedAt: number;
  /** 逐可同步设置键的最后修改时间；旧端无此字段时回退 settingsUpdatedAt */
  settingsMeta?: Record<string, number>;
  data: SyncData;
  tombstones: SyncTombstones;
}

export interface SyncPullResult {
  exists: boolean;
  payload?: SyncPayload;
  updatedAt?: number;
}

/** 云端同步文件的轻量元信息（HEAD/PROPFIND），用于未变化时跳过整文件下载 */
export interface SyncRemoteMeta {
  exists: boolean;
  version?: string;
  etag?: string;
  lastModified?: string;
  size?: number;
}

export interface SyncPushOptions {
  /** 条件写入：仅当云端 ETag 匹配时更新，避免多端并发读-改-写静默覆盖 */
  ifMatch?: string;
  /** 首次建立云端文件时使用 If-None-Match: * */
  ifNoneMatch?: boolean;
}

export interface SyncPushResult {
  ok: boolean;
  updatedAt: number;
  bytes: number;
}

/** 同步诊断记录（本地环形日志，用于排查跨端同步问题） */
export interface SyncDiagnosticEntry {
  at: number;
  mode: 'merge' | 'push' | 'pull' | 'background' | 'restore';
  ok: boolean;
  message: string;
  durationMs: number;
  downloadedBytes?: number;
  uploadedBytes?: number;
  conflictRetries?: number;
  deviceId?: string;
  detail?: string;
}

export interface SyncTestResult {
  ok: boolean;
  message: string;
  latencyMs: number;
}
