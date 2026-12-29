import { useEffect, useRef } from 'react'
import { audioEngine } from '@/lib/audio'

interface VisualizerProps {
  playing: boolean
  className?: string
  bars?: number
  height?: number
}

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + w, y, x + w, y + h, radius)
  ctx.arcTo(x + w, y + h, x, y + h, radius)
  ctx.arcTo(x, y + h, x, y, radius)
  ctx.arcTo(x, y, x + w, y, radius)
  ctx.closePath()
}

export function Visualizer({ playing, className, bars = 56, height = 64 }: VisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const playingRef = useRef(playing)
  playingRef.current = playing

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    let raf = 0
    let width = 0
    let dpr = 1
    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      dpr = Math.min(2, window.devicePixelRatio || 1)
      width = Math.max(1, rect.width)
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(canvas)
    const data = new Uint8Array(128)
    let phase = 0
    let smooth: number[] = new Array(bars).fill(0)

    const draw = () => {
      raf = requestAnimationFrame(draw)
      phase += 0.035
      ctx.clearRect(0, 0, width, height)
      const accent =
        getComputedStyle(canvas).getPropertyValue('--viz-color').trim() ||
        getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() ||
        '#2ee6b6'
      const analyser = audioEngine.getAnalyser()
      const active = playingRef.current && analyser
      if (active && analyser) {
        analyser.getByteFrequencyData(data)
      }
      const gap = 3
      const barWidth = Math.max(2, (width - gap * (bars - 1)) / bars)
      const grad = ctx.createLinearGradient(0, height, 0, 0)
      grad.addColorStop(0, accent)
      grad.addColorStop(1, 'rgba(255,255,255,0.92)')
      ctx.fillStyle = grad
      for (let i = 0; i < bars; i++) {
        let value = 0
        if (active) {
          const idx = Math.floor((i / bars) * 46) + 2
          const v = data[Math.min(idx, data.length - 1)] || 0
          value = Math.pow(v / 255, 1.35)
        } else {
          value = 0.04 + 0.025 * (0.5 + 0.5 * Math.sin(phase + i * 0.42))
        }
        smooth[i] = smooth[i] * 0.72 + value * 0.28
        const h = Math.max(3, smooth[i] * height)
        const x = i * (barWidth + gap)
        const y = height - h
        const r = Math.min(barWidth / 2, 3)
        ctx.beginPath()
        roundedRect(ctx, x, y, barWidth, h, r)
        ctx.fill()
      }
    }
    draw()
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [bars, height])

  return <canvas ref={canvasRef} className={className} style={{ width: '100%', height }} aria-hidden="true" />
}
