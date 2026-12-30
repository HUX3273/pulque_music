/**
 * 收藏动作 → 下载对话框防误触护栏。
 *
 * 移动端收藏按钮与下载入口在部分页面距离很近；收藏后歌单列表/按钮会发生重排，
 * 触摸产生的幽灵点击（ghost click）可能落到下载按钮上。这里记录最近一次收藏动作时间，
 * 极短时间内（默认 450ms）拒绝打开下载对话框，避免“点收藏却自动触发下载”。
 */
let lastFavoriteActionAt = 0

export const FAVORITE_DOWNLOAD_GUARD_MS = 450

export function markFavoriteAction(now = Date.now()): void {
  lastFavoriteActionAt = now
}

export function isRecentFavoriteAction(now = Date.now(), windowMs = FAVORITE_DOWNLOAD_GUARD_MS): boolean {
  if (!lastFavoriteActionAt) return false
  return now - lastFavoriteActionAt >= 0 && now - lastFavoriteActionAt < windowMs
}

export function resetFavoriteGuardForTest(): void {
  lastFavoriteActionAt = 0
}
