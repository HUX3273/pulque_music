import type { Track } from './types'

export type LocalCleanupReasonCode = 'duplicate' | 'duplicate-keep' | 'preview' | 'low-bitrate' | 'small-file' | 'low-sample-rate'

export interface LocalCleanupReason {
  code: LocalCleanupReasonCode
  label: string
  detail: string
}

export interface LocalCleanupItem {
  key: string
  track: Track
  reasons: LocalCleanupReason[]
  suggestedDelete: boolean
  duplicateOf?: string
  groupSize?: number
  qualityScore: number
}

export interface LocalCleanupSummary {
  scanned: number
  flagged: number
  duplicates: number
  previews: number
  lowQuality: number
  reclaimable: number
}

export interface LocalCleanupReport {
  items: LocalCleanupItem[]
  summary: LocalCleanupSummary
}

function norm(input: string): string {
  return (input || '')
    .toLowerCase()
    .replace(/[\s\-_·.,，。!！?？'"“”‘’()（）[\]【】《》<>/\\|:：;；~～]/g, '')
}

function artistKey(track: Pick<Track, 'artist'>): string {
  return (track.artist || [])
    .map((a) => norm(String(a || '')))
    .filter((a) => a && a !== '未知歌手' && a !== 'unknown' && a !== '<unknown>')
    .sort()
    .join('/')
}

function formatSize(bytes?: number): string {
  const v = Number(bytes || 0)
  if (v <= 0) return '0 B'
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(0)} KB`
  return `${(v / 1024 / 1024).toFixed(1)} MB`
}

function formatDuration(ms?: number): string {
  const total = Math.max(0, Math.round((ms || 0) / 1000))
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

export function localTrackQualityScore(track: Track): number {
  let score = 0
  if (track.lossless) score += 10000
  if (track.bitrate && track.bitrate > 0) score += Math.min(5000, (track.bitrate / 1000) * 20)
  if (track.sampleRate && track.sampleRate > 0) score += Math.min(2000, (track.sampleRate / 1000) * 2)
  if (track.size && track.size > 0) score += Math.min(300, track.size / 1024 / 1024)
  if (track.metaVerified) score += 50
  return score
}

function qualityLabel(track: Track): string {
  if (track.lossless) return `${track.format || '无损'} 无损`
  if (track.bitrate && track.bitrate > 0) return `${track.format || '音频'} ${Math.round(track.bitrate / 1000)} kbps`
  return track.format || '音频'
}

function durationCompatible(a: Track, b: Track): boolean {
  if (!a.duration || !b.duration) return true
  return Math.abs(a.duration - b.duration) <= 20_000
}

function duplicateGroupKey(track: Track): string {
  const name = norm(track.name)
  if (!name) return ''
  return `${name}|${artistKey(track)}`
}

const TRIAL_PATTERN = /试听|片段|preview|sample|trial|铃声|ringtone|剪辑|高潮版|30秒|60秒/i

export function analyzeLocalTracks(tracks: Track[]): LocalCleanupReport {
  const locals = (tracks || []).filter((t) => t && t.source === 'local')
  const reasonsMap = new Map<string, LocalCleanupReason[]>()
  const suggested = new Map<string, boolean>()
  const duplicateOf = new Map<string, string>()
  const groupSizeMap = new Map<string, number>()
  const scores = new Map<string, number>()

  const keyOf = (t: Track) => `${t.source}:${t.id}`
  const addReason = (key: string, reason: LocalCleanupReason, suggestDelete: boolean) => {
    const list = reasonsMap.get(key) || []
    if (!list.some((r) => r.code === reason.code && r.detail === reason.detail)) list.push(reason)
    reasonsMap.set(key, list)
    if (suggestDelete) suggested.set(key, true)
    else if (!suggested.has(key)) suggested.set(key, false)
  }

  for (const t of locals) scores.set(keyOf(t), localTrackQualityScore(t))

  // Duplicate clusters by normalized title + artist (compatible durations only)
  const groups = new Map<string, Track[]>()
  for (const t of locals) {
    const key = duplicateGroupKey(t)
    if (!key) continue
    const list = groups.get(key)
    if (list) list.push(t)
    else groups.set(key, [t])
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const clusters: Track[][] = []
    for (const t of group) {
      const cluster = clusters.find((c) => c.every((x) => durationCompatible(x, t)))
      if (cluster) cluster.push(t)
      else clusters.push([t])
    }
    for (const cluster of clusters) {
      if (cluster.length < 2) continue
      const sorted = [...cluster].sort((a, b) => {
        const diff = (scores.get(keyOf(b)) || 0) - (scores.get(keyOf(a)) || 0)
        if (diff !== 0) return diff
        return (b.size || 0) - (a.size || 0)
      })
      const keep = sorted[0]
      const keepKey = keyOf(keep)
      groupSizeMap.set(keepKey, cluster.length)
      addReason(
        keepKey,
        {
          code: 'duplicate-keep',
          label: '重复组 · 建议保留',
          detail: `同组共 ${cluster.length} 个文件，音质最佳（${qualityLabel(keep)}）`
        },
        false
      )
      for (const other of sorted.slice(1)) {
        const otherKey = keyOf(other)
        groupSizeMap.set(otherKey, cluster.length)
        duplicateOf.set(otherKey, keep.name)
        addReason(
          otherKey,
          {
            code: 'duplicate',
            label: '重复文件',
            detail: `与「${keep.name}」重复（同歌名/歌手），建议保留 ${qualityLabel(keep)} 版本`
          },
          true
        )
      }
    }
  }

  // Preview / low-quality heuristics for every local track
  for (const t of locals) {
    const key = keyOf(t)
    const nameText = `${t.name || ''} ${t.fileName || ''} ${t.album || ''}`
    const hasTrialKeyword = TRIAL_PATTERN.test(nameText)
    const shortDuration = Boolean(t.duration && t.duration > 0 && t.duration <= 65_000)
    const isPreview = hasTrialKeyword || shortDuration
    if (isPreview) {
      const parts: string[] = []
      if (shortDuration) parts.push(`时长仅 ${formatDuration(t.duration)}`)
      if (hasTrialKeyword) parts.push('标题/文件名含试听、片段或铃声特征')
      addReason(
        key,
        {
          code: 'preview',
          label: '疑似试听/片段',
          detail: `${parts.join('，')}，可能不是完整歌曲`
        },
        true
      )
    }
    if (!t.lossless && t.bitrate && t.bitrate > 0 && t.bitrate < 128_000) {
      addReason(
        key,
        {
          code: 'low-bitrate',
          label: '低码率',
          detail: `${Math.round(t.bitrate / 1000)} kbps，低于 128 kbps 标准音质`
        },
        true
      )
    }
    if (!t.lossless && t.sampleRate && t.sampleRate > 0 && t.sampleRate < 32_000) {
      addReason(
        key,
        {
          code: 'low-sample-rate',
          label: '低采样率',
          detail: `${Math.round(t.sampleRate / 100) / 10} kHz，低于 32 kHz`
        },
        true
      )
    }
    if (!isPreview && !t.lossless && t.size && t.size > 0 && t.size < 1_200_000) {
      addReason(
        key,
        {
          code: 'small-file',
          label: '文件体积偏小',
          detail: `仅 ${formatSize(t.size)}，可能是低音质或短片段`
        },
        true
      )
    }
  }

  const items: LocalCleanupItem[] = []
  for (const t of locals) {
    const key = keyOf(t)
    const reasons = reasonsMap.get(key)
    if (!reasons || !reasons.length) continue
    items.push({
      key,
      track: t,
      reasons,
      suggestedDelete: Boolean(suggested.get(key)),
      duplicateOf: duplicateOf.get(key),
      groupSize: groupSizeMap.get(key),
      qualityScore: scores.get(key) || 0
    })
  }

  items.sort((a, b) => {
    if (a.suggestedDelete !== b.suggestedDelete) return a.suggestedDelete ? -1 : 1
    const sizeDiff = (b.track.size || 0) - (a.track.size || 0)
    if (sizeDiff !== 0) return sizeDiff
    return (a.track.name || '').localeCompare(b.track.name || '', 'zh-CN')
  })

  const deleteItems = items.filter((i) => i.suggestedDelete)
  const summary: LocalCleanupSummary = {
    scanned: locals.length,
    flagged: deleteItems.length,
    duplicates: deleteItems.filter((i) => i.reasons.some((r) => r.code === 'duplicate')).length,
    previews: items.filter((i) => i.reasons.some((r) => r.code === 'preview')).length,
    lowQuality: deleteItems.filter((i) => i.reasons.some((r) => r.code === 'low-bitrate' || r.code === 'small-file' || r.code === 'low-sample-rate')).length,
    reclaimable: deleteItems.reduce((sum, i) => sum + (i.track.size || 0), 0)
  }

  return { items, summary }
}
