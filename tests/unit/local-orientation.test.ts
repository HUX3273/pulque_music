import { describe, expect, it, vi } from 'vitest'
import type { Track } from '../../src/shared/types'

const onlineTracks: Track[] = [
  {
    id: '186016',
    name: '晴天',
    artist: ['周杰伦'],
    album: '叶惠美',
    pic: 'https://example.com/qingtian.jpg',
    source: 'netease',
    duration: 269000
  },
  {
    id: '32507038',
    name: '演员',
    artist: ['薛之谦'],
    album: '绅士',
    pic: 'https://example.com/yanyuan.jpg',
    source: 'netease',
    duration: 261000
  }
]

;(globalThis as any).window = {
  pulque: {
    api: {
      search: vi.fn(async (_keyword: string, source: string) => {
        if (source === 'netease') return { items: onlineTracks, hasMore: false }
        return { items: [], hasMore: false }
      })
    }
  }
}

import { matchOnlineTrackDetailed } from '../../src/renderer/src/lib/localSync'

function localTrack(name: string, artist: string[], duration = 269000): Track {
  return {
    id: `local:${name}:${artist.join('/')}`,
    name,
    artist,
    album: '未知专辑',
    pic: null,
    source: 'local',
    duration,
    filePath: 'C:/Music/test.mp3',
    fileName: 'test.mp3'
  }
}

describe('local track orientation correction', () => {
  it('corrects swapped artist/title', async () => {
    const res = await matchOnlineTrackDetailed(localTrack('薛之谦', ['演员'], 261000))
    expect(res?.match.name).toBe('演员')
    expect(res?.corrected?.name).toBe('演员')
    expect(res?.corrected?.artist).toEqual(['薛之谦'])
  })

  it('parses combined title - artist and matches correct orientation', async () => {
    const res = await matchOnlineTrackDetailed(localTrack('晴天 - 周杰伦', ['未知歌手']))
    expect(res?.match.name).toBe('晴天')
    expect(res?.corrected?.name).toBe('晴天')
    expect(res?.corrected?.artist).toEqual(['周杰伦'])
  })

  it('keeps correct metadata untouched', async () => {
    const res = await matchOnlineTrackDetailed(localTrack('晴天', ['周杰伦']))
    expect(res?.match.name).toBe('晴天')
    expect(res?.corrected).toBeUndefined()
  })
})
