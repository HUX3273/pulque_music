import type { Settings } from '@shared/types'

export function applyAppearance(settings: Pick<Settings, 'theme' | 'accent' | 'reduceMotion'>): void {
  const root = document.documentElement
  root.dataset.theme = settings.theme || 'dark'
  root.dataset.accent = settings.accent || 'jade'
  root.dataset.reduceMotion = settings.reduceMotion ? 'true' : 'false'
}
