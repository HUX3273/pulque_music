import type { DownloadQuality } from './types'

export interface QualityOption {
  value: DownloadQuality
  label: string
  short: string
  desc: string
  badge: string
}

export const QUALITY_OPTIONS: QualityOption[] = [
  {
    value: 128,
    label: '标准音质',
    short: '标准',
    desc: 'MP3 · 约 3–5 MB/首，节省空间',
    badge: '128K'
  },
  {
    value: 192,
    label: '高品音质',
    short: '高品',
    desc: 'MP3 · 约 5–8 MB/首，均衡之选',
    badge: '192K'
  },
  {
    value: 320,
    label: '极高音质',
    short: '极高',
    desc: 'MP3 · 约 8–12 MB/首，接近 CD 听感',
    badge: '320K'
  },
  {
    value: 740,
    label: '无损音质',
    short: '无损',
    desc: 'FLAC · 约 20–40 MB/首，保留完整细节',
    badge: 'FLAC'
  },
  {
    value: 999,
    label: '超清母带',
    short: '母带',
    desc: 'FLAC · 最高规格，部分歌曲不可用时会自动回退',
    badge: 'Hi-Res'
  }
]

export function qualityLabel(br?: number): string {
  if (!br) return '未知'
  if (br >= 999) return '超清母带'
  if (br >= 740) return '无损'
  if (br >= 320) return '极高'
  if (br >= 192) return '高品'
  if (br >= 128) return '标准'
  return `${br}K`
}

export function qualityShort(br?: number): string {
  if (!br) return '—'
  if (br >= 999) return 'Hi-Res'
  if (br >= 740) return 'FLAC'
  if (br >= 320) return '320K'
  if (br >= 192) return '192K'
  if (br >= 128) return '128K'
  return `${br}K`
}

export function qualityOption(value: DownloadQuality): QualityOption {
  return QUALITY_OPTIONS.find((q) => q.value === value) ?? QUALITY_OPTIONS[2]
}
