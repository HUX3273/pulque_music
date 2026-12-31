import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { createRoot } from 'react-dom/client'
import { Lock, Unlock, X } from 'lucide-react'
import type { DesktopLyricPayload } from '@shared/types'
import './styles/desktop-lyric.css'

const DEFAULT_STATE: DesktopLyricPayload = {
  visible: true,
  locked: false,
  playing: false,
  current: 'PQ音乐 · 让每一首歌都有归处',
  next: '在搜索页找到喜欢的歌，点击播放',
  translation: '',
  fontSize: 34,
  color: '#ffffff',
  opacity: 0.92,
  showTranslation: true
}

function hexToRgba(color: string, alpha: number): string {
  const raw = (color || '#ffffff').trim().replace('#', '')
  const full = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw
  const num = Number.parseInt(full, 16)
  if (!Number.isFinite(num) || full.length < 6) return `rgba(255, 255, 255, ${alpha})`
  const r = (num >> 16) & 255
  const g = (num >> 8) & 255
  const b = num & 255
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

function DesktopLyric() {
  const [state, setState] = useState<DesktopLyricPayload>(DEFAULT_STATE)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const anchorRef = useRef({ progress: 0, at: 0, text: '' })
  const renderedRef = useRef({ key: '', p: 0 })

  useEffect(() => {
    window.pulque.lyrics
      .getState()
      .then((s) => {
        if (s) setState(s)
      })
      .catch(() => undefined)
    return window.pulque.lyrics.onState((payload) => {
      if (payload) setState(payload)
    })
  }, [])

  // 桌面悬浮歌词逐字扫色：收到 220ms 基准后，在本地 rAF 内按行时长线性外推，
  // 即使跨桥更新有间隔，视觉上仍是连续从左到右推进的卡拉 OK 效果。
  useEffect(() => {
    const key = state.progressKey || `${state.current}|${state.lineDurationMs || 0}`
    let baseProgress = state.hasKaraoke ? Math.max(0, Math.min(1, state.progress ?? 0)) : 0
    const rendered = renderedRef.current
    if (rendered.key === key && baseProgress < rendered.p - 0.004) {
      // 同一句内只允许随播放向前推进；跨桥推送略落后时不回退，避免高亮前沿抖动
      baseProgress = rendered.p
    }
    renderedRef.current = { key, p: baseProgress }
    anchorRef.current = { progress: baseProgress, at: performance.now(), text: state.current }
    const root = rootRef.current
    if (root) root.style.setProperty('--dl-progress', `${(baseProgress * 100).toFixed(2)}%`)
    if (!state.playing || !state.hasKaraoke) return
    const duration = Math.max(300, state.lineDurationMs || 5000)
    let raf = 0
    const tick = (now: number) => {
      const a = anchorRef.current
      const p = Math.max(0, Math.min(1, a.progress + (now - a.at) / duration))
      renderedRef.current.p = Math.max(renderedRef.current.p, p)
      root?.style.setProperty('--dl-progress', `${(p * 100).toFixed(2)}%`)
      raf = window.requestAnimationFrame(tick)
    }
    raf = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(raf)
  }, [state.current, state.progress, state.hasKaraoke, state.playing, state.lineDurationMs, state.progressKey])

  const style = {
    '--dl-color': state.color || '#ffffff',
    '--dl-color-dim': hexToRgba(state.color || '#ffffff', 0.36),
    '--dl-opacity': String(state.opacity ?? 0.92),
    '--dl-size': `${state.fontSize || 34}px`
  } as CSSProperties
  const currentText = state.current || 'PQ音乐 · 让每一首歌都有归处'

  return (
    <div ref={rootRef} className={`dl-root ${state.locked ? 'locked' : ''} ${state.playing ? 'playing' : ''}`} style={style}>
      <div className="dl-toolbar">
        <button
          type="button"
          className="dl-tool-btn"
          onClick={() => window.pulque.lyrics.setLocked(!state.locked)}
          title={state.locked ? '解锁桌面歌词' : '锁定桌面歌词（鼠标穿透）'}
          aria-label={state.locked ? '解锁桌面歌词' : '锁定桌面歌词'}
        >
          {state.locked ? <Lock size={15} /> : <Unlock size={15} />}
        </button>
        <button
          type="button"
          className="dl-tool-btn"
          onClick={() => window.pulque.lyrics.close()}
          title="关闭桌面歌词"
          aria-label="关闭桌面歌词"
        >
          <X size={16} />
        </button>
      </div>
      <div className="dl-lines">
        <div
          key={state.current}
          className={`dl-current${state.hasKaraoke ? ' has-karaoke' : ''}`}
          data-text={currentText}
          title={currentText}
        >
          {currentText}
        </div>
        {state.showTranslation && state.translation && (
          <div className="dl-translation" title={state.translation}>
            {state.translation}
          </div>
        )}
        <div className="dl-next" title={state.next}>
          {state.next || '\u00a0'}
        </div>
      </div>
    </div>
  )
}

const container = document.getElementById('lyric-root')
if (container) {
  createRoot(container).render(<DesktopLyric />)
}
