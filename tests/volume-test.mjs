import path from 'node:path'
import fs from 'node:fs'
import { _electron as electron } from 'playwright-core'
const root = path.resolve(import.meta.dirname, '..')
const userData = path.join(root, '.cache', 'test-user-data', 'volume')
fs.rmSync(userData, { recursive: true, force: true }); fs.mkdirSync(userData, { recursive: true })
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ closeToTray: false, autoResumeDownloads: false }, null, 2))
async function launch() {
  const app = await electron.launch({ executablePath: path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe'), args: ['.'], cwd: root, env: { ...process.env, QIYIN_USER_DATA: userData } })
  const page = await app.firstWindow(); await page.waitForLoadState('domcontentloaded'); await page.waitForTimeout(1500); return { app, page }
}
let { app, page } = await launch()
console.log('initial volume:', await page.locator('.volume-slider').inputValue())
await page.locator('.volume-slider').evaluate((el) => { const input = el; const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(input, '0.27'); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); })
await page.waitForTimeout(1200)
console.log('after set:', await page.locator('.volume-slider').inputValue())
console.log('player store file:', fs.existsSync(path.join(userData, 'player.json')) ? fs.readFileSync(path.join(userData, 'player.json'), 'utf8').slice(0, 300) : 'missing')
await app.close()
;({ app, page } = await launch())
console.log('restored volume:', await page.locator('.volume-slider').inputValue())
await app.close()
