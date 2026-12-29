import { hashString } from './utils'

export interface Palette {
  primary: string
  secondary: string
  accent: string
  isFallback?: boolean
}

const cache = new Map<string, Palette>()

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s
  const hp = ((h % 360) + 360) % 360 / 60
  const x = c * (1 - Math.abs((hp % 2) - 1))
  let r = 0
  let g = 0
  let b = 0
  if (hp < 1) [r, g, b] = [c, x, 0]
  else if (hp < 2) [r, g, b] = [x, c, 0]
  else if (hp < 3) [r, g, b] = [0, c, x]
  else if (hp < 4) [r, g, b] = [0, x, c]
  else if (hp < 5) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]
  const m = l - c / 2
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)]
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60
  else if (max === gn) h = ((bn - rn) / d + 2) * 60
  else h = ((rn - gn) / d + 4) * 60
  return [h, s, l]
}

function rgbString(r: number, g: number, b: number): string {
  return `rgb(${Math.round(r)} ${Math.round(g)} ${Math.round(b)})`
}

export function fallbackPalette(seed = 'pulque'): Palette {
  const h = hashString(seed || 'pulque') % 360
  const [r1, g1, b1] = hslToRgb(h, 0.46, 0.42)
  const [r2, g2, b2] = hslToRgb((h + 52) % 360, 0.5, 0.28)
  const [r3, g3, b3] = hslToRgb((h + 20) % 360, 0.62, 0.6)
  return {
    primary: rgbString(r1, g1, b1),
    secondary: rgbString(r2, g2, b2),
    accent: rgbString(r3, g3, b3),
    isFallback: true
  }
}

export async function extractPalette(url: string | null | undefined, seed = ''): Promise<Palette> {
  if (!url) return fallbackPalette(seed)
  const key = `${url}|${seed}`
  const hit = cache.get(key)
  if (hit) return hit
  try {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.decoding = 'async'
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout')), 8000)
      img.onload = () => {
        clearTimeout(timer)
        resolve()
      }
      img.onerror = () => {
        clearTimeout(timer)
        reject(new Error('load error'))
      }
      img.src = url
    })
    const size = 48
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('no ctx')
    ctx.drawImage(img, 0, 0, size, size)
    const data = ctx.getImageData(0, 0, size, size).data
    const buckets = new Map<string, { r: number; g: number; b: number; w: number; n: number }>()
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3]
      if (a < 180) continue
      const r = data[i]
      const g = data[i + 1]
      const b = data[i + 2]
      const max = Math.max(r, g, b)
      const min = Math.min(r, g, b)
      if (max > 242 && min > 228) continue
      if (max < 22) continue
      const sat = max === 0 ? 0 : (max - min) / max
      const lum = (max + min) / 510
      const weight = 0.35 + sat * 2.4 + (1 - Math.abs(lum - 0.48) * 2) * 0.6
      const k = `${r >> 4},${g >> 4},${b >> 4}`
      const cur = buckets.get(k)
      if (cur) {
        cur.r += r * weight
        cur.g += g * weight
        cur.b += b * weight
        cur.w += weight
        cur.n += 1
      } else {
        buckets.set(k, { r: r * weight, g: g * weight, b: b * weight, w: weight, n: 1 })
      }
    }
    const sorted = [...buckets.values()]
      .map((b) => ({ r: b.r / b.w, g: b.g / b.w, b: b.b / b.w, score: b.w }))
      .sort((a, b) => b.score - a.score)
    if (!sorted.length) throw new Error('empty')
    const top = sorted[0]
    const [h1, s1, l1] = rgbToHsl(top.r, top.g, top.b)
    const primaryRgb = hslToRgb(h1, Math.min(0.72, Math.max(0.32, s1)), Math.min(0.58, Math.max(0.36, l1)))
    const second = sorted.find((c) => {
      const [h] = rgbToHsl(c.r, c.g, c.b)
      const diff = Math.min(Math.abs(h - h1), 360 - Math.abs(h - h1))
      return diff > 28
    }) || sorted[Math.min(1, sorted.length - 1)]
    const [h2, s2, l2] = rgbToHsl(second.r, second.g, second.b)
    const secondaryRgb = hslToRgb(h2, Math.min(0.65, Math.max(0.3, s2)), Math.min(0.42, Math.max(0.22, l2)))
    const accentRgb = hslToRgb((h1 + 18) % 360, Math.min(0.8, Math.max(0.45, s1)), 0.64)
    const palette: Palette = {
      primary: rgbString(primaryRgb[0], primaryRgb[1], primaryRgb[2]),
      secondary: rgbString(secondaryRgb[0], secondaryRgb[1], secondaryRgb[2]),
      accent: rgbString(accentRgb[0], accentRgb[1], accentRgb[2])
    }
    cache.set(key, palette)
    return palette
  } catch {
    const fb = fallbackPalette(seed || url)
    cache.set(key, fb)
    return fb
  }
}
