import { useEffect, useMemo, useState } from 'react'
import { hashString } from '@/lib/utils'

export interface CoverTintPalette {
  /** 主色（hsl 字符串） */
  a: string
  /** 辅色（色相偏移 +44°） */
  b: string
  /** 点缀色（色相偏移 -58°） */
  c: string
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
  return alpha >= 1 ? `hsl(${hh.toFixed(0)} ${ss.toFixed(0)}% ${ll.toFixed(0)}%)` : `hsl(${hh.toFixed(0)} ${ss.toFixed(0)}% ${ll.toFixed(0)}% / ${alpha})`
}

/** 基于曲名种子生成稳定的兜底色板（封面取色失败或跨域时使用） */
export function paletteFromSeed(seed: string): CoverTintPalette {
  const h = hashString(seed || 'pulque') % 360
  return {
    a: hslString({ h, s: 74, l: 58 }),
    b: hslString({ h: h + 46, s: 78, l: 54 }),
    c: hslString({ h: h - 64, s: 68, l: 60 })
  }
}

function paletteFromRgb(r: number, g: number, b: number): CoverTintPalette {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  let h = 0
  let s = 0
  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60
    else if (max === gn) h = ((bn - rn) / d + 2) * 60
    else h = ((rn - gn) / d + 4) * 60
  }
  // 提升饱和度和亮度，避免暗色封面取出的色板发灰、看不清
  const baseS = Math.max(54, Math.min(88, s * 100 + 14))
  const baseL = Math.max(48, Math.min(64, l * 100 + 12))
  return {
    a: hslString({ h, s: baseS, l: baseL }),
    b: hslString({ h: h + 42, s: Math.min(90, baseS + 8), l: Math.min(66, baseL + 4) }),
    c: hslString({ h: h - 58, s: Math.max(50, baseS - 6), l: Math.min(62, baseL + 2) })
  }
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
 * - 优先读取封面平均色（跨域受限时自动使用曲名种子兜底）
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
