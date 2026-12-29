import path from 'node:path'
import fs from 'node:fs'
import { _electron as electron } from 'playwright-core'
import { parseFile } from 'music-metadata'

const root = path.resolve(import.meta.dirname, '..')
const exe = path.join(root, 'release', 'win-unpacked', 'PulqueMusic.exe')
const userData = path.join(root, '.cache', 'test-user-data', 'flac-fallback')
const downloadDir = path.join(root, '.cache', 'test-downloads', 'flac-fallback')
fs.rmSync(userData, { recursive: true, force: true })
fs.rmSync(downloadDir, { recursive: true, force: true })
fs.mkdirSync(userData, { recursive: true })
fs.mkdirSync(downloadDir, { recursive: true })
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ downloadDir, closeToTray: false, autoResumeDownloads: false, playQuality: 320 }, null, 2))
const app = await electron.launch({ executablePath: exe, args: [], env: { ...process.env, QIYIN_USER_DATA: userData, ELECTRON_ENABLE_LOGGING: '1' } })
const page = await app.firstWindow()
page.on('pageerror', (err) => console.log('[pageerror]', err.message))
page.on('console', (msg) => { if (msg.type() === 'error') console.log('[renderer]', msg.text().slice(0, 200)) })
await page.waitForLoadState('domcontentloaded'); await page.waitForTimeout(2200)
await page.locator('.titlebar-search').click(); await page.waitForTimeout(300)
const input = page.locator('.search-form input')
await input.fill('Tonight I feel close to you 孙燕姿')
await input.press('Enter')
await page.waitForSelector('.track-row', { timeout: 30000 })
await page.waitForTimeout(900)
console.log('rows:', await page.locator('.track-row').count(), 'first:', (await page.locator('.track-row').first().innerText()).replace(/\n/g, ' | ').slice(0, 160))
const row = page.locator('.track-row').first()
await row.locator('.row-action').nth(0).click()
await page.waitForTimeout(400)
await row.locator('.row-cover').click()
for (let i = 0; i < 25; i++) {
  await page.waitForTimeout(1000)
  const playing = await page.locator('.player-title').innerText().catch(() => '')
  const pj = JSON.parse(fs.readFileSync(path.join(userData, 'player.json'), 'utf8'))
  if (playing && pj.currentTrack && pj.currentTrack.source === 'flac') break
}
console.log('toasts:', await page.locator('.toast').allInnerTexts())
console.log('player title:', await page.locator('.player-title').innerText().catch(() => ''))
const player = JSON.parse(fs.readFileSync(path.join(userData, 'player.json'), 'utf8'))
console.log('player current:', player.currentTrack && { id: player.currentTrack.id, source: player.currentTrack.source, name: player.currentTrack.name, pic: player.currentTrack.pic?.slice(0, 50) })
console.log('playSource:', player.playSource && { source: player.playSource.source, br: player.playSource.br, quality: player.playSource.quality, fallback: player.playSource.fallback, fallbackFrom: player.playSource.fallbackFrom })
await page.waitForTimeout(600)
const lib = JSON.parse(fs.readFileSync(path.join(userData, 'library.json'), 'utf8'))
console.log('favorites:', lib.favorites.map((t) => ({ id: t.id, source: t.source, name: t.name, flacTime: t.flacTime, flacSign: t.flacSign ? 'yes' : 'no' })))

// download fallback from netease VIP row
await row.locator('.row-action').nth(1).click()
await page.waitForSelector('.modal-panel')
await page.locator('.quality-option', { hasText: '极高音质' }).click()
await page.locator('.modal-footer .btn-primary').click()
await page.waitForTimeout(600)
await page.locator('.sidebar-nav .nav-item', { hasText: '下载管理' }).click()
await page.waitForSelector('.download-card', { timeout: 10000 })
for (let i = 0; i < 60; i++) {
  const done = await page.locator('.download-card .badge-done').count()
  const err = await page.locator('.download-card .badge-error').count()
  if (done >= 1 || err >= 1) break
  await page.waitForTimeout(1000)
}
console.log('download done:', await page.locator('.download-card .badge-done').count(), 'error:', await page.locator('.download-card .badge-error').count())
const dl = JSON.parse(fs.readFileSync(path.join(userData, 'downloads.json'), 'utf8'))
const tasks = Array.isArray(dl) ? dl : dl.tasks || []
console.log('tasks:', tasks.map((t) => ({ status: t.status, trackSource: t.track?.source, resolvedSource: t.resolvedTrack?.source, resolvedId: t.resolvedTrack?.id, file: t.fileName })))
const files = fs.readdirSync(downloadDir).filter((f) => /\.(mp3|flac)$/i.test(f))
console.log('files:', files)
for (const f of files) {
  const meta = await parseFile(path.join(downloadDir, f), { duration: true })
  console.log('META', f, 'size', fs.statSync(path.join(downloadDir, f)).size, 'duration', meta.format.duration, 'bitrate', meta.format.bitrate, 'title', meta.common.title)
}
const lib2 = JSON.parse(fs.readFileSync(path.join(userData, 'library.json'), 'utf8'))
console.log('favorites after download:', lib2.favorites.map((t) => ({ id: t.id, source: t.source, name: t.name })))
await app.close()
