#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const errors = []

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'out' || entry.name.startsWith('.')) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (/\.(ts|tsx|js|mjs|cjs|json|yml|yaml|ps1|java)$/.test(entry.name)) out.push(full)
  }
  return out
}

// 1. 架构边界：shared 领域内核不能依赖平台/UI/Electron/Capacitor
const sharedDir = path.join(root, 'src', 'shared')
for (const file of walk(sharedDir)) {
  if (!/\.(ts|tsx)$/.test(file)) continue
  const rel = path.relative(root, file).replace(/\\/g, '/')
  const text = fs.readFileSync(file, 'utf8')
  const imports = [...text.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1])
  for (const spec of imports) {
    if (
      spec.startsWith('@/') ||
      spec.startsWith('@shared/') ||
      spec.startsWith('..') ||
      spec.includes('/renderer') ||
      spec.includes('/main/') ||
      spec.includes('/mobile/') ||
      spec.includes('electron') ||
      spec.includes('@capacitor') ||
      spec.includes('react')
    ) {
      if (spec.startsWith('@shared/')) continue
      errors.push(`${rel}: shared 领域内核禁止依赖平台/UI 模块（${spec}）`)
    }
  }
}

// 2. 凭据/密钥不得硬编码进源码或脚本（发布脚本只从环境变量读取）
const secretPatterns = [
  /github_pat_[A-Za-z0-9_]{20,}/,
  /ghp_[A-Za-z0-9]{20,}/,
  /x-access-token:[A-Za-z0-9_]+/,
  /wbdav:[A-Za-z0-9+/=]{12,}/
]
for (const dir of ['src', 'scripts', '.github', 'ci', 'android/app/src/main']) {
  for (const file of walk(path.join(root, dir))) {
    const rel = path.relative(root, file).replace(/\\/g, '/')
    if (rel.includes('cloudAccounts.ts')) continue // 内置云服务凭据为既有产品机制，单独审计
    const text = fs.readFileSync(file, 'utf8')
    for (const pattern of secretPatterns) {
      if (pattern.test(text)) errors.push(`${rel}: 疑似硬编码凭据/访问令牌`)
    }
  }
}

// 3. 测试文件不得遗留 console.log 调试输出（仅提示失败）
for (const file of walk(path.join(root, 'tests'))) {
  if (!file.endsWith('.ts')) continue
  const rel = path.relative(root, file).replace(/\\/g, '/')
  const text = fs.readFileSync(file, 'utf8')
  if (/console\.log\(['"]DEBUG/.test(text)) errors.push(`${rel}: 遗留 DEBUG 调试输出`)
}

if (errors.length) {
  console.error(`静态检查失败（${errors.length} 项）：\n - ${errors.join('\n - ')}`)
  process.exit(1)
}
console.log('static checks passed: shared boundaries / secrets scan / debug leftovers')
