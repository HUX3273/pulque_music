import fs from 'node:fs'
import path from 'node:path'

export class JsonStore {
  private dir: string
  private cache = new Map<string, unknown>()

  constructor(dir: string) {
    this.dir = dir
    fs.mkdirSync(dir, { recursive: true })
  }

  private file(ns: string): string {
    if (!/^[a-zA-Z0-9_-]+$/.test(ns)) throw new Error(`Invalid store namespace: ${ns}`)
    return path.join(this.dir, `${ns}.json`)
  }

  get<T>(ns: string, fallback: T): T {
    if (this.cache.has(ns)) return this.cache.get(ns) as T
    const file = this.file(ns)
    try {
      if (!fs.existsSync(file)) return fallback
      const raw = fs.readFileSync(file, 'utf8')
      const parsed = JSON.parse(raw) as T
      this.cache.set(ns, parsed)
      return parsed
    } catch (err) {
      try {
        if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`)
      } catch {
        // ignore backup failure
      }
      return fallback
    }
  }

  set<T>(ns: string, value: T): void {
    this.cache.set(ns, value)
    const file = this.file(ns)
    const tmp = `${file}.${process.pid}.tmp`
    try {
      fs.mkdirSync(this.dir, { recursive: true })
      fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
      fs.renameSync(tmp, file)
    } catch (err) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp)
      } catch {
        // ignore
      }
      throw err
    }
  }

  delete(ns: string): void {
    this.cache.delete(ns)
    try {
      fs.rmSync(this.file(ns), { force: true })
    } catch {
      // ignore
    }
  }
}
