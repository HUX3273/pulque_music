import path from 'node:path'
import fs from 'node:fs'
import http from 'node:http'
import { _electron as electron } from 'playwright-core'
const root = path.resolve(import.meta.dirname, '..')
const AUTH = 'Basic ' + Buffer.from('tester:app-password').toString('base64')
const files = new Map(); const dirs = new Set(['/dav'])
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname)
  if (req.headers.authorization !== AUTH) { res.writeHead(401); res.end('unauthorized'); return }
  if (req.method === 'PROPFIND') { res.writeHead(207); res.end('<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"/>'); return }
  if (req.method === 'MKCOL') { const k = p.replace(/\/+$/, ''); if (dirs.has(k)) { res.writeHead(405); res.end(); return } dirs.add(k); res.writeHead(201); res.end(); return }
  if (req.method === 'PUT') { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => { files.set(p, Buffer.concat(c).toString('utf8')); res.writeHead(201); res.end() }); return }
  if (req.method === 'GET') { const parent = p.slice(0, p.lastIndexOf('/')); if (!dirs.has(parent)) { res.writeHead(409); res.end(); return } if (!files.has(p)) { res.writeHead(404); res.end(); return } res.writeHead(200); res.end(files.get(p)); return }
  res.writeHead(405); res.end()
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const baseUrl = `http://127.0.0.1:${server.address().port}/dav/`
const srcFlac = path.join(root, '.cache', 'test-downloads', 'flow3', '梁静茹 - 爱久见人心.flac')

async function launch(name, withFile) {
  const userData = path.join(root, '.cache', 'test-user-data', name)
  const downloadDir = path.join(root, '.cache', 'test-downloads', name)
  fs.rmSync(userData, { recursive: true, force: true }); fs.rmSync(downloadDir, { recursive: true, force: true })
  fs.mkdirSync(userData, { recursive: true }); fs.mkdirSync(downloadDir, { recursive: true })
  if (withFile) fs.copyFileSync(srcFlac, path.join(downloadDir, '梁静茹 - 爱久见人心.flac'))
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ downloadDir, closeToTray: false, autoResumeDownloads: false }, null, 2))
  const app = await electron.launch({ executablePath: path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe'), args: ['.'], cwd: root, env: { ...process.env, QIYIN_USER_DATA: userData } })
  const page = await app.firstWindow()
  page.on('dialog', (d) => d.accept().catch(() => undefined))
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  await page.waitForLoadState('domcontentloaded'); await page.waitForTimeout(1800)
  return { app, page, downloadDir }
}

async function login(page) {
  await page.locator('.account-card').click()
  await page.waitForSelector('.modal-panel'); await page.waitForTimeout(400)
  const modal = page.locator('.modal-panel')
  await modal.locator('.sync-provider', { hasText: '自定义 WebDAV' }).click()
  const field = (label) => modal.locator('.sync-form-grid .form-field').filter({ hasText: label }).locator('input')
  await field('WebDAV 地址').fill(baseUrl)
  await field('云账号').fill('tester')
  await field('应用密码').fill('app-password')
  await field('同步密码').fill('sync-secret-123')
  await modal.locator('.modal-footer .btn-primary').click()
  await page.waitForTimeout(3000)
}

// Client A: local file, favorite, sync
let { app, page } = await launch('lfav-A', true)
let downloadDir = ''
await page.locator('.sidebar-nav .nav-item', { hasText: '本地音乐' }).click()
await page.waitForSelector('.track-row', { timeout: 30000 })
await page.waitForTimeout(600)
await page.locator('.track-row').first().locator('.row-action').first().click()
await page.waitForTimeout(500)
await login(page)
await page.locator('.sidebar-nav .nav-item', { hasText: '我喜欢' }).click()
await page.waitForSelector('.liked-page .track-row', { timeout: 10000 })
console.log('A liked row:', (await page.locator('.liked-page .track-row').first().innerText()).replace(/\n/g, ' | '))
await app.close()

// Client B: same local file, login -> should match and be playable
;({ app, page } = await launch('lfav-B', true))
await page.locator('.sidebar-nav .nav-item', { hasText: '本地音乐' }).click()
await page.waitForSelector('.track-row', { timeout: 30000 })
await page.waitForTimeout(600)
await login(page)
await page.locator('.sidebar-nav .nav-item', { hasText: '我喜欢' }).click()
await page.waitForSelector('.liked-page .track-row', { timeout: 10000 })
console.log('B liked row:', (await page.locator('.liked-page .track-row').first().innerText()).replace(/\n/g, ' | '))
await page.locator('.liked-page .track-row').first().locator('.row-cover').click()
await page.waitForTimeout(4500)
console.log('B playing:', await page.locator('.player-title').innerText(), await page.locator('.time-label').allInnerTexts())
await app.close()

// Client C: no local file, login -> placeholder; then add file + rescan -> auto link
;({ app, page, downloadDir } = await launch('lfav-C', false))
await login(page)
await page.locator('.sidebar-nav .nav-item', { hasText: '我喜欢' }).click()
await page.waitForSelector('.liked-page .track-row', { timeout: 10000 })
await page.waitForTimeout(500)
console.log('C liked row (placeholder):', (await page.locator('.liked-page .track-row').first().innerText()).replace(/\n/g, ' | '))
await page.locator('.liked-page .track-row').first().locator('.row-cover').click()
await page.waitForTimeout(600)
console.log('C click toast:', await page.locator('.toast').allInnerTexts())
await page.screenshot({ path: path.join(root, 'shots', 'local-fav-placeholder.png') })
// Add file and rescan
fs.copyFileSync(srcFlac, path.join(downloadDir, '梁静茹 - 爱久见人心.flac'))
await page.locator('.sidebar-nav .nav-item', { hasText: '本地音乐' }).click()
await page.waitForSelector('.local-page .btn', { hasText: '重新扫描' })
await page.locator('.local-page .btn', { hasText: '重新扫描' }).click()
await page.waitForTimeout(2500)
await page.locator('.sidebar-nav .nav-item', { hasText: '我喜欢' }).click()
await page.waitForSelector('.liked-page .track-row', { timeout: 10000 })
await page.waitForTimeout(500)
console.log('C liked row after rescan:', (await page.locator('.liked-page .track-row').first().innerText()).replace(/\n/g, ' | '))
await page.locator('.liked-page .track-row').first().locator('.row-cover').click()
await page.waitForTimeout(4500)
console.log('C playing after link:', await page.locator('.player-title').innerText(), await page.locator('.time-label').allInnerTexts())
await app.close(); server.close()
