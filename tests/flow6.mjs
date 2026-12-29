import path from 'node:path'
import fs from 'node:fs'
import { _electron as electron } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const userData = path.join(root, '.cache', 'test-user-data', 'flow6')
const downloadDir = path.join(root, '.cache', 'test-downloads', 'flow6')
fs.rmSync(userData, { recursive: true, force: true })
fs.rmSync(downloadDir, { recursive: true, force: true })
fs.mkdirSync(userData, { recursive: true })
fs.mkdirSync(downloadDir, { recursive: true })
fs.copyFileSync(path.join(root, '.cache', 'test-downloads', 'flow3', '梁静茹 - 爱久见人心.flac'), path.join(downloadDir, '梁静茹 - 爱久见人心.flac'))
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ downloadDir, closeToTray: false, autoResumeDownloads: false }, null, 2))
const shot = (name) => path.join(root, 'shots', name)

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
await page.waitForTimeout(2000)

// Search + play
await page.locator('.titlebar-search').click()
await page.waitForTimeout(400)
const input = page.locator('.search-form input')
await input.fill('爱久见人心')
await input.press('Enter')
await page.waitForSelector('.track-row', { timeout: 30000 })
await page.waitForTimeout(700)
await page.locator('.track-row').first().locator('.row-cover').click()
await page.waitForTimeout(4500)

// Desktop lyric
await page.locator('.player-right .icon-btn[title="显示桌面歌词"]').click()
await page.waitForTimeout(1500)
const windows = app.windows()
console.log('windows:', windows.length)
const lyricPage = windows.find((w) => w.url().includes('desktop-lyric'))
console.log('lyric page url:', lyricPage?.url())
if (lyricPage) {
  await lyricPage.waitForSelector('.dl-current', { timeout: 10000 })
  await lyricPage.waitForTimeout(500)
  console.log('lyric current:', await lyricPage.locator('.dl-current').innerText())
  console.log('lyric next:', await lyricPage.locator('.dl-next').innerText())
  await lyricPage.screenshot({ path: shot('desktop-lyric.png') })
  // lock
  await lyricPage.locator('.dl-tool-btn').first().click()
  await page.waitForTimeout(600)
  console.log('lyric locked class:', await lyricPage.locator('.dl-root.locked').count())
  // unlock via settings
  await page.locator('.titlebar-actions .titlebar-icon-btn').click()
  await page.waitForSelector('.settings-page')
  const lockRow = page.locator('.setting-row', { hasText: '锁定桌面歌词' })
  await lockRow.scrollIntoViewIfNeeded()
  await page.waitForTimeout(300)
  console.log('lock toggle checked:', await lockRow.locator('.toggle').getAttribute('aria-checked'))
  await lockRow.locator('.toggle').click()
  await page.waitForTimeout(600)
  console.log('lyric locked after unlock:', await lyricPage.locator('.dl-root.locked').count())
  // close via lyric window button
  await lyricPage.locator('.dl-tool-btn').last().click()
  await page.waitForTimeout(600)
  console.log('desktop lyric button active after close:', await page.locator('.player-right .icon-btn.active[title="显示桌面歌词"]').count())
}

// Local timed lyrics
await page.locator('.sidebar-nav .nav-item', { hasText: '本地音乐' }).click()
await page.waitForSelector('.track-row', { timeout: 30000 })
await page.waitForTimeout(800)
await page.locator('.track-row').first().locator('.row-cover').click()
await page.waitForTimeout(6500)
console.log('local player:', await page.locator('.player-title').innerText(), await page.locator('.time-label').allInnerTexts())
console.log('local active lyric:', await page.locator('.np-lyrics-wrap .lyric-line.active').innerText().catch(() => 'none'))
await page.screenshot({ path: shot('local-playing2.png') })

// Pause/resume download
await page.locator('.sidebar-nav .nav-item', { hasText: '搜索' }).click()
await page.waitForTimeout(400)
const input2 = page.locator('.search-form input')
await input2.fill('爱久见人心')
await input2.press('Enter')
await page.waitForSelector('.track-row', { timeout: 30000 })
await page.waitForTimeout(700)
const row = page.locator('.track-row').first()
await row.hover()
await row.locator('.row-action').last().click()
await page.waitForSelector('.context-menu')
await page.locator('.context-item', { hasText: '下载' }).click()
await page.waitForSelector('.modal-panel')
await page.locator('.quality-option', { hasText: '无损音质' }).click()
await page.locator('.modal-footer .btn-primary').click()
await page.waitForTimeout(500)
await page.locator('.sidebar-nav .nav-item', { hasText: '下载管理' }).click()
await page.waitForSelector('.download-card', { timeout: 10000 })
await page.waitForTimeout(900)
const pauseBtn = page.locator('.download-action-btn[title="暂停下载"]')
if (await pauseBtn.count()) {
  await pauseBtn.first().click()
  await page.waitForTimeout(1200)
  console.log('paused badge:', await page.locator('.download-card .badge-paused').count())
  console.log('part files:', fs.readdirSync(downloadDir).filter((f) => f.endsWith('.part')))
  await page.screenshot({ path: shot('download-paused.png') })
  await page.locator('.download-action-btn[title="继续下载"]').first().click()
} else {
  console.log('download finished before pause; skipping pause test')
}
for (let i = 0; i < 120; i++) {
  const done = await page.locator('.download-card .badge-done').count()
  const err = await page.locator('.download-card .badge-error').count()
  if (done >= 1 || err >= 1) break
  await page.waitForTimeout(1000)
}
await page.waitForTimeout(1000)
console.log('final done:', await page.locator('.download-card .badge-done').count(), 'error:', await page.locator('.download-card .badge-error').count())
console.log('card:', (await page.locator('.download-card').first().innerText()).replace(/\n/g, ' | ').slice(0, 260))
console.log('files:', fs.readdirSync(downloadDir))
await page.screenshot({ path: shot('downloads-resumed.png') })

await app.close()
