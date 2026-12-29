export function isMobileApp(): boolean {
  return typeof window !== 'undefined' && (window as any).pulque?.platform === 'android'
}
