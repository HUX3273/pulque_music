# PQ 音乐开发约定

1. 开发安卓端/移动端界面前，先阅读 `docs/mobile-ui-modules.md`，并在 `src/renderer/src/components/mobile/`、`src/renderer/src/components/SwipePager.tsx`、`src/renderer/src/lib/motion.ts`、`src/renderer/src/lib/useHorizontalSwipe.ts`、`src/renderer/src/components/QqIcons.tsx` 中检索现成模块；有可复用实现必须直接套用，禁止重复造轮子。
2. 新增可复用动效、图标、带数量社交按钮后，同步更新 `docs/mobile-ui-modules.md`。
3. 改变动效参数（缓动、阈值、阻尼）时只改 `src/renderer/src/lib/motion.ts` 并补 `tests/unit/motion.test.ts`。
4. 全屏播放器通过 portal 挂载，写样式时记得带 `.mobile-full-player` 根选择器。
5. 任何带并列 tab 的移动端页面，必须复用 `SwipePager autoHeight`（或 `motion.ts`），不允许再手写一套横向手势判定。
6. 播放页/歌词页动态背景复用 `useCoverTint` + `.mobile-full-bg-aurora`，新增背景动画必须遵守纯 transform/opacity 合成层约束。
7. 设置页子页/底部弹层必须用 `useBackLayer` 接入返回层栈，并用 `useHorizontalSwipe(canNext:false, canPrev:true)` 实现右滑只退最顶层子窗口；新增设置子页复用 `SettingsSubpage` 壳。
8. 封面展示统一走 `Cover` 组件或 `useCoverPlan`，禁止各页面直接读 `track.pic` 拼 `<img>`；手动换封面必须通过 `setCoverOverride`/`setManualCover` 同步删旧缓存并写入新缓存；清理封面缓存不得删除 `coverOverrides`。
9. 封面缓存订阅必须按 `coverCacheKey(track)` 细粒度订阅，禁止整个 App 订阅全局缓存版本；缓存任务并发受 `coverCache.ts` 队列控制，不要绕过队列直接大批量下载。
10. 长文本滚动统一使用 `MarqueeText`（WAAPI 合成线程），不要新增 JS 定时/每帧 rAF 写 transform 的跑马灯；性能优化不得移除动态背景/过渡动效。
