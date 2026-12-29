export function isMobileApp(): boolean {
  return typeof window !== 'undefined' && (window as any).puque?.platform === 'android'
}
