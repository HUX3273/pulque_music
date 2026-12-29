import type { SyncProvider } from '@shared/types'

export const SYNC_PROVIDERS: { value: SyncProvider; label: string; desc: string; url: string; placeholder: string }[] = [
  {
    value: 'jianguoyun',
    label: '坚果云 WebDAV',
    desc: '国内直连稳定，免费额度足够个人使用（推荐）',
    url: 'https://dav.jianguoyun.com/dav/',
    placeholder: 'https://dav.jianguoyun.com/dav/'
  },
  {
    value: 'infini',
    label: 'InfiniCLOUD',
    desc: '免费 20GB WebDAV，填写你的专属服务器地址',
    url: '',
    placeholder: 'https://你的服务器.teracloud.jp/dav/'
  },
  {
    value: 'custom',
    label: '自定义 WebDAV',
    desc: '支持 Nextcloud、Alist、群晖等 WebDAV 服务',
    url: '',
    placeholder: 'https://example.com/dav/'
  }
]

export function syncProviderLabel(provider: SyncProvider): string {
  return SYNC_PROVIDERS.find((p) => p.value === provider)?.label || 'WebDAV'
}
