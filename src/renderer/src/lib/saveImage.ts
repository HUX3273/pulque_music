/**
 * 保存图片到设备：安卓走原生 MediaStore（Pictures/PQ音乐），桌面端走浏览器下载。
 * 返回保存位置描述（用于 toast 提示）。
 */
export async function saveImageToDevice(pic: string, fileName: string): Promise<string> {
  if (!pic) throw new Error('没有可保存的图片')
  const safeName = (fileName || 'image').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)
  const nativeSave = (window.pulque.app as any)?.saveImage
  if (typeof nativeSave === 'function') {
    const payload: any = { fileName: safeName }
    if (pic.startsWith('data:')) {
      payload.base64 = pic
      payload.mime = pic.slice(5, pic.indexOf(';')) || 'image/jpeg'
    } else if (pic.includes('/_capacitor_file_/')) {
      const raw = decodeURIComponent((pic.split('/_capacitor_file_/')[1] || '').split('?')[0])
      payload.filePath = raw.startsWith('/') ? raw : `/${raw}`
    } else if (pic.startsWith('file://')) {
      payload.filePath = decodeURIComponent(pic.replace('file://', ''))
    } else {
      payload.url = pic
    }
    const res = await nativeSave(payload)
    return res?.path || 'Pictures/PQ音乐'
  }
  const link = document.createElement('a')
  link.href = pic
  link.download = `${safeName}.jpg`
  link.target = '_blank'
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
  return safeName
}
