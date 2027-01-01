import { create } from 'zustand'
import type { DownloadQuality, DownloadTask, Track } from '@shared/types'
import { effectiveCoverOverrideForTrack } from '@shared/songOverrides'
import { useLibraryStore } from './library'

/** 下载时嵌入用户手动为该歌曲选定的封面（未自定义时保持音源自带图片） */
function withManualCover(track: Track): Track {
  if (!track || track.source === 'local') return track
  try {
    const lib = useLibraryStore.getState()
    const override = effectiveCoverOverrideForTrack(track, lib.coverOverrides, lib.sourceOverrides)?.url
    if (!override) return track
    return { ...track, pic: override, manualCoverUrl: override }
  } catch {
    return track
  }
}

interface DownloadsState {
  tasks: DownloadTask[]
  hydrated: boolean
  hydrate: () => Promise<void>
  setTasks: (tasks: DownloadTask[]) => void
  add: (
    track: Track,
    quality: DownloadQuality,
    options?: { replaceLocalPath?: string; replaceLocalTrackId?: string }
  ) => Promise<DownloadTask>
  addMany: (tracks: Track[], quality: DownloadQuality) => Promise<number>
  pause: (id: string) => Promise<void>
  pauseMany: (ids: string[]) => Promise<void>
  resume: (id: string) => Promise<void>
  resumeMany: (ids: string[]) => Promise<void>
  cancel: (id: string) => Promise<void>
  remove: (id: string, deleteFile?: boolean) => Promise<void>
  removeMany: (ids: string[], deleteFile?: boolean) => Promise<void>
  clearCompleted: () => Promise<void>
  openFolder: (id: string) => Promise<void>
  openFile: (id: string) => Promise<void>
}

export const useDownloadsStore = create<DownloadsState>((set, get) => ({
  tasks: [],
  hydrated: false,
  hydrate: async () => {
    try {
      const tasks = await window.pulque.downloads.list()
      set({ tasks, hydrated: true })
    } catch {
      set({ hydrated: true })
    }
  },
  setTasks: (tasks) => set({ tasks }),
  add: async (track, quality, options) => {
    const task = await window.pulque.downloads.add(withManualCover(track), quality, options)
    return task
  },
  addMany: async (tracks, quality) => {
    return window.pulque.downloads.addMany(tracks.map(withManualCover), quality)
  },
  pause: async (id) => {
    await window.pulque.downloads.pause(id)
  },
  pauseMany: async (ids) => {
    if (!ids.length) return
    await window.pulque.downloads.pauseMany(ids)
  },
  resume: async (id) => {
    await window.pulque.downloads.resume(id)
  },
  resumeMany: async (ids) => {
    if (!ids.length) return
    await window.pulque.downloads.resumeMany(ids)
  },
  cancel: async (id) => {
    await window.pulque.downloads.cancel(id)
  },
  remove: async (id, deleteFile = false) => {
    await window.pulque.downloads.remove(id, deleteFile)
  },
  removeMany: async (ids, deleteFile = false) => {
    if (!ids.length) return
    await window.pulque.downloads.removeMany(ids, deleteFile)
  },
  clearCompleted: async () => {
    await window.pulque.downloads.clearCompleted()
  },
  openFolder: async (id) => {
    await window.pulque.downloads.openFolder(id)
  },
  openFile: async (id) => {
    await window.pulque.downloads.openFile(id)
  }
}))

export function activeDownloadCount(tasks: DownloadTask[]): number {
  return tasks.filter((t) => ['queued', 'resolving', 'downloading', 'processing'].includes(t.status)).length
}
