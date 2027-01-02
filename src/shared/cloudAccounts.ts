/**
 * PQ音乐云 · 开发者手动注入账号表（无注册入口）
 *
 * 安全模型：
 * 1. 自建 WebDAV 使用统一的传输服务账号（仅负责在服务端存取密文目录）；
 * 2. 普通用户登录只输入「手机号 + 密码」，密码不会保存到本机，也不会上传到云端；
 * 3. 账号表仅保存 PBKDF2-SHA256 校验哈希（authSalt + authHash）与独立加密盐（encSalt）；
 *    校验通过后，用「密码 + encSalt」派生出该账号专属的端到端加密口令（不落盘明文密码）；
 * 4. 每个账号使用独立云端目录 Qiyin/accounts/<accountId>/qiyin-sync.json，
 *    且同步载荷内带 accountId，跨账号读取/写入会被拒绝，保证云信息完全隔离。
 *
 * 新增账号：仅开发者在本机执行
 *   node scripts/cloud-account.cjs <手机号> <密码> [备注]
 * 将生成的对象手动粘贴到下方 CLOUD_ACCOUNTS 数组并重新发版即可（应用内不提供任何注册入口）。
 */

export const CLOUD_PBKDF2_ITERATIONS = 210_000

/** 自建 WebDAV 服务端连接信息（仅用于传输密文；不包含用户密码） */
export const CLOUD_SERVICE = {
  url: 'https://3000-lup2jb73hwy357cpsv2mjyphoz2jwogehcc2ic44.ap-guangzhou.agentos-run.net/',
  username: 'wbdav',
  password: 'U2ZMFDwNZD5SaA83oWhN',
  rootDir: 'Qiyin'
} as const

export interface CloudAccountRecord {
  /** 11 位手机号（登录账号） */
  phone: string
  /** 不透明账号 ID，用于隔离云端目录，不暴露手机号 */
  accountId: string
  /** 登录校验盐（hex） */
  authSalt: string
  /** PBKDF2(password, authSalt, 210000) = authHash（hex） */
  authHash: string
  /** 端到端加密密钥派生盐（hex），每个账号独立 */
  encSalt: string
  /** 备注（仅内部识别，不参与认证） */
  label?: string
  /** 管理员权限：仅管理员可手动上传本地音乐到自建云端曲库（普通账号仅可读取/播放） */
  role?: 'admin' | 'user'
}

/** 当前仅开发者手动注入的账号；生产版本不会提供任何注册 API */
export const CLOUD_ACCOUNTS: CloudAccountRecord[] = [
  {
    phone: '13554021363',
    accountId: 'u_4113d4980887ce32',
    authSalt: '0b82240954ec9ea418ebe59a78e4ba85',
    authHash: '894be8a927e055f3febb25302da4b263d777880562c9b6264a2652e1e7494031',
    encSalt: '804fc9e0512ed006762f7e66988a4420',
    label: '开发者',
    role: 'admin'
  }
]

function normalizePhoneForLookup(input: string): string {
  const digits = String(input || '').replace(/[^\d]/g, '')
  if (/^861\d{10}$/.test(digits)) return digits.slice(2)
  return digits
}

export function findCloudAccountByPhone(phone: string): CloudAccountRecord | null {
  const normalized = normalizePhoneForLookup(phone)
  return CLOUD_ACCOUNTS.find((item) => item.phone === normalized) || null
}

export function findCloudAccountById(accountId: string): CloudAccountRecord | null {
  const id = String(accountId || '').trim()
  if (!id) return null
  return CLOUD_ACCOUNTS.find((item) => item.accountId === id) || null
}

export function cloudAccountRemotePath(account: CloudAccountRecord): string {
  return `${CLOUD_SERVICE.rootDir}/accounts/${account.accountId}/qiyin-sync.json`
}

export function cloudAccountDir(account: CloudAccountRecord): string {
  return `${CLOUD_SERVICE.rootDir}/accounts/${account.accountId}`
}

/** 当前账号是否具备管理员云端曲库上传权限 */
export function isCloudAdminAccount(account: CloudAccountRecord | null | undefined): boolean {
  return Boolean(account && account.role === 'admin')
}

/** 常量时间比较十六进制字符串（避免长度/前缀时间侧信道） */
export function timingSafeEqualHex(a: string, b: string): boolean {
  const left = String(a || '').toLowerCase()
  const right = String(b || '').toLowerCase()
  let diff = left.length ^ right.length
  const len = Math.max(left.length, right.length)
  for (let i = 0; i < len; i++) {
    diff |= (left.charCodeAt(i) || 0) ^ (right.charCodeAt(i) || 0)
  }
  return diff === 0
}
