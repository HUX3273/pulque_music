import { create } from 'zustand'
import type { DownloadQuality, DownloadTask, Track } from '@shared/types'

interface DownloadsState {
  tasks: DownloadTask[]
  hydrated: boolean
  hydrate: () => Promise<void>
  setTasks: (tasks: DownloadTask[]) => void
  add: (track: Track, quality: DownloadQuality) => Promise<DownloadTask>
  addMany: (tracks: Track[], quality: DownloadQuality) => Promise<number>
  pause: (id: string) => Promise<void>
  resume: (id: string) => Promise<void>
  cancel: (id: string) => Promise<void>
  remove: (id: string, deleteFile?: boolean) => Promise<void>
  clearCompleted: () => Promise<void>
  openFolder: (id: string) => Promise<void>
  openFile: (id: string) => Promise<void>
}

export const useDownloadsStore = create<DownloadsState>((set, get) => ({
  tasks: [],
  hydrated: false,
  hydrate: async () => {
    try {
      const tasks = await window.puque.downloads.list()
      set({ tasks, hydrated: true })
    } catch {
      set({ hydrated: true })
    }
  },
  setTasks: (tasks) => set({ tasks }),
  add: async (track, quality) => {
    const task = await window.puque.downloads.add(track, quality)
    return task
  },
  addMany: async (tracks, quality) => {
    return window.puque.downloads.addMany(tracks, quality)
  },
  pause: async (id) => {
    await window.puque.downloads.pause(id)
  },
  resume: async (id) => {
    await window.puque.downloads.resume(id)
  },
  cancel: async (id) => {
    await window.puque.downloads.cancel(id)
  },
  remove: async (id, deleteFile = false) => {
    await window.puque.downloads.remove(id, deleteFile)
  },
  clearCompleted: async () => {
    await window.puque.downloads.clearCompleted()
  },
  openFolder: async (id) => {
    await window.puque.downloads.openFolder(id)
  },
  openFile: async (id) => {
    await window.puque.downloads.openFile(id)
  }
}))

export function activeDownloadCount(tasks: DownloadTask[]): number {
  return tasks.filter((t) => ['queued', 'resolving', 'downloading', 'processing'].includes(t.status)).length
}
