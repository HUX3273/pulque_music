import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// 构建期注入真实版本号：原生桥偶发未就绪时，界面也不再回退到写死的旧版本
function readBuildVersion(): { version: string; versionCode: number } {
  let version = '0.0.0'
  let versionCode = 0
  try {
    const pkg = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8'))
    if (pkg?.version) version = String(pkg.version)
  } catch {
    /* keep default */
  }
  try {
    const gradle = readFileSync(resolve(__dirname, 'android/app/build.gradle'), 'utf8')
    const nameMatch = gradle.match(/versionName\s+["']([^"']+)["']/)
    const codeMatch = gradle.match(/versionCode\s+(\d+)/)
    if (nameMatch?.[1]) version = nameMatch[1]
    if (codeMatch?.[1]) versionCode = Number(codeMatch[1]) || 0
  } catch {
    /* keep default */
  }
  return { version, versionCode }
}

const buildVersion = readBuildVersion()

export default defineConfig({
  root: resolve(__dirname, 'src/mobile'),
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(buildVersion.version),
    __APP_VERSION_CODE__: JSON.stringify(buildVersion.versionCode)
  },
  plugins: [react()],
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src/renderer/src'),
      '@shared': resolve(__dirname, 'src/shared'),
      '@mobile': resolve(__dirname, 'src/mobile')
    }
  },
  build: {
    outDir: resolve(__dirname, 'dist-mobile'),
    emptyOutDir: true,
    target: 'es2020',
    rollupOptions: {
      input: resolve(__dirname, 'src/mobile/index.html')
    }
  }
})
