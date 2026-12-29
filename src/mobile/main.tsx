import { installMobileShim } from './shim'

installMobileShim()

import('../renderer/src/main').catch((err) => {
  console.error('Mobile boot failed', err)
  const root = document.getElementById('root')
  if (root) {
    root.innerHTML = `<div style="padding:40px 24px;color:#fff;font-family:sans-serif;text-align:center"><h2>PQ音乐启动失败</h2><p style="color:#9aa7b4">${String(err?.message || err)}</p></div>`
  }
})
