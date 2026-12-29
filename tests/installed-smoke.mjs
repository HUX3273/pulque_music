import path from 'node:path'
import fs from 'node:fs'
import { _electron as electron } from 'playwright-core'
const root = path.resolve(import.meta.dirname, '..')
const exe = 'C:/Users/13219/AppData/Local/Programs/PulqueMusic/PulqueMusic.exe'
const userData = path.join(root, '.cache', 'test-user-data', 'installed-smoke')
fs.rmSync(userData, { recursive: true, force: true }); fs.mkdirSync(userData, { recursive: true })
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ closeToTray: false, autoResumeDownloads: false }, null, 2))
const app = await electron.launch({ executablePath: exe, args: [], env: { ...process.env, QIYIN_USER_DATA: userData } })
const page = await app.firstWindow()
page.on('pageerror', (e) => console.log('[pageerror]', e.message))
await page.waitForLoadState('domcontentloaded'); await page.waitForTimeout(2200)
console.log('title:', await page.title())
console.log('account card:', (await page.locator('.account-card').innerText()).replace(/\n/g, ' | '))
console.log('hero:', await page.locator('.hero').count())
const info = await page.evaluate(() => window.pulque.app.info())
console.log('version:', info.version)
await app.close()
