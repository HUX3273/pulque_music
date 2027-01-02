import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { CloudLibraryPanel } from '@/components/CloudLibraryPanel'
import { useCloudMusicStore } from '@/store/cloudMusic'

export function CloudLibraryPage() {
  const loading = useCloudMusicStore((s) => s.loading)
  const [refreshing, setRefreshing] = useState(false)
  const refresh = async () => {
    if (refreshing) return
    setRefreshing(true)
    try {
      await useCloudMusicStore.getState().refresh({ revalidate: true })
      await useCloudMusicStore.getState().refreshCacheStats()
    } finally {
      setRefreshing(false)
    }
  }
  return (
    <div className="page cl-page cl-desktop-page">
      <div className="page-head">
        <div>
          <h1 className="page-title">自建云端曲库</h1>
          <p className="page-subtitle">
            管理员手动上传本地音乐到自建 WebDAV 曲库；跨端收藏与播放默认优先匹配自建云端音源，彻底避免音源漂移与仅原设备可用。
          </p>
        </div>
        <div className="page-head-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => refresh().catch(() => undefined)}
            disabled={refreshing || loading}
          >
            <RefreshCw size={16} className={refreshing || loading ? 'spin' : ''} />
            {refreshing || loading ? '刷新中…' : '刷新云端曲库'}
          </button>
        </div>
      </div>
      <CloudLibraryPanel variant="desktop" />
    </div>
  )
}
