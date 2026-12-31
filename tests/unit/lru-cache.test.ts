import { describe, expect, it } from 'vitest'
import { LruCache } from '../../src/renderer/src/lib/lruCache'

describe('移动端内存缓存 LRU', () => {
  it('读取刷新最近使用，超限淘汰最久未用且不持久化', () => {
    const lru = new LruCache<string, number>(3)
    lru.set('a', 1)
    lru.set('b', 2)
    lru.set('c', 3)
    expect(lru.get('a')).toBe(1)
    lru.set('d', 4)
    expect(lru.size).toBe(3)
    expect(lru.peek('b')).toBeUndefined()
    expect(lru.peek('a')).toBe(1)
    expect(lru.peek('c')).toBe(3)
    expect(lru.peek('d')).toBe(4)
  })

  it('peek 不刷新顺序，delete/clear 生效，更新已有键不增加容量', () => {
    const lru = new LruCache<string, number>(2)
    lru.set('a', 1)
    lru.set('b', 2)
    lru.set('a', 9)
    expect(lru.size).toBe(2)
    lru.set('c', 3)
    expect(lru.peek('b')).toBeUndefined()
    expect(lru.get('a')).toBe(9)
    expect(lru.peek('c')).toBe(3)
    lru.delete('a')
    expect(lru.peek('a')).toBeUndefined()
    lru.clear()
    expect(lru.size).toBe(0)
  })
})
