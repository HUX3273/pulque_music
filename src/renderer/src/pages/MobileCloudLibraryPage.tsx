import { useState } from 'react'
import { MobileQqHeader } from '@/components/MobileQqHeader'
import { CloudLibraryPanel } from '@/components/CloudLibraryPanel'
import { QqRefresh } from '@/components/QqIcons'
import { useCloudMusicStore } from '@/store/cloudMusic'

export function MobileCloudLibraryPage() {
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
    <div className="qq-subpage cl-page cl-mobile-page">
      <MobileQqHeader
        title="自建云端曲库"
        right={
          <button
            type="button"
            className="qq-sub-action-btn"
            onClick={() => refresh().catch(() => undefined)}
            disabled={refreshing || loading}
            aria-label="刷新云端曲库"
          >
            <QqRefresh size={21} className={refreshing || loading ? 'spin' : ''} />
          </button>
        }
      />
      <CloudLibraryPanel variant="mobile" />
    </div>
  )
}
