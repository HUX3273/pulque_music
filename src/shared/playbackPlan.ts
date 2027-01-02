import type { SourceOverride, Track } from './types'
import { songIdentityKey } from './cover'
import { applySourceOverride } from './songOverrides'

/**
 * 播放领域纯逻辑（1.9.0）：
 * - 播放队列/目标曲目选择规划：所有入口（单曲点播、列表播放、全部播放）共用同一套
 *   云端音源覆盖与队列定位规则，可脱离 React/音频引擎做单元测试；
 * - 播放生命周期状态机：把 loading/playing/paused/ended/error 的合法迁移显式化，
 *   避免 UI 组件散落布尔组合导致竞态与非法状态。
 */

export function normalizePlaybackTrack(track: Track, sourceOverrides?: Record<string, SourceOverride>): Track {
  const resolved = applySourceOverride(track, sourceOverrides)
  // overrideKey 等于当前曲目自身逻辑身份时属于冗余字段，统一去除，保证不同入口/端结果一致
  const direct = songIdentityKey(resolved)
  if (resolved.overrideKey && direct && resolved.overrideKey === direct) {
    const { overrideKey: _drop, ...rest } = resolved
    return rest as Track
  }
  return resolved
}

export interface PlayTrackSelectionInput {
  track: Track
  list?: Track[]
  queue: Track[]
  sourceOverrides?: Record<string, SourceOverride>
}

export interface PlayTrackSelection {
  queue: Track[]
  index: number
}

function samePlayableRef(a: Track | null | undefined, b: Track | null | undefined): boolean {
  if (!a || !b) return false
  if (a.source !== b.source || a.id !== b.id) return false
  if (a.source === 'musicfree') return String(a.mfPlatform || '') === String(b.mfPlatform || '')
  return true
}

export function planPlayTrackSelection(input: PlayTrackSelectionInput): PlayTrackSelection {
  const { track, list, sourceOverrides } = input
  const canonicalTrack = normalizePlaybackTrack(track, sourceOverrides)
  if (list && list.length) {
    const canonicalList = list.map((t) => normalizePlaybackTrack(t, sourceOverrides))
    let idx = canonicalList.findIndex((t) => samePlayableRef(t, canonicalTrack))
    let queue = canonicalList
    if (idx < 0) idx = canonicalList.findIndex((t) => t.id === track.id)
    if (idx < 0) {
      queue = [...canonicalList, canonicalTrack]
      idx = queue.length - 1
    } else {
      queue = canonicalList.map((t, i) => (i === idx ? { ...canonicalTrack } : t))
    }
    return { queue, index: idx }
  }
  const canonicalQueue = input.queue.map((t) => normalizePlaybackTrack(t, sourceOverrides))
  const existing = canonicalQueue.findIndex((t) => samePlayableRef(t, canonicalTrack))
  if (existing >= 0) {
    canonicalQueue[existing] = { ...canonicalTrack }
    return { queue: canonicalQueue, index: existing }
  }
  const queue = [...canonicalQueue, canonicalTrack]
  return { queue, index: queue.length - 1 }
}

export function planPlayAll(list: Track[], startIndex: number, sourceOverrides?: Record<string, SourceOverride>): PlayTrackSelection {
  const queue = list.map((t) => normalizePlaybackTrack(t, sourceOverrides))
  if (!queue.length) return { queue: [], index: 0 }
  const index = Math.min(Math.max(Math.floor(startIndex) || 0, 0), queue.length - 1)
  return { queue, index }
}

export type PlaybackPhase = 'idle' | 'loading' | 'playing' | 'paused' | 'ended' | 'error'

export interface PlaybackMachineState {
  phase: PlaybackPhase
  trackKey: string
  error: string | null
  requestId: number
  buffering: boolean
}

export type PlaybackMachineEvent =
  | { type: 'LOAD'; trackKey: string; requestId?: number }
  | { type: 'READY' }
  | { type: 'PLAY' }
  | { type: 'PAUSE' }
  | { type: 'BUFFER_START' }
  | { type: 'BUFFER_END' }
  | { type: 'ENDED' }
  | { type: 'ERROR'; message?: string }
  | { type: 'RESET' }

export const initialPlaybackMachineState: PlaybackMachineState = {
  phase: 'idle',
  trackKey: '',
  error: null,
  requestId: 0,
  buffering: false
}

/** 合法的播放状态迁移；无操作/过期的异步事件返回原状态（幂等） */
export function reducePlaybackMachine(
  state: PlaybackMachineState,
  event: PlaybackMachineEvent
): PlaybackMachineState {
  switch (event.type) {
    case 'LOAD': {
      const requestId = event.requestId ?? state.requestId + 1
      return {
        phase: 'loading',
        trackKey: event.trackKey,
        error: null,
        requestId,
        buffering: true
      }
    }
    case 'READY': {
      if (state.phase !== 'loading' && state.phase !== 'error') return state
      return { ...state, phase: 'paused', error: null, buffering: false }
    }
    case 'PLAY': {
      if (state.phase === 'loading') return { ...state, buffering: true }
      if (state.phase === 'playing') return state
      return { ...state, phase: 'playing', error: null }
    }
    case 'PAUSE': {
      if (state.phase !== 'playing') return state
      return { ...state, phase: 'paused', buffering: false }
    }
    case 'BUFFER_START': {
      if (state.phase !== 'playing' && state.phase !== 'loading') return state
      return { ...state, buffering: true }
    }
    case 'BUFFER_END': {
      if (!state.buffering) return state
      return { ...state, buffering: false }
    }
    case 'ENDED': {
      if (state.phase === 'idle' || state.phase === 'error') return state
      return { ...state, phase: 'ended', buffering: false }
    }
    case 'ERROR': {
      if (state.phase === 'idle') return { ...state, phase: 'error', error: event.message || '播放失败', buffering: false }
      return { ...state, phase: 'error', error: event.message || '播放失败', buffering: false }
    }
    case 'RESET':
      return { ...initialPlaybackMachineState, requestId: state.requestId + 1 }
    default:
      return state
  }
}
