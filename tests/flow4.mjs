import path from 'node:path'
import fs from 'node:fs'
import { _electron as electron } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const userData = path.join(root, '.cache', 'test-user-data', 'flow4')
const downloadDir = path.join(root, '.cache', 'test-downloads', 'flow3')
fs.rmSync(userData, { recursive: true, force: true })
fs.mkdirSync(userData, { recursive: true })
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

await page.locator('.sidebar-nav .nav-item', { hasText: '本地音乐' }).click()
await page.waitForSelector('.track-row', { timeout: 30000 })
await page.waitForTimeout(1200)
console.log('local rows:', await page.locator('.track-row').count())
console.log('first row:', (await page.locator('.track-row').first().innerText()).replace(/\n/g, ' | '))
console.log('stats:', (await page.locator('.local-stats').innerText()).replace(/\n/g, ' | '))
const imgOk = await page.locator('.track-row .row-cover img').first().evaluate((el) => ({ w: el.naturalWidth, h: el.naturalHeight, src: el.src.slice(0, 60) })).catch(() => null)
console.log('cover img:', imgOk)
await page.screenshot({ path: shot('local.png') })

await page.locator('.track-row').first().locator('.row-cover').click()
await page.waitForTimeout(6000)
console.log('player title:', await page.locator('.player-title').innerText())
console.log('player artist:', await page.locator('.player-artist').innerText())
console.log('time labels:', await page.locator('.time-label').allInnerTexts())
console.log('np title:', await page.locator('.np-title').innerText().catch(() => 'none'))
console.log('np badges:', await page.locator('.np-badges').innerText().catch(() => 'none'))
console.log('lyric active:', await page.locator('.np-lyrics-wrap .lyric-line.active').innerText().catch(() => 'none'))
await page.screenshot({ path: shot('local-playing.png') })
await app.close()
