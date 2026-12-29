import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import pngToIco from 'png-to-ico'

const root = path.resolve(import.meta.dirname, '..')
const out = path.join(root, 'resources')
const res = path.join(root, 'android', 'app', 'src', 'main', 'res')
fs.mkdirSync(out, { recursive: true })

const lightSource = path.join(out, 'icon-source.png')
const darkSource = path.join(out, 'icon-dark-source.png')
if (!fs.existsSync(lightSource)) throw new Error('missing resources/icon-source.png')
if (!fs.existsSync(darkSource)) throw new Error('missing resources/icon-dark-source.png')

const clamp = (v) => Math.max(0, Math.min(1, v))

async function extractLogo(srcPath, mode) {
  const { data, info } = await sharp(srcPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const rgba = Buffer.alloc(info.width * info.height * 4)
  let minX = info.width
  let minY = info.height
  let maxX = 0
  let maxY = 0
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      const i = (y * info.width + x) * info.channels
      const r = data[i]
      const g = data[i + 1]
      const b = data[i + 2]
      const mx = Math.max(r, g, b)
      const mn = Math.min(r, g, b)
      const sat = mx ? (mx - mn) / mx : 0
      let a
      if (mode === 'light') {
        a = clamp((215 - mn) / 45)
        a = Math.max(a, clamp((sat - 0.12) / 0.18) * clamp((235 - mn) / 30))
      } else {
        a = clamp((mx - 85) / 45)
      }
      const o = (y * info.width + x) * 4
      rgba[o] = r
      rgba[o + 1] = g
      rgba[o + 2] = b
      rgba[o + 3] = Math.round(a * 255)
      if (a > 0.5) {
        minX = Math.min(minX, x)
        minY = Math.min(minY, y)
        maxX = Math.max(maxX, x)
        maxY = Math.max(maxY, y)
      }
    }
  }
  const pad = 8
  const left = Math.max(0, minX - pad)
  const top = Math.max(0, minY - pad)
  const width = Math.min(info.width - left, maxX - minX + 1 + pad * 2)
  const height = Math.min(info.height - top, maxY - minY + 1 + pad * 2)
  return sharp(rgba, { raw: { width: info.width, height: info.height, channels: 4 } })
    .extract({ left, top, width, height })
    .png()
    .toBuffer()
}

const lightLogo = await extractLogo(lightSource, 'light')
const darkLogo = await extractLogo(darkSource, 'dark')

const roundedMask = (size, radius) =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${radius}" ry="${radius}" fill="#ffffff"/></svg>`)
const circleMask = (size) =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="#ffffff"/></svg>`)

async function roundedIcon(srcPath, size, round = false) {
  const base = await sharp(srcPath).resize(size, size).ensureAlpha().png().toBuffer()
  const mask = round ? circleMask(size) : roundedMask(size, Math.round(size * 0.22))
  return sharp(base).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer()
}

async function adaptiveForeground(logoBuf, size) {
  const target = Math.round(size * 0.43)
  const logo = await sharp(logoBuf).resize({ width: target, height: target, fit: 'inside' }).png().toBuffer()
  return sharp({ create: { width: size, height: size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: logo, gravity: 'center' }])
    .png()
    .toBuffer()
}

async function adaptiveBackground(srcPath, size) {
  const { data, info } = await sharp(srcPath).raw().toBuffer({ resolveWithObject: true })
  const ch = info.channels
  const patch = 24
  const avg = (x0, y0) => {
    let r = 0, g = 0, b = 0, n = 0
    for (let y = y0; y < Math.min(info.height, y0 + patch); y++) {
      for (let x = x0; x < Math.min(info.width, x0 + patch); x++) {
        const i = (y * info.width + x) * ch
        r += data[i]; g += data[i + 1]; b += data[i + 2]; n++
      }
    }
    return [r / n, g / n, b / n]
  }
  const tl = avg(0, 0)
  const tr = avg(info.width - patch, 0)
  const bl = avg(0, info.height - patch)
  const br = avg(info.width - patch, info.height - patch)
  const buf = Buffer.alloc(size * size * 3)
  for (let y = 0; y < size; y++) {
    const v = y / (size - 1)
    for (let x = 0; x < size; x++) {
      const u = x / (size - 1)
      const o = (y * size + x) * 3
      for (let c = 0; c < 3; c++) {
        const top = tl[c] * (1 - u) + tr[c] * u
        const bottom = bl[c] * (1 - u) + br[c] * u
        buf[o + c] = Math.round(top * (1 - v) + bottom * v)
      }
    }
  }
  return sharp(buf, { raw: { width: size, height: size, channels: 3 } }).png().toBuffer()
}

// Windows / Electron icons (rounded corners to match the desktop icon style)
await fs.promises.writeFile(path.join(out, 'icon.png'), await roundedIcon(lightSource, 512, false))
await fs.promises.writeFile(path.join(out, 'icon-dark.png'), await roundedIcon(darkSource, 512, false))
const icoSizes = [16, 24, 32, 48, 64, 128, 256]
for (const [name, src] of [['icon.ico', lightSource], ['icon-dark.ico', darkSource]]) {
  const pngs = await Promise.all(icoSizes.map((size) => roundedIcon(src, size, false)))
  await fs.promises.writeFile(path.join(out, name), await pngToIco(pngs))
}

// Tray icon: transparent logo extracted from the light icon
await fs.promises.writeFile(
  path.join(out, 'tray.png'),
  await sharp(lightLogo).resize(32, 32, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer()
)

// Android launcher icons (light + night)
const densities = [
  ['mdpi', 48, 108],
  ['hdpi', 72, 162],
  ['xhdpi', 96, 216],
  ['xxhdpi', 144, 324],
  ['xxxhdpi', 192, 432]
]
for (const [density, legacySize, adaptiveSize] of densities) {
  for (const [dir, src, logo] of [
    [`mipmap-${density}`, lightSource, lightLogo],
    [`mipmap-night-${density}`, darkSource, darkLogo]
  ]) {
    const targetDir = path.join(res, dir)
    fs.mkdirSync(targetDir, { recursive: true })
    await fs.promises.writeFile(path.join(targetDir, 'ic_launcher.png'), await roundedIcon(src, legacySize, false))
    await fs.promises.writeFile(path.join(targetDir, 'ic_launcher_round.png'), await roundedIcon(src, legacySize, true))
    await fs.promises.writeFile(path.join(targetDir, 'ic_launcher_foreground.png'), await adaptiveForeground(logo, adaptiveSize))
    await fs.promises.writeFile(path.join(targetDir, 'ic_launcher_background.png'), await adaptiveBackground(src, adaptiveSize))
  }
}

const adaptiveXml = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@mipmap/ic_launcher_background"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
`
for (const dir of ['mipmap-anydpi-v26', 'mipmap-night-anydpi-v26']) {
  const targetDir = path.join(res, dir)
  fs.mkdirSync(targetDir, { recursive: true })
  await fs.promises.writeFile(path.join(targetDir, 'ic_launcher.xml'), adaptiveXml)
  await fs.promises.writeFile(path.join(targetDir, 'ic_launcher_round.xml'), adaptiveXml)
}

// Fallback background colors (used by older launchers / splash)
fs.mkdirSync(path.join(res, 'values'), { recursive: true })
fs.mkdirSync(path.join(res, 'values-night'), { recursive: true })
fs.writeFileSync(path.join(res, 'values', 'ic_launcher_background.xml'), `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#F5FDF7</color>
</resources>
`)
fs.writeFileSync(path.join(res, 'values-night', 'ic_launcher_background.xml'), `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#0C2A1F</color>
</resources>
`)

// Splash screens: dark app background with the new dark icon
const splashFiles = []
for (const entry of fs.readdirSync(res, { withFileTypes: true })) {
  if (!entry.isDirectory() || !entry.name.startsWith('drawable')) continue
  const dir = path.join(res, entry.name)
  for (const file of fs.readdirSync(dir)) {
    if (file === 'splash.png') splashFiles.push(path.join(dir, file))
  }
}
for (const file of splashFiles) {
  const meta = await sharp(file).metadata()
  const w = meta.width
  const h = meta.height
  const iconSize = Math.round(Math.min(w, h) * (w === h ? 0.42 : 0.28))
  const icon = await roundedIcon(darkSource, iconSize, false)
  const canvas = await sharp({ create: { width: w, height: h, channels: 4, background: { r: 8, g: 11, b: 16, alpha: 1 } } })
    .composite([{ input: icon, gravity: 'center' }])
    .png()
    .toBuffer()
  await fs.promises.writeFile(file, canvas)
}

// Notification / media control icons
const thumb = (body) => `
<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
  <g fill="#ffffff">${body}</g>
</svg>`
const thumbs = {
  'thumb-play.png': thumb('<path d="M10 6.5 L25 16 L10 25.5 Z"/>'),
  'thumb-pause.png': thumb('<rect x="8" y="6" width="6" height="20" rx="1.5"/><rect x="18" y="6" width="6" height="20" rx="1.5"/>'),
  'thumb-prev.png': thumb('<rect x="6" y="6" width="3.5" height="20" rx="1.2"/><path d="M26 6.5 L11 16 L26 25.5 Z"/>'),
  'thumb-next.png': thumb('<rect x="22.5" y="6" width="3.5" height="20" rx="1.2"/><path d="M6 6.5 L21 16 L6 25.5 Z"/>')
}
for (const [name, svg] of Object.entries(thumbs)) {
  await fs.promises.writeFile(path.join(out, name), await sharp(Buffer.from(svg)).resize(16, 16).png().toBuffer())
}
console.log('icons generated:', fs.readdirSync(out).join(', '))
