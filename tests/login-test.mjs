import path from 'node:path'
import fs from 'node:fs'
import http from 'node:http'
import { _electron as electron } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const shot = (name) => path.join(root, 'shots', name)
const AUTH = 'Basic ' + Buffer.from('tester:app-password').toString('base64')
const files = new Map(); const dirs = new Set(['/dav'])
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname)
  if (req.headers.authorization !== AUTH) { res.writeHead(401); res.end('unauthorized'); return }
  if (req.method === 'PROPFIND') { res.writeHead(207); res.end('<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"/>'); return }
  if (req.method === 'MKCOL') { const k = p.replace(/\/+$/, ''); if (dirs.has(k)) { res.writeHead(405); res.end(); return } dirs.add(k); res.writeHead(201); res.end(); return }
  if (req.method === 'PUT') { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => { files.set(p, Buffer.concat(c).toString('utf8')); res.writeHead(201); res.end() }); return }
  if (req.method === 'GET') { if (!files.has(p)) { res.writeHead(404); res.end(); return } res.writeHead(200); res.end(files.get(p)); return }
  res.writeHead(405); res.end()
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const baseUrl = `http://127.0.0.1:${server.address().port}/dav/`
const userData = path.join(root, '.cache', 'test-user-data', 'login')
fs.rmSync(userData, { recursive: true, force: true }); fs.mkdirSync(userData, { recursive: true })
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ closeToTray: false, autoResumeDownloads: false }, null, 2))
const app = await electron.launch({ executablePath: path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe'), args: ['.'], cwd: root, env: { ...process.env, QIYIN_USER_DATA: userData, ELECTRON_ENABLE_LOGGING: '1' } })
const page = await app.firstWindow()
page.on('dialog', (d) => d.accept().catch(() => undefined))
page.on('console', (msg) => { if (msg.type() === 'error') console.log('[renderer error]', msg.text().slice(0, 240)) })
page.on('pageerror', (err) => console.log('[pageerror]', err.message))
await page.waitForLoadState('domcontentloaded'); await page.waitForTimeout(1800)

console.log('account card before:', (await page.locator('.account-card').innerText()).replace(/\n/g, ' | '))
await page.locator('.account-card').click()
await page.waitForSelector('.modal-panel')
await page.waitForTimeout(400)
await page.screenshot({ path: shot('login-modal.png') })
const modal = page.locator('.modal-panel')
await modal.locator('.sync-provider', { hasText: '自定义 WebDAV' }).click()
const field = (label) => modal.locator('.sync-form-grid .form-field').filter({ hasText: label }).locator('input')
await field('WebDAV 地址').fill(baseUrl)
await field('云账号').fill('tester')
await field('应用密码').fill('app-password')
await field('同步密码').fill('sync-secret-123')
await modal.locator('.modal-footer .btn-primary').click()
await page.waitForTimeout(3500)
console.log('toasts after login:', await page.locator('.toast').allInnerTexts())
console.log('account card after:', (await page.locator('.account-card').innerText()).replace(/\n/g, ' | '))
console.log('server file exists:', files.has('/dav/Qiyin/qiyin-sync.json'))
await page.screenshot({ path: shot('login-success.png') })

// Reopen -> account view
await page.locator('.account-card').click()
await page.waitForSelector('.modal-panel')
await page.waitForTimeout(500)
console.log('account view title:', await page.locator('.modal-title').innerText())
console.log('account view name:', await page.locator('.login-account-name').innerText())
await page.screenshot({ path: shot('login-account.png') })
// Logout
await page.locator('.login-actions-row .btn', { hasText: '退出登录' }).click()
await page.waitForTimeout(1000)
console.log('account card after logout:', (await page.locator('.account-card').innerText()).replace(/\n/g, ' | '))
console.log('secrets file exists after logout:', fs.existsSync(path.join(userData, 'syncSecrets.json')))
await app.close(); server.close()
