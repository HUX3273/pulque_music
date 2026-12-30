import { describe, expect, it } from 'vitest'
import { parseExternalPlaylistInput, resolveExternalPlaylistFromResponse } from '@shared/externalPlaylist'

describe('外部歌单链接解析（网易云 / QQ 音乐）', () => {
  it('解析网易云网页歌单链接与分享文案', () => {
    expect(parseExternalPlaylistInput('https://music.163.com/playlist?id=3778678')).toMatchObject({
      platform: 'netease',
      id: '3778678',
      needsResolve: false
    })
    expect(parseExternalPlaylistInput('分享歌单：https://music.163.com/#/playlist?id=123456&userid=1')).toMatchObject({
      platform: 'netease',
      id: '123456',
      needsResolve: false
    })
  })

  it('解析 QQ 音乐网页 / 移动端分享链接', () => {
    expect(parseExternalPlaylistInput('https://y.qq.com/n/ryqq/playlist/2429907335')).toMatchObject({
      platform: 'qq',
      id: '2429907335',
      needsResolve: false
    })
    expect(parseExternalPlaylistInput('https://i.y.qq.com/n2/m/share/details/taoge.html?id=2429907335&ADTAG=...')).toMatchObject({
      platform: 'qq',
      id: '2429907335',
      needsResolve: false
    })
  })

  it('网易云短链与 QQ 短链标记为需要解析跳转', () => {
    expect(parseExternalPlaylistInput('https://163cn.tv/abc123')).toMatchObject({
      platform: 'netease',
      id: '',
      needsResolve: true
    })
    expect(parseExternalPlaylistInput('https://c6.y.qq.com/base/fcgi-bin/u?__=abc123')).toMatchObject({
      platform: 'qq',
      id: '',
      needsResolve: true
    })
  })

  it('纯数字 ID 默认按网易云歌单处理，非法输入返回 null', () => {
    expect(parseExternalPlaylistInput('3778678')).toMatchObject({ platform: 'netease', id: '3778678' })
    expect(parseExternalPlaylistInput('not a playlist')).toBeNull()
    expect(parseExternalPlaylistInput('https://example.com/playlist/123456')).toBeNull()
  })

  it('从短链跳转结果或页面内容中提取歌单 ID', () => {
    expect(resolveExternalPlaylistFromResponse('qq', 'https://y.qq.com/n/ryqq/playlist/2429907335', '')).toBe('2429907335')
    expect(resolveExternalPlaylistFromResponse('qq', 'https://c.y.qq.com/', '{"dissid":"987654"}')).toBe('987654')
    expect(resolveExternalPlaylistFromResponse('netease', 'https://music.163.com/playlist?id=3778678', '')).toBe('3778678')
  })
})