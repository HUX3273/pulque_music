import path from 'node:path'
import fs from 'node:fs'
import { _electron as electron } from 'playwright-core'
const root = path.resolve(import.meta.dirname, '..')
const exe = path.join(root, 'release', 'win-unpacked', 'PulqueMusic.exe')
const userData = path.join(root, '.cache', 'test-user-data', 'flac-play')
fs.rmSync(userData, { recursive: true, force: true }); fs.mkdirSync(userData, { recursive: true })
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ closeToTray: false, autoResumeDownloads: false, playQuality: 320 }, null, 2))
const app = await electron.launch({ executablePath: exe, args: [], env: { ...process.env, QIYIN_USER_DATA: userData, ELECTRON_ENABLE_LOGGING: '1' } })
const page = await app.firstWindow()
page.on('pageerror', (err) => console.log('[pageerror]', err.message))
await page.waitForLoadState('domcontentloaded'); await page.waitForTimeout(2200)
await page.locator('.titlebar-search').click(); await page.waitForTimeout(300)
const input = page.locator('.search-form input')
await input.fill('Tonight I feel close to you 孙燕姿'); await input.press('Enter')
await page.waitForSelector('.track-row', { timeout: 30000 }); await page.waitForTimeout(900)
const row = page.locator('.track-row').first()
await row.locator('.row-action').nth(0).click(); await page.waitForTimeout(300)
await row.locator('.row-cover').click()
for (let i = 0; i < 25; i++) {
  await page.waitForTimeout(1000)
  const pj = JSON.parse(fs.readFileSync(path.join(userData, 'player.json'), 'utf8'))
  if (pj.currentTrack?.source === 'flac') { console.log('switched at t+', i + 1); break }
}
await page.waitForTimeout(2500)
console.log('toasts:', (await page.locator('.toast').allInnerTexts()).map((t) => t.replace(/\n/g, ' | ')))
console.log('title:', await page.locator('.player-title').innerText().catch(() => ''))
console.log('times:', await page.locator('.time-label').allInnerTexts())
const pj = JSON.parse(fs.readFileSync(path.join(userData, 'player.json'), 'utf8'))
console.log('current:', pj.currentTrack && { id: pj.currentTrack.id, source: pj.currentTrack.source, name: pj.currentTrack.name })
const lib = JSON.parse(fs.readFileSync(path.join(userData, 'library.json'), 'utf8'))
console.log('favorites:', lib.favorites.map((t) => ({ id: t.id, source: t.source, name: t.name, flacTime: t.flacTime ? 'yes' : 'no' })))
await app.close()
