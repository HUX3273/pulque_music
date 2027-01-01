import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { LocalChangeEvent } from '@shared/types'
import { LocalLibrary } from '../../src/main/local'

function waitFor<T>(check: () => T | null | undefined, timeoutMs = 5000): Promise<T> {
  const started = Date.now()
  return new Promise((resolve, reject) => {
    const tick = () => {
      const value = check()
      if (value) {
        resolve(value)
        return
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error('timeout waiting for watcher event'))
        return
      }
      setTimeout(tick, 60)
    }
    tick()
  })
}

describe('桌面端本地曲库文件监听', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch {
        // ignore
      }
    }
  })

  it('新增/重命名/删除文件时只推送增量 upsert 与 removedPaths', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pq-local-watch-'))
    dirs.push(root)
    const musicDir = path.join(root, 'music')
    const cacheDir = path.join(root, 'cache')
    fs.mkdirSync(musicDir, { recursive: true })
    fs.mkdirSync(cacheDir, { recursive: true })
    const first = path.join(musicDir, 'first.mp3')
    fs.writeFileSync(first, Buffer.from('fake-mp3-first'))

    const events: LocalChangeEvent[] = []
    const library = new LocalLibrary(cacheDir)
    library.setWatchTargets([musicDir], [], (event) => events.push(event))
    await new Promise((resolve) => setTimeout(resolve, 150))

    const second = path.join(musicDir, 'second.mp3')
    fs.writeFileSync(second, Buffer.from('fake-mp3-second-bytes'))
    const added = await waitFor(() => events.find((e) => e.upserted?.some((t) => t.filePath === second)))
    expect(added.upserted?.some((t) => t.filePath === second)).toBe(true)

    events.length = 0
    const renamed = path.join(musicDir, 'renamed.mp3')
    fs.renameSync(second, renamed)
    const renamedEvent = await waitFor(() =>
      events.find((e) => e.upserted?.some((t) => t.filePath === renamed) && e.removedPaths?.includes(second))
    )
    expect(renamedEvent.removedPaths).toContain(second)
    expect(renamedEvent.upserted?.some((t) => t.filePath === renamed)).toBe(true)

    events.length = 0
    fs.rmSync(renamed)
    const removed = await waitFor(() => events.find((e) => e.removedPaths?.includes(renamed)))
    expect(removed.removedPaths).toContain(renamed)

    library.stopWatching()
  }, 15000)
})
