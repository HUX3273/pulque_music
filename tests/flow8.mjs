import path from 'node:path'
import fs from 'node:fs'
import { _electron as electron } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const userData = path.join(root, '.cache', 'test-user-data', 'flow8')
const backupFile = path.join(root, '.cache', 'test-user-data', 'flow8-backup.json')
fs.rmSync(userData, { recursive: true, force: true })
fs.rmSync(backupFile, { force: true })
fs.mkdirSync(userData, { recursive: true })
const shot = (name) => path.join(root, 'shots', name)

const app = await electron.launch({
  executablePath: path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe'),
  args: ['.'],
  cwd: root,
  env: { ...process.env, QIYIN_USER_DATA: userData, ELECTRON_ENABLE_LOGGING: '1' }
})
const page = await app.firstWindow()
page.on('dialog', (d) => d.accept().catch(() => undefined))
page.on('console', (msg) => { if (msg.type() === 'error' || msg.type() === 'warning') console.log('[renderer]', msg.type(), msg.text().slice(0, 260)) })
page.on('pageerror', (err) => console.log('[pageerror]', err.message))
await page.waitForLoadState('domcontentloaded')
await page.waitForTimeout(1800)

// Create playlist via sidebar inline, then go to playlists page
await page.locator('.sidebar-empty-playlists').click()
await page.locator('.sidebar-create-form input').fill('我的测试歌单')
await page.locator('.sidebar-create-form input').press('Enter')
await page.waitForTimeout(600)
await page.locator('.sidebar-manage').click()
await page.waitForSelector('.playlists-page')
await page.waitForTimeout(400)

// Import playlist 3778678
await page.locator('.page-head-actions .btn', { hasText: '导入歌单' }).click()
await page.waitForSelector('.modal-panel')
await page.locator('.modal-panel input').fill('3778678')
await page.locator('.modal-footer .btn-primary').click()
await page.waitForSelector('.user-playlist-page .track-row', { timeout: 30000 })
await page.waitForTimeout(1000)
console.log('imported playlist title:', await page.locator('.user-playlist-page .playlist-hero-info h1').innerText())
console.log('imported tracks:', await page.locator('.user-playlist-page .track-row').count())
console.log('import toast:', await page.locator('.toast').allInnerTexts())
await page.screenshot({ path: shot('imported-playlist.png') })

// Settings: API test + accent + backup
await page.locator('.source-card').click()
await page.waitForSelector('.settings-page')
await page.waitForTimeout(500)
const testBtn = page.locator('.setting-row', { hasText: '连接测试' }).locator('button')
await testBtn.scrollIntoViewIfNeeded()
await testBtn.click()
await page.waitForSelector('.test-result', { timeout: 30000 })
await page.waitForTimeout(500)
console.log('test result:', (await page.locator('.test-result').innerText()).replace(/\n/g, ' | '))
await page.screenshot({ path: shot('settings-network.png') })

// Accent amber
const amber = page.locator('.accent-swatch', { hasText: '琥珀' })
await amber.scrollIntoViewIfNeeded()
await amber.click()
await page.waitForTimeout(500)
console.log('accent attr:', await page.evaluate(() => document.documentElement.dataset.accent))
await page.screenshot({ path: shot('settings-amber.png') })
// back to jade
await page.locator('.accent-swatch', { hasText: '青黛' }).click()
await page.waitForTimeout(300)

// Backup export/import with patched dialogs
await app.evaluate(({ dialog }, file) => {
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: file })
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
}, backupFile)
const exportBtn = page.locator('.setting-row', { hasText: '导出备份' }).locator('button')
await exportBtn.scrollIntoViewIfNeeded()
await exportBtn.click()
await page.waitForTimeout(1200)
console.log('backup exists:', fs.existsSync(backupFile), 'size:', fs.existsSync(backupFile) ? fs.statSync(backupFile).size : 0)
if (fs.existsSync(backupFile)) {
  const data = JSON.parse(fs.readFileSync(backupFile, 'utf8'))
  console.log('backup keys:', Object.keys(data), 'playlists:', data.library?.playlists?.length, 'favorites:', data.library?.favorites?.length)
}
const importBtn = page.locator('.setting-row', { hasText: '导入备份' }).locator('button')
await importBtn.scrollIntoViewIfNeeded()
await importBtn.click()
await page.waitForTimeout(1500)
console.log('import toast:', await page.locator('.toast').allInnerTexts())

// Close-to-tray behavior
const visibleBefore = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible() && w.webContents.getURL().includes('index.html')))
await page.locator('.window-close').click()
await page.waitForTimeout(800)
const visibleAfter = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible() && w.webContents.getURL().includes('index.html')))
console.log('closeToTray visible before/after:', visibleBefore, visibleAfter)
await app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('index.html'))
  w?.show()
})
await page.waitForTimeout(500)
const visibleRestored = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible() && w.webContents.getURL().includes('index.html')))
console.log('restored visible:', visibleRestored)

await app.close()
