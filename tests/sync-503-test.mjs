import path from 'node:path'
import fs from 'node:fs'
import http from 'node:http'
import { _electron as electron } from 'playwright-core'
const root = path.resolve(import.meta.dirname, '..')
const AUTH = 'Basic ' + Buffer.from('tester:app-password').toString('base64')
const files = new Map(); const dirs = new Set(['/dav'])
let get503 = 1; let put503 = 1
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname)
  if (req.headers.authorization !== AUTH) { res.writeHead(401); res.end('unauthorized'); return }
  if (req.method === 'PROPFIND') { res.writeHead(207); res.end('<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"/>'); return }
  if (req.method === 'MKCOL') { const k = p.replace(/\/+$/, ''); if (dirs.has(k)) { res.writeHead(405); res.end(); return } dirs.add(k); res.writeHead(201); res.end(); return }
  if (req.method === 'PUT') {
    if (put503 > 0) { put503--; res.writeHead(503, { 'Retry-After': '1' }); res.end('busy'); return }
    const parent = p.slice(0, p.lastIndexOf('/'))
    if (!dirs.has(parent)) { res.writeHead(409); res.end(); return }
    const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => { files.set(p, Buffer.concat(c).toString('utf8')); res.writeHead(201); res.end() }); return
  }
  if (req.method === 'GET') {
    if (get503 > 0) { get503--; res.writeHead(503, { 'Retry-After': '1' }); res.end('busy'); return }
    const parent = p.slice(0, p.lastIndexOf('/'))
    if (!dirs.has(parent)) { res.writeHead(409); res.end(); return }
    if (!files.has(p)) { res.writeHead(404); res.end(); return }
    res.writeHead(200); res.end(files.get(p)); return
  }
  res.writeHead(405); res.end()
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const baseUrl = `http://127.0.0.1:${server.address().port}/dav/`
const userData = path.join(root, '.cache', 'test-user-data', 'sync503')
fs.rmSync(userData, { recursive: true, force: true }); fs.mkdirSync(userData, { recursive: true })
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ closeToTray: false, autoResumeDownloads: false }, null, 2))
const app = await electron.launch({ executablePath: path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe'), args: ['.'], cwd: root, env: { ...process.env, QIYIN_USER_DATA: userData } })
const page = await app.firstWindow()
page.on('dialog', (d) => d.accept().catch(() => undefined))
await page.waitForLoadState('domcontentloaded'); await page.waitForTimeout(1800)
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
await page.waitForTimeout(9000)
console.log('account card:', (await page.locator('.account-card').innerText()).replace(/\n/g, ' | '))
console.log('modal still open:', await page.locator('.modal-panel').count())
console.log('server file exists:', files.has('/dav/Qiyin/qiyin-sync.json'), 'dirs:', [...dirs], 'get503 left:', get503, 'put503 left:', put503)
await app.close(); server.close()
