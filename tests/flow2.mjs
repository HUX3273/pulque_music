import path from 'node:path'
import fs from 'node:fs'
import { _electron as electron } from 'playwright-core'
import { parseFile } from 'music-metadata'

const root = path.resolve(import.meta.dirname, '..')
const userData = path.join(root, '.cache', 'test-user-data', 'flow2')
const downloadDir = path.join(root, '.cache', 'test-downloads', 'flow2')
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

async function searchAndOpenMenu() {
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
}

async function startDownload(qualityLabel) {
  await page.locator('.context-item', { hasText: '下载' }).click()
  await page.waitForSelector('.modal-panel')
  await page.waitForTimeout(300)
  await page.screenshot({ path: shot(`quality-modal-${qualityLabel}.png`) })
  await page.locator('.quality-option', { hasText: qualityLabel }).click()
  await page.locator('.modal-footer .btn-primary').click()
  await page.waitForTimeout(800)
  console.log('toast after add:', await page.locator('.toast').allInnerTexts())
}

// 320k download
await searchAndOpenMenu()
await startDownload('极高音质')
await page.locator('.sidebar-nav .nav-item', { hasText: '下载管理' }).click()
await page.waitForSelector('.download-card', { timeout: 10000 })
await page.waitForSelector('.download-card .badge-done', { timeout: 90000 })
await page.waitForTimeout(800)
console.log('download card 1:', (await page.locator('.download-card').first().innerText()).replace(/\n/g, ' | '))
await page.screenshot({ path: shot('downloads-320.png') })

// FLAC download
await searchAndOpenMenu()
await startDownload('无损音质')
await page.locator('.sidebar-nav .nav-item', { hasText: '下载管理' }).click()
await page.waitForSelector('.download-card', { timeout: 10000 })
// wait for 2 completed
for (let i = 0; i < 120; i++) {
  const done = await page.locator('.download-card .badge-done').count()
  if (done >= 2) break
  await page.waitForTimeout(1000)
}
await page.waitForTimeout(1000)
console.log('done count:', await page.locator('.download-card .badge-done').count())
const cards = await page.locator('.download-card').allInnerTexts()
cards.forEach((c, i) => console.log(`card ${i}:`, c.replace(/\n/g, ' | ').slice(0, 220)))
await page.screenshot({ path: shot('downloads-both.png') })

// Verify files & tags
const files = fs.readdirSync(downloadDir)
console.log('files:', files)
for (const f of files) {
  if (!/\.(mp3|flac)$/i.test(f)) continue
  const full = path.join(downloadDir, f)
  const stat = fs.statSync(full)
  const meta = await parseFile(full, { duration: true })
  console.log('META', f, 'size', stat.size, 'title', meta.common.title, 'artist', meta.common.artist, 'album', meta.common.album, 'pic', meta.common.picture?.length, 'lyrics', meta.common.lyrics?.length, 'duration', meta.format.duration, 'lossless', meta.format.lossless)
}
await app.close()
