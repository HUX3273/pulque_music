/**
 * 手机号规范化 / 脱敏（渲染进程与主进程、移动端共用，不包含任何凭据）
 */
export function normalizeCloudPhone(input: string): string {
  const digits = String(input || '').replace(/[^\d]/g, '')
  if (/^861\d{10}$/.test(digits)) return digits.slice(2)
  return digits
}

export function isValidCloudPhone(input: string): boolean {
  return /^1\d{10}$/.test(normalizeCloudPhone(input))
}

export function maskCloudPhone(input: string): string {
  const phone = normalizeCloudPhone(input)
  if (/^1\d{10}$/.test(phone)) return `${phone.slice(0, 3)}****${phone.slice(7)}`
  if (!phone) return '未登录'
  if (phone.length <= 4) return phone
  return `${phone.slice(0, 2)}****${phone.slice(-2)}`
}
