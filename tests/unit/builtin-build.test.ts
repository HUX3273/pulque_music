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
})
