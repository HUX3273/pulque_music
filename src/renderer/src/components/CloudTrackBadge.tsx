import type { Track } from '@shared/types'
import { useCloudMusicStore } from '@/store/cloudMusic'
import { QqCloudCheck } from '@/components/QqIcons'

/** 歌曲列表内的自建云端音源徽标：已绑定云端条目或可被云端曲库精确匹配时显示。 */
export function CloudTrackBadge({ track, className = '' }: { track: Track | null | undefined; className?: string }) {
  const index = useCloudMusicStore((s) => s.index)
  const bound = Boolean(track?.cloud?.entryId)
  const matched = index && track ? index.find(track) : null
  if (!track || (!bound && !matched)) return null
  return (
    <em className={`qq-cloud-badge ${className}`.trim()} title="自建云端音源：跨端播放默认使用云端曲库音频">
      <QqCloudCheck size={11} /> 云端
    </em>
  )
}
