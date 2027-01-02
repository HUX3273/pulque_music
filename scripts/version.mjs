#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkgPath = path.join(root, 'package.json')
const lockPath = path.join(root, 'package-lock.json')
const gradlePath = path.join(root, 'android', 'app', 'build.gradle')

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function readGradle() {
  const text = fs.readFileSync(gradlePath, 'utf8')
  return {
    versionCode: Number((text.match(/versionCode\s+(\d+)/) || [])[1] || 0),
    versionName: (text.match(/versionName\s+"([^"]+)"/) || [])[1] || ''
  }
}

function currentVersions() {
  const pkg = readJson(pkgPath)
  const lock = readJson(lockPath)
  return {
    package: String(pkg.version || ''),
    lockTop: String(lock.version || ''),
    lockRoot: String(lock.packages?.['']?.version || ''),
    ...readGradle()
  }
}

function setVersion(version, code) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`版本号格式应为 x.y.z：${version}`)
  const pkg = readJson(pkgPath)
  pkg.version = version
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n')

  const lock = readJson(lockPath)
  lock.version = version
  if (lock.packages?.['']) lock.packages[''].version = version
  fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n')

  let gradle = fs.readFileSync(gradlePath, 'utf8')
  const current = readGradle()
  const nextCode = Number(code || (current.versionCode + 1))
  if (!Number.isInteger(nextCode) || nextCode <= 0) throw new Error('versionCode 必须是正整数')
  gradle = gradle.replace(/versionCode\s+\d+/, `versionCode ${nextCode}`)
  gradle = gradle.replace(/versionName\s+"[^"]+"/, `versionName "${version}"`)
  fs.writeFileSync(gradlePath, gradle)
  console.log(`version set to ${version} (versionCode ${nextCode}) across package.json / package-lock.json / build.gradle`)
}

const command = process.argv[2] || 'check'
if (command === 'set') {
  setVersion(String(process.argv[3] || ''), process.argv[4])
} else if (command === 'check') {
  const v = currentVersions()
  const server = {
    package: v.package,
    lockTop: v.lockTop,
    lockRoot: v.lockRoot,
    versionName: v.versionName,
    versionCode: v.versionCode
  }
  const bad = []
  if (v.lockTop !== v.package) bad.push(`package-lock.json 顶层版本=${v.lockTop}`)
  if (v.lockRoot !== v.package) bad.push(`package-lock.json packages[""].version=${v.lockRoot}`)
  if (v.versionName !== v.package) bad.push(`android build.gradle versionName=${v.versionName}`)
  if (!v.versionCode) bad.push('android build.gradle 缺少 versionCode')
  if (bad.length) {
    console.error(`版本号不一致（package.json=${v.package}）：\n - ${bad.join('\n - ')}`)
    console.error('请使用 npm run version:set -- <x.y.z> <versionCode> 统一修改')
    process.exit(1)
  }
  console.log(`version ok: ${v.package} (versionCode ${v.versionCode})`)
  void server
} else {
  console.error('Usage: node scripts/version.mjs check | set <x.y.z> [versionCode]')
  process.exit(2)
}
