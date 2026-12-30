import type { SyncProvider } from '@shared/types'

/**
 * @deprecated 新版本云同步统一为 PQ 自建云（qiyin），仅保留类型兼容的标签映射。
 */
export const SYNC_PROVIDERS: { value: SyncProvider; label: string; desc: string; url: string; placeholder: string }[] = [
  {
    value: 'qiyin',
    label: 'PQ 云',
    desc: '手机号 + 密码一键登录，自建加密云服务',
    url: '',
    placeholder: ''
  }
]

export function syncProviderLabel(provider: SyncProvider): string {
  if (provider === 'qiyin') return 'PQ 云'
  return 'PQ 云'
}
