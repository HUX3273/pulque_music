import path from 'node:path'
import fs from 'node:fs'
import { _electron as electron } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const userData = path.join(root, '.cache', 'test-user-data', 'flow1')
fs.rmSync(userData, { recursive: true, force: true })
fs.mkdirSync(userData, { recursive: true })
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
await page.waitForTimeout(2500)

await page.locator('.titlebar-search').click()
await page.waitForTimeout(500)
const input = page.locator('.search-form input')
await input.fill('爱久见人心')
await input.press('Enter')
await page.waitForSelector('.track-row', { timeout: 30000 })
await page.waitForTimeout(1200)
console.log('rows:', await page.locator('.track-row').count())
console.log('suggest visible:', await page.locator('.search-suggest').count())
console.log('result head:', (await page.locator('.search-result-head').innerText()).replace(/\n/g, ' | '))
await page.screenshot({ path: shot('search.png') })

// Play first row by clicking cover
await page.locator('.track-row').first().locator('.row-cover').click()
await page.waitForTimeout(7000)
console.log('player title:', await page.locator('.player-title').innerText())
console.log('player artist:', await page.locator('.player-artist').innerText())
console.log('time labels:', await page.locator('.time-label').allInnerTexts())
console.log('active row:', await page.locator('.track-row.active').count())
console.log('np title:', await page.locator('.np-title').innerText().catch(() => 'none'))
console.log('toasts:', await page.locator('.toast').allInnerTexts())
await page.screenshot({ path: shot('playing.png') })

// Open context menu on first row more button
await page.locator('.track-row').first().hover()
await page.locator('.track-row').first().locator('.row-action').last().click()
await page.waitForTimeout(500)
await page.screenshot({ path: shot('context-menu.png') })
console.log('menu items:', await page.locator('.context-item').allInnerTexts())
await page.keyboard.press('Escape')
await page.waitForTimeout(300)

await app.close()
