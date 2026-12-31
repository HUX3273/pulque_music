/// <reference types="vite/client" />
import type { PulqueApi } from '../../preload'

declare global {
  interface Window {
    pulque: PulqueApi
  }
  /** 移动端构建期注入的真实版本号/版本码（见 vite.mobile.config.ts） */
  const __APP_VERSION__: string
  const __APP_VERSION_CODE__: number
}

export {}
