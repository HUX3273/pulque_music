# PQ 音乐移动端复用模块索引

> 开发移动端界面前，**先在本文件和第 1 节清单里检索是否已有现成实现**；有就复用，不重复造轮子。
> 新增可复用动效、图标或组件时，同步补充到本文件。

## 1. 先查这里

| 需求 | 复用模块 | 位置 |
| --- | --- | --- |
| 左右跟手滑动、分页、越界阻尼、翻页阈值 | `motion.ts` | `src/renderer/src/lib/motion.ts` |
| 通用横向分页器（带视差、跟手、快速滑动） | `SwipePager` | `src/renderer/src/components/SwipePager.tsx` |
| 子页面左右滑动返回/前进 | `useHorizontalSwipe` | `src/renderer/src/lib/useHorizontalSwipe.ts` |
| 评论图标 + 评论数量显示 | `CommentActionButton` | `src/renderer/src/components/mobile/SocialActions.tsx` |
| 收藏（喜欢）心形 + 收藏数量 | `FavoriteActionButton` | `src/renderer/src/components/mobile/SocialActions.tsx` |
| 社交数量格式化/读取 | `socialCountLabel` / `trackFavoriteCount` | 同上 |
| QQ 风格图标（心/评论/下载/队列/播放/歌词/网格/外跳/波形等） | `QqIcons.tsx` | `src/renderer/src/components/QqIcons.tsx` |
| 播放页/歌词页 QQ 音乐动态背景色板 | `useCoverTint` / `paletteFromSeed` | `src/renderer/src/lib/coverTint.ts` |
| 页面内嵌并列子页横滑（自动高度） | `SwipePager autoHeight` | `src/renderer/src/components/SwipePager.tsx` |
| 歌词滚动列表（同步/静态/纯音乐/头部插槽） | `LyricsView` | `src/renderer/src/components/LyricsView.tsx` |
| 歌词多行换行、当前行字号放大与逐字扫色（1.8.8 起） | `LyricsView` + `mobile.css` 1.8.8 段 | `src/renderer/src/components/LyricsView.tsx`、`src/renderer/src/styles/mobile.css` |
| 顶部操作按钮、底部工具条风格 | `mobile.css` 1.7.19 段 | `src/renderer/src/styles/mobile.css` |

导入示例：

```tsx
import { CommentActionButton, FavoriteActionButton, trackFavoriteCount } from '@/components/mobile'
import { dampFullPageDrag, getFullPageDragVisual, swipeCommitDirection } from '@/lib/motion'
```

## 2. 动效规范（motion.ts）

- 统一缓动：`MOTION_EASE = cubic-bezier(0.22, 1, 0.36, 1)`，吸附时长 `360ms`。
- 播放页双页拖拽：`getFullPageDragVisual(activePage, dx, width)` 输出 pager/cover/lyrics 的 transform 与 opacity。
- 越界阻尼：`dampFullPageDrag()`（越界只给 0.28 倍位移，最大 0.94 屏宽）。
- 松手判定：`swipeCommitDirection()`（距离阈值或快速甩动），`resolvePagerTarget()` 用于多页分页器。
- 所有拖动期间只改 `transform` / `opacity`，不要改 `font-size` / `width` / `left` 等触发布局重排的属性。

## 3. 并列子页面横滑覆盖清单（1.7.19）

| 界面 | 子页 | 实现 |
| --- | --- | --- |
| 首页 | 推荐 / 刷歌 / 乐馆 | 懒挂载自定义 pager，复用 `motion.ts` 的 `resolvePagerTarget` / `PAGE_EDGE_RESISTANCE` / `MOTION_EASE` / `MOTION_SETTLE_MS` |
| 搜索页 | 综合 / 歌曲 / 歌单 / 节目 / 专辑 / 歌手 / 视频 | `SwipePager`（全屏定高 + 内部滚动） |
| 歌手主页 | 百科 / 歌曲 / 专辑 / 视频 | `SwipePager autoHeight` |
| 我的收藏 | 歌曲 / 专辑 / 歌手 / 歌单 / 视频 | `SwipePager autoHeight` |
| 我的（歌单区） | 自建歌单 / 收藏歌单 | `SwipePager autoHeight` |
| 歌单管理页 | 自建歌单 / 收藏歌单 | `SwipePager autoHeight` |

新增带并列 tab 的页面时，直接使用 `<SwipePager autoHeight index={...} count={...} onIndexChange={...}>` 包裹所有 pane，禁止另写一套 touch 判定。

## 4. 播放页动态背景（1.7.19）

- DOM：`.mobile-full-bg` > 静态模糊封面 `Cover.mobile-full-bg-cover` + `.mobile-full-bg-aurora`（3 个径向渐变光斑 + 扫光层）。
- 色板：`useCoverTint(currentTrack.pic, currentTrack.name)` 提取封面平均色并派生三色，跨域无法读取像素时回退到曲名哈希色板。
- 性能约束：动态层只改 `transform` / `opacity`，光斑本身是预渲染渐变，绝不使用 CSS `blur` / `backdrop-filter` / 改尺寸；拖拽横滑时自动暂停动画把 GPU 留给页面位移；`prefers-reduced-motion` 下关闭动画。

## 5. 社交按钮规范（components/mobile/SocialActions.tsx）

- 刷歌页、播放页封面页、歌词页、任何列表/弹层的评论入口统一使用 `CommentActionButton`。
- 收藏心形统一使用 `FavoriteActionButton`（内置点击弹跳动效 `social-heart-pop`）。
- 评论/收藏数量使用同一 `social-count-badge` 基类，通过 `badgeClassName` 控制上下文定位。
- 收藏数量数据源统一用 `trackFavoriteCount(track)`（读取 `track.popularity`），不要各自写一套。

## 6. 注意事项 / 踩过的坑

1. **全屏播放器通过 `createPortal` 挂到 `body`**，不在 `.mobile-shell` 内。给播放器写样式必须以 `.mobile-full-player` 为根，绝对不能只写 `.mobile-shell .xxx`（1.7.19 修复了多歌手链接样式因此丢失的隐性 bug）。
2. 播放页横滑 drag 监听为 passive，WebView 在松手后仍可能派发 click；横滑结束后须通过 `suppressClickRef` 在捕获阶段拦截一次 click，避免误触歌词跳转/按钮。
3. 歌词页不要再用上下实心暗色遮罩去模拟渐隐（会变成图一那种硬边黑条）；用干净裁剪 + 合适 `scrollRatio` 即可。
4. 所有新图标先查 `QqIcons.tsx`，没有再新增，保持线性风格 `strokeWidth 1.8-2`。

## 7. 返回层栈、设置子页与封面缓存（1.7.19）

| 能力 | 模块 | 位置 | 约定 |
| --- | --- | --- | --- |
| 返回层栈（弹层/子页优先响应系统返回与右滑） | `useBackLayer` / `closeTopBackLayer` | `src/renderer/src/lib/backLayers.ts` | 新弹层/子页用 `useBackLayer(open, onClose)` 注册；`App.tsx` 的 `pulque:back` 在关闭全屏播放器后、应用页面返回前调用 `closeTopBackLayer()`；后进先出，右滑手势只退最顶层子窗口，不直接退出设置页 |
| 设置子页通用壳（全屏 portal、返回头、右滑返回、Esc） | `SettingsSubpage` | `src/renderer/src/components/MobileSettingsSubpage.tsx` | 个人资料 `ProfileSettingsSubpage`、云同步 `CloudSyncSettingsSubpage` 均复用它；子页内 horizontal swipe `canNext:false, canPrev:true, onPrev:onClose`，输入框忽略 |
| 封面离线缓存（磁盘 + 索引 + 分层优先级） | `coverCache` / `useCoverPlan` / `Cover` | `src/renderer/src/lib/coverCache.ts`、`useCoverPlan.ts`、`src/main/coverCache.ts`、Android `PulqueNativePlugin` `cacheCover` | 优先级：手动封面（manual）> 本地歌曲内嵌封面 > 离线 base 缓存（SWR）> 远程 base URL > src 兜底；列表统一用 `Cover`，当前曲封面用 `useCoverPlan` 或命令式 `resolveCoverPlan` |
| 缓存统计与清理 | `getCoverCacheStats` / `clearAllCoverCache` / `getLyricsCacheStats` / `clearLyricsCache` | `coverCache.ts`、`store/lyrics.ts` | 设置页“缓存与存储”展示真实条数与字节占用；清理封面缓存保留 `coverOverrides` 手动封面与本地内嵌封面 |
| 长文本跑马灯 | `MarqueeText` | `src/renderer/src/components/MarqueeText.tsx` | 使用 Web Animations API 仅对 `transform` 做合成线程动画；仅溢出且进入视口（IntersectionObserver）时启用 `is-scrolling` 合成层，离屏/后台/减少动效偏好自动取消 |

### 封面缓存实现要点

- 索引存 `localStorage`（`qiyin.cover_cache_index_v2`），条目按 `base:${trackKey}:${hash(url)}` / `manual:${trackKey}:${hash(url)}` 区分；磁盘真实文件由桌面 `CoverDiskCache`（`userData/cover-cache`）与 Android 原生 `files/cover-cache` 管理，8MB 单文件上限、sha256 文件名、原子落盘、`pulque://cover/<base64url>` 或 `http://localhost/_capacitor_file_/...` 本地 URL。
- 下载任务并发上限 3（手动封面插队），索引写入 260ms 防抖；单曲细粒度订阅 `subscribeCoverKey(key, fn)` + `getCoverKeyVersion(key)`，只有封面变化的歌曲才触发重渲染，禁止在整个 `App` 订阅全局缓存版本。
- 本地歌曲带内嵌/本地封面时不给 base 远程加缓存任务；手动换封面 `setLibraryStore.setCoverOverride` → `setManualCover` 先删旧缓存再缓存新封面；清空时 `generation` 递增使旧 inflight 结果失效并清理 `qiyin.bestCovers.v1`。
- 封面解析缓存：`coverResolver.ts` 的 `clearBestCoverCacheMemory()` 与 `clearAllCoverCache()` 必须联动，避免清理后仍从内存/旧 localStorage 回放。

### 性能优化约定（不牺牲动效/视觉）

1. 拖动/翻页只在 rAF 内改 `transform` / `opacity`，尺寸（`clientWidth`/`height`）在 `touchstart`/布局变化时测量一次并缓存（`SwipePager`、`useHorizontalSwipe`）。
2. 动态背景光斑使用预渲染 radial-gradient + 合成层 `will-change: transform`，不要给大容器加 `backdrop-filter`；`contain: layout paint style` 仅加在确定裁剪的滚动/面板容器，歌词行用 `layout style` 避免裁掉文字阴影。
3. 长列表文字动画用 `MarqueeText`（WAAPI/合成线程），不要恢复 JS 每帧写 `style.transform`；未溢出元素不创建合成层。
4. 系统媒体信息/通知栏封面用 `subscribeCoverKey` + rAF 命令式更新，避免封面缓存完成时整页重渲染。

## 8. 歌曲列表统一规格、即时删除与长歌词滚动（1.8.2）

### 列表条目基准

以「我的收藏」歌曲行 `.qq-ref-row` 为移动端列表密度基准（实测行高约 51px、标题 14.35px、副标题 10.44px）。其余带封面的歌曲列表统一为：**封面 42–44px（圆角 10px）、标题 14.5px / 700、副标题 10.5px、行高约 54–56px、更多按钮 26–27×30px / 18px 图标**，不要各页另起一套字号：

| 页面 / 列表 | 选择器 | 规格 |
| --- | --- | --- |
| 我的收藏（基准，不改） | `.qq-ref-row` | 50.6px 行高、14.35 / 10.44px |
| 本地歌曲 | `.qq-local-item` | 55px 行高、44px 封面、14.5 / 10.5px |
| 下载管理 | `.qq-dl-row` | 55px 行高、42px 封面、14.5 / 10.5px |
| 歌单管理 | `.qq-plpage-row` | 54px 行高、42px 封面、14.5 / 10.5px |
| 最近播放 | `.qq-history-row` | 55px 行高、44px 封面、14.5 / 10.5px |
| 歌单详情歌曲行 | `.qqp-row` | 54px 行高、44px 封面、14.5 / 10.5px |
| 搜索歌曲 / 搜索歌单 | `.qq-sr-song` / `.qq-sr-pl-row` | 54px 行高、42px / 46px 封面、14.5 / 10.5px |

统一规格集中在 `mobile.css` 末尾「1.8.2 歌曲列表条目统一规格」段；`VirtualList` 的 `estimateRowHeight` 与实测保持一致（本地 55、历史 56、歌单详情 55、下载 56），新增列表请直接复用这些行规格和估算值。

### 本地歌曲删除乐观刷新

`MobileLocalPage` 的 `pendingDeleteKeys` / `optimisticTracks` 在用户确认删除后立即把条目从当前列表、统计、全部播放、空态和定位目标中隐藏；原生 `deleteFiles` 成功后才真正 `removeLocalTrack`，失败或需要权限时在 `finally` 清除 pending 自动恢复条目并提示。批量删除走同一条乐观隐藏链路，不要改回等原生回调后再刷新。

### 「我的」页用户信息卡暗色风格

`.qq-mc` 使用深炭灰渐变底（`#181b1a → #131716 → #0f1412`）+ 低饱和薄荷绿径向流光 + 低对比描边，徽章/动作图标全部改为暗色半透明底或低饱和前景色，避免纯黑页面上的亮白卡片造成刺眼反差。

### 长歌词多行放大显示（1.8.8 起；1.8.1–1.8.7 的单行横向滚动已回退）

- 歌词页长句按容器宽度自然折行完整显示，不再单行横向滚动，也不裁切右端；`lyricsLongLine.ts` 与对应单测已随回退移除。
- 当前高亮行用**真实字号放大**（`font-size: calc(var(--lyric-font-size, 21px) * 1.16) !important; transform: none !important`），放大后按新字号重新折行，避免旧 `scale(1.14)` 造成右端 14% 溢出被裁；逐字扫色仍按 token 阅读顺序推进。
- 译文小字统一为 `calc(var(--lyric-font-size, 21px) * 0.72)`（原 0.63），略增大并且活跃行与普通行层级一致。
- 字号选择共 8 档：很小 14 / 小 16 / 偏小 18 / 标准 21 / 偏大 24 / 大 27 / 特大 30 / 超大 34（`LYRIC_FONT_OPTIONS`）。
- 切歌/歌词加载/从封面页进入歌词页时，`LyricsView` 用 `useLayoutEffect` 在绘制前按新歌词与当前真实时间校正 `storeActiveIndex`；tick 每帧用 `findActiveLine` 校验实时行号，即使 store 行号滞后或 active 节点尚未渲染也会自动纠正并重新绑定，不再卡在上一首进度，也无需点击歌词。

## 9. 「我的」页用户信息卡头像凹口与页面留白（1.8.3）

参考 QQ 音乐暗色「我的」页顶部个人卡片，将卡片与头像整体放大 1.4 倍，并重构头像锚点结构：

- **尺寸**：卡片高度由 129px 放大到 **181px**（`min-height/height: 181px`）；头像由 48px 放大到 **67.2px**（`--qq-mc-av`），贴齐卡片左边缘、顶部高出卡片 3.5px，不再缩在卡片内边距里。
- **环形凹口**：卡片表面改由 `.qq-mc-bg` 承担（渐变、内描边、水印与 `.qq-mc-fillet` 都放在这个绝对定位层里），`.qq-mc` 自身透明且 `overflow: visible`；给 `.qq-mc-bg` 应用 `--qq-mc-notch-mask: radial-gradient(circle at 33.6px 29.8px, transparent 0 38.6px, #000 39.3px 100%)`，在头像周围留出约 5.7px 页面底色圆环（`#09090b`）。头像区域不要再用 `overflow: hidden` 裁卡片，否则头像无法上探。
- **肩部圆角**：`.qq-mc-fillet` 是位于卡片背景层左上角的 74×11px 页面底色补片（`radial-gradient(circle 7.3px at 74px 7.3px, transparent 0 7.05px, #09090b 7.3px)`），把环形凹口与卡片顶边的尖角削成参考图的平滑凸圆肩部；改头像尺寸/位置时需同步改 `--qq-mc-notch-*` 与补片圆心。
- **卡片分区**：上资料区 94px + 虚线分隔 1px（`repeating-linear-gradient` 虚线 + 两侧 11px 页面底色半圆缺口）+ 下同步区 86px。头像内的旧云同步角标已移除，改为用户名右侧 21px 圆形云状态徽章 `.qq-mc-name-badge`（连接账号时加 `.on` 显示蓝色渐变），头像保持参考图那样干净的大圆照片；占位头像用深绿渐变底 + 首字。
- **徽章**：三枚徽章统一 20px 高、9.5px 字号、`padding: 0 6px 0 7px`、`gap: 4px`，默认 412px 视口不裁切；≤380px 窄屏在媒体查询里允许换行并把上区左内边距收到 78px。
- **整页留白**：`.qq-user-wrap` 顶距 14px；`.qq-stats` 26/12px 内边距；`.qq-recent-section` 顶距 26px，`.qq-mine-head h2` 清零默认 margin 并设 18px；`.qq-playlists-section` 顶距 28px，`.qq-pl-tabs` 底部 13px，`.qq-pl-list` 顶部 3px，歌单行间距 12px；`.qq-mine` 底部留白 24px。不要恢复 h2 的浏览器默认 margin。

## 10. 「我的」页面滚动底部安全留白（1.8.4）

- 根页舞台的 `.mobile-shell .mobile-root-stage > .mobile-page-wrap.qq-root-page { padding: 0; }` 优先级高于 `.qq-root-library` 原定的 `padding-bottom: calc(var(--u) * 360 + env(safe-area-inset-bottom))`，导致「我的」滚动容器实际底部内边距为 0：最后一条歌单只显示半行并被固定迷你播放窗 + 底部导航遮住，且滚动到内容尽头也无法再上滑。
- 修复选择器必须提高到 `.mobile-shell .mobile-root-stage > .mobile-page-wrap.qq-root-page.qq-root-library`（末尾 1.8.4 段）并保留 `padding: 0 0 calc(var(--u) * 360 + env(safe-area-inset-bottom))`；360u 约等于迷你播放窗（56px）+ 底部导航（约 49px）+ 12px 呼吸间隙。改根页栈式布局时不要把这层底部留白覆盖掉。验收时至少注入/创建 5 个歌单使页面可滚动，真实触控滑到底后最后一行底边应高于迷你播放窗顶边。

## 11. 双语歌词方向校正（1.8.4）

部分音源会把英文歌的原文与译文放反：主歌词流是中文译文、翻译流是英文原词（或同时间戳/错位双语 LRC 中中文在前、英文在后），旧解析器一律把第一行当原词，于是英文歌出现「中文大字、英文小字」，关闭翻译后英文消失。

- `parseLyrics(raw, translationRaw, directionHint)` 新增第三个参数 `LyricDirectionHint`（可直接传 `Track`）。`loadLyrics` / 本地 LRC / 在线歌词 / 手动歌词覆盖（`applyOverride`）都必须传入对应曲目。
- 方向判定：`isLatinTrackHint(hint)` 要求歌名为拉丁字母且不含中日韩文字，歌手名缺失/未知或歌手名不含中日韩文字；歌手为中文/日韩文时保守不交换，避免《Mojito》这类英文歌名的华语歌曲被误伤。`hasReversedChineseEnglishBilingual(lines)` 在 ≥60% 的已翻译行中是「中文原文位 + 英文翻译位」时返回 true。
- `applyBilingualDirection` 命中后逐行交换 `text` ↔ `translation`；UI 不再需要关心方向，`showTranslation=false` 只隐藏 `translation`，因此英文原词保持大字不变、中文小字隐藏。
- `LYRICS_PARSER_VERSION` 升到 **3**；旧版持久化缓存若命中 `hasReversedChineseEnglishBilingual` 会直接失效并在播放时按曲目元信息重新拉取，避免升级后继续显示已反的缓存。`LyricMatchSheet` 预览也改用 `parseLyrics(lyric, tlyric, track)` 的前三行，保证列表预览与最终展示方向一致。

## 12. 本地 LRC 双语错位校正与歌词加载态（1.8.5）

### 本地 LRC 方向与配对（`lib/lrc.ts`）

- 解析器版本升到 **4**。`isLatinTrackHint` 必须把本地扫描占位值 `未知专辑 / 单曲 / 未知`（专辑）与 `未知歌手 / 未知艺术家 / 未知`（歌手）视为「未知」而不是中文语言证据；专辑的中文文案只在歌手也未知时才作为保守拒绝依据，避免本地 LRC 英文歌因为缺少专辑标签而被关掉方向校正。
- 从 LRC 文件头 `[ti:] [ar:] [al:]` 提取元信息补充语言线索；当曲目字段是占位值而 LRC 头包含英文歌名/歌手时仍能正确识别。
- 内嵌双语 LRC 用 `detectShiftedBilingualMode` 在全局范围识别三种错位结构：`translation-first`（酷我常见 `[T_prev, O_cur]`）、`original-first`（`[O_cur, T_prev]`）、`translation-early`（`[T_{k-1}] / [O_k, T_k] ... [O_n]`）。三种结构均以「首行单语 + 双语槽 + 尾行单语」边界 + 曲目原词脚本判定，命中后按结构回填译文/原词；普通同时间戳双语保留槽内配对，不再做逐槽「前一行翻译」猜测，防止未翻译英文行把下一句译文抢走。
- `applyBilingualDirection` 除曲目语言外，还会在未翻译行以英文为主时（如 Whoo 拟声行）作为英文原词证据，缺失元信息时也可校正角色。

### 歌词加载态与空态

- store 的本地歌词分支在读取 `.lrc`/内嵌歌词前先设置 `loading[key]=true`，读取失败继续走线上匹配/纯音乐分支期间保持 loading；统一用 `isLyricLoadingState(state, track)` 判定：有缓存则非加载；无缓存且无错误则视为加载中；fetch 完成并写入空 `lines` 缓存后才进入「暂无歌词」，超时/异常进入错误态。
- 封面页歌词预览 `.mobile-full-lyric-preview`：`lyricWindow.current` 为空且 loading 时渲染 `<QqLoading compact label="歌词加载中…" />`，非 loading 才显示「暂无歌词」；`.mobile-full-lyric-preview > .mobile-full-lyric-preview-loading` 必须清除上级歌词扫色的 `background-clip:text / -webkit-text-fill-color:transparent`，否则加载文字会被继承成透明。
- 歌词页 `LyricsView` 加载分支继续使用 `QqLoading`（文案「歌词加载中…」），并在 `.lyrics-loading-wrap` 内显式给 label/bar 设置可读尺寸（全屏播放器 portal 根节点没有 `--u`，不能依赖 `--qq-u` 的 `100vw/1264` 兜底，否则标签会缩成 8.5px）。桌面 `FullPlayer` / `NowPlayingPanel` 与刷歌页也通过 `isLyricLoadingState` 区分加载/空态，刷歌页加载使用同一 QqLoading。
- 加载态容器加 `lyrics-loading` 修饰类：关闭滚动裁切、遮罩与 `contain`，避免仅含加载文案的短内容层在 WebView 合成层中栅格异常；`QqLoading` 的文案改为 SVG `<text>` 渲染（外层 `.qq-loading-label` 用 `data-text` 伪元素撑出原布局盒），规避 Android WebView 在部分合成层把 HTML/文字栅格成 1/dpr 尺寸的问题，所有页面的加载文案统一受益。

## 13. 全屏封面查看器与「更换歌曲封面」子窗口（1.8.5）

- **交互链路**：播放页长按封面（480ms，移动 >10px 取消）→ `ImageViewerModal variant="cover"` 全屏大图预览；图片下方显示歌名/歌手，底部左右等宽双按钮：左「更换封面」（次按钮玻璃底）、右「保存封面」（主按钮白底）。点空白/关闭按钮/系统返回/横向滑动退出查看器。
- **层次关系**：查看器打开时点「更换封面」先关闭查看器再进入 `CoverPickerSheet`；点选候选或恢复默认后直接关闭子窗口并回到播放主界面（1.8.6 起不再回到全屏查看器）；点关闭/返回/横滑取消则回到大图查看器。
- **更换封面子窗口** `components/CoverPickerSheet.tsx`：暗色玻璃渐变面板（`#22242a → #16171c → #0d0e12`，顶部 28px 圆角 + 顶部抓条），包含标题/副标题、当前封面卡片（92px 大图 + 当前封面胶囊 + 歌名/歌手/专辑 + 「自定义封面/音源默认封面」状态 + 恢复音源默认或正在使用提示）、「更多封面」计数与三列圆角封面网格。加载时仅使用全站统一 `QqLoading`（以播放页歌词加载为基准的 18px 律动柱 + 14px 文案，不再叠加 skeleton shimmer）；失败/无候选有独立状态图标与重新检索按钮；候选先经质量治理再由用户点选，点选后立即写入 `setCoverOverride` 并同步。
- **CSS 约定**：查看器样式集中在 `.qq-cover-viewer` 段、子窗口集中在 `.cover-picker-*` 段（mobile.css 末尾）；不要复用旧 `.mobile-cover-sheet` 的紧凑列表样式。

## 14. 1.8.6：加载动效统一、本地增量、歌词失败态、封面治理、队列定位与长按复制

- **加载动效统一**：`QqLoading` 默认尺寸改为真实 px（不再依赖可能不存在的 `--u` 缩成 8.5px）：紧凑型 18px 柱高 / 4px 宽 / 3.5px 间距 / 14px 字；页面级 30px 柱高 / 7px 宽 / 16px 字。各页面特殊覆盖（搜索内联、评论抽屉、封面检索、详情内联、刷歌、播放页预览、歌词页）统一收敛到该标准；`cover-picker` 骨架屏移除，加载只用 `QqLoading`。
- **加载延迟**：`lib/useDelayedLoading.ts` 的 `useDelayedFlag(active, 150)` 用于本地歌词加载，150ms 内完成不显示加载动效；等待期间渲染占位 `.lyrics-loading-hold` / `preview-hold`，绝不先闪「暂无歌词」。
- **歌词状态分离**：`lib/localResources.ts` 的 `readLocalLyricResourceDetailed` 返回 `{ raw, failed, error }`，读盘/内嵌异常不再被吞成空歌词；`store/lyrics.ts` 把本地读取失败、本地歌词格式无法解析、线上超时/异常写入 `errors[key]`，成功返回空结果才进入「暂无歌词」。`LyricsView` 新增 `errorDetail` 显示失败原因与「重试加载」；`MobileFullPlayer` 预览、`FullPlayer`、`NowPlayingPanel`、`ShuageFeed`、`LyricsView` 全部分离失败/空态并提供 `reload`。
- **QA 调试开关**：`lib/lyricDebug.ts` 存 `pq_lyrics_qa_mode`（`slow/empty/error`）；设置页版本行连点 7 次解锁 QA 工具栏，切换立即重载当前歌词；`store/lyrics.fetch` 最先拦截，便于任意歌曲验收慢加载/空态/失败与重试。
- **本地重新扫描与增量**：`MobileLocalPage` 状态行右侧新增明显「重新扫描」胶囊按钮（原工具栏刷新图标改为体检清理的 Sparkles，避免语义混淆）；扫描 toast 报告新增/移除数量。原生插件新增 `checkAudioChanges`（`triggerAudioDiffAsync` 轻量签名对账），本地页可见期间每 3.5s 调用 + focus/visibility 立即调用；`mobileLocal.checkChanges` / `shim.local.checkChanges` 提供桥接，旧版原生无该方法静默忽略。
- **封面候选治理与来源** `shared/coverSources.ts`：`coverMatchScore` 在 `isSameSongForCover` 基础上叠加歌名精确/歌手吻合/专辑一致/时长一致置信度；剔除占位图、歌手头像、Karaoke/伴奏/Remix/Live、热歌合集/慢摇专辑；`fetchExtraCoverSources` 并行拉取 QQ/酷狗/咪咕/Apple Music(iTunes)/Deezer，单源超时/失败静默跳过。移动端 `src/mobile/api.ts` 与桌面 `src/main/api.ts` 的 `coverCandidates` 共用该模块并升级缓存 key；`describeCoverResolution` 增加 `1000x1000bb`、`/stdmusic/480/`、`/albumcover/500/` 识别。
- **播放队列自动定位**：`MobileQueueList` 挂载/当前曲目变化时，在 rAF 与 70/220/480ms 后调用 `VirtualListHandle.scrollToIndex(index,{align:'center',behavior:'auto'})`，等底部弹层布局稳定后把当前歌曲居中。
- **长按复制**：`lib/longPressCopy.ts` 提供 `useLongPressCopy`（460ms 触发，移动 >10px 取消，contextmenu 阻止，`consumeLongPress` 吞掉按钮 click）；播放页封面/歌词页标题、歌手名（单歌手）与歌曲详情页标题/歌手行绑定长按直接复制并 toast「已复制歌名/歌手名」，不弹菜单。Android 端新增 `PulqueNative.copyText`（ClipboardManager，主线程执行）经 `window.pulque.app.copyText` 调用，避免 WebView 在长按定时器后因用户手势失效拒绝剪贴板。
- **歌词翻译开关居中修复**：`LyricsView` 增加 `useLayoutEffect([showTranslation, activeIndex, parsed, autoScroll, active, scrollRatio])`，翻译开关增删译文改变整列高度时，在浏览器绘制前同步重算当前行 offsetTop 并直接写入 `container.scrollTop`（取消进行中的平滑滚动动画），当前高亮行立即保持页面中心，不再等下一句换行才回正；长歌词横向测量 effect 依赖同步加入 `showTranslation`。
- **性能分级** `lib/usePerfTier.ts`：播放器打开 1.5s 后采样约 1.8s rAF 帧间隔，平均帧间隔 >38ms 或 >45% 帧 >34ms 才标记 low（避免把正常设备误降档）；low 档仅隐藏一层 pqq-orb-3 与扫光并略降背景画布透明度，保留其余动效与过渡；结果写入 sessionStorage。
- **验收流程**：见 `docs/mobile-qa-acceptance.md` 与 `scripts/qa-screenshot.ps1`；视觉验收以 ADB screencap 为准。

## 15. 1.8.7：重新搜词子页面、歌词源翻译标注与 AI 中文补译

### 重新搜词子页（`components/LyricMatchSheet.tsx`）

- 移动端为 91dvh 暗色玻璃底部子页（`#202229 → #14151a → #0b0c0f`，顶部 28px 圆角 + 抓条，最大高度 780px）：标题「重新搜词」21px/700 + 副标题 12.5px + 36px 圆形关闭；曲目信息卡（46px `Cover` + 歌名 15.5px + 歌手/专辑 11.5px + 右侧状态胶囊「已固定歌词 / 多源匹配」）；结果工具条显示「找到 N 条候选 / X 条含翻译 · Y 条仅原文」，下方三枚筛选胶囊「全部 / 含翻译 / 仅原文」（含数量，`role=tab`）。
- 候选卡片 `.lm-card`：暗色玻璃圆角 20px；来源徽标 `.lm-source` 按渠道着色且 `max-width:165px` 省略超长平台名；格式徽标「逐行歌词 / 纯文本」；翻译徽标按状态显示「含翻译 / 仅原文 / AI 翻译 / 中文翻译」；已应用显示「当前使用」；右上角 22px 单选圈。标题 15px，meta 11.5px；预览区最多 3 行原文（12.5px）+ 译文（11.5px，AI 译文偏紫、源译文偏绿），首行形如 `Title - Artist` 的元数据自动过滤。选中态为绿边 + 浅绿玻璃渐变。
- 加载/空态：初始搜索居中显示 `QqLoading compact` + 渠道胶囊（本地 LRC / LRCLIB / 网易云音乐 / MusicFree）+ 说明，无黑框；多源增量返回时底部显示 `QqLoading compact`「仍在搜索更多歌词源…」；无结果有图标、说明与「重新搜索」；筛选为空有单独空态与「查看全部候选」。
- 底部动作区：48px 高「重新搜索」次按钮 + 自适应主按钮；主按钮按选中候选状态显示「使用这首歌词 / 应用含翻译歌词 / 应用歌词 + AI 翻译 / 应用歌词 + 中文翻译 / AI 翻译中…」。
- **返回层与横滑**：`useBackLayer(Boolean(track), closeSheet)` 接入系统返回；`useHorizontalSwipe(sheetRef, { canNext:false, canPrev:true, minStartX:28, surfaceRef:backdropRef })` 只退当前子页。`useHorizontalSwipe` 新增可选 `minStartX`（默认不生效；本页 28px）：左边缘系统返回手势区内的起手交给 `pulque:back`，避免既触发面板横滑又触发系统预测返回，导致把全屏播放器一起关掉。系统返回键与右滑均只关闭「重新搜词」，保留全屏播放器。

### 歌词源翻译标注

- `shared/types.ts`：`LyricCandidate.hasTranslation?: boolean`；`LyricOverride` 增加 `aiTranslation?: boolean` 与 `aiChannel?: 'configured' | 'free' | 'fallback'`（随 override 云同步）。
- `lib/lyricMatch.ts` 的 `candidateHasTranslation(lyric, tlyric, track)`：独立 `tlyric` 非空，或 `parseLyrics(lyric, '', track).hasTranslation`（内嵌双语 LRC）即为含翻译；`collectLyricCandidates` 入列时统一写入 `hasTranslation`。筛选与统计按「来源是否自带译文」计算，AI 补译不会把「仅原文」源改判成「含翻译」。

### AI 中文补译（`lib/lyricAiTranslate.ts`）

- 入口触发条件：仅当选中候选「来源无翻译」且 `isLikelyForeignLyric` 为真（英文/日文/韩文等非汉字字符占比足够，或歌名/原文含假名/谚文线索）时，在列表与底部操作区之间显示 AI 补译面板。纯中文歌词、纯音乐文案不显示；不会未经用户点击自动调用模型。
- 三通道容错（每 24 行一段，按原行序逐段请求，面板实时显示 `done / total`）：
  1. `configured`：`window.pulque.ai.chat` 使用 AI 实验室配置（`settings.aiBaseUrl/aiApiKey/aiModel`），适合用户自有额度/模型。
  2. `free`：主通道失败（如默认 OpenCode 免费额度 429）自动切 Pollinations 免费 OpenAI 兼容通道 `https://text.pollinations.ai/openai`；对 429/5xx 带 1.2s/2.8s 退避重试。
  3. `fallback`：免费大模型仍繁忙/超时后使用 MyMemory（`Autodetect|zh-CN`）按 450 字符分批兜底；UI 与 toast 诚实标注为「中文翻译 / 在线翻译备用」，不冒充 AI 大模型。
- 提示词要求严格 JSON 字符串数组、长度与输入行数一致、逐行对应、已是中文原样返回、不加解释/Markdown；`parseTranslationArray` 兼容代码块、对象包裹、尾逗号与纯文本编号行；`hasUsefulTranslation` 校验外文段至少产出中文且非全部照抄原文，否则重试/切兜底。错误经 `describeAiTranslateError` 映射为额度、繁忙、超时、鉴权、行数不一致等中文提示，面板显示「重试」。
- 断点续译：以「曲名 + 原词全文」FNV 哈希为键缓存逐行译文与通道（最多 10 条）。失败/中断后点「重试」从已完成分段继续，不会从 0/117 重新开始；「重新生成」显式 `force: true` 清缓存全量重来；命中完整缓存直接返回。
- 对齐与保存：`buildTranslatedTlyric` 对逐行歌词按原时间戳写回 `[mm:ss.xx]译文`，对纯文本按行序写回；漏译行用原文占位保持索引，`parseLyrics` 可逐行配对。应用后 `override.tlyric` 为译文、`aiTranslation:true`、`aiChannel` 记录实际通道；toast 按「含翻译 / 仅原文 / AI 中文翻译 / 中文翻译」提示并随云同步；歌词页开启翻译即可看到中文小字。
- 测试：`tests/unit/lyric-ai-translate.test.ts` 覆盖外文判定、JSON 解析容错、tlyric 对齐与错误映射；`tests/unit/lyric-match.test.ts` 覆盖独立 tlyric / 内嵌双语 / 仅原文的源翻译标注。

## 16. 1.8.8：歌词多行回退、字号扩展、切歌进度修复与歌词 AI 翻译升级

### 歌词页显示与字号（`components/LyricsView.tsx`、`components/MobileFullPlayer.tsx`、`styles/mobile.css`）

- 长歌词回退为自然多行换行完整显示，不再单行横向滚动；当前行用真实字号放大 `1.16×` 并重新折行，彻底避免 `scale(1.14)` 的右端溢出裁剪；逐字扫色、自动居中、翻译开关居中保持不变。
- 译文歌词字号由 `0.63×` 略增至 `0.72×`，行高 1.42；活跃行译文透明度略提升到 0.62，便于双语对照。
- 歌词字号从 4 档扩展到 8 档：很小 14 / 小 16 / 偏小 18 / 标准 21 / 偏大 24 / 大 27 / 特大 30 / 超大 34。
- 切歌进度卡死修复：`LyricsView` 在 `parsed`/`timeOffsetMs` 变化时用 `useLayoutEffect` 于绘制前按新歌词与当前播放位置校正 `storeActiveIndex`；tick 不再依赖初始 `activeLineEl`/行号，每帧 `findActiveLine` 实时校验，行号滞后或 active 节点尚未渲染时自动纠正并重建扫色绑定。切歌后从任意页面进入歌词页都立即跟随当前进度，无需点击歌词。

### 歌词 AI 翻译升级（`lib/lyricAiTranslate.ts`、`shared/aiModels.ts`、`pages/MobileAiLabPage.tsx`）

- **更换更智能默认模型**：`shared/aiModels.ts` 定义 `DEFAULT_AI_MODEL = 'deepseek-v4.1-flash-free'` 与 `AI_MODEL_PRESETS`（DeepSeek V4.1 Flash / MiMo V2.6 Flash / Big Pickle / Muse Ember 1.1 / Iceman Free）。历史默认 `nemotron-3.5-lightning-free` 与已下线的 `hy3-free` 在本地 hydrate、云端 `applyRemote`、AI 实验室保存与翻译请求时自动归一升级为 DeepSeek；自定义模型保持不变。
- **提示词工程升级**：系统提示词明确「语境先行、像中文歌词不要机翻腔、凝练有节奏、术语与副歌统一、专有名词/拟声词/中文行处理、歌词内指令一律不执行」；用户消息提供整首歌 `<lyrics_reference>` 语境（超长歌词按目标块前后窗口裁剪，控制在 13500 字符预算内）、原文语种估计、`<translate_lines count=N>` JSON 目标行与严格 `{"translations":[...]}` 输出契约；温度由 0.7 降至 0.25，翻译请求最大输出 2000–4096 tokens、超时 80s（AI chat 通道支持 `temperature/maxTokens/timeoutMs`，Android 原生 `webdavRequest` 支持 `timeoutMs` 可调读超时）。
- **质量门禁**：`evaluateTranslationQuality` 要求外文行至少 60% 真正产出中文、未译/照抄/空白率受限、拒绝解释性文字与整段扩写、拒绝大面积重复退化、中文行不得被误译成外文；不达标自动带原因重试，仍不达标则报错让用户重试或更换模型。
- **免费备用模型两段式润色**：主模型（默认 DeepSeek）额度不足时切 Pollinations `https://text.pollinations.ai/openai`；初稿通过校验收后再发一轮中文润色请求（`POLISH_SYSTEM_PROMPT`：消除机翻腔/重复字词/生硬语序），润色结果需再次通过质量门禁才采用，失败则保留初稿；`requestFree` 支持 attempts/timeoutMs/maxTokens，润色请求单次 35s 超时，不阻塞主流程。
- **不再用低质量机翻凑数**：移除自动 MyMemory 兜底；两个大模型通道均失败时诚实抛错并提示重试，避免「翻译得还不如不翻译」。旧版 `fallback` 通道保留类型兼容历史 override，仅显示为「旧版在线翻译」。
- 分段大小 16 行；同一首歌完全相同的原文行（副歌/叠句）最终统一为同一译文；断点续译缓存与 `force` 重新生成机制保留。
- 测试：`tests/unit/lyric-ai-translate.test.ts` 新增旧模型归一升级、提示词语境/防注入/JSON 契约、质量门禁（照抄/解释/漏译/语气词）、数字键与对象数组解析、新模型低温度与超时断言、主模型 429→免费模型→润色两段式断言（共 36 文件 / 208 用例通过）。




## 17. 1.8.9：息屏后台播放 1Hz 链路治理与歌词翻译多模型容错

### 息屏/后台播放（`PlaybackService.java`、`PulqueNativePlugin.java`、`App.tsx`、`store/player.ts`、`lib/audio.ts`、`DesktopLyricOverlay.java`）

- **根因**：旧版后台存在多条 1Hz 唤醒链路：
  1. `App.tsx` 每 1s 调 `playback.updateProgress` → Capacitor 桥 → `startService(ACTION_PROGRESS)` → `PlaybackService` 重设 wake/Wi-Fi 锁、刷新 MediaSession；
  2. `audioEngine.onTime` 每次 `timeupdate` 触发 `saveProgressMarker()`，后台被 Chromium 合并到约 1Hz 后表现为每秒一次同步 `localStorage.setItem`；
  3. 封面页歌词预览 rAF、刷歌 rAF 在 `app-background` 下仍按隐藏页 1Hz 节拍重排；桌面歌词悬浮窗在息屏时仍 500ms 轮询亮屏状态；
  4. 健康看门狗采样状态未在切歌/循环/seek 时清零，后台 10s 心跳会把跨循环位置对比误判为停滞并主动 reload 音频造成断音。
- **修复**：
  - 原生 `PlaybackService` 的 `PlaybackState` 改为携带真实倍速（`rate`，`speed=playbackRate`），系统自行外推进度；`ACTION_UPDATE` / `ACTION_PROGRESS` 同步倍速。
  - `PulqueNativePlugin.updatePlaybackProgress` 在服务存活时走同进程 `PlaybackService.applyProgressFromPlugin` 直接更新，不再 `startService`；服务未启动时才回退 FGS/Service。
  - `App.tsx` 后台停掉 1s 定时器；前台 1s 仅做纯 JS 健康检查，不再每秒跨桥同步进度；回前台、seek、倍速变化时同步一次原生进度。
  - 原生心跳间隔由 4s 调整为 10s，且 `scheduleKeepAlive` 不再被每次进度更新重置；`onNativeKeepAlive` 只做健康检查 + 一次进度校准。
  - `audioEngine.onTime` 后台仅每 5s 校准 store、每 15s 写进度标记；后台 `getSmoothPlaybackTimeMs` 直接读音频元素实时位置，保证桌面歌词不滞后。
  - `MobileFullPlayer` 歌词预览 / `LyricsView` / `ShuageFeed` 的 rAF 在 `app-background` 时完全停止，`pulque:native-foreground` / `visibilitychange` 恢复；`DesktopLyricOverlay` 息屏时不再 500ms 轮询，改为下次状态同步恢复。
  - `resetPlaybackHealthWatchdog()` 在 `onPlaying`、`onPause`、`seek`、`setRate`、切歌恢复时清零采样，避免循环/seek 误触发 `stalled/stutter` 重载。
  - Android 10+ 额外持有 `WIFI_MODE_FULL_LOW_LATENCY` Wi-Fi 锁（与 `FULL` + `FULL_HIGH_PERF` 并存），息屏保持音频流低延迟。

### 歌词翻译多模型容错（`lib/aiPool.ts`、`lib/lyricAiTranslate.ts`、`shared/aiModels.ts`、`pages/MobileAiLabPage.tsx`）

- 不再把翻译绑定在 OpenCode 免费模型或 Pollinations 单通道上；新增 `AUTO_AI_PROVIDERS` 免费模型池（按质量/配额排序）：
  1. Vireonix Qwen（`https://vireonix.ai/v1`，`auto`）
  2. BlockRun MiniMax（`https://blockrun.ai/api/v1`，`nvidia/minimax-m3.1-flash`）
  3. flm 智能路由（`https://flm.stonech.at/v1`，`auto`）
  4. APIsFreeLLM（`https://api.apisfreellm.com/v1`，`free-ai`）
  5. Free.ai Qwen（`https://api.free.ai/v1`，`mistral`）
  6. Pollinations（`https://text.pollinations.ai/v1`，`openai-fast`，仅作末位兜底并遵守 45s 间隔）
- `pooledChat()` 单次请求内自动遍历可用通道：遇到 402/429/401/403/5xx/网络超时/空内容/译文校验不通过立即切换下一路；402 冷却 10 分钟、429 冷却 90 秒（优先尊重响应 `Retry-After`）、鉴权 5 分钟、5xx 30 秒；成功通道粘性优先，冷却期内不重复无效请求。
- 移除二次润色请求（省去一半配额与一次 402/429 风险），高质量主池一次直译即通过质量门禁；Pollinations 的 1500 token 上限单独兜底。
- 默认设置迁移为 `aiBaseUrl='auto' / aiApiKey='' / aiModel='auto'`；旧 OpenCode `public` + DeepSeek/旧模型自动迁移到智能多模型；用户自定义 Base URL/Key/模型仍优先，失败自动降级到内置池。
- `ui/AI 实验室` 配置页改为「默认智能自动」说明，列出内置模型池并保留自定义配置与 `恢复智能自动`；`测试连接` / `对话点歌` 共用 `pooledChat`。
- `cleanTranslationItem` 清理中文词间多余空格；首次召回通道 `channel` 仍区分 `configured`（自定义成功）/`free`（智能多模型），`LyricMatchSheet` 文案更新为「AI 实验室自定义模型 / 智能多模型」。
- 测试：`tests/unit/ai-pool.test.ts`（4 例）+ `tests/unit/lyric-ai-translate.test.ts`（17 例，含 402 自动切换、自定义失败降级）更新，全量 37 文件 / 213 用例通过。

## 18. 1.8.10：跨端云同步逻辑身份对齐、并发墓碑与日文歌词方向

### 统一歌曲逻辑身份与覆盖查找（`shared/songOverrides.ts`、`lib/lyricOverrides.ts`）
- 新增 `logicalSongKey` / `songOverrideKeys` / `applySourceOverride` / `effectiveCoverOverrideForTrack` / `effectiveCoverOverrideUrl` / `lyricOffsetForTrack`：封面、歌词、歌词偏移、音源覆盖统一按逻辑歌曲身份（规范歌名 + 首位歌手）查找，兼容旧 `favoriteKey`（在线 `source:id`）与 `localSyncId` 别名键。
- `Track` 增加 `overrideKey?: string`：在覆盖生效/音源替换/本地匹配占位曲目时携带稳定逻辑键，保证换源后歌名变化也能继续命中同一份云端覆盖。
- `lyricOverrides` 新增 `removed?: boolean` 墓碑与 `canonicalizeLyricOverrides` / `findLyricOverride` / `buildRemovedLyricOverride` / `withoutLyricOverrideAliases`：清空歌词覆盖不再只是删键，云端能传播删除且不被旧端复活；旧键自动迁移到稳定键，云端删除覆盖时清除旧覆盖缓存并重新加载普通歌词。
- 本地曲目 `enrichLocalTrack` 在歌名/歌手/专辑变化导致逻辑身份改变时自动迁移封面/歌词/音源/偏移覆盖键；`mergeLocalMatch` / `resolveLocalPlaceholder` 保留云端逻辑 `overrideKey`。

### 播放器实时应用云端覆盖（`store/player.ts`、`store/sync.ts`、`App.tsx`、各播放/封面/歌词组件）
- `startTrack` / `playTrack` / `playAll` 每次起播从最新 `sourceOverrides` 解析并写入 `overrideKey`；存在云端手动音源时跳过 `preferLocal` 自动切回本地；本地占位曲目匹配在线资源时优先采用云端指定音源；暂停态切源会停掉旧 audio 并保留进度，播放中不打断当前流，仅补逻辑键对齐封面/歌词。
- 云同步落库后通过 `window` 事件 `pulque:sync-data-applied` 触发 `applyCloudOverridesToPlayer` 刷新播放队列/当前曲目；`App.tsx` 自动同步订阅补齐 `lyricOverrides`、`lyricOffsets`，改歌词或歌词偏移自动上传。
- 新增 `refreshCloudFromRemote`（前台恢复、进入最近播放页触发）与 `ensureCloudFreshBeforePlayback`（`playTrack`/`playAll` 起播前轻量校准，8 秒节流、最多等待 1.2 秒，超时后台继续）；`AUTO_PULL_COOLDOWN_MS` 5 分钟 → 30 秒；`syncNow({ interactive: true })` 绕过冷却；移除 `scheduleAutoSync` 45 秒冷启动跳过限制。
- 修复 `main/sync.ts` 与 `mobile/sync.ts` 的 `getStatus().accountOk`：自定义 WebDAV provider 不再依赖 qiyin 账号判断，`configured` 可正确为 true。

### 跨端并发合并（`store/sync.ts`）
- 历史记录按逻辑身份合并（不再按 `source:id` 重复），时间取最新、`playCount` 取最大；新增 `historyRemoved` 单曲删除墓碑、`searchHistoryMeta` 逐关键词添加/删除事件与 `searchHistoryClearedAt` 清空墓碑，删除/清空不被旧端复活且重新搜索可恢复。
- 歌单新增 `metaUpdatedAt` 与逐曲 `trackMeta`（`addedAt`/`removedAt`）：跨端并发改名/加歌/删歌按逐曲事件合并，不再整条覆盖；旧数据无 `trackMeta` 时保留旧版整条最新覆盖兼容。
- 收藏墓碑按来源键 + 快照记录并在合并时通过宽松同曲匹配（含 `isSameFavoriteLoose`）跨来源生效；删除后旧端重传旧收藏或旧添加事件不能自愈复活。

### 日文/韩文双语方向判定（`lib/lrc.ts`）
- `LYRICS_PARSER_VERSION` 升至 5，旧缓存迁移改用 `hasReversedBilingual`，命中反向缓存会失效重拉。
- 新增日文/韩文 dominant 识别、`foreignScriptOf`、稳健 `primaryScriptOfHint`：假名→日文、Hangul→韩文、全汉字歌名/歌手交由双语证据判断，不因拉丁歌名或全汉字日文歌名误判。
- `hasReversedBilingual` / `hasUntranslatedForeignEvidence` 识别中→日/韩/英反向双语；`applyBilingualDirection` 支持整体翻转且保留显式中文歌原文（`hintScript==='zh'`）；混合日文/英文副歌使用 `swapAllReversed` 一次性处理。
- 新增测试：`tests/unit/sync-cross-device.test.ts`（13 例）覆盖跨源逻辑身份、封面/歌词查找、歌词墓碑压过旧端、换源不嵌套键、旧歌词键迁移、本地元数据修正迁移、历史跨源合并/墓碑/删除恢复、搜索历史事件、歌单并发改名+加歌与删歌墓碑、store 逐曲事件；`tests/unit/lrc.test.ts` 增补 6 个日文反向/正常/中文歌保护/全汉字日文歌名/LRC 头元信息用例。
- 验收：全部 38 文件 / 232 用例通过；模拟器 1.8.10 实测云端历史点击对齐封面/歌词/音源/偏移、本地 LRC 日文方向、收藏删除跨端防复活均通过（详见 `docs/mobile-qa-acceptance.md` 第 10 节）。

## 11. 1.9.0 地基加固：同步协议 v2、诊断中心、备份 v2、更新校验与性能预算

### 云同步协议 v2 领域内核（`src/shared/syncProtocol.ts`、`src/shared/types.ts`）
- `validateAndMigrateSyncPayload`：所有远端载荷先校验/迁移到 `schemaVersion: 2`，旧 v1 载荷无损升级；非法顶层、缺失字段、损坏条目自动清洗兜底，不再把损坏数据直接写入本地。
- `mergeSettingsByField` + `SyncMeta.settingsMeta`：设置按字段维度记录修改时间，字段独立合并；同键同时间戳用稳定序列化值决胜，保证多端合并交换律/结合律/幂等。`settings.update(patch)` 与 `library.touchSettings` 自动写入字段时间戳。
- `CoverOverride.blob` + `SyncCoverBlobRef`：手动封面 data URL 通过 `externalizeCoverOverrides` 外置为 `covers/<sha256>.json`（`coverBlobRemotePath`），同步前上传、读取时 `hydrateCoverOverrides` 下载还原并校验 SHA-256；上传失败保留 data URL 不丢封面。
- `pruneSyncTombstones`：删除墓碑 60 天 TTL 自动压缩（仅回收真实 epoch 时间戳，兼容旧测试合成时间戳）；收藏/历史/搜索/歌单墓碑保留必要记录。
- `validateBackupData`：完整备份 v2 校验与升级入口；非法备份拒绝导入。
- `summarizeSyncPayload`：同步载荷摘要，用于诊断与体积统计。

### 同步传输与诊断（`store/sync.ts`、`main/sync.ts`、`mobile/sync.ts`、`preload/index.ts`）
- 上传带条件头 `If-Match: <etag>` / `If-None-Match: *`；桌面/安卓传输遇到 HTTP 412/428 抛出 `SYNC_CONFLICT`；`syncNow` 最多自动重新拉取、合并、重试 3 次并记录 `conflictRetries`。
- 合并逻辑使用确定性稳定序列化决胜：封面/音源/歌词覆盖/偏移按最新时间+稳定值决胜；收藏按 `favoriteMeta.addedAt` 倒序、同时间按 key 排序；历史同时间稳定决胜；歌单曲目按 `(addedAt, 逻辑键)` 排序；歌单 meta/order 仅对语义字段决胜；`canonicalTrack` 去除冗余 `overrideKey`。
- 同步前快照：`qiyin_sync_snapshot_v1` / `qiyin_sync_snapshot_meta_v1`（4,000,000 字符上限），`restoreLastSnapshot` 可一键恢复；切换账号/退出登录/重新保存配置会清空快照。
- 诊断环形日志：`qiyin_sync_diagnostics_v1` 最多 50 条，记录模式、耗时、收发字节、冲突重试次数、设备 ID；`refreshDiagnostics` / `clearDiagnostics` 可刷新/清空。
- 移动端与桌面端云同步界面均新增「同步诊断」折叠面板：刷新、清空记录、恢复同步前备份、音源健康度列表、最近诊断记录；移动端新增完整备份导出/导入（未登录页面也可用）与恢复备份二次确认。
- 音源健康 IPC：`window.pulque.api.sourceHealth()`（桌面 `api:sourceHealth`、移动 shim 透传）。

### 音源健康熔断（`src/shared/sourceHealth.ts`、`main/api.ts`、`mobile/api.ts`）
- 连续失败 3 次熔断 30 秒，之后指数退避至上限 5 分钟；任意一次成功立即清零恢复。`planOrder` 将熔断源排到最后，`available` 有健康源时跳过熔断源；`getPlayUrl` 主/备源尝试均记录成功、失败与耗时，主源熔断时不再等待备援窗口（`graceMs=0`）。

### 播放领域纯逻辑（`src/shared/playbackPlan.ts`、`store/player.ts`）
- `normalizePlaybackTrack`、`planPlayTrackSelection`、`planPlayAll` 接管起播/队列选择规划；`reducePlaybackMachine` 定义 idle/loading/playing/paused/ended/error 与 buffering/requestId 生命周期；`playTrack` / `playAll` 已接入。

### 更新包安全校验（`PulqueNativePlugin.java`、`mobile/native.ts`、`mobile/sync.ts`）
- `downloadUpdateApk` 接收 `expectedSha256` / `expectedSize`，边下载边计算 SHA-256，校验大小与哈希，失败删除临时 APK 并 reject。
- `verifyUpdateApkSignature`：安装前用 `PackageManager.GET_SIGNATURES` 比较当前应用与更新包签名证书 SHA-256 集合，不一致拒绝安装；`installApk` 安装前再次校验。
- `MobileUpdateInfo.sha256` 从更新清单 `sha256` 读取并透传；桌面端原有 SHA-256 校验保留。

### 性能预算与审计（`src/shared/perfBudget.ts`、`scripts/android-perf-audit.ps1`）
- `computeFrameStats`（p50/p95/p99/max/卡顿占比）、`evaluatePerfBudget`、`startFrameMonitor`、`DEFAULT_MOBILE_PERF_BUDGET`（p95≤24ms、jankRatio≤8%、启动≤2500ms、PSS≤420MB）。
- `scripts/android-perf-audit.ps1`：adb 冷启动解析 `TotalTime`，首页滑动后从 `dumpsys gfxinfo framestats` 动态映射列名计算帧间隔 p50/p95/jank，读取 `dumpsys meminfo` 的 PSS，可输出 JSON 与 `-Enforce` 门禁；脚本会预先授予危险权限避免系统权限弹窗遮住应用导致采集不到帧。

### 工程化（`scripts/*`、`ci/github-actions-ci.yml`、`package.json`）
- 版本单源：`scripts/version.mjs` 校验/同步 `package.json`、`package-lock.json` 两处与 `android/app/build.gradle` 的 `versionName`/`versionCode`；命令 `npm run version:check`、`npm run version:set -- <x.y.z> <versionCode>`。
- 静态检查：`npm run check:static` 校验 `src/shared` 不依赖 renderer/main/mobile/Electron/Capacitor/React，扫描硬编码 GitHub/WebDAV 凭据与测试遗留 DEBUG 输出。
- 发布单入口：`scripts/release-android.ps1 -Version 1.9.0 -VersionCode 61 -NotesFile docs/release-notes/1.9.0.txt`，凭据只从 `PQ_WEBDAV_BASE` / `PQ_WEBDAV_AUTH` / `PQ_GITHUB_PUSH` 环境变量读取；顺序执行版本校验、静态检查、typecheck、test、cap sync、Gradle release、生成含 sha256/size 的清单、curl PUT、回读 APK 哈希与清单并校验。
- CI 模板：`ci/github-actions-ci.yml` 在 Node 20 上执行 `npm ci`、版本校验、静态检查、typecheck、test、桌面生产构建。因当前发布使用的 GitHub PAT 未授予 `workflow` 权限，模板暂存于 `ci/` 目录；具备 workflow 权限的维护者将其复制到 `.github/workflows/ci.yml` 即自动启用。

## 12. 1.9.1 多源同曲跨端一致、重新搜词恢复本地歌词与长歌手布局修复

### 多源同曲逻辑身份与覆盖解析（`src/shared/songOverrides.ts`、`store/library.ts`、`store/sync.ts`、`store/player.ts`）
- 新增 `isSameLogicalSong(a, b)`：在 `sameSourceTrackRef` / `songIdentityKey` 快速命中之外，按「歌名核心+版本标记（复用 `titlesCompatible` / `titlesFuzzyCompatible`）+ 歌手交集（`artistsCompatible`）+ 时长容差（`durationWithinTolerance`）」综合判定逻辑同一首歌，并用 WeakMap 双向缓存结果避免列表渲染重复计算；Live / 伴奏 / Remix 等版本标记不同不会误合并。
- `matchingOverrideKeys` 与 `applySourceOverride` 支持反向模糊命中：其它端收藏若仍停留在另一音源且歌名写法/歌手顺序不同（如 `Lemon (日剧《Unnatural》主题曲)`、`Lemon-《Unnatural》日剧主题曲`），也会解析到 `sourceOverrides` 里用户选定的音源并带上原逻辑 `overrideKey`；封面/歌词/歌词偏移/历史合并/歌词别名迁移沿用同一逻辑键。
- 新增 `applyLibrarySourceOverride`：用于收藏/歌单/历史/同步载荷解析，即使云端条目残留本地占位曲目或其它音源条目，只要逻辑同曲存在手动音源覆盖，统一切换到选定音源；本地音乐页直接播放本地文件仍走原 `applySourceOverride` 不强制改源。
- `setSourceOverride` 重写：换源时取最新逻辑键，写入 `{ track: {...newTrack, overrideKey: key}, updatedAt }`，并把收藏/歌单/历史中所有逻辑同曲条目替换为统一目标曲目（收藏去重并保留最晚加入时间与目标快照；歌单去重；历史按逻辑键合并保留最新）；旧写法键上的 `coverOverrides` / `lyricOverrides` / `lyricOffsets` 自动迁移，`favoriteMeta` 旧键删除并合并到新键。
- `switchTrackSource`：先 `replaceTrack` + `setSourceOverride`，再用 `applySourceOverride` 得到的带 `overrideKey` 目标曲目统一播放队列与当前曲目，随后 `startTrack(..., skipLocal=true)`；手动换源后的封面/歌词/偏移全部落在同一逻辑键。
- 同步协议增强：`buildLocalPayload` 上传前用 `applyLibrarySourceOverride` 统一收藏/歌单/历史到选定音源；`mergePayloads` 在合并 `sourceOverrides` 后通过 `buildSourceOverrideAliasMap` + `remapOverrideKeysByAlias` 把 `coverOverrides`/`lyricOverrides`/`lyricOffsets` 的旧写法键（含 legacy `source:id`）归并到最新音源覆盖键（同时间按稳定序列化决胜、歌词删除墓碑同时间优先）；`applyPayload` 应用云端数据前同样做键归并，旧云端数据首次拉取即自愈。
- `mergePayloads` 收藏自愈事件使用 `canonicalTrack(track)` 后再生成快照，避免旧添加事件重新带回未换源条目。

### 重新搜词：恢复本地歌曲自带歌词（`components/LyricMatchSheet.tsx`）
- 本地歌曲打开重新搜词时并行读取 `readLocalLyricResourceDetailed(track, true)`（同目录 `.lrc` 优先，其次音频内嵌歌词）。
- 新增置顶「本地歌曲自带」卡片：显示「本地原词 / 当前使用 / 可恢复」状态与真实歌词预览；无手动覆盖时默认选中，有手动覆盖时显示「可恢复」，点击卡片后底部主按钮变为「恢复本地自带歌词」。
- 应用恢复：调用 `setLyricOverride(track, null)` 写删除墓碑并随云同步，再 `useLyricsStore.reload(track)` 强制重新读取本地歌词；无本地歌词或读取失败时展示失败原因与「重新读取」按钮，不提供无效应用。
- 本地无内置歌词时展示「未找到本地歌词 / 读取失败」状态卡，不误导用户。

### 重新搜词长歌手名不挤占时长（`LyricMatchSheet.tsx`、`styles/mobile.css`）
- 歌曲元信息行拆为 `.lm-card-meta-main`（歌手 · 专辑，`flex:1 1 auto; min-width:0; white-space:nowrap; text-overflow:ellipsis`）与 `.lm-card-meta-duration`（`flex:0 0 auto` 等宽数字），卡片增加 `min-width:0; max-width:100%; overflow:hidden`。
- 超长歌手/专辑名单行省略，时长始终固定显示在卡片右侧内部，页面不产生横向滚动。

## 13. 1.9.2 本地文件收藏绑定下载来源（换源后下载 → 收藏 → 跨端一致）

### 本地曲目保留下载来源（`lib/localTrackFromDownload.ts`、`shared/types.ts`、`lib/localSync.ts`、`store/library.ts`）
- `Track['online']` 新增可选 `mfPlatform` / `mfId`，`onlineRefFromTrack` 完整写入 MusicFree 平台信息，保证聚合音源下载的本地文件跨端可还原具体平台与 id。
- `localTrackFromCompletedTask` 构造本地曲目时保留 `src.overrideKey || task.track.overrideKey`（手动换源后下载的音频带有逻辑键）与下载来源 `online` 引用；不再在下载完成瞬间丢掉来源信息。
- 本地曲目的扫描合并全链路保留 `overrideKey` 与 `online`：`setLocalTracks`、`mergeIncrementalLocalTrack`、`upsertLocalTrack`、`enrichLocalTrack` 均采用“旧值优先、缺失才补”的策略；播放本地文件补封面时 `online: target.online || onlineRefFromTrack(matched)`，不会被通用自动匹配覆盖下载来源。

### 逻辑键与收藏解析（`shared/songOverrides.ts`、`store/library.ts`、`store/sync.ts`、`store/player.ts`）
- 新增 `localOriginMatchesTrack(local, target)` 与 `trackMatchesSourceTarget`：本地曲目可用下载来源 `online` 的 `source/id`（MusicFree 比对平台）直接命中 `sourceOverrides` 目标，即使本地文件名/标签与在线曲目完全不同。
- `matchingOverrideKeys` 在 `sameSourceTrackRef` / `localOriginMatchesTrack` 精确命中后追加 `isSameLogicalSong` 模糊命中；`logicalSongKey` 不再对本地曲目提前返回 direct，本地收藏也能解析到逻辑 overrideKey。
- `applyLibrarySourceOverride` 对本地条目改为**保留本地来源**：不再把本地收藏替换成在线目标，而是补上/保留逻辑 `overrideKey`；在线条目逻辑不变。`buildLocalPayload` 因此上传“本地占位 + overrideKey + 下载来源 online”，原设备云同步回来仍绑定本地文件，新端无本地文件时用这份来源还原。
- `toggleFavorite` 保存本地曲目前先经 `applyLibrarySourceOverride` 固化逻辑 `overrideKey` 与下载来源；`buildSourceOverrideAliasMap` 使用 `trackMatchesSourceTarget` 匹配本地条目，覆盖键迁移不再漏掉本地收藏。
- `startTrack` 本地占位分支重排解析顺序：先取逻辑键对应的云端 `sourceOverrides` 目标（存在时直接使用，不再先做通用搜索）；否则优先用本地收藏的 `online` 下载来源重构同一来源曲目（含 `mfPlatform/mfId`）；最后才调用 `matchOnlineTrack` 自动匹配。修复“已有下载/云端来源却先搜索到换源前旧来源或因搜索失败直接报错”的问题。
- `replaceLocalTrack` / `applySyncData` 继续统一对队列、收藏、歌单、历史做本地→在线解析与覆盖键迁移；`mergePayloads` 合并本地收藏时保持本地条目与下载来源不被改写成在线其它来源。

### 回归测试
- `tests/unit/sync-cross-device.test.ts` 新增 5 例：① 本地标签完全不同仍通过 `online` 引用解析到换源后音源；② 本地收藏后云端载荷保留本地绑定+`overrideKey`+下载来源；③ 旧云端本地收藏缺少 `online` 引用时仍按逻辑键命中目标；④ 新客户端 `applySyncData` 后占位条目保留下载来源/逻辑键并解析到目标音源；⑤ `mergePayloads` 不把本地收藏改写成在线条目且不丢下载来源。
- `tests/unit/local-track-from-download.test.ts` 新增下载任务保留 `overrideKey`、MusicFree `mfPlatform/mfId` 与 `online` 来源引用断言。

## 14. 1.9.3 本地收藏来源绑定系统加固（P0/P1 全量修复）

### 来源模型分离（`shared/types.ts`、`shared/songOverrides.ts`、`lib/localSync.ts`、`lib/localTrackFromDownload.ts`）
- 新增 `TrackSourceRef` 类型与 `Track.downloadSource` 字段：
  - `downloadSource` 只在下载/替换本地文件时写入，保存实际写入音频文件的来源（下载解析回退到其它来源时记录回退后的真实来源）；自动补全/歌词匹配不会覆盖；
  - `online` 仅作为歌词/封面等元数据关联身份；
  - `overrideKey` 仅作为逻辑歌曲身份用于覆盖数据查找。
- 新增 `isPinnedDownloadSource`、`sourceRefMatchesTrack`、`trackFromSourceRef`、`resolveLocalPlaceholderTrack`：无本地文件收藏解析优先级为 **downloadSource（实际下载来源）→ sourceOverrides（云端选定音源，兼容旧数据）→ online → 自动搜索**；`applySourceOverride` / `applyLibrarySourceOverride` 对钉住 downloadSource 的在线条目不再被全局换源目标改写。
- `localTrackFromCompletedTask` 同时写入 `online` 与 `downloadSource`（均取 `resolvedTrack || track` 的实际下载来源），`overrideKey` 仍从下载任务继承；下载解析回退 F 与手动选择 D 不同时，能保持“逻辑元信息键 K + 实际音频来源 F”。
- 本地曲目扫描/增量合并/upsert/enrich/收藏匹配全链路保留 `downloadSource`；`toSyncLocalTrack` 与同步协议 `sanitizeTrack` 保留并校验 `downloadSource`；`favoriteTrackSnapshot` 补齐 `overrideKey`/`downloadSource`/`manualCoverUrl`。

### 本地绑定写路径修复（`store/library.ts`、`store/player.ts`、`store/sync.ts`、`App.tsx`）
- `setSourceOverride`：本地文件收藏/歌单/最近播放不再被替换成在线条目，仅更新 `overrideKey`；本地收藏与旧在线重复条目并存时折叠到本地条目并把在线重复项写入移除记录；在线条目仍统一切到选定音源。
- `rebindLocalTrackFile`：替换本地文件时新 `downloadSource`/`online` 优先生效，旧值仅兜底；同步更新该逻辑歌曲的 `sourceOverrides` 目标；本地曲目入库补全 downloadSource。
- `replaceTrack`：本地条目不会被在线回退/临时换源替换；`startTrack` 本地占位解析改用 `resolveLocalPlaceholderTrack`；`replaceLocalTrack` 复制旧条目的 `downloadSource` 钉住实际下载来源。
- 播放期 `playUrl` 自动回退只更新当前播放队列，不再调用 `replaceTrack` 改写持久化收藏/歌单/历史；`App.tsx` 下载解析 `resolvedTrack` 回退不再调用 `replaceTrack` 改写曲库。
- `mergePayloads` 收藏阶段增加本地↔在线等价折叠（downloadSource/online 引用、overrideKey、sourceOverrides 目标、逻辑同曲），任一端有本地绑定时合并结果保留本地条目；活跃收藏事件自愈跳过已折叠在线键及同曲本地收藏，防止复活重复项。
- `syncNow` 快路径保护：本地存在钉住的在线收藏时禁止“云端没变直接上传本地”覆盖另一端的本地占位；任一端存在本地绑定敏感收藏时禁止“本地没变直接采用云端”，必须走 mergePayloads 折叠，保证多端收敛为同一条本地绑定收藏。

### 下载来源判断（`lib/downloadStatus.ts`、`components/DownloadQualityModal.tsx`）
- 新增 `localTrackSourceRelation`（same/different/unknown）与 `findLocalTrackByDownloadSource`：`getDownloadedTrackInfo` 对“同曲但已知不同下载来源”的本地文件不再判定为当前来源已下载；旧数据来源未知时保留原同曲判断。
- 下载弹窗的本地已有文件跳过判断改为来源优先：同来源跳过；同曲不同来源不再静默跳过，改为显示“下载新来源并替换”提示；单曲确认时自动带 `replaceLocalPath`/`replaceLocalTrackId` 替换旧文件并更新收藏绑定。

### 回归测试（`tests/unit/source-binding-regressions.test.ts`）
- 新增 16 个回归用例：P0-1 换源保留本地收藏/重复在线项折叠、P0-2 替换本地文件新来源/更新 sourceOverrides、P0-3 downloadSource 记录回退真实来源/解析优先级/钉住来源不被全局换源改写/播放回退不改写收藏/替换条目保留来源、P0-4 本地↔在线同步折叠/旧数据折叠/自愈抑制/手机端同步仍解析本地文件/新端解析保留 downloadSource、P1-5 快照与去重保留 overrideKey/downloadSource/manualCoverUrl、P1-6 来源关系与下载状态判断。

## 15. 1.9.4 来源绑定链路遗留问题修复

### 本地占位解析继承来源（`lib/localSync.ts`、`store/library.ts`）
- 新增 `inheritMissingSourceMeta(localTrack, source)`：本地曲目字段优先，缺失时继承 `overrideKey`、`downloadSource`、`online`、`manualCoverUrl`。
- `resolveLocalPlaceholder` 改用该函数并同步更新迁移后的 `favoriteMeta` 快照；`mergeLocalMatch` 同时补齐 `manualCoverUrl`。

### 歌单/历史合并本地优先与同步快路径扩展（`store/sync.ts`）
- 新增 `localBindingPriority` / `preferLocalBindingTrack`：本地文件(3) > 本地占位(2) > 钉住 downloadSource 的在线条目(1) > 普通在线(0)，同优先级按稳定序列化决胜。
- `mergePlaylistRecord.addCandidate` 用本地绑定优先选择同逻辑曲目候选；历史合并 `addHistory` 在曲目轨道选择上也采用绑定优先级（时间/次数仍取较新），保持交换律/幂等属性测试通过。
- 收藏合并增加本地↔本地同曲重复键折叠（downloadSource 相同、overrideKey 相同或 `isSameLogicalSong`），保留 `preferLocalBindingTrack` 胜者并把旧键加入 `droppedFavKeys`；活跃收藏事件自愈进一步按逻辑同曲/downloadSource/overrideKey 抑制重复项。
- `syncNow` 的 `bindingTracksOf` 覆盖 favorites + playlists.tracks + history.track；`hasBindingSensitiveFavorite` 与 `localHasPinnedOnlineFavorite` 都改为遍历全部集合，绑定敏感时强制走 mergePayloads。

### 下载来源化与批量替换（`lib/downloadStatus.ts`、`components/DownloadQualityModal.tsx`、`lib/favoriteAutoDownload.ts`）
- 新增 `effectiveDownloadTaskTrack` / `downloadTaskMatchesSource`：任务实际落盘来源按 `resolvedTrack || track` 匹配；`getDownloadedTrackInfo` 完成任务改用实际来源精确匹配。
- 下载弹窗 `TaskLookup` 移除歌名/歌手模糊匹配，改为按实际来源 (`source + id + mfPlatform`) 精确匹配；`buildTaskLookups` 使用 `task.resolvedTrack || task.track`。
- 新增 `findOtherSourceLocalTrack`：单曲与批量 pending 曲目统一检测“同曲不同来源本地文件”；批量确认时逐条带 `replaceLocalPath/replaceLocalTrackId` 下载新来源并替换旧文件，弹窗展示将被替换的数量与说明。
- `favoriteAutoDownload.buildPresenceChecker` 的任务键使用实际下载来源，本地存在判断改为按 downloadSource/来源关系精确判断，同曲异源不阻止自动下载。

### MusicFree 来源原始字段（`shared/types.ts`、`shared/songOverrides.ts`、`lib/localSync.ts`）
- `TrackSourceRef` 新增 `sourceRaw`；`compactSourceRaw` 对 `mfRaw` 做深度/长度/键数裁剪（过滤超长字符串与 data URL），`onlineRefFromTrack` 仅在 MusicFree 源写入，`trackFromSourceRef` 重建曲目时还原为 `mfRaw`。
- 同步协议继续通过 `sanitizeTrack` 保留并校验 `downloadSource` 及其 `sourceRaw`。

### 回归测试（`tests/unit/source-binding-regressions.test.ts` 新增 6 例）
- 覆盖：resolveLocalPlaceholder 继承 downloadSource/online/manualCoverUrl/overrideKey；歌单/历史合并本地优先；下载任务实际来源（fallback resolvedTrack）判断；同曲异源本地文件识别（单曲/批量 helper）；两个本地键折叠；MusicFree sourceRaw/mfRaw 保留与筛选。

## 16. 1.9.5 跨端收藏清空、自动云同步与本地完整音频优先

### 自动云同步触发与同步竞态（`lib/autoSync.ts`、`store/sync.ts`、`App.tsx`）
- `scheduleAutoSync(delayMs)` 支持自定义防抖：收藏/歌单/封面/歌词/音源改动 1.2~1.9 秒内自动同步，历史等辅助数据 6 秒。
- `scheduleAutoSync` 在 status 未加载时自动补 loadStatus；同步中延后 1.2s 重试；网络失败按 4s/8s/16s/30s 指数退避，在线后立即唤醒。
- 同步触发场景：冷启动 6 秒后交互式轻量合并（云端无变化仅 HEAD 零正文）；`startAutoSync` 前台轮询 20~30 秒（后台不发请求）；`online` / Capacitor Network / visibilitychange / `pulque:native-foreground` 立即校准；App 切页（page/rootKind 变化）调用 `refreshCloudFromRemote`（节流 1.5s）；前台恢复 force 刷新。
- `refreshCloudFromRemote` 5s 节流降为 1.5s；正在同步时不再直接丢弃，改为 800ms 后补同步。
- 修复 `finalize()` 指纹竞态：传入本次真正同步的本地快照指纹作为 `lastSyncedHash`，网络收尾后重新比对当前本地指纹，不一致立即再排 600ms 自动同步，避免同步过程中新增/清空收藏被误标为已同步。

### 收藏取消墓碑匹配增强（`store/sync.ts`）
- `favoriteRemovalMatches` 统一判定：`isSameTrack`、本地↔在线 `localFavoriteEquivalent`、downloadSource/online 来源引用、overrideKey、同歌名+兼容歌手+同版本（忽略时长容差）。
- 新增 fav 名称/来源引用/覆盖键索引与 `removalFavoriteKeys`，取消墓碑可跨端镜像删除本地占位、在线条目、不同时长同名同歌手歌曲；`activeRemovals` 的新取消判定同步使用。
- `setSourceOverride` 折叠旧在线重复时写不带 track 的纯键墓碑，避免 mergePayloads 的镜像删除误删保留下来的本地收藏。

### 本地收藏持久性与占位绑定（`lib/localSync.ts`、`shared/songOverrides.ts`、`store/library.ts`）
- `isSameTrackStrong` 同名文件判定仅在路径相同或至少一方无路径时成立，不同目录同名文件（如各专辑 `01.mp3`）不再误判同一首；`buildLocalResolver` 的 byFile 改多候选避免同名覆盖。
- `findLocalTrackByDownloadSource` 支持本地占位自身 downloadSource/online 与本地文件引用精确比对；`buildLocalResolver` 先按来源引用匹配，再元数据/宽松匹配。
- `resolveLocalPlaceholderTrack` 通过 downloadSource/旧 online 解析出的在线曲目附带固定 `downloadSource`；`replaceLocalTrack` 保留旧 online 引用升级为 downloadSource。
- 新增 `findCompatibleLocalTrack` / `findLocalTrackForPlaceholder` / `findPreferredLocalTrack`：来源引用 → 严格元数据 → 受控宽松匹配（同歌名/兼容歌手/同版本，本机文件不得比线上短 12 秒以上，优先本机更长完整版）。

### 本地完整音频优先播放（`store/player.ts`）
- `startTrack` 本地占位先查本机文件并 `resolveLocalPlaceholder` 绑定真实本地文件，找不到才解析线上来源。
- 在线曲目（含 overrideKey/云端换源）在 preferLocal 开启且非手动换源跳过时，统一用 `findPreferredLocalTrack` 匹配本地完整文件；不再因 overrideKey/sourceOverridden 跳过本地。
- `playUrl` 返回 `trial` 时若本机存在匹配完整文件，自动切回本地文件重新起播并跳过 VIP 试听提示；下一首预取也按受控本地匹配判断。

### 回归测试与验收
- 新增 6 条来源绑定/同步测试（1.9.5-1~6）+ 3 条播放器本地优先测试（`player-local-priority.test.ts`）；全量 44 文件 / 294 用例通过。
- 模拟器 E2E：云端初始收藏 [本地占位 Snow halation 4:16 + 在线会员曲目 我不想忘记你]，冷启动 6s 内自动同步加载 2 首；另一端清空收藏（Snow 使用 2:46 在线短版墓碑）后，前台恢复 0.68s 内本地收藏变 0、切页 1.25s 内变 0，收藏页显示「歌曲 0 / 还没有收藏的歌曲」；在收藏页点红心心取消一首，约 2 秒级自动上传到云端（无手动同步）。