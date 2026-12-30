import { describe, expect, it } from 'vitest'
import type { DownloadTask, Track } from '@shared/types'
import { getDownloadedTrackInfo } from '@/lib/downloadStatus'

function track(partial: Partial<Track> & Pick<Track, 'id' | 'name' | 'artist'>): Track {
  return { source: 'musicfree', duration: 200000, album: '', ...partial }
}

function task(partial: Partial<DownloadTask> & Pick<DownloadTask, 'track'>): DownloadTask {
  return {
    id: 't1',
    quality: 320,
    status: 'completed',
    progress: 100,
    receivedBytes: 0,
    totalBytes: 0,
    speed: 0,
    createdAt: 1,
    ...partial
  }
}

describe('已下载状态统一判断', () => {
  it('匹配同一曲目的已完成下载任务', () => {
    const t = track({ id: 'a', name: '歌曲A', artist: ['歌手A'] })
    const info = getDownloadedTrackInfo(t, [task({ track: t, fileName: '歌曲A.flac' })], [])
    expect(info).toEqual({ name: '歌曲A', fileName: '歌曲A.flac' })
  })

  it('兼容 resolvedTrack 与原始曲目不同 id 的已完成下载', () => {
    const t = track({ id: 'mf:1', name: '歌曲B', artist: ['歌手B'] })
    const resolved = track({ id: 'ne:2', name: '歌曲B', artist: ['歌手B'], source: 'netease' })
    const info = getDownloadedTrackInfo(t, [task({ track: resolved, resolvedTrack: resolved, fileName: 'B.mp3' })], [])
    expect(info).toBeNull()
    const linked = getDownloadedTrackInfo(
      resolved,
      [task({ track: t, resolvedTrack: resolved, fileName: 'B.mp3' })],
      []
    )
    expect(linked).toEqual({ name: '歌曲B', fileName: 'B.mp3' })
  })

  it('本地曲库已有同歌时可识别为已下载', () => {
    const online = track({ id: 'a', name: '晴天', artist: ['周杰伦'], duration: 269000 })
    const local = track({
      id: 'local-1',
      source: 'local',
      name: '晴天',
      artist: ['周杰伦'],
      filePath: '/music/晴天.flac',
      fileName: '晴天.flac',
      duration: 269000
    })
    const info = getDownloadedTrackInfo(online, [], [local])
    expect(info).toEqual({ name: '晴天', fileName: '晴天.flac' })
  })

  it('未完成或无关任务不算已下载', () => {
    const t = track({ id: 'a', name: '歌曲A', artist: ['歌手A'] })
    const other = track({ id: 'b', name: '歌曲B', artist: ['歌手B'] })
    expect(
      getDownloadedTrackInfo(t, [task({ track: t, status: 'downloading' }), task({ id: 't2', track: other })], [])
    ).toBeNull()
    expect(getDownloadedTrackInfo(null, [], [])).toBeNull()
  })
})