import type { DownloadTask, Track } from '@shared/types'
import { sourceRefMatchesTrack } from '@shared/songOverrides'
import { findLocalTrackByDownloadSource, findLocalTrackForOnline, localTrackSourceRelation } from '@/lib/localSync'

/** 下载任务实际落盘的来源：解析回退后的 resolvedTrack 优先，旧任务没有 resolvedTrack 时才用原始请求曲目 */
export function effectiveDownloadTaskTrack(
  task: Pick<DownloadTask, 'track' | 'resolvedTrack'> | null | undefined
): Track | null {
  if (!task) return null
  return task.resolvedTrack || task.track || null
}

/** 下载任务是否实际下载的是目标来源（严格按实际来源 source/id/mfPlatform 匹配，不做歌名/歌手模糊匹配） */
export function downloadTaskMatchesSource(
  task: Pick<DownloadTask, 'track' | 'resolvedTrack'> | null | undefined,
  target: Track | null | undefined
): boolean {
  const actual = effectiveDownloadTaskTrack(task)
  return Boolean(actual && target && sourceRefMatchesTrack(actual, target))
}

export interface DownloadedTrackInfo {
  name: string
  fileName: string
}

export interface DownloadedLocalFile {
  filePath: string
  fileName: string
  localTrack?: Track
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
  const metadataLocalMatch =
    track.source === 'local'
      ? track.filePath
        ? track
        : null
      : findLocalTrackForOnline(track, localTracks)
  const exactSourceLocal = track.source === 'local' ? null : findLocalTrackByDownloadSource(track, localTracks)
  // 同曲但已知来自不同下载来源的本地文件，不算作当前在线来源“已下载”；
  // 来源未知（旧数据没有 downloadSource/online）时保留原来的同曲判断。
  const localMatch =
    exactSourceLocal ||
    (metadataLocalMatch && localTrackSourceRelation(metadataLocalMatch, track) !== 'different'
      ? metadataLocalMatch
      : null)
  const completedDownload = downloadTasks.find((task) => {
    if (task.status !== 'completed') return false
    // 必须用实际下载来源（resolvedTrack || track）匹配：任务请求 D 但实际回退下载 F 时，不能再把 D 当作已完成
    if (downloadTaskMatchesSource(task, track)) return true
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

/**
 * 找出某首（在线）歌曲当前对应的旧本地文件，用于“手动换源后下载新资源替换本地文件”。
 * 优先本地曲库中的实际文件，其次已完成下载任务记录的文件。
 */
export function getDownloadedLocalFile(
  track: Track | null | undefined,
  downloadTasks: DownloadTask[],
  localTracks: Track[]
): DownloadedLocalFile | null {
  if (!track) return null
  if (track.source === 'local') {
    if (!track.filePath) return null
    return {
      filePath: track.filePath,
      fileName: track.fileName || track.filePath.split('/').pop() || track.name,
      localTrack: track
    }
  }
  const localMatch = findLocalTrackForOnline(track, localTracks)
  if (localMatch?.filePath) {
    return {
      filePath: localMatch.filePath,
      fileName: localMatch.fileName || localMatch.filePath.split('/').pop() || localMatch.name,
      localTrack: localMatch
    }
  }
  const completed = downloadTasks.find((task) => {
    if (task.status !== 'completed' || !task.filePath) return false
    if (task.track.source === track.source && task.track.id === track.id) return true
    return Boolean(
      task.resolvedTrack &&
        task.resolvedTrack.source === track.source &&
        task.resolvedTrack.id === track.id
    )
  })
  if (completed?.filePath) {
    const localTrack = localTracks.find((t) => t.source === 'local' && t.filePath === completed.filePath)
    return {
      filePath: completed.filePath,
      fileName: completed.fileName || completed.filePath.split('/').pop() || completed.track.name,
      localTrack
    }
  }
  return null
}