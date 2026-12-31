/**
 * 极简有界 LRU：用于页面级数据缓存，避免把全部历史数据常驻内存。
 * - get() 刷新最近使用顺序
 * - set() 超出上限时淘汰最久未使用项
 */
export class LruCache<K, V> {
  private map = new Map<K, V>()

  constructor(private readonly limit: number) {}

  get size(): number {
    return this.map.size
  }

  get(key: K): V | undefined {
    const value = this.map.get(key)
    if (value === undefined) return undefined
    this.map.delete(key)
    this.map.set(key, value)
    return value
  }

  peek(key: K): V | undefined {
    return this.map.get(key)
  }

  set(key: K, value: V): void {
    if (this.map.has(key)) this.map.delete(key)
    this.map.set(key, value)
    while (this.map.size > Math.max(1, this.limit)) {
      const oldest = this.map.keys().next().value as K | undefined
      if (oldest === undefined) break
      this.map.delete(oldest)
    }
  }

  delete(key: K): boolean {
    return this.map.delete(key)
  }

  clear(): void {
    this.map.clear()
  }
}
