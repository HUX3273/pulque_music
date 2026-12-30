import { beforeEach, describe, expect, it } from 'vitest'
import type { Track } from '@shared/types'
import { FAVORITE_DOWNLOAD_GUARD_MS, isRecentFavoriteAction, markFavoriteAction, resetFavoriteGuardForTest } from '@/lib/favoriteGuard'
import { useAppStore } from '@/store/app'

const track: Track = {
  source: 'netease',
  id: '1',
  name: '晴天',
  artist: ['周杰伦'],
  album: '叶惠美',
  pic: 'https://img.example/1.jpg'
}

describe('收藏动作后不误触下载', () => {
  beforeEach(() => {
    resetFavoriteGuardForTest()
    useAppStore.setState({ downloadDialog: null })
  })

  it('收藏动作后的极短时间窗口内忽略打开下载对话框', () => {
    markFavoriteAction()
    expect(isRecentFavoriteAction()).toBe(true)
    useAppStore.getState().openDownloadDialog([track])
    expect(useAppStore.getState().downloadDialog).toBeNull()
  })

  it('超过防误触窗口后可以正常打开下载对话框', () => {
    markFavoriteAction(Date.now() - FAVORITE_DOWNLOAD_GUARD_MS - 20)
    expect(isRecentFavoriteAction()).toBe(false)
    useAppStore.getState().openDownloadDialog([track])
    expect(useAppStore.getState().downloadDialog?.tracks[0].id).toBe('1')
  })
})
