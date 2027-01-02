import { describe, expect, it } from 'vitest'
import type { DownloadTask } from '@shared/types'
import { hashLocalPath } from '@shared/localHash'
import { localTrackFromCompletedTask } from '../../src/renderer/src/lib/localTrackFromDownload'

function completedTask(partial: Partial<DownloadTask> = {}): DownloadTask {
  const filePath = '/storage/emulated/0/Music/PQ音乐/刘若英 - 幸福不是情歌.mp3'
  return {
    id: 'download:1',
    track: {
      id: 'online:1',
      name: '幸福不是情歌',
      artist: ['刘若英'],
      album: '亲爱的路人',
      pic: 'https://example.com/cover.jpg',
      source: 'netease',
      duration: 264_000
    },
    quality: 320,
    actualBr: 320,
    status: 'completed',
    progress: 100,
    receivedBytes: 10_000_000,
    totalBytes: 10_000_000,
    speed: 0,
    filePath,
    fileName: '刘若英 - 幸福不是情歌.mp3',
    createdAt: 1000,
    completedAt: 2000,
    ...partial
  }
}

describe('下载完成后即时生成本地曲目', () => {
  it('用下载任务元数据生成与全量扫描同 id 的本地曲目', () => {
    const task = completedTask()
    const track = localTrackFromCompletedTask(task)!
    expect(track).toBeTruthy()
    expect(track.source).toBe('local')
    expect(track.id).toBe(`local:${hashLocalPath(task.filePath!)}`)
    expect(track.filePath).toBe(task.filePath)
    expect(track.name).toBe('幸福不是情歌')
    expect(track.artist).toEqual(['刘若英'])
    expect(track.album).toBe('亲爱的路人')
    expect(track.format).toBe('MP3')
    expect(track.bitrate).toBe(320_000)
    expect(track.size).toBe(10_000_000)
    expect(track.duration).toBe(264_000)
    expect(track.metaVerified).toBe(true)
    expect(track.online?.source).toBe('netease')
    expect(track.online?.id).toBe('online:1')
  })

  it('优先使用解析后实际下载的来源元数据与手动封面', () => {
    const task = completedTask({
      track: {
        id: 'online:1',
        name: '旧标题',
        artist: ['旧歌手'],
        album: '旧专辑',
        source: 'netease',
        duration: 100_000
      },
      resolvedTrack: {
        id: 'mf:1',
        name: '新标题',
        artist: ['新歌手'],
        album: '新专辑',
        source: 'musicfree',
        duration: 200_000,
        pic: 'https://example.com/source.jpg',
        manualCoverUrl: 'https://example.com/manual.jpg'
      },
      fileName: '新标题.flac',
      filePath: '/storage/emulated/0/Music/PQ音乐/新标题.flac',
      actualBr: 999
    })
    const track = localTrackFromCompletedTask(task)!
    expect(track.name).toBe('新标题')
    expect(track.artist).toEqual(['新歌手'])
    expect(track.format).toBe('FLAC')
    expect(track.lossless).toBe(true)
    expect(track.pic).toBe('https://example.com/manual.jpg')
    expect(track.bitrate).toBeGreaterThanOrEqual(1_411_200)
    expect(track.online?.source).toBe('musicfree')
  })

  it('下载手动换源后的音源：本地曲目保留逻辑 overrideKey、下载来源 online 引用与 MusicFree 平台信息', () => {
    const task = completedTask({
      track: {
        id: 'mf-good-song',
        name: '夜に駆ける (好音源)',
        artist: ['YOASOBI'],
        album: 'THE BOOK',
        source: 'musicfree',
        mfPlatform: '拾光·酷我音乐',
        mfId: 'good-song',
        duration: 262_000,
        overrideKey: '夜に駆ける|yoasobi'
      },
      resolvedTrack: {
        id: 'mf-good-song',
        name: '夜に駆ける (好音源)',
        artist: ['YOASOBI'],
        album: 'THE BOOK',
        source: 'musicfree',
        mfPlatform: '拾光·酷我音乐',
        mfId: 'good-song',
        pic: 'https://example.com/good-cover.jpg',
        lyric_id: 'good-lyric',
        url_id: 'good-url',
        duration: 262_000
      }
    })
    const track = localTrackFromCompletedTask(task)!
    expect(track.source).toBe('local')
    expect(track.overrideKey).toBe('夜に駆ける|yoasobi')
    expect(track.online?.source).toBe('musicfree')
    expect(track.online?.id).toBe('mf-good-song')
    expect(track.online?.mfPlatform).toBe('拾光·酷我音乐')
    expect(track.online?.mfId).toBe('good-song')
    expect(track.online?.pic).toBe('https://example.com/good-cover.jpg')
  })

  it('未完成或缺少文件路径的任务不会插入本地曲目', () => {
    expect(localTrackFromCompletedTask(completedTask({ status: 'downloading' }))).toBeNull()
    expect(localTrackFromCompletedTask(completedTask({ filePath: '' }))).toBeNull()
    expect(localTrackFromCompletedTask(null)).toBeNull()
  })
})
