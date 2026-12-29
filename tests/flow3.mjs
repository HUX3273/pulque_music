import path from 'node:path'
import fs from 'node:fs'
import { _electron as electron } from 'playwright-core'
import { parseFile } from 'music-metadata'

const root = path.resolve(import.meta.dirname, '..')
const userData = path.join(root, '.cache', 'test-user-data', 'flow3')
const downloadDir = path.join(root, '.cache', 'test-downloads', 'flow3')
fs.rmSync(userData, { recursive: true, force: true })
fs.rmSync(downloadDir, { recursive: true, force: true })
fs.mkdirSync(userData, { recursive: true })
fs.mkdirSync(downloadDir, { recursive: true })
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ downloadDir, closeToTray: false, autoResumeDownloads: false }, null, 2))
const shot = (name) => path.join(root, 'shots', name)

const app = await electron.launch({
  executablePath: path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe'),
  args: ['.'],
  cwd: root,
  env: { ...process.env, QIYIN_USER_DATA: userData, ELECTRON_ENABLE_LOGGING: '1' }
})
const page = await app.firstWindow()
page.on('console', (msg) => { if (msg.type() === 'error' || msg.type() === 'warning') console.log('[renderer]', msg.type(), msg.text()) })
page.on('pageerror', (err) => console.log('[pageerror]', err.message))
await page.waitForLoadState('domcontentloaded')
await page.waitForTimeout(2000)

await page.locator('.sidebar-nav .nav-item', { hasText: '搜索' }).click()
await page.waitForTimeout(400)
const input = page.locator('.search-form input')
await input.fill('爱久见人心')
await input.press('Enter')
await page.waitForSelector('.track-row', { timeout: 30000 })
await page.waitForTimeout(800)
const row = page.locator('.track-row').first()
await row.hover()
await row.locator('.row-action').last().click()
await page.waitForSelector('.context-menu')
await page.locator('.context-item', { hasText: '下载' }).click()
await page.waitForSelector('.modal-panel')
await page.locator('.quality-option', { hasText: '无损音质' }).click()
await page.locator('.modal-footer .btn-primary').click()
await page.waitForTimeout(800)
console.log('toast after add:', await page.locator('.toast').allInnerTexts())
await page.locator('.sidebar-nav .nav-item', { hasText: '下载管理' }).click()
await page.waitForSelector('.download-card', { timeout: 10000 })
for (let i = 0; i < 150; i++) {
  const done = await page.locator('.download-card .badge-done').count()
  const err = await page.locator('.download-card .badge-error').count()
  if (done >= 1 || err >= 1) break
  await page.waitForTimeout(1000)
}
await page.waitForTimeout(1200)
console.log('done:', await page.locator('.download-card .badge-done').count(), 'error:', await page.locator('.download-card .badge-error').count())
console.log('card:', (await page.locator('.download-card').first().innerText()).replace(/\n/g, ' | ').slice(0, 300))
await page.screenshot({ path: shot('downloads-flac.png') })
const files = fs.readdirSync(downloadDir)
console.log('files:', files)
for (const f of files) {
  if (!/\.(mp3|flac)$/i.test(f)) continue
  const full = path.join(downloadDir, f)
  const stat = fs.statSync(full)
  const meta = await parseFile(full, { duration: true })
  console.log('META', f, 'size', stat.size, 'title', meta.common.title, 'artist', meta.common.artist, 'album', meta.common.album, 'pic', meta.common.picture?.length, 'lyrics', meta.common.lyrics?.length, 'duration', meta.format.duration, 'lossless', meta.format.lossless, 'bitrate', meta.format.bitrate)
}
await app.close()
