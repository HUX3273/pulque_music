import path from 'node:path'
import fs from 'node:fs'
import http from 'node:http'
import { _electron as electron } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const shot = (name) => path.join(root, 'shots', name)
const AUTH = 'Basic ' + Buffer.from('tester:app-password').toString('base64')
const files = new Map()
const dirs = new Set(['/dav'])

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const p = decodeURIComponent(url.pathname)
  if (req.headers.authorization !== AUTH) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="mock"' }); res.end('unauthorized'); return
  }
  if (req.method === 'PROPFIND') {
    res.writeHead(207, { 'Content-Type': 'application/xml' }); res.end('<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"/>'); return
  }
  if (req.method === 'MKCOL') {
    const key = p.replace(/\/+$/, '')
    if (dirs.has(key)) { res.writeHead(405); res.end('exists'); return }
    dirs.add(key); res.writeHead(201); res.end(); return
  }
  if (req.method === 'PUT') {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => { files.set(p, Buffer.concat(chunks).toString('utf8')); res.writeHead(201); res.end() })
    return
  }
  if (req.method === 'GET') {
    if (!files.has(p)) { res.writeHead(404); res.end('not found'); return }
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(files.get(p)); return
  }
  res.writeHead(405); res.end()
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const baseUrl = `http://127.0.0.1:${port}/dav/`
console.log('mock webdav at', baseUrl)

async function launch(userData) {
  fs.mkdirSync(userData, { recursive: true })
  const app = await electron.launch({
    executablePath: path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: ['.'], cwd: root,
    env: { ...process.env, QIYIN_USER_DATA: userData, ELECTRON_ENABLE_LOGGING: '1' }
  })
  const page = await app.firstWindow()
  page.on('dialog', (d) => d.accept().catch(() => undefined))
  page.on('console', (msg) => { if (msg.type() === 'error') console.log('[renderer error]', msg.text().slice(0, 240)) })
  page.on('pageerror', (err) => console.log('[pageerror]', err.message))
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(1800)
  return { app, page }
}

async function configureSync(page, passphrase = 'sync-secret-123') {
  await page.locator('.source-card').click()
  await page.waitForSelector('.settings-page')
  await page.waitForTimeout(500)
  const card = page.locator('.settings-card', { hasText: '云同步' })
  await card.scrollIntoViewIfNeeded()
  await card.locator('.sync-provider', { hasText: '自定义 WebDAV' }).click()
  const field = (label) => card.locator('.sync-form-grid .form-field').filter({ hasText: label }).locator('input')
  await field('WebDAV 地址').fill(baseUrl)
  await field('WebDAV 账号').fill('tester')
  await field('应用密码').fill('app-password')
  await field('云端文件路径').fill('Qiyin/qiyin-sync.json')
  await field('同步密码').fill(passphrase)
  await card.locator('.sync-actions .btn', { hasText: '保存配置' }).click()
  await page.waitForTimeout(700)
  return card
}

async function clickSync(page, label) {
  const card = page.locator('.settings-card', { hasText: '云同步' })
  await card.scrollIntoViewIfNeeded()
  await card.locator('.sync-actions .btn', { hasText: label }).click()
  await page.waitForTimeout(2500)
  const toasts = await page.locator('.toast').allInnerTexts()
  return toasts
}

// ---------- Client A ----------
const userA = path.join(root, '.cache', 'test-user-data', 'sync-A')
const userB = path.join(root, '.cache', 'test-user-data', 'sync-B')
fs.rmSync(userA, { recursive: true, force: true }); fs.rmSync(userB, { recursive: true, force: true })
fs.writeFileSync(path.join(root, '.cache', 'sync-settings.json'), '{}')
fs.mkdirSync(userA, { recursive: true }); fs.mkdirSync(userB, { recursive: true })
for (const dir of [userA, userB]) fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ closeToTray: false, autoResumeDownloads: false }, null, 2))

let { app, page } = await launch(userA)
let card = await configureSync(page)
await card.locator('.sync-actions .btn', { hasText: '测试连接' }).click()
await page.waitForSelector('.settings-card:has-text("云同步") .test-result', { timeout: 15000 })
console.log('A test result:', (await card.locator('.test-result').innerText()).replace(/\n/g, ' | '))
await page.screenshot({ path: shot('settings-sync.png') })
console.log('A first sync toasts:', await clickSync(page, '立即同步'))
console.log('server files after A first sync:', [...files.keys()])
const raw = files.get('/dav/Qiyin/qiyin-sync.json') || ''
console.log('encrypted envelope:', raw.slice(0, 80), 'contains plaintext?', raw.includes('云端歌单'))

// Create data on A: playlist + favorite + track
await page.locator('.sidebar-mini-btn').click()
await page.locator('.sidebar-create-form input').fill('云端歌单')
await page.locator('.sidebar-create-form input').press('Enter')
await page.waitForTimeout(500)
await page.locator('.titlebar-search').click()
await page.waitForTimeout(400)
const input = page.locator('.search-form input')
await input.fill('爱久见人心')
await input.press('Enter')
await page.waitForSelector('.track-row', { timeout: 30000 })
await page.waitForTimeout(700)
await page.locator('.track-row').first().locator('.row-cover').click()
await page.waitForTimeout(3500)
await page.locator('.player-fav').click()
await page.waitForTimeout(300)
const row = page.locator('.track-row').first()
await row.hover(); await row.locator('.row-action').last().click()
await page.waitForSelector('.context-menu')
await page.locator('.context-item', { hasText: '添加到歌单' }).click()
await page.waitForSelector('.modal-panel')
await page.locator('.add-playlist-item', { hasText: '云端歌单' }).click()
await page.waitForTimeout(600)
await page.locator('.source-card').click()
await page.waitForSelector('.settings-page')
await page.waitForTimeout(500)
console.log('A sync after data toasts:', await clickSync(page, '立即同步'))
const raw2 = files.get('/dav/Qiyin/qiyin-sync.json') || ''
console.log('server file bytes:', raw2.length, 'contains plaintext?', raw2.includes('云端歌单'))
await app.close()

// ---------- Client B ----------
;({ app, page } = await launch(userB))
card = await configureSync(page)
console.log('B merge toasts:', await clickSync(page, '立即同步'))
await page.waitForTimeout(800)
console.log('B playlists after sync:', (await page.locator('.playlist-nav-item').allInnerTexts()).map((t) => t.replace(/\n/g, ' ')))
await page.locator('.sidebar-nav .nav-item', { hasText: '我喜欢' }).click()
await page.waitForSelector('.liked-page .track-row', { timeout: 10000 })
console.log('B liked rows:', await page.locator('.liked-page .track-row').count())
// B creates its own playlist
await page.locator('.sidebar-mini-btn').click()
await page.locator('.sidebar-create-form input').fill('B 的歌单')
await page.locator('.sidebar-create-form input').press('Enter')
await page.waitForTimeout(500)
await page.locator('.source-card').click()
await page.waitForSelector('.settings-page')
await page.waitForTimeout(400)
console.log('B sync after new playlist toasts:', await clickSync(page, '立即同步'))
await app.close()

// ---------- Client A relaunch: auto sync should pull B's playlist ----------
;({ app, page } = await launch(userA))
await page.waitForTimeout(5500)
console.log('A playlists after auto sync:', (await page.locator('.playlist-nav-item').allInnerTexts()).map((t) => t.replace(/\n/g, ' ')))
await page.locator('.source-card').click()
await page.waitForSelector('.settings-page')
await page.waitForTimeout(500)
const statusText = await page.locator('.sync-status-card').innerText()
console.log('A sync status:', statusText.replace(/\n/g, ' | '))
await page.screenshot({ path: shot('settings-sync-synced.png') })
await app.close()
server.close()
