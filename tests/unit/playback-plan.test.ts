import { describe, expect, it } from 'vitest'
import type { SourceOverride, Track } from '@shared/types'
import {
  initialPlaybackMachineState,
  normalizePlaybackTrack,
  planPlayAll,
  planPlayTrackSelection,
  reducePlaybackMachine
} from '@shared/playbackPlan'

const A: Track = { source: 'netease', id: '1', name: 'Lemon', artist: ['米津玄師'], album: 'Lemon', duration: 256000 }
const B: Track = { source: 'flac', id: '2', name: 'Lemon-《Unnatural》日剧主题曲', artist: ['米津玄師'], album: 'レモン', duration: 256000 }
const C: Track = { source: 'netease', id: '3', name: '晴天', artist: ['周杰伦'], album: '叶惠美', duration: 269000 }
const KEY = 'lemon|米津玄師'

const overrides: Record<string, SourceOverride> = {
  [KEY]: { track: { ...B, overrideKey: KEY }, updatedAt: 1000 }
}

describe('播放选择纯逻辑（队列/云端音源覆盖）', () => {
  it('点播单曲时应用云端音源覆盖，并把 overrideKey 带到队列曲目', () => {
    const resolved = normalizePlaybackTrack(A, overrides)
    expect(resolved.source).toBe('flac')
    expect(resolved.id).toBe('2')
    expect(resolved.overrideKey).toBe(KEY)
    // 冗余 overrideKey（等于自身逻辑身份）会被规范化剥离
    const redundant = normalizePlaybackTrack({ ...C, overrideKey: '晴天|周杰伦' }, {})
    expect(redundant.overrideKey).toBeUndefined()
  })

  it('列表点播：找到覆盖后的目标曲目并替换元数据；未命中 id 时按原始 id 命中', () => {
    const list = [A, C]
    const r = planPlayTrackSelection({ track: A, list, queue: [], sourceOverrides: overrides })
    expect(r.queue).toHaveLength(2)
    expect(r.index).toBe(0)
    expect(r.queue[0].source).toBe('flac')
    expect(r.queue[0].overrideKey).toBe(KEY)
    expect(r.queue[1].id).toBe('3')

    // 列表里只有原始 A（没有 B），通过原始 id 回退定位，并更新为覆盖后的 B
    const r2 = planPlayTrackSelection({ track: B, list: [A, C], queue: [], sourceOverrides: overrides })
    expect(r2.index).toBe(0)
    expect(r2.queue[0].id).toBe('2')
  })

  it('列表不含目标曲目时追加到末尾；无列表时复用已有队列或追加', () => {
    const r = planPlayTrackSelection({ track: C, list: [A], queue: [], sourceOverrides: overrides })
    expect(r.index).toBe(1)
    expect(r.queue.map((t) => t.id)).toEqual(['2', '3'])

    const again = planPlayTrackSelection({ track: C, queue: [A, C], sourceOverrides: overrides })
    expect(again.index).toBe(1)
    expect(again.queue).toHaveLength(2)

    const appended = planPlayTrackSelection({ track: C, queue: [A], sourceOverrides: overrides })
    expect(appended.index).toBe(1)
    expect(appended.queue.map((t) => t.source)).toEqual(['flac', 'netease'])
  })

  it('全部播放按源覆盖规范化且索引越界自动收敛', () => {
    expect(planPlayAll([A, C], 0, overrides).queue[0].source).toBe('flac')
    expect(planPlayAll([A, C], 99, overrides).index).toBe(1)
    expect(planPlayAll([A, C], -5, overrides).index).toBe(0)
    expect(planPlayAll([], 0, overrides)).toEqual({ queue: [], index: 0 })
  })
})

describe('播放生命周期状态机', () => {
  it('LOAD → READY → PLAY → PAUSE → PLAY → ENDED 合法迁移', () => {
    let s = reducePlaybackMachine(initialPlaybackMachineState, { type: 'LOAD', trackKey: 'k1', requestId: 7 })
    expect(s).toMatchObject({ phase: 'loading', trackKey: 'k1', requestId: 7, buffering: true })
    s = reducePlaybackMachine(s, { type: 'READY' })
    expect(s).toMatchObject({ phase: 'paused', buffering: false })
    s = reducePlaybackMachine(s, { type: 'PLAY' })
    expect(s.phase).toBe('playing')
    s = reducePlaybackMachine(s, { type: 'PAUSE' })
    expect(s.phase).toBe('paused')
    s = reducePlaybackMachine(s, { type: 'PLAY' })
    s = reducePlaybackMachine(s, { type: 'ENDED' })
    expect(s.phase).toBe('ended')
  })

  it('非法/过期事件幂等或忽略，不产生矛盾状态', () => {
    const idle = initialPlaybackMachineState
    expect(reducePlaybackMachine(idle, { type: 'PAUSE' })).toBe(idle)
    expect(reducePlaybackMachine(idle, { type: 'ENDED' })).toBe(idle)
    expect(reducePlaybackMachine(idle, { type: 'BUFFER_END' })).toBe(idle)
    const playing = reducePlaybackMachine(idle, { type: 'LOAD', trackKey: 'k' })
    expect(reducePlaybackMachine(playing, { type: 'PLAY' }).phase).toBe('loading')
    const ready = reducePlaybackMachine(playing, { type: 'READY' })
    const playing2 = reducePlaybackMachine(ready, { type: 'PLAY' })
    expect(reducePlaybackMachine(playing2, { type: 'PLAY' })).toBe(playing2)
    const buffering = reducePlaybackMachine(playing2, { type: 'BUFFER_START' })
    expect(buffering.buffering).toBe(true)
    expect(reducePlaybackMachine(buffering, { type: 'BUFFER_END' }).buffering).toBe(false)
    const errored = reducePlaybackMachine(buffering, { type: 'ERROR', message: 'network' })
    expect(errored).toMatchObject({ phase: 'error', error: 'network', buffering: false })
    const reset = reducePlaybackMachine(errored, { type: 'RESET' })
    expect(reset).toMatchObject({ phase: 'idle', trackKey: '', error: null })
    expect(reset.requestId).toBe(errored.requestId + 1)
  })
})
