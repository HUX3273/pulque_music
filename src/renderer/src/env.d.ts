/// <reference types="vite/client" />
import type { PuqueApi } from '../../preload'

declare global {
  interface Window {
    puque: PuqueApi
  }
}

export {}
