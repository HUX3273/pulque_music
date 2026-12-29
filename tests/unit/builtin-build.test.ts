import { describe, expect, it } from 'vitest'
import { MUSICFREE_BUILTIN_PLUGINS } from '@shared/musicfreeBuiltin'
import { MusicFreeService } from '@shared/musicfree'

describe('内置 MusicFree 插件', () => {
  it('5 个内置插件都能编译出可搜索的 api', () => {
    const svc: any = new MusicFreeService({ request: async () => ({ status: 200, text: '' }) } as any)
    for (const [platform, code] of Object.entries(MUSICFREE_BUILTIN_PLUGINS)) {
      const plugin = svc.buildPlugin({ platform, name: platform, file: '', url: '' }, code)
      console.log(platform, Boolean(plugin), typeof plugin?.api?.search)
      expect(plugin).toBeTruthy()
      expect(typeof plugin.api.search).toBe('function')
    }
  })

  it('旧缓存索引缺少内置平台时仍合并内置插件并搜索', async () => {
    const storage = new Map<string, string>()
    storage.set('mf:index', JSON.stringify([{ name: '旧订阅', platform: '旧平台', file: 'old.js', url: 'https://example.com/old.js' }]))
    const svc: any = new MusicFreeService(
      { request: async () => ({ status: 500, text: '' }) } as any,
      { storage: { get: async (k: string) => storage.get(k) || '', set: async (k: string, v: string) => { storage.set(k, v) } } }
    )
    const index = await svc.loadIndex()
    const platforms = index.map((p: any) => p.platform)
    expect(platforms).toContain('拾光·酷我音乐（夏·立夏）')
    expect(platforms).toContain('拾光·QQ音乐（夏·立夏）')
    expect(platforms).toContain('旧平台')
    const plugin = svc.buildPlugin({ platform: '拾光·酷我音乐（夏·立夏）', name: 'x', file: '', url: '' }, MUSICFREE_BUILTIN_PLUGINS['拾光·酷我音乐（夏·立夏）'])
    expect(typeof plugin?.api?.search).toBe('function')
  })
})
