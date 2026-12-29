import path from 'node:path'
import { chromium } from 'playwright-core'
const root = path.resolve(import.meta.dirname, '..')
const shot = (name) => path.join(root, 'shots', name)
const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  args: ['--disable-web-security', '--autoplay-policy=no-user-gesture-required', '--no-sandbox']
})
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
const page = await context.newPage()
page.on('console', (msg) => { if (msg.type() === 'error') console.log('[console error]', msg.text().slice(0, 260)) })
page.on('pageerror', (err) => console.log('[pageerror]', err.message))
await page.goto('http://127.0.0.1:4173/', { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(4500)
console.log('title:', await page.title())
console.log('mobile nav visible:', await page.locator('.mobile-nav').isVisible())
console.log('sidebar visible:', await page.locator('.sidebar').isVisible().catch(() => false))
console.log('hero:', await page.locator('.hero').count())
await page.screenshot({ path: shot('mobile-home.png') })

// Search
await page.locator('.mobile-nav-item', { hasText: '搜索' }).click()
await page.waitForTimeout(500)
const input = page.locator('.search-form input')
await input.fill('爱久见人心')
await input.press('Enter')
await page.waitForSelector('.track-row', { timeout: 30000 })
await page.waitForTimeout(900)
console.log('mobile rows:', await page.locator('.track-row').count())
await page.screenshot({ path: shot('mobile-search.png') })
await page.locator('.track-row').first().locator('.row-cover').click()
await page.waitForTimeout(5000)
console.log('mobile playing:', await page.locator('.player-title').innerText(), await page.locator('.player-artist').innerText())
await page.screenshot({ path: shot('mobile-playing.png') })
// Full player
await page.locator('.player-cover-btn').click()
await page.waitForSelector('.full-player')
await page.waitForTimeout(1500)
await page.screenshot({ path: shot('mobile-full.png') })
await page.locator('.full-close').click()
await page.waitForTimeout(400)
// Playlists tab
await page.locator('.mobile-nav-item', { hasText: '歌单' }).click()
await page.waitForTimeout(700)
await page.screenshot({ path: shot('mobile-playlists.png') })
// Settings via titlebar gear
await page.locator('.titlebar-actions .titlebar-icon-btn').last().click()
await page.waitForTimeout(700)
await page.screenshot({ path: shot('mobile-settings.png') })
await browser.close()
