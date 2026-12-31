import { useEffect, useMemo, useState } from 'react'
import { hashString } from '@/lib/utils'

export interface CoverTintPalette {
  /** 封面页主色（hsl 字符串） */
  a: string
  /** 封面页辅色 */
  b: string
  /** 封面页点缀色 */
  c: string
  /** 歌词页深色主色 */
  lyricA: string
  lyricB: string
  lyricC: string
  /** 由封面主色派生的薄荷白前景色 */
  fg: string
  /** 前景色 rgb 分量（供 rgba(var(--player-fg-rgb), alpha) 使用） */
  fgRgb: string
  /** 歌词页实心播放按钮内的深青绿 */
  deep: string
  /** 正在播放页的流光主色（由封面主色相派生，带透明度，叠在深色底上形成 QQ 音乐式流光） */
  flowA: string
  /** 流光辅色（邻近色相，制造流动层次） */
  flowB: string
  /** 流光点缀色（对比色相，只在边缘与光带小面积出现） */
  flowC: string
}

interface Hsl {
  h: number
  s: number
  l: number
}

function hslString({ h, s, l }: Hsl, alpha = 1): string {
  const hh = ((h % 360) + 360) % 360
  const ss = Math.max(0, Math.min(100, s))
  const ll = Math.max(0, Math.min(100, l))
  return alpha >= 1
    ? `hsl(${hh.toFixed(0)} ${ss.toFixed(0)}% ${ll.toFixed(0)}%)`
    : `hsl(${hh.toFixed(0)} ${ss.toFixed(0)}% ${ll.toFixed(0)}% / ${alpha})`
}

function hslToRgb({ h, s, l }: Hsl): [number, number, number] {
  const hh = (((h % 360) + 360) % 360) / 60
  const ss = Math.max(0, Math.min(100, s)) / 100
  const ll = Math.max(0, Math.min(100, l)) / 100
  const c = (1 - Math.abs(2 * ll - 1)) * ss
  const x = c * (1 - Math.abs((hh % 2) - 1))
  const m = ll - c / 2
  let r = 0
  let g = 0
  let b = 0
  if (hh < 1) {
    r = c
    g = x
  } else if (hh < 2) {
    r = x
    g = c
  } else if (hh < 3) {
    r = 0
    g = c
    b = x
  } else if (hh < 4) {
    r = 0
    g = x
    b = c
  } else if (hh < 5) {
    r = x
    g = 0
    b = c
  } else {
    r = c
    g = 0
    b = x
  }
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)]
}

function buildPalette(hue: number): CoverTintPalette {
  const h = ((hue % 360) + 360) % 360
  const fgHsl: Hsl = { h: h + 2, s: 88, l: 95 }
  const [fr, fg, fb] = hslToRgb(fgHsl)
  return {
    // 低饱和柔和色场：参考图封面页约 h≈157 / s≈33% / l≈35-36%
    a: hslString({ h, s: 33, l: 36 }),
    b: hslString({ h: h + 17, s: 30, l: 34 }),
    c: hslString({ h: h + 3, s: 31, l: 35 }),
    // 歌词页更深更稳：约 h≈167 / s≈27% / l≈23%
    lyricA: hslString({ h: h + 10, s: 27, l: 23 }),
    lyricB: hslString({ h: h + 20, s: 27, l: 25 }),
    lyricC: hslString({ h: h + 2, s: 25, l: 22 }),
    fg: hslString(fgHsl),
    fgRgb: `${fr}, ${fg}, ${fb}`,
    deep: hslString({ h: h + 14, s: 45, l: 14 }),
    // 流光色：保留封面主色相的辨识度，同时提高饱和与明度，保证在深色底上“看得出在动”
    flowA: hslString({ h, s: 74, l: 52 }, 0.88),
    flowB: hslString({ h: h + 38, s: 68, l: 48 }, 0.8),
    flowC: hslString({ h: h - 46, s: 62, l: 48 }, 0.68)
  }
}

/** 基于曲名种子生成稳定的兜底色板（封面取色失败或跨域时使用） */
export function paletteFromSeed(seed: string): CoverTintPalette {
  const h = hashString(seed || 'pulque') % 360
  return buildPalette(h)
}

function paletteFromRgb(r: number, g: number, b: number): CoverTintPalette {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const d = max - min
  let hue = 160
  if (d > 0.025) {
    const l = (max + min) / 2
    let h = 0
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60
    else if (max === gn) h = ((bn - rn) / d + 2) * 60
    else h = ((rn - gn) / d + 4) * 60
    // 极暗色相不稳定，向默认的青绿调轻微回收
    if (l < 0.08) h = h * 0.5 + 160 * 0.5
    hue = h
  }
  return buildPalette(hue)
}

const paletteCache = new Map<string, CoverTintPalette | null>()
const pendingPalette = new Map<string, Promise<CoverTintPalette | null>>()

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.decoding = 'async'
    img.referrerPolicy = 'no-referrer'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('cover load failed'))
    img.src = url
  })
}

async function samplePalette(url: string): Promise<CoverTintPalette | null> {
  if (paletteCache.has(url)) return paletteCache.get(url) ?? null
  const pending = pendingPalette.get(url)
  if (pending) return pending
  const task = (async () => {
    try {
      const img = await loadImage(url)
      const canvas = document.createElement('canvas')
      const size = 12
      canvas.width = size
      canvas.height = size
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) return null
      ctx.drawImage(img, 0, 0, size, size)
      const data = ctx.getImageData(0, 0, size, size).data
      let rSum = 0
      let gSum = 0
      let bSum = 0
      let weight = 0
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 24) continue
        const r = data[i]
        const g = data[i + 1]
        const b = data[i + 2]
        const max = Math.max(r, g, b)
        const min = Math.min(r, g, b)
        // 跳过纯黑纯白与近乎无彩色的像素，优先取封面的彩色氛围
        if (max < 30 || min > 232) continue
        const chroma = max - min
        const w = 1 + chroma / 40
        rSum += r * w
        gSum += g * w
        bSum += b * w
        weight += w
      }
      if (weight <= 0) return null
      return paletteFromRgb(rSum / weight, gSum / weight, bSum / weight)
    } catch {
      // 跨域封面不允许 canvas 读取像素时会抛 SecurityError，此处静默回退到种子色板
      return null
    }
  })()
  pendingPalette.set(url, task)
  try {
    const palette = await task
    paletteCache.set(url, palette)
    return palette
  } finally {
    pendingPalette.delete(url)
  }
}

/**
 * 从封面图提取动态背景色板：
 * - 优先读取封面主色相（跨域受限时自动使用曲名种子兜底）
 * - 统一生成低饱和柔和背景 + 薄荷白前景，避免高饱和荧光色
 * - 同 URL 结果全局缓存，避免切歌/重渲染重复采样
 */
export function useCoverTint(src: string | null | undefined, seed: string): CoverTintPalette {
  const fallback = useMemo(() => paletteFromSeed(seed), [seed])
  const [palette, setPalette] = useState<CoverTintPalette>(() => (src && paletteCache.get(src)) || fallback)
  useEffect(() => {
    setPalette((src && paletteCache.get(src)) || fallback)
    if (!src || typeof window === 'undefined') return
    let cancelled = false
    samplePalette(src)
      .then((result) => {
        if (!cancelled && result) setPalette(result)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [src, fallback])
  return palette
}
