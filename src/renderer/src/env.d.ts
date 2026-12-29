/// <reference types="vite/client" />
import type { PulqueApi } from '../../preload'

declare global {
  interface Window {
    pulque: PulqueApi
  }
}

export {}
