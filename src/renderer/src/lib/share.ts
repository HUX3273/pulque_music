export async function shareText(title: string, text: string): Promise<'shared' | 'copied' | 'failed'> {
  const share = (window.pulque.app as any)?.share
  if (typeof share === 'function') {
    try {
      const ok = await share({ title, text, dialogTitle: title })
      if (ok) return 'shared'
    } catch {
      // fall through to clipboard
    }
  }
  try {
    await navigator.clipboard.writeText(text)
    return 'copied'
  } catch {
    return 'failed'
  }
}
