import crypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  CLOUD_ACCOUNTS,
  CLOUD_PBKDF2_ITERATIONS,
  cloudAccountDir,
  cloudAccountRemotePath,
  findCloudAccountById,
  findCloudAccountByPhone,
  timingSafeEqualHex
} from '@shared/cloudAccounts'
import { isValidCloudPhone, maskCloudPhone, normalizeCloudPhone } from '@shared/cloudPhone'

describe('PQ 云账号与手机号', () => {
  it('手机号规范化：去空格/横线/重复国际区号，拒绝非法号码', () => {
    expect(normalizeCloudPhone(' 135-5402-1363 ')).toBe('13554021363')
    expect(normalizeCloudPhone('+86 13554021363')).toBe('13554021363')
    expect(normalizeCloudPhone('8613554021363')).toBe('13554021363')
    expect(isValidCloudPhone('13554021363')).toBe(true)
    expect(isValidCloudPhone('23554021363')).toBe(false)
    expect(isValidCloudPhone('1355402136')).toBe(false)
    expect(maskCloudPhone('13554021363')).toBe('135****1363')
  })

  it('开发者账号表：仅通过手机号定位，且每个账号目录互相独立', () => {
    const account = findCloudAccountByPhone('+86 135-5402-1363')
    expect(account).toBeTruthy()
    expect(account!.accountId).toBe('u_4113d4980887ce32')
    expect(findCloudAccountById(account!.accountId)?.phone).toBe('13554021363')
    expect(findCloudAccountByPhone('13800138000')).toBeNull()
    expect(cloudAccountRemotePath(account!)).toBe('Qiyin/accounts/u_4113d4980887ce32/qiyin-sync.json')
    expect(cloudAccountDir(account!)).toBe('Qiyin/accounts/u_4113d4980887ce32')
  })

  it('账号表不保存明文密码，只保存 PBKDF2 校验哈希；输入密码可验证', () => {
    const account = findCloudAccountByPhone('13554021363')!
    expect(JSON.stringify(CLOUD_ACCOUNTS)).not.toContain('2002hex')
    const derived = crypto
      .pbkdf2Sync('2002hex', Buffer.from(account.authSalt, 'hex'), CLOUD_PBKDF2_ITERATIONS, 32, 'sha256')
      .toString('hex')
    expect(timingSafeEqualHex(derived, account.authHash)).toBe(true)
    const wrong = crypto
      .pbkdf2Sync('wrong-password', Buffer.from(account.authSalt, 'hex'), CLOUD_PBKDF2_ITERATIONS, 32, 'sha256')
      .toString('hex')
    expect(timingSafeEqualHex(wrong, account.authHash)).toBe(false)
    expect(account.encSalt).not.toBe(account.authSalt)
  })
})
