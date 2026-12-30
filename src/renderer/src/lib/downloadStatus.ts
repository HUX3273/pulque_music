import type { DownloadTask, Track } from '@shared/types'
import { findLocalTrackForOnline } from '@/lib/localSync'

export interface DownloadedTrackInfo {
  name: string
  fileName: string
}

/**
 * 统一的「是否已下载」判断：
 * 1. 本地曲库中已存在可播放的本地文件（含下载后扫描入库的曲目）优先；
 * 2. 否则检查下载任务里是否有同曲目（source + id，或 resolvedTrack 匹配）的已完成任务；
 * 3. 本地曲目还兼容按文件名匹配下载任务。
 *
 * 播放页、刷歌页等所有展示下载状态/图标的地方都应调用此函数，避免判断口径不一致。
 */
export function getDownloadedTrackInfo(
  track: Track | null | undefined,
  downloadTasks: DownloadTask[],
  localTracks: Track[]
): DownloadedTrackInfo | null {
  if (!track) return null
  const localMatch =
    track.source === 'local'
      ? track.filePath
        ? track
        : null
      : findLocalTrackForOnline(track, localTracks)
  const completedDownload = downloadTasks.find((task) => {
    if (task.status !== 'completed') return false
    if (task.track.source === track.source && task.track.id === track.id) return true
    if (
      task.resolvedTrack &&
      task.resolvedTrack.source === track.source &&
      task.resolvedTrack.id === track.id
    ) {
      return true
    }
    if (
      track.source === 'local' &&
      task.fileName &&
      track.fileName &&
      task.fileName.toLowerCase() === track.fileName.toLowerCase()
    ) {
      return true
    }
    if (
      track.source === 'local' &&
      task.fileName &&
      track.filePath &&
      track.filePath.toLowerCase().endsWith('/' + task.fileName.toLowerCase())
    ) {
      return true
    }
    return false
  })
  if (localMatch) {
    return { name: localMatch.name, fileName: localMatch.fileName || localMatch.name }
  }
  if (completedDownload) {
    return {
      name: completedDownload.track.name,
      fileName: completedDownload.fileName || completedDownload.track.name
    }
  }
  return null
}