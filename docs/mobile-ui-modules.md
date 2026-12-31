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
