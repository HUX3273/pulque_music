#!/usr/bin/env node
/**
 * 开发者手动注入 PQ 云账号的辅助脚本（不随应用发布，应用内无注册入口）。
 * 用法：node scripts/cloud-account.cjs <11位手机号> <密码> [备注]
 * 输出可直接粘贴到 src/shared/cloudAccounts.ts 的 CLOUD_ACCOUNTS 数组。
 */
const crypto = require('node:crypto')

const [, , rawPhone, password, label] = process.argv
const phone = String(rawPhone || '').replace(/[^\d]/g, '').replace(/^86(?=1\d{10}$)/, '')
if (!/^1\d{10}$/.test(phone)) {
  console.error('请输入 11 位中国大陆手机号，例如：node scripts/cloud-account.cjs 13800138000 <密码> [备注]')
  process.exit(1)
}
if (!password) {
  console.error('请输入登录密码')
  process.exit(1)
}
const ITERATIONS = 210_000
const authSalt = crypto.randomBytes(16).toString('hex')
const encSalt = crypto.randomBytes(16).toString('hex')
const authHash = crypto.pbkdf2Sync(String(password), Buffer.from(authSalt, 'hex'), ITERATIONS, 32, 'sha256').toString('hex')
const accountId = 'u_' + crypto.createHash('sha256').update(`qiyin-account-v1:${phone}`).digest('hex').slice(0, 16)
const record = {
  phone,
  accountId,
  authSalt,
  authHash,
  encSalt,
  ...(label ? { label: String(label) } : {})
}
console.log(JSON.stringify(record, null, 2))
console.error('\n请手动粘贴到 src/shared/cloudAccounts.ts 的 CLOUD_ACCOUNTS 数组中并重新构建发布。')
