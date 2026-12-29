import path from 'node:path'
import fs from 'node:fs'
import { _electron as electron } from 'playwright-core'
import { parseFile } from 'music-metadata'

const root = path.resolve(import.meta.dirname, '..')
const userData = path.join(root, '.cache', 'test-user-data', 'flow7')
const downloadDir = path.join(root, '.cache', 'test-downloads', 'flow7')
fs.rmSync(userData, { recursive: true, force: true })
fs.rmSync(downloadDir, { recursive: true, force: true })
fs.mkdirSync(userData, { recursive: true })
fs.mkdirSync(downloadDir, { recursive: true })
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ downloadDir, closeToTray: false, autoResumeDownloads: false }, null, 2))
const shot = (name) => path.join(root, 'shots', name)

async function launch() {
  const app = await electron.launch({
    executablePath: path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: ['.'],
    cwd: root,
    env: { ...process.env, QIYIN_USER_DATA: userData, ELECTRON_ENABLE_LOGGING: '1' }
  })
  const page = await app.firstWindow()
  page.on('console', (msg) => { if (msg.type() === 'error' || msg.type() === 'warning') console.log('[renderer]', msg.type(), msg.text().slice(0, 260)) })
  page.on('pageerror', (err) => console.log('[pageerror]', err.message))
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(1800)
  return { app, page }
}

let { app, page } = await launch()

// Search + play
await page.locator('.titlebar-search').click()
await page.waitForTimeout(400)
const input = page.locator('.search-form input')
await input.fill('爱久见人心')
await input.press('Enter')
await page.waitForSelector('.track-row', { timeout: 30000 })
await page.waitForTimeout(700)
await page.locator('.track-row').first().locator('.row-cover').click()
await page.waitForTimeout(4200)
await page.locator('.player-fav').click()
await page.waitForTimeout(300)

// Full player screenshot after background tweak
await page.locator('.player-cover-btn').click()
await page.waitForSelector('.full-player')
await page.waitForTimeout(1500)
await page.screenshot({ path: shot('full-player2.png') })
await page.locator('.full-close').click()
await page.waitForTimeout(400)

// 320K download
const row1 = page.locator('.track-row').first()
await row1.hover()
await row1.locator('.row-action').last().click()
await page.waitForSelector('.context-menu')
await page.locator('.context-item', { hasText: '下载' }).click()
await page.waitForSelector('.modal-panel')
await page.locator('.quality-option', { hasText: '极高音质' }).click()
await page.locator('.modal-footer .btn-primary').click()
await page.waitForTimeout(500)

// Add first track to new playlist
await row1.hover()
await row1.locator('.row-action').last().click()
await page.waitForSelector('.context-menu')
await page.locator('.context-item', { hasText: '添加到歌单' }).click()
await page.waitForSelector('.modal-panel')
await page.locator('.add-playlist-create input').fill('批量测试')
await page.locator('.add-playlist-create button').click()
await page.waitForTimeout(500)

// Add second track to same playlist
const row2 = page.locator('.track-row').nth(1)
await row2.hover()
await row2.locator('.row-action').last().click()
await page.waitForSelector('.context-menu')
await page.locator('.context-item', { hasText: '添加到歌单' }).click()
await page.waitForSelector('.modal-panel')
await page.locator('.add-playlist-item', { hasText: '批量测试' }).click()
await page.waitForTimeout(500)

// Open playlist and batch download at 128K
await page.locator('.playlist-nav-item', { hasText: '批量测试' }).click()
await page.waitForSelector('.user-playlist-page .track-row', { timeout: 10000 })
await page.waitForTimeout(500)
await page.locator('.user-playlist-page .playlist-actions .btn', { hasText: '下载全部' }).click()
await page.waitForSelector('.modal-panel')
await page.locator('.quality-option', { hasText: '标准音质' }).click()
await page.locator('.modal-footer .btn-primary').click()
await page.waitForTimeout(600)
console.log('batch toast:', await page.locator('.toast').allInnerTexts())

// Downloads page wait for 3 completed
await page.locator('.sidebar-nav .nav-item', { hasText: '下载管理' }).click()
await page.waitForSelector('.download-card', { timeout: 10000 })
for (let i = 0; i < 120; i++) {
  const done = await page.locator('.download-card .badge-done').count()
  const err = await page.locator('.download-card .badge-error').count()
  if (done >= 3 || err >= 1) break
  await page.waitForTimeout(1000)
}
await page.waitForTimeout(1000)
console.log('downloads done:', await page.locator('.download-card .badge-done').count(), 'error:', await page.locator('.download-card .badge-error').count())
const cards = await page.locator('.download-card').allInnerTexts()
cards.forEach((c, i) => console.log(`card ${i}:`, c.replace(/\n/g, ' | ').slice(0, 200)))
await page.screenshot({ path: shot('downloads-batch.png') })

const files = fs.readdirSync(downloadDir).filter((f) => /\.(mp3|flac)$/i.test(f))
console.log('files:', files)
for (const f of files) {
  const full = path.join(downloadDir, f)
  const meta = await parseFile(full, { duration: true })
  console.log('META', f, 'size', fs.statSync(full).size, 'bitrate', meta.format.bitrate, 'lossless', meta.format.lossless, 'pic', meta.common.picture?.[0]?.data?.length, 'lyrics', meta.common.lyrics?.length, 'title', meta.common.title)
}

// Close and relaunch to test persistence
await app.close()
;({ app, page } = await launch())
await page.waitForTimeout(1500)
console.log('restored player title:', await page.locator('.player-title').innerText())
console.log('restored playlists:', await page.locator('.playlist-nav-item').allInnerTexts())
console.log('restored liked badge?', await page.locator('.player-fav.active').count())
await page.locator('.sidebar-nav .nav-item', { hasText: '下载管理' }).click()
await page.waitForSelector('.download-card', { timeout: 10000 })
console.log('restored download cards:', await page.locator('.download-card').count())
await page.screenshot({ path: shot('restored.png') })
await app.close()
