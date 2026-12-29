import { toSimplified } from '@shared/tradSimp'
import type { MusicSource, Track } from '@shared/types'

export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function formatDuration(ms?: number): string {
  if (!ms || ms <= 0) return '--:--'
  const total = Math.floor(ms / 1000)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  return `${m}:${String(s).padStart(2, '0')}`
}

export function formatTime(seconds?: number): string {
  if (!seconds || !Number.isFinite(seconds) || seconds < 0) return '0:00'
  return formatDuration(seconds * 1000)
}

export function formatCount(n?: number): string {
  const v = Number(n || 0)
  if (v >= 100_000_000) return `${(v / 100_000_000).toFixed(1).replace(/\.0$/, '')}亿`
  if (v >= 10_000) return `${(v / 10_000).toFixed(1).replace(/\.0$/, '')}万`
  return v.toLocaleString('zh-CN')
}

export function formatBytes(bytes?: number): string {
  const v = Number(bytes || 0)
  if (v <= 0) return '0 B'
  if (v < 1024) return `${v} B`
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`
  if (v < 1024 * 1024 * 1024) return `${(v / 1024 / 1024).toFixed(1)} MB`
  return `${(v / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export function formatSpeed(bytesPerSec?: number): string {
  if (!bytesPerSec || bytesPerSec <= 0) return '—'
  return `${formatBytes(bytesPerSec)}/s`
}

export function formatEta(seconds?: number): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '—'
  if (seconds < 60) return `${Math.ceil(seconds)} 秒`
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分 ${Math.ceil(seconds % 60)} 秒`
  return `${Math.floor(seconds / 3600)} 小时 ${Math.floor((seconds % 3600) / 60)} 分`
}

export function formatDate(ts?: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function formatDateTime(ts?: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  return `${formatDate(ts)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function formatRelativeTime(ts?: number): string {
  if (!ts) return ''
  const diff = Date.now() - ts
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  if (diff < 172_800_000) return '昨天'
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`
  return formatDate(ts)
}

export function formatDayLabel(ts: number): string {
  const d = new Date(ts)
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startOfDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const diffDays = Math.round((startOfToday - startOfDay) / 86_400_000)
  if (diffDays === 0) return '今天'
  if (diffDays === 1) return '昨天'
  if (diffDays < 7) return `${diffDays} 天前`
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`
}

export function formatPublishDate(ts?: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`
}

export function sourceLabel(source: MusicSource): string {
  if (source === 'netease') return '网易云'
  if (source === 'joox') return 'Joox'
  if (source === 'flac') return '无损音乐'
  if (source === 'musicfree') return 'MusicFree'
  return '本地'
}

export function normalizeText(input: string): string {
  return toSimplified(input || '')
    .toLowerCase()
    .replace(/[\s\-_·.,，。!！?？'"“”‘’()（）[\]【】《》<>/\\|:：;；~～]/g, '')
}

export function trackKey(track: Pick<Track, 'name' | 'artist'>): string {
  const artists = (track.artist || []).map(normalizeText).filter(Boolean).sort().join('/')
  return `${normalizeText(track.name)}|${artists}`
}

export function isSameTrack(a?: Track | null, b?: Track | null): boolean {
  if (!a || !b) return false
  return a.id === b.id && a.source === b.source
}

export function shuffleArray<T>(items: T[]): T[] {
  const arr = [...items]
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr
}

export function hashString(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return Math.abs(h)
}

export function gradientFor(seed: string): string {
  const h = hashString(seed || 'pulque') % 360
  const h2 = (h + 48) % 360
  return `linear-gradient(135deg, hsl(${h} 42% 32%), hsl(${h2} 48% 18%))`
}

export function getGreeting(): string {
  const hour = new Date().getHours()
  if (hour < 6) return '夜深了'
  if (hour < 11) return '早上好'
  if (hour < 14) return '中午好'
  if (hour < 18) return '下午好'
  return '晚上好'
}

export function uid(prefix = 'id'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

export function parsePlaylistId(input: string): string | null {
  const text = (input || '').trim()
  if (!text) return null
  if (/^\d{4,}$/.test(text)) return text
  const m = /[?&#]id=(\d{4,})/.exec(text) || /playlist\/(\d{4,})/.exec(text) || /(\d{6,})/.exec(text)
  return m ? m[1] : null
}

export function debounce<T extends (...args: any[]) => void>(fn: T, wait = 300): (...args: Parameters<T>) => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  return (...args: Parameters<T>) => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      fn(...args)
    }, wait)
  }
}

export function truncate(text: string, max = 60): string {
  if (!text) return ''
  return text.length > max ? `${text.slice(0, max)}…` : text
}

export function safeError(err: unknown): string {
  if (!err) return '未知错误'
  if (typeof err === 'string') return err
  const msg = (err as any)?.message || String(err)
  return msg.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/i, '')
}

export function compareVersions(a: string, b: string): number {
  const pa = String(a || '').split('-')[0].split('.').map((n) => Number(n) || 0)
  const pb = String(b || '').split('-')[0].split('.').map((n) => Number(n) || 0)
  const len = Math.max(pa.length, pb.length, 3)
  for (let i = 0; i < len; i++) {
    const x = pa[i] || 0
    const y = pb[i] || 0
    if (x > y) return 1
    if (x < y) return -1
  }
  return 0
}
