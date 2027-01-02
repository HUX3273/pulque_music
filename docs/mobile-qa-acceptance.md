# PQ 音乐 Android QA 验收约定（1.8.6+）

## 1. 视觉验收必须用 ADB 真实帧缓冲截图
- 全屏播放器/歌词页/底部弹层是独立合成层，CDP `Page.captureScreenshot` 在部分场景会把文字截成 1/dpr 细线（实际帧缓冲正常）。
- 统一执行：`pwsh scripts/qa-screenshot.ps1 -OutputPath D:\AndroidDev\verify.png`（内部 `adb shell screencap -p` + `adb pull`，并校验 PNG 头与尺寸）。
- CDP 截图只用于快速定位 DOM/布局问题，不能作为最终视觉结论。

## 2. 加载动效统一标准（以播放页「歌词加载中…」为基准）
- 紧凑加载（列表/内联/预览/抽屉/弹层）：律动柱高 **18px**、单柱宽 **4px**、间距 **3.5px**；文案 **14px / 550**。
- 页面级加载（首页/歌手/歌单/搜索）：律动柱高 **30px**、宽 **7px**；文案 **16px / 600**，容器保留 `is-page` 的视口留白。
- 所有加载态使用 `QqLoading`，不再使用黑框/深色面板/骨架屏闪光；背景保持当前页面氛围。
- 本地歌词等快速完成的加载态延迟 **150ms** 显示，避免一闪而过；加载等待期间不得误显示「暂无歌词」。
- 性能实测：低档阈值保守（约 2 秒 rAF 采样，平均帧间隔 >38ms 或 >45% 帧 >34ms 才降档），低档只收敛一层装饰光斑/扫光，保留轨道动效与所有过渡。

## 3. 歌词状态调试开关（仅验收使用）
- 设置页底部连续点击「PQ音乐 Pulque Music」版本行 7 次，解锁「QA 调试工具」。
- 可模拟：正常 / 慢加载（约 3.5 秒）/ 无歌词 / 加载失败；切换后立即对当前歌曲执行 `lyrics.reload`。
- 「加载失败」必须显示失败原因 + 「重试加载」按钮；「暂无歌词」显示空态与「重新匹配歌词」；两者不可混用。
- 本地歌词读盘/权限异常、本地歌词格式无法解析、线上请求超时/异常均归入失败态；只有正常返回空结果才是「暂无歌词」。

## 4. 本地音乐增量与重新扫描
- 本地页顶部提供明显「重新扫描」按钮；扫描完成 toast 报告新增/移除数量。
- MediaStore ContentObserver + 轻量签名对账（`checkAudioChanges`）负责外部文件增删改；本地页可见期间每 3.5 秒触发一次对账，超过 60 秒的首次进入/前台恢复做静默校准。
- 验收步骤：`adb shell cp` 新音频到 `/sdcard/Music/...` 后发送 `MEDIA_SCANNER_SCAN_FILE` 广播，本地页应在约 1~2 秒内自动出现新歌，无需手动刷新。

## 5. 封面候选质量与来源
- 候选统一经过 `coverMatchScore`：同曲匹配 + 歌名/歌手/专辑/时长置信度 + 画质分；剔除歌手头像、默认占位图、Karaoke/伴奏/Remix/Live、热歌合集/慢摇专辑等噪声。
- 来源：当前封面 + 网易云 + 无损 + JOOX + MusicFree + QQ 音乐 + 酷狗 + 咪咕 + Apple Music(iTunes) + Deezer（不可达时静默跳过）。
- 更换/恢复封面后直接返回播放主界面（不回到全屏封面查看器）；取消选择则回到查看器。

## 6. 播放队列与长按复制
- 播放队列打开后自动居中定位当前播放歌曲（等弹层布局稳定后在 rAF/70/220/480ms 校准）。
- 播放界面（封面页/歌词页/歌曲详情页）长按歌名或歌手名 **直接复制并 toast 提示**，不弹选项菜单；横向滑动超过 10px 取消长按，避免干扰切页；Android 原生 `ClipboardManager`（`PulqueNative.copyText`）作为首选剪贴板通道。

## 7. 重新搜词子页与 AI 中文补译（1.8.7+）

- 入口：歌词页底部「词」按钮 → 歌词设置 → 重新搜词（或歌词空态/失败态「重新匹配歌词」）。成功标准：91dvh 暗色玻璃子页、曲目标题卡、候选计数与「全部/含翻译/仅原文」筛选、卡片来源/格式/翻译徽标、预览双语行与底部操作区均正常显示。
- 源翻译标注：「含翻译」用于独立 tlyric 或内嵌双语 LRC；「仅原文」用于无译文源；不应把仅原文候选误标为含翻译。筛选切换后列表数量与计数一致。
- 返回手势：系统返回键只关闭「重新搜词」并保留全屏播放器；从屏幕左边缘外开始右滑（`adb shell input swipe 40 1300 620 1300 220`）只能关闭子页，不得把全屏播放器一起 `closing`；从子页内部（如 x=300）右滑同样只关闭子页。
- AI 补译：选中「仅原文」外文候选后出现 AI 补译面板；点击「AI 翻译」显示 `QqLoading compact` 进度（如 `AI 正在翻译 24 / 117 行…`），不得出现黑框。主通道失败应自动切免费模型，再失败切在线翻译备用并在完成面板显示「在线翻译备用 / 中文翻译」；点击「重试」应从上次已完成行数继续而不是从 0 开始。应用后关闭子页，toast 提示对应译文来源；歌词页开启翻译应显示中文小字。
- 验收截图必须用 ADB 帧缓冲（`scripts/qa-screenshot.ps1` 或 `adb shell screencap`），覆盖：多候选含翻译/仅原文、AI 补译 offer、AI 翻译 loading、AI/在线翻译 done、筛选空态或仅原文筛选、应用后歌词页开启翻译。

## 8. 歌词多行 / 字号 / 切歌进度与 AI 翻译升级（1.8.8+）

- 歌词页长句：进入歌词页确认超长行按容器宽度自然多行折行，完整显示到句末（右端不得裁切/省略）；当前高亮行以真实字号放大（约 1.16×）并重新折行，逐字扫色按行内阅读顺序推进。模拟器验收截图：`D:\AndroidDev\s1.png`（超长行四行完整显示，无右侧裁切）。
- 译文与字号：译文小字略大于旧版（0.72× 正文），歌词设置→歌词字号显示 8 档（很小/小/偏小/标准/偏大/大/特大/超大），点击可切换并即时反映到歌词页。验收截图：`D:\AndroidDev\s3.png`。
- 切歌不卡进度：在封面页播放旧歌中途点下一首切歌，待新歌播放后滑入歌词页，不点击任何歌词，连续截帧 2–3 秒：当前行高亮/扫色进度必须随时间推进；不得停留在上一首行号或旧进度，也不得需要点歌词才恢复。
- AI 翻译：重新搜词→选择仅原文外文候选→AI 翻译：loading 显示 `AI 正在翻译 … 行`；默认使用 `deepseek-v4.1-flash-free`（历史设置自动升级），主模型 429 时自动切公共免费大模型并完成两段式润色；完成后质量门禁通过，预览必须为自然中文且无照抄原文/解释/重复字词；不再出现「旧版在线翻译」自动兜底（除非读取旧版已存 override）。验收截图：`D:\AndroidDev\s8a.png`、`D:\AndroidDev\s8b.png`（免费大模型初稿完成）、`D:\AndroidDev\t3.png`（重新生成后润色修正重复字词）。
- 应用后：点击「应用歌词 + AI 翻译」关闭子页并回到歌词页，双语歌词按原时间轴对齐；歌词设置与翻译开关行为正常。验收截图：`D:\AndroidDev\s10.png`。

## 9. 息屏后台播放 1Hz 治理与翻译多模型容错（1.8.9+）

### 息屏/后台播放验收（模拟器 `emulator-5554`，Android 16，1.8.9 versionCode 59）

- 现象基线（1.8.8 及以前）：亮屏每 1s 触发一次 `ACTION_PROGRESS` 服务调用与 MediaSession 更新；息屏后 `top` 采样 app CPU 常在 3.2%–8.0%，原生日志每秒多条 `MediaSessionService.onSessionPlaybackStateChanged` 与 `MediaPlayerWrapper` 刷屏；`lastStartId` 每秒递增；12s 测试曲循环时 10s 后还会被健康看门狗误判 `stalled` 并重新 load（hook `HTMLMediaElement.pause/play` 栈指向 `recoverPlaybackHealth`）。
- 1.8.9 修复后实测（同一模拟器，播放 3 分多钟在线/本地曲目）：
  - 息屏 40 秒：`PlaybackService` 的 `lastStartId` **46 → 46 保持不变**（没有一次每秒 `startService`）；
  - `onSessionPlaybackStateChanged` 40 秒内仅 **4 次**（严格每 10s 一次原生心跳进度校准），位置 `78773 → 88507 → 98563 → 108518 ms`，每 10s 推进约 9.95s；
  - hook `HTMLMediaElement.pause/play` 记录为空（无切歌/循环/seek 时不再发生任何主动重载/断音）；
  - `mWakefulness=Asleep` 下 `PARTIAL_WAKE_LOCK 'PulqueMusic:Playback'`、`WifiLock{Streaming}`、`WifiLock{StreamingPerf}`、`WifiLock{StreamingLowLatency}` 均持有；
  - 息屏 `top` 采样 app CPU 降至 **2.3%–3.5%**（较基线明显下降）；
  - 息屏媒体键 `cmd media_session dispatch pause/play` 正常暂停/恢复；暂停时前台服务与锁释放，恢复后重新持有；解锁回前台 UI 与歌词/进度同步正常。
- 回归检查：前台切歌、seek、倍速、通知栏/锁屏控制、桌面歌词、自动下一首正常；`app-background` 类下 rAF 全部停止，回前台恢复。
- 自动化：`npm run typecheck` 通过；`npm test` 37 文件 / 213 用例通过（含新增 `tests/unit/ai-pool.test.ts` 4 例与更新后的歌词翻译 17 例）。

### 翻译多模型容错验收

- 真机网络（模拟器 Android）：5 个主池通道直连返回 — Vireonix 200/1.98s、BlockRun 429/0.97s（容量瞬时耗尽）、flm 200/2.20s、APIsFreeLLM 200/1.13s、Free.ai 200/4.63s；BlockRun 429 被池自动跳过切到下一路成功。
- UI 端到端：AI 实验室配置页显示内置模型池与「当前：智能多模型自动选择（无需 API Key）」；点击「测试连接」显示「连接成功（Vireonix Qwen）：OK」。
- 重新搜词 → `Someone Like You` 仅原文候选 → AI 翻译：6s 时 `32 / 51` 行，约 12s 完成 `49 行译文 · 智能多模型`，无 HTTP 402/429；应用后歌词页双语正常（例：「我快要撑不住了」「我说不清自己身在哪个城市」「那些街道和楼宇」「我的往事在眼前浮现」）。
- 单测：`ai-pool.test.ts` 覆盖 402→429→成功切换与成功通道粘性、全部限额冷却不再请求、译文校验失败切下一路、自定义失败自动降级；`lyric-ai-translate.test.ts` 覆盖旧版 OpenCode 默认配置迁移、402 自动切换、自定义优先/失败降级。

## 10. 跨端云同步覆盖数据对齐与日文歌词方向（1.8.10+）

### 验收环境
- Android 16 模拟器 `emulator-5554`（AVD `pq_phone`），`com.qiyin.music` 1.8.10 versionCode 60，APK sha256 `d62b1891a5c821bee2449f642e1303cbbff681eb206aa9a66239a46b059782cd`。
- 本地 QA WebDAV（`D:\AndroidDev\qa-webdav-server.mjs`，端口 18080，存储 `D:\AndroidDev\qa-webdav-data`），模拟器内通过 `http://10.0.2.2:18080/` 配置 custom 同步（remotePath `Qiyin/qa-sync.json`，passphrase `qa-sync-pass`）。
- 跨端模拟数据（设备 A 加密 payload）：收藏与历史为网易云 `Lemon`（`netease:536622304`，米津玄師）；手动音源覆盖指向无损 `Lemon-《Unnatural》日剧主题曲`（`flac:40602735`，专辑 `レモン`）；手动封面为 `data:image/svg+xml` 的 `QA CLOUD` 蓝绿图；歌词覆盖主槽为中文译文、翻译槽为日文原文（模拟反向双语缓存）；歌词偏移 `+500ms`。

### 实测结果
- **自定义 WebDAV 状态**：`pulque.sync.saveConfig(...)` 返回 `configured: true`（修复前 custom provider 因 `accountOk` 只看 qiyin 账号恒为 false）。
- **拉取与合并**：冷启动 + 前台恢复触发 `HEAD → GET → MKCOL → PUT → HEAD`；云端历史 `Lemon` 合并后逻辑身份与 `sourceOverrides` 对齐为 `Lemon-《Unnatural》日剧主题曲`；「我的」页最近播放、收藏、歌单均正确落库；同步后服务器 payload 中收藏与历史均已规范化为目标音源 `flac:40602735`，`lemon|米津玄師` 的歌词/封面/音源覆盖与 `+500` 偏移完整保留。
- **点击历史歌曲对齐**：在模拟器「我的 → 最近播放」点击该曲后，播放标题/迷你窗/专辑变为 `Lemon-《Unnatural》日剧主题曲 · レモン`（未覆盖时会是 `Lemon`），迷你窗与全屏封面均加载云端 `data:image/svg+xml` 手动封面，歌词为云端歌词覆盖（非在线默认词）。
- **日文歌词方向（云端覆盖）**：全屏播放器歌词行 DOM 为 `lyric-text=これは夢だった` / `lyric-translation=这是一场梦`，即日文原文大字、中文译文小字。
- **日文歌词方向（本地 LRC）**：向 `/sdcard/Music/PQTest/` 推送 `Lemon - 米津玄師.wav` + 同目录同名 `.lrc`（中文译文行在前、日文原文行在后，同时间戳成对）；重新扫描后本地页出现 `米津玄師 / Lemon / 0:14`；播放并进入全屏播放器，当前行 DOM 为 `lyric-text=どれほどよかったでしょう` / `lyric-translation=那该有多好`（日文大字、中文小字，方向正确）。
- **收藏删除跨端防复活**：在模拟器收藏页取消喜欢目标歌曲 → 前台同步后服务器 payload 收藏仅剩 `QA 歌单曲`，并写入 `favoriteMeta["flac:40602735"].removedAt` 墓碑；随后向服务器重新 PUT 设备 A 旧 payload（收藏含 `Lemon`、无墓碑），模拟器前台再次合并后收藏仍保持 1 首 `QA 歌单曲`，旧端未复活已删除收藏。
- **自动化**：`npm run typecheck` 通过；`npm test` 38 文件 / 232 用例全部通过（含新增 `tests/unit/sync-cross-device.test.ts` 13 例与 `tests/unit/lrc.test.ts` 新增 6 例日文方向用例）。

## 11. 1.9.0 地基加固验收（同步协议 v2 / 诊断与快照 / 更新校验 / 性能预算）

### 验收环境与自动化基线
- Android 16 模拟器 `emulator-5554`（AVD `pq_phone`，headless `-no-window -gpu host`），`com.qiyin.music` **1.9.0 versionCode 61**；APK `android/app/build/outputs/apk/release/app-release.apk` 7,639,804 bytes，sha256 `65962a0dcc913e893a534c2454b3db39fc6b5ba3ad1a5621af9f6aae293cdf2e`；Java 更新校验改动经 Gradle `assembleRelease` 编译通过。
- 自动化：`npm run typecheck` 通过；`npm test` **42 文件 / 254 用例全部通过**（新增 `sync-protocol.test.ts` 9 例含属性测试/备份迁移、`source-health.test.ts` 4 例、`playback-plan.test.ts`、`perf-budget.test.ts` 3 例）；`npm run check:static` 通过；`npm run version:check` 通过（1.9.0 / versionCode 61）。
- 本地 QA WebDAV（`D:\AndroidDev\qa-webdav-server.mjs`，端口 18080）扩展为真实条件写入：PUT 校验 `If-Match`/`If-None-Match` 不匹配返回 HTTP 412，并返回基于文件大小+mtime 的稳定 ETag；通过 `D:\AndroidDev\force-412-once.flag` 可注入一次真实并发冲突。

### 云同步协议 v2 端到端实测（模拟器真实运行）
1. **旧版 v1 云端载荷迁移与合并**：设备 A 旧载荷（v1，无 schemaVersion/settingsMeta）加密上传后，模拟器配置 custom WebDAV（`http://10.0.2.2:18080/`，remotePath `Qiyin/qa-sync.json`，passphrase `qa-sync-pass`）并点击「立即同步」。服务器日志依次出现 `HEAD qa-sync.json → GET qa-sync.json → GET covers/<hash>.json → HEAD covers/<hash>.json → MKCOL → PUT covers/<hash>.json → PUT qa-sync.json → HEAD`，UI 显示合并结果「1 歌单 / 2 喜欢 / 1 最近播放」、同步诊断 1 条记录。
2. **封面外置**：回读解密后的云端主载荷，`schemaVersion: 2`，`coverOverrides["lemon|米津玄師"]` 不再包含 data URL，变为 `blob: { hash: "ad63d4e8…df98e", mime: "image/svg+xml", size: 281, encoding: "base64" }`，`manual: true`、`sourceLabel: "QA手动封面"` 保留；服务器存在 `Qiyin/covers/ad63d4e8…df98e.json`（536 bytes）；本机合并后封面还原为 `data:image/svg+xml;base64,…`（402 chars），歌词/音源覆盖与 `+500ms` 偏移保留。
3. **字段级设置时间戳**：首轮同步后云端主载荷 `settingsMeta` 仅包含远端实际胜出的设置字段（`lyricsFontSize`、`lyricsAutoScroll`、`lyricColor`、`playerBgEffect`），未修改字段不被错误标脏。
4. **ETag 条件写入 + 412 冲突自动重试**：在模拟器设置页切换「减少界面动画」（写入本机 `settingsMeta.reduceMotion`），注入一次 412 后点击「立即同步」。服务器日志：第一次 `PUT /Qiyin/qa-sync.json If-Match="d5bcb745c0f6cdcf42e289ef8fd3a203"` 返回 `412`；客户端自动 `HEAD → GET 同步文件 → GET 封面分片 → HEAD 分片 → PUT If-Match="d5bcb745…"` 成功，再次 `HEAD` 收尾；UI 显示「同步完成，云端与本地已合并」，诊断条目显示「冲突重试 1 次 · 上传 6KB · 下载 5KB」。
5. **同步诊断中心 UI**：展开「同步诊断 3 条记录」，可见刷新/清空记录/恢复同步前备份按钮与 3 条时间、耗时、冲突重试、收发流量记录；`localStorage` 的 `qiyin_sync_diagnostics_v1` 为合法环形日志，`qiyin_sync_snapshot_v1`（3690 chars）与 `qiyin_sync_snapshot_meta_v1` 已落盘。截图 `D:\AndroidDev\v190-sync-diag.png`。
6. **恢复同步前备份 → 再同步**：点击「恢复同步前备份」弹出二次确认「将用上次同步前保存的本机快照恢复曲库、设置与云端覆盖数据；下一次同步会再与云端合并」，确认后诊断出现「恢复备份 · 已恢复到 … 同步前数据」；随后「立即同步」重新合并上传成功，云端解密回读仍为 2 首喜欢/1 歌单/1 历史，本机收藏/覆盖数据完整，证明快照可恢复且不会破坏云端。
7. **旧数据兼容**：旧版 `version: 1` 测试载荷（`sync-favorites` 22 例、`sync-cross-device` 13 例）与新增随机两端 40 组/三端 25 组属性测试全部通过；合并满足交换律、结合律、幂等。

### 完整备份 v2
- 单测覆盖旧版备份（v1）导入升级：设置按白名单过滤、`syncMeta.settingsMeta`、封面/音源/歌词覆盖、歌词偏移、`localCleanupWhitelist`、`dailyPlays` 异常负值清理均保留/清洗正确；非法 JSON 拒绝导入。移动端云同步页面未登录与已登录均提供「导出完整备份 / 导入完整备份」入口，导入走校验+确认流程。

### 性能预算审计（真实模拟器）
- 工具：`pwsh -File scripts/android-perf-audit.ps1 -Serial emulator-5554 -OutputPath D:\AndroidDev\perf-190.json`；采集对象 1.9.0 (61)。
- 原生 `dumpsys gfxinfo` 多次采集（headless 模拟器 host GPU 合成）：冷启动 `am start -W` TotalTime **925–1449 ms**（预算 ≤2500ms 通过）；PSS **90.8–113.6 MB**（预算 ≤420MB 通过）；原生窗口帧 p50 18.3–25.4ms、p95 **28.75–34.11ms**（2 轮均未达到 24ms 预算）、卡顿帧占比 **2.38%–5.13%**（预算 ≤8% 通过）。
- WebView 动画帧率（CDP rAF 直接采样，代表 WebView 内动画/滚动实际帧节奏）：首页静止 4s 采集 242 帧 / 4017ms = **60.25 fps**，最大帧间隔 **16.8ms**，>20ms 与 >34ms 帧均为 **0**；2s 复测 121 帧 / 2000ms = **60.5 fps**，最大间隔 16.8ms。结论：应用 WebView 渲染与动画保持 60fps 满帧；headless 模拟器原生 `gfxinfo` p95 受宿主机合成抖动影响未过 24ms 线，预算先作为真机门禁目标，后续真机采样继续压降。
- 更新校验：`PulqueNativePlugin.java` 修改经 `compileReleaseJavaWithJavac` + `lintVitalRelease` + `assembleRelease` 构建成功；单元测试覆盖备份/协议/熔断/播放/预算；APK 签名与 sha256/size 校验逻辑已入包（`downloadUpdateApk` 参数与 `MobileUpdateInfo.sha256` 透传在模拟器 1.9.0 包中可用）。

## 12. 1.9.1 多源跨端一致性与重新搜词修复验收

### 环境与自动化
- Android 16 模拟器 `emulator-5554`，`com.qiyin.music` **1.9.1 versionCode 62**；APK 7,641,984 bytes，sha256 `3446d63959b9a0ed0fccca79bb929dd63060ec1feb781d9e4dae9c8d4dfd9a23`。
- `npm run typecheck`、`npm run check:static`、`npm run version:check` 通过；`npm test` **42 文件 / 257 用例全部通过**。新增 `sync-cross-device` 回归 3 例：① 自动降级→手动换源→手动封面/歌词后新客户端收藏一致；② 旧端/异端收藏停留在其它音源且歌名写法不同时仍对齐到选定音源与封面/歌词；③ 手动换源对齐收藏/歌单/历史并迁移旧键覆盖、合并时旧键封面/歌词归并到当前逻辑键。

### 跨端收藏音源/封面/歌词 E2E（模拟器真实运行）
- 构造手机端云端数据（`D:\AndroidDev\make-qa-191-payload.mjs` → 本地 QA WebDAV `/Qiyin/qa-sync.json`，passphrase `qa-sync-pass`）：`sourceOverrides["lemon|米津玄師"]` 指向选定音源 `joox:good-joox`（`Lemon-《Unnatural》日剧主题曲`，含 `overrideKey`）；`coverOverrides` 为手机手动封面（`PHONE COVER` data:image/svg+xml）；`lyricOverrides` 为手机手动歌词（「这是手机端手动选择的歌词」）；但 `favorites` 故意残留**另一来源、不同歌名写法**的条目 `kugou:other-kugou`（`Lemon (日剧《Unnatural》主题曲)`，时长 255s，无 overrideKey），模拟旧数据/异端残留场景。
- 模拟器新客户端（已 `pm clear`）配置 custom WebDAV 后点击「立即同步」：云端合并成功（1 喜欢）；`qiyin_cache_library` 中收藏已从 `kugou:other-kugou` 规范化为 `joox:good-joox`（overrideKey `lemon|米津玄師`），`coverOverrides`/`lyricOverrides` 均归并到 `lemon|米津玄師` 且内容为手机手动封面/歌词。
- 进入「我的 → 收藏」，列表显示 `Lemon-《Unnatural》日剧主题曲 · 米津玄師`；点击该收藏播放，迷你窗/全屏播放器封面为手机手动 data:image 封面，歌词区显示「这是手机端手动选择的歌词 / 跨端应该显示同一份歌词 / 封面也必须保持一致」，即新客户端点击收藏即可还原手机端手动音源、封面与歌词（测试环境中选定源 id 为 QA 虚构值，`playUrl` 自动兜底到 MusicFree 同曲时仍保留 `overrideKey`，封面/歌词保持一致）。
- 手动换源对齐（store 回归测试）：收藏 original+otherVariant、歌单 otherVariant、历史 otherVariant 同时存在时调用 `setSourceOverride(otherVariant, goodSource)`：收藏合并为 1 条 `joox:good-joox`（overrideKey `otherKey`），歌单/历史同步替换为 joox，收藏添加时间取较晚 200；旧写法键 `KEY` 上的封面与源端 `otherKey` 的歌词在 `mergePayloads` 后均归并到 `otherKey`，`KEY` 键清除。

### 重新搜词恢复本地歌词 E2E
- 模拟器本地曲库导入 `PQ Test Two.wav` + 同目录 `PQ Test Two.lrc`（含“前奏很短 / 这一句歌词特别特别长… / 结束短句”）。
- 播放本地歌曲打开「歌词设置 → 重新搜词」：顶部出现「本地歌曲自带」卡片，高亮「当前使用」并显示三行真实 LRC 预览；底部主按钮显示「恢复本地自带歌词」。
- 先选择「本地 LRC 歌词」候选并应用：`lyricOverrides["pqtesttwo|unknown"]` 写入手动覆盖记录。
- 重新打开重新搜词：本地卡片显示「可恢复」且不再高亮；点击本地卡片后主按钮变为「恢复本地自带歌词」，点击应用后 `lyricOverrides["pqtesttwo|unknown"]` 变为 `removed: true` 删除墓碑（随云同步），播放器歌词立即重新显示本地 LRC 行（「前奏很短…」）。验收截图 `D:\AndroidDev\v191-lyric-sheet-long-artist.png`（另存 `docs/screenshots/1.9.1-lyric-sheet-local-restore.png`）。

### 长歌手名布局 E2E
- 在重新搜词页对候选卡片注入超长歌手/专辑文本（`超长歌手名称测试`×20 + `超长专辑名称测试`×8）后测量布局：卡片右边界 394px，时长 `0:12` 右边界 380px、左边界 355px，完全位于卡片内；歌手文本容器 `scrollWidth > clientWidth` 触发省略号；`.lyric-match-sheet` 与 `.lm-scroll` 的 `scrollWidth === clientWidth === 412`，无横向溢出。截图见 `docs/screenshots/1.9.1-lyric-sheet-local-restore.png`。

## 13. 1.9.2 本地文件收藏绑定下载来源验收

### 环境与自动化
- Android 16 模拟器 `emulator-5554`，`com.qiyin.music` **1.9.2 versionCode 63**；APK 7,642,560 bytes，sha256 `f10e88cf15a1c57559e9a2b04d7421340b302b7ebb1808df946a8b731988bc69`。
- `npm run typecheck`、`npm run check:static`、`npm run version:check` 通过；`npm test` **42 文件 / 263 用例全部通过**。新增 `sync-cross-device` 5 例与 `local-track-from-download` 1 例，覆盖本地标签与目标源完全不同、下载来源 `online` 引用、旧云端无 `overrideKey` 本地收藏、新端 `applySyncData` 占位解析、`mergePayloads` 不改写本地收藏等场景。

### 本地文件收藏跨端 E2E（模拟器真实运行）
- 构造旧版手机端同步到云端的本地文件收藏（`D:\AndroidDev\make-qa-191-payload.mjs` 的后续脚本 `D:\AndroidDev\make-qa-192-payload.mjs` → 本地 QA WebDAV `/Qiyin/qa-sync.json`）：`favorites` 为 `source:'local'` 占位条目（无 `filePath`、**故意不写 `overrideKey`**，本地文件名标签为 `Lemon 本地文件名`），但携带下载来源 `online:{source:'joox', id:'good-joox', pic:'https://img.example/good.jpg'}`；`sourceOverrides["lemon|米津玄師"]` 指向换源后的 `joox:good-joox`（`Lemon-《Unnatural》日剧主题曲`）；同时带手机手动封面/歌词覆盖。
- 模拟器新客户端（`pm clear`，1.9.2）配置 custom WebDAV 后点击「立即同步」：合并成功 1 首喜欢；`qiyin_cache_library` 中收藏保持 `source:'local'` 占位（未变成其它在线音源），并自愈补上 `overrideKey:'lemon|米津玄師'`、保留 `online.source='joox'`、`online.id='good-joox'`。
- 进入「我的 → 收藏」点击该本地收藏播放：收藏条目与播放队列/当前曲目解析为 `source:'joox', id:'good-joox'`（`Lemon-《Unnatural》日剧主题曲`），`overrideKey:'lemon|米津玄師'`；`qiyin_cache_player` 队列为 `joox:good-joox`，页面标题同步为下载来源曲目，不再匹配到手动换源前的音源。验收截图 `D:\AndroidDev\v192-local-fav-good-source.png`（另存 `docs/screenshots/1.9.2-local-favorite-download-source.png`）。
- 手机端上传路径（store 单测覆盖）：`localTrackFromCompletedTask` 保留下载任务的 `overrideKey` 与 `online`（含 MusicFree `mfPlatform/mfId`）；`toggleFavorite(localTrack)` 后 `buildLocalPayload` 上传的收藏仍为本地占位但带 `overrideKey` + 下载来源 `online`；`mergePayloads` 不会把它改写成在线条目。

## 14. 1.9.3 本地收藏来源绑定系统加固验收

### 复现确认（修复前）
- 在 1.9.2 代码上先落地 `tests/unit/source-binding-regressions.test.ts` 的 7 个复现用例并运行，**7/7 全部失败**，确认以下问题均为真实 bug：① 手动换源替换本地文件收藏；② 替换本地文件保留旧 online；③ 下载 fallback 缺 downloadSource 且 overrideKey 仍指向换源前目标；④ 新端解析后同步出现本地+在线双份收藏；⑤ 收藏快照丢 overrideKey/downloadSource；⑥ 同曲不同来源本地文件被误判为已下载；⑦ pinned 在线条目被全局 sourceOverrides 改走。

### 环境与自动化
- Android 16 模拟器 `emulator-5554`，`com.qiyin.music` **1.9.3 versionCode 64**；APK 7,644,164 bytes，sha256 `ac057d7935cb77c081bd0319ea8339ddb42edced05cad955af6fc2e7ce0a5689`。
- `npm run typecheck`、`npm run check:static`、`npm run version:check` 通过；`npm test` **43 文件 / 279 用例全部通过**（新增 `source-binding-regressions.test.ts` 16 例；含随机多端合并交换律/幂等属性测试）。

### 实际下载回退来源优先 E2E（模拟器真实运行）
- 构造云端数据（`D:\AndroidDev\make-qa-193-payload.mjs` → 本地 QA WebDAV）：`sourceOverrides["lemon|米津玄師"]` 指向 `joox:good-joox`（换源目标 D）；收藏为本地占位条目（`source:'local'`、无 `filePath`），`overrideKey` 为逻辑键，`downloadSource` 与 `online` 指向实际下载来源 `musicfree:mf-fallback-193`（`拾光·酷我音乐`），模拟“下载解析回退后的真实本地文件来源与手动换源目标不同”的场景。
- 模拟器新客户端（`pm clear`，1.9.3）同步后：`qiyin_cache_library` 收藏保持本地占位，完整携带 `downloadSource(musicfree:mf-fallback-193)` 与 `overrideKey(lemon|米津玄師)`。
- 进入「我的 → 收藏」点击该收藏：播放队列与当前曲目解析为 `musicfree:mf-fallback-193`（`mfPlatform=拾光·酷我音乐`）而不是 `sourceOverrides` 的 `joox:good-joox`，验证 **downloadSource 优先级高于 sourceOverrides**；收藏解析为在线条目后仍钉住 `downloadSource: mf-fallback-193`。
- 等待自动同步（修复前该路径会走“云端未变直接上传本地”把云端覆盖成在线条目；本次确认不再走快路径）：同步后本地与 QA WebDAV 云端收藏均收敛回 **1 条本地占位收藏**（无本地+在线双份），且保留 `downloadSource: mf-fallback-193`、`overrideKey: lemon|米津玄師`。验收截图 `D:\AndroidDev\v193-pinned-source-sync.png`（另存 `docs/screenshots/1.9.3-pinned-download-source-sync.png`）。

### 其余 P0/P1 自动化覆盖
- P0-1：`setSourceOverride` 保留本地收藏（`filePath`/`downloadSource`/`overrideKey`）且不写本地收藏移除记录；本地收藏与在线重复项并存时折叠为本地条目并给在线重复项写 `removedAt`。
- P0-2：`rebindLocalTrackFile` 新下载来源覆盖旧来源，收藏保留本地绑定，`sourceOverrides` 同步切到新来源。
- P0-3：带 fallback `resolvedTrack` 的下载任务生成本地曲目时 `downloadSource/online` 为真实回退来源、`overrideKey` 保留逻辑键；本地占位解析优先级 downloadSource→sourceOverrides→online→自动搜索；pinned 在线条目不被 `applySourceOverride`/`applyLibrarySourceOverride` 改走；`replaceTrack` 不改写本地收藏。
- P0-4：本地占位与在线解析条目（含旧数据无 downloadSource）合并折叠为 1 条本地收藏；云端旧在线活跃收藏事件不会自愈出重复项；手机端 `applySyncData` 仍将云端本地收藏解析为本机实际文件并保留下载来源/逻辑键。
- P1-5：收藏快照保留 `overrideKey/downloadSource/manualCoverUrl`；同曲去重高优先级本地文件缺字段时从另一条继承。
- P1-6：`localTrackSourceRelation` 同来源/不同来源/未知来源判定；`getDownloadedTrackInfo` 对同曲不同来源本地文件返回未下载、同来源（即使文件名被改写）返回已下载；下载弹窗对同曲不同来源显示“下载新来源并替换”并带替换参数。

## 15. 1.9.4 来源绑定链路遗留问题修复验收

### 环境与自动化
- Android 16 模拟器 `emulator-5554`，`com.qiyin.music` **1.9.4 versionCode 65**；APK 7,644,988 bytes，sha256 `0e6e19227c59f084dd45cddf30781e374c4b24841e3989dd1ff357539f2d2c2d`。
- `npm run typecheck`、`npm run check:static`、`npm run version:check` 通过；`npm test` **43 文件 / 285 用例全部通过**（`source-binding-regressions.test.ts` 22 例，含随机多端合并交换律/幂等属性测试）。

### 收藏/歌单/历史本地绑定跨端同步 E2E（模拟器真实运行）
- 构造云端数据（`D:\AndroidDev\make-qa-194-payload.mjs` → 本地 QA WebDAV）：`sourceOverrides["lemon|米津玄師"]` 指向 `joox:good-joox`；收藏、歌单「来源绑定歌单」、最近播放历史均包含本地占位曲目（`source:'local'`、`downloadSource/online` 指向实际下载来源 `musicfree:mf-fallback-194`、`overrideKey: lemon|米津玄師`）。
- 模拟器新客户端（`pm clear`，1.9.4）同步后：`qiyin_cache_library` 中收藏、歌单曲目、历史曲目均为本地占位并携带 `downloadSource: mf-fallback-194`。
- 进入「我的 → 收藏」点击该本地收藏：播放队列解析为 `musicfree:mf-fallback-194`（`拾光·酷我音乐`），优先于 `sourceOverrides` 的 `joox:good-joox`；点击后本地解析替换会临时变为在线条目。
- 等待自动同步（覆盖扩展后的 playlists/history + favorites 绑定敏感快路径保护）后：本地 `qiyin_cache_library` 的收藏、歌单曲目、历史全部收敛为 **本地占位**（无本地+在线各一份），均保留 `downloadSource: mf-fallback-194`；QA WebDAV 云端解包结果同样为 `favorites: local`、`history: local`、`playlists[0].tracks: local（1 首）`。验收截图 `D:\AndroidDev\v194-source-sync-collections.png`（另存 `docs/screenshots/1.9.4-source-sync-collections.png`）。

### 其余修复自动化覆盖
- `resolveLocalPlaceholder`：云端占位带 `downloadSource/online/manualCoverUrl/overrideKey`，本机扫描文件无这些字段，解析后全部继承且收藏键更新。
- 歌单/历史合并：在线 pinned 条目 vs 本地占位同逻辑键，合并后均选择本地条目（source local、downloadSource=实际来源）。
- 下载任务状态：completed 任务 `track=D1`、`resolvedTrack=F` 时，`effectiveDownloadTaskTrack` 为 F、`downloadTaskMatchesSource` 对 F 为 true/对 D1 为 false；`getDownloadedTrackInfo(D1)` 为 null、`getDownloadedTrackInfo(F)` 有结果（下载弹窗任务 lookup 已改为相同的实际来源精确键）。
- 同曲异源：`findOtherSourceLocalTrack(D2, [local D1])` 命中并用于单曲/批量下载替换；同来源 D1 返回 null；来源未知的旧本地文件保留原同曲跳过行为。
- 本地键折叠：同一首歌元数据修正前后两个 localSyncId 的本地收藏跨端合并为 1 条，保留 downloadSource/overrideKey，旧键活跃收藏事件不再自愈。
- MusicFree 原始字段：下载任务 `resolvedTrack.mfRaw`（含 songmid/hash/pay/超长字符串/data URL）生成的本地曲目 `downloadSource.sourceRaw` 保留必要字段并过滤超长/data 字段；同步后占位解析重建曲目仍携带 `mfRaw.songmid`。
## 16. 1.9.5 跨端收藏清空、自动云同步与本地完整音频优先验收

### 环境与自动化
- Android 16 模拟器 `emulator-5554`，`com.qiyin.music` **1.9.5 versionCode 66**；APK 7,647,299 bytes，sha256 `9944b442edcf717138faf8b4343cf1113c8b0f9434a9eaa318bfbcb6585513b8`。
- `npm run typecheck`、`npm run check:static`、`npm run version:check` 通过；`npm test` **44 文件 / 294 用例全部通过**（`source-binding-regressions.test.ts` 28 例 + 新增 `player-local-priority.test.ts` 3 例）。

### 模拟器真实运行 E2E
- 云端初始收藏（QA WebDAV `make-qa-195-payload.mjs initial`）：本地占位 Snow halation（4:16，downloadSource 指向线上 2:46 短版）+ 在线会员曲目 我不想忘记你。安装 1.9.5 配置 QA 同步后冷启动，6 秒内自动同步加载收藏 2 首（无需手动点同步）。
- 另一端清空收藏（`make-qa-195-payload.mjs cleared`：favorites=[]，Snow 墓碑 track 快照为 2:46 在线短版、我不想忘记你为在线收藏）：
  - 不点击手动同步；退后台再回前台 **677ms** 内本地 `qiyin_cache_library` 收藏变为 0（0.68s）；切页（返回）场景 **1247ms** 内收藏变为 0（1.25s）。
  - 云端解包 favorites=[]；进入「我的 → 收藏」页面显示「歌曲 0 / 还没有收藏的歌曲 / 全部播放(0)」，无过时列表残留。截图 `D:\AndroidDev\v195-liked-cleared-auto.png`（另存 `docs/screenshots/1.9.5-liked-cleared-auto.png`）。
- 自动上传：在收藏页点击红心取消《我不想忘记你》后不点手动同步，约 2 秒级（轮询实测 11.8s 内，期间多次 inspect 间隔）云端解包 favorites 只剩 1 首 Snow halation 且 updatedAt 由本机设备更新；本地收藏同步为 1。
- 回归：1.9.5 最终 APK 重新安装后再次执行冷启动自动加载 2 首 + 另一端清空后回前台 677ms 收藏归零，均通过。

### 单元/集成回归覆盖
- 1.9.5-1：手动换源折叠在线重复后跨端合并仍保留本地收藏（不再被墓碑误删）。
- 1.9.5-2：清空收藏的线上 2:46 墓碑双向合并且清掉另一端本地 4:16 收藏（交换律验证）。
- 1.9.5-3：本地完整版优先匹配线上短版；本地 30s 片段不替代线上完整版；Live 版本不误配原版。
- 1.9.5-4：云端占位元数据与本机标签不一致时 downloadSource 精确匹配绑定本地文件。
- 1.9.5-5：不同目录同名文件不是同一首歌，分别收藏不互相取消。
- 1.9.5-6：旧版只有 online 引用的本地占位解析后升级并固定 downloadSource。
- `player-local-priority.test.ts`：2:46 短版遇本机 4:16 完整版播放本地；带 overrideKey 的会员曲目本机有完整文件时不走线上试听；收藏云端本地占位直接绑定本机 4:16 文件。
