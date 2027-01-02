import type { DownloadTask, Track } from '@shared/types'
import { hashLocalPath } from '@shared/localHash'
import { normalizeLocalTrackMeta, onlineRefFromTrack } from './localSync'

const LOSSLESS_EXT = new Set(['flac', 'wav', 'ape', 'aiff', 'aif', 'alac', 'dsf', 'dff', 'wv'])

/**
 * 下载完成后立即根据任务元数据构造本地曲目，不等耗时的 MediaStore 全量重扫。
 * 字段与 mobile/local.ts 的 scan() 保持同一套 id/格式/码率口径，后续后台补齐扫描结果时可无缝去重合并。
 */
export function localTrackFromCompletedTask(task: DownloadTask | null | undefined): Track | null {
  if (!task || task.status !== 'completed' || !task.filePath) return null
  const filePath = String(task.filePath).trim()
  if (!filePath) return null
  const fileName = String(task.fileName || filePath.split(/[\\/]/).pop() || '').trim()
  const extMatch = /\.([a-z0-9]+)$/i.exec(fileName || filePath)
  const ext = extMatch ? extMatch[1].toLowerCase() : ''
  const src = task.resolvedTrack || task.track
  if (!src) return null
  const lossless = LOSSLESS_EXT.has(ext) || Boolean(src.lossless && !ext)
  const artists = (src.artist || []).map((a) => String(a || '').trim()).filter(Boolean)
  const actualBr = Number(task.actualBr || 0)
  const bitrate = lossless
    ? Math.max(actualBr > 1000 ? actualBr : actualBr * 1000, 1_411_200)
    : actualBr > 0
      ? actualBr > 1000
        ? actualBr
        : actualBr * 1000
      : undefined
  const size = Math.max(Number(task.totalBytes || 0), Number(task.receivedBytes || 0))
  const sourceIsOnline = src.source && src.source !== 'local'
  const track: Track = {
    id: `local:${hashLocalPath(filePath)}`,
    name: src.name || fileName.replace(/\.[^.]+$/, '') || '未知歌曲',
    artist: artists.length ? artists : ['未知歌手'],
    album: src.album || '未知专辑',
    pic: src.manualCoverUrl || src.pic || null,
    source: 'local',
    url_id: filePath,
    lyric_id: filePath,
    duration: Number(src.duration || 0),
    filePath,
    fileName: fileName || filePath.split(/[\\/]/).pop() || '',
    format: (ext || String(src.format || 'audio')).toUpperCase(),
    bitrate,
    lossless,
    size: size > 0 ? size : undefined,
    mtimeMs: task.completedAt || Date.now(),
    metaVerified: true,
    ...(function () {
      // 下载时若是手动换源后的音源，保留逻辑 overrideKey 与下载来源 online 引用，
      // 本地文件在收藏/云端同步/其它端解析时都绑定到这次下载的实际来源，而不是换源前的旧来源。
      const overrideKey = String((src as Track).overrideKey || task.track?.overrideKey || '').trim()
      return {
        ...(overrideKey ? { overrideKey } : {}),
        online: sourceIsOnline ? onlineRefFromTrack(src) : undefined
      }
    })()
  }
  return normalizeLocalTrackMeta(track)
}
