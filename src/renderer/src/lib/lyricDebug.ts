/**
 * QA 歌词状态模拟开关（设置页连续点击版本号 7 次解锁，仅用于调试与验收）。
 * 通过 localStorage 持久化，重启后保留，用户可在调试区切回「正常」关闭。
 */
export type LyricDebugMode = 'off' | 'slow' | 'empty' | 'error'

const STORAGE_KEY = 'pq_lyrics_qa_mode'

export function getLyricDebugMode(): LyricDebugMode {
  try {
    const value = localStorage.getItem(STORAGE_KEY)
    if (value === 'slow' || value === 'empty' || value === 'error') return value
  } catch {
    // ignore
  }
  return 'off'
}

export function setLyricDebugMode(mode: LyricDebugMode): void {
  try {
    if (mode === 'off') localStorage.removeItem(STORAGE_KEY)
    else localStorage.setItem(STORAGE_KEY, mode)
  } catch {
    // ignore
  }
  try {
    window.dispatchEvent(new CustomEvent('pulque:lyric-debug-mode', { detail: mode }))
  } catch {
    // ignore
  }
}

export const LYRIC_DEBUG_MODES: Array<{ value: LyricDebugMode; label: string; desc: string }> = [
  { value: 'off', label: '正常', desc: '真实加载歌词，不做任何模拟' },
  { value: 'slow', label: '慢加载', desc: '延迟约 3.5 秒返回歌词，用于验收加载动效延迟与过渡' },
  { value: 'empty', label: '无歌词', desc: '返回空结果，用于验收「暂无歌词」空态' },
  { value: 'error', label: '加载失败', desc: '模拟失败，用于验收「歌词加载失败」与重试入口' }
]
