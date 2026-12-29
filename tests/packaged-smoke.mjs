import path from 'node:path'
import fs from 'node:fs'
import { _electron as electron } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const exe = path.join(root, 'release', 'win-unpacked', 'PulqueMusic.exe')
const userData = path.join(root, '.cache', 'test-user-data', 'packaged')
fs.rmSync(userData, { recursive: true, force: true })
fs.mkdirSync(userData, { recursive: true })
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ closeToTray: false, autoResumeDownloads: false }, null, 2))

const app = await electron.launch({
  executablePath: exe,
  args: [],
  env: { ...process.env, QIYIN_USER_DATA: userData, ELECTRON_ENABLE_LOGGING: '1' }
})
const page = await app.firstWindow()
page.on('console', (msg) => { if (msg.type() === 'error' || msg.type() === 'warning') console.log('[renderer]', msg.type(), msg.text().slice(0, 260)) })
page.on('pageerror', (err) => console.log('[pageerror]', err.message))
await page.waitForLoadState('domcontentloaded')
await page.waitForTimeout(2500)
console.log('title:', await page.title())
console.log('url:', page.url())
console.log('hero present:', await page.locator('.hero').count())
await page.locator('.titlebar-search').click()
await page.waitForTimeout(400)
const input = page.locator('.search-form input')
await input.fill('爱久见人心')
await input.press('Enter')
await page.waitForSelector('.track-row', { timeout: 30000 })
await page.waitForTimeout(700)
await page.locator('.track-row').first().locator('.row-cover').click()
await page.waitForTimeout(5000)
console.log('playing:', await page.locator('.player-title').innerText(), await page.locator('.time-label').allInnerTexts())
console.log('np title:', await page.locator('.np-title').innerText().catch(() => 'none'))
await page.screenshot({ path: path.join(root, 'shots', 'packaged.png') })
await app.close()
