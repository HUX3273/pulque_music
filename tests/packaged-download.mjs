import path from 'node:path'
import fs from 'node:fs'
import { _electron as electron } from 'playwright-core'
import { parseFile } from 'music-metadata'

const root = path.resolve(import.meta.dirname, '..')
const exe = path.join(root, 'release', 'win-unpacked', 'PulqueMusic.exe')
const userData = path.join(root, '.cache', 'test-user-data', 'packaged-dl')
const downloadDir = path.join(root, '.cache', 'test-downloads', 'packaged-dl')
fs.rmSync(userData, { recursive: true, force: true })
fs.rmSync(downloadDir, { recursive: true, force: true })
fs.mkdirSync(userData, { recursive: true })
fs.mkdirSync(downloadDir, { recursive: true })
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ downloadDir, closeToTray: false, autoResumeDownloads: false }, null, 2))

const app = await electron.launch({
  executablePath: exe,
  args: [],
  env: { ...process.env, QIYIN_USER_DATA: userData, ELECTRON_ENABLE_LOGGING: '1' }
})
const page = await app.firstWindow()
page.on('console', (msg) => { if (msg.type() === 'error' || msg.type() === 'warning') console.log('[renderer]', msg.type(), msg.text().slice(0, 260)) })
page.on('pageerror', (err) => console.log('[pageerror]', err.message))
await page.waitForLoadState('domcontentloaded')
await page.waitForTimeout(2200)
await page.locator('.titlebar-search').click()
await page.waitForTimeout(400)
const input = page.locator('.search-form input')
await input.fill('爱久见人心')
await input.press('Enter')
await page.waitForSelector('.track-row', { timeout: 30000 })
await page.waitForTimeout(700)
const row = page.locator('.track-row').first()
await row.hover()
await row.locator('.row-action').last().click()
await page.waitForSelector('.context-menu')
await page.locator('.context-item', { hasText: '下载' }).click()
await page.waitForSelector('.modal-panel')
await page.locator('.quality-option', { hasText: '极高音质' }).click()
await page.locator('.modal-footer .btn-primary').click()
await page.waitForTimeout(500)
await page.locator('.sidebar-nav .nav-item', { hasText: '下载管理' }).click()
await page.waitForSelector('.download-card', { timeout: 10000 })
for (let i = 0; i < 90; i++) {
  const done = await page.locator('.download-card .badge-done').count()
  const err = await page.locator('.download-card .badge-error').count()
  if (done >= 1 || err >= 1) break
  await page.waitForTimeout(1000)
}
await page.waitForTimeout(800)
console.log('download done:', await page.locator('.download-card .badge-done').count(), 'error:', await page.locator('.download-card .badge-error').count())
console.log('card:', (await page.locator('.download-card').first().innerText()).replace(/\n/g, ' | ').slice(0, 240))
const files = fs.readdirSync(downloadDir).filter((f) => /\.(mp3|flac)$/i.test(f))
console.log('files:', files)
for (const f of files) {
  const meta = await parseFile(path.join(downloadDir, f), { duration: true })
  console.log('META', f, 'size', fs.statSync(path.join(downloadDir, f)).size, 'title', meta.common.title, 'pic', meta.common.picture?.length, 'lyrics', meta.common.lyrics?.length)
}
// Local scan in packaged app
await page.locator('.sidebar-nav .nav-item', { hasText: '本地音乐' }).click()
await page.waitForSelector('.track-row', { timeout: 30000 })
await page.waitForTimeout(800)
console.log('local rows:', await page.locator('.track-row').count(), 'first:', (await page.locator('.track-row').first().innerText()).replace(/\n/g, ' | '))
await page.locator('.track-row').first().locator('.row-cover').click()
await page.waitForTimeout(5000)
console.log('local playing:', await page.locator('.player-title').innerText(), await page.locator('.time-label').allInnerTexts())
await app.close()
