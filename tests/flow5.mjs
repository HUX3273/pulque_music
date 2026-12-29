import path from 'node:path'
import fs from 'node:fs'
import { _electron as electron } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const userData = path.join(root, '.cache', 'test-user-data', 'flow5')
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
page.on('console', (msg) => { if (msg.type() === 'error' || msg.type() === 'warning') console.log('[renderer]', msg.type(), msg.text().slice(0, 300)) })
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
console.log('playing:', await page.locator('.player-title').innerText(), await page.locator('.time-label').allInnerTexts())

// Full player
await page.locator('.player-cover-btn').click()
await page.waitForSelector('.full-player')
await page.waitForTimeout(1800)
await page.screenshot({ path: shot('full-player.png') })
console.log('full player title:', await page.locator('.full-meta h1').innerText())
console.log('full lyric active:', await page.locator('.full-right .lyric-line.active').innerText().catch(() => 'none'))
await page.locator('.full-close').click()
await page.waitForTimeout(500)

// Comments
await page.locator('.np-actions .icon-btn[title="查看评论"]').click()
await page.waitForSelector('.comments-drawer')
await page.waitForSelector('.comment-item', { timeout: 20000 })
await page.waitForTimeout(800)
console.log('comments:', await page.locator('.comment-item').count(), 'total:', await page.locator('.comments-head-title em').innerText().catch(() => '?'))
await page.screenshot({ path: shot('comments.png') })
await page.locator('.comments-head .icon-btn').click()
await page.waitForTimeout(400)

// Like current
await page.locator('.player-fav').click()
await page.waitForTimeout(500)
console.log('fav active:', await page.locator('.player-fav.active').count())
await page.locator('.sidebar-nav .nav-item', { hasText: '我喜欢' }).click()
await page.waitForSelector('.liked-page .track-row', { timeout: 10000 })
await page.waitForTimeout(600)
await page.screenshot({ path: shot('liked.png') })

// Add to playlist from liked row
const likedRow = page.locator('.liked-page .track-row').first()
await likedRow.hover()
await likedRow.locator('.row-action').last().click()
await page.waitForSelector('.context-menu')
await page.locator('.context-item', { hasText: '添加到歌单' }).click()
await page.waitForSelector('.modal-panel')
await page.locator('.add-playlist-create input').fill('深夜循环')
await page.locator('.add-playlist-create button').click()
await page.waitForTimeout(700)
console.log('toast:', await page.locator('.toast').allInnerTexts())
await page.locator('.sidebar-manage').click()
await page.waitForSelector('.my-playlist-card')
await page.waitForTimeout(600)
await page.screenshot({ path: shot('playlists.png') })
console.log('my playlists:', await page.locator('.my-playlist-card').count())
// open the new playlist
await page.locator('.my-playlist-card', { hasText: '深夜循环' }).click()
await page.waitForSelector('.user-playlist-page .track-row', { timeout: 10000 })
await page.waitForTimeout(600)
await page.screenshot({ path: shot('user-playlist.png') })

// Artist page from playlist row menu
const plRow = page.locator('.user-playlist-page .track-row').first()
await plRow.hover()
await plRow.locator('.row-action').last().click()
await page.waitForSelector('.context-menu')
await page.locator('.context-item', { hasText: '查看歌手' }).click()
await page.waitForSelector('.artist-hero', { timeout: 20000 })
await page.waitForTimeout(1200)
console.log('artist:', await page.locator('.artist-hero-info h1').innerText(), 'albums:', await page.locator('.album-card').count())
await page.screenshot({ path: shot('artist.png') })
await page.locator('.album-card').first().click()
await page.waitForSelector('.album-page .track-row', { timeout: 20000 })
await page.waitForTimeout(1000)
console.log('album:', await page.locator('.album-page .playlist-hero-info h1').innerText(), 'tracks:', await page.locator('.album-page .track-row').count())
await page.screenshot({ path: shot('album.png') })

// Charts
await page.locator('.sidebar-nav .nav-item', { hasText: '排行榜' }).click()
await page.waitForSelector('.chart-page-card', { timeout: 20000 })
await page.waitForTimeout(1000)
console.log('charts:', await page.locator('.chart-page-card').count())
await page.screenshot({ path: shot('charts.png') })

// Square
await page.locator('.sidebar-nav .nav-item', { hasText: '歌单广场' }).click()
await page.waitForSelector('.square-page .playlist-card', { timeout: 20000 })
await page.waitForTimeout(1200)
console.log('square cards:', await page.locator('.square-page .playlist-card').count())
await page.screenshot({ path: shot('square.png') })

// Settings + light theme
await page.locator('.source-card').click()
await page.waitForSelector('.settings-page')
await page.waitForTimeout(700)
await page.screenshot({ path: shot('settings.png') })
await page.locator('.segmented button', { hasText: '浅色' }).click()
await page.waitForTimeout(700)
await page.screenshot({ path: shot('settings-light.png') })
await page.locator('.sidebar-nav .nav-item', { hasText: '发现音乐' }).click()
await page.waitForSelector('.hero', { timeout: 15000 })
await page.waitForTimeout(1200)
await page.screenshot({ path: shot('home-light.png') })
// back to dark
await page.locator('.source-card').click()
await page.waitForSelector('.settings-page')
await page.locator('.segmented button', { hasText: '深色' }).click()
await page.waitForTimeout(500)

await app.close()
