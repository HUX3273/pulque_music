import { useMemo, useRef, useState } from 'react'
import { Check, Image as ImageIcon, RotateCcw, Upload } from 'lucide-react'
import type { Track } from '@shared/types'
import { toast } from '@/store/toast'
import { cn } from '@/lib/utils'
import { Cover } from './Cover'

interface PlaylistCoverPickerProps {
  cover: string | null | undefined
  tracks: Track[]
  onChange: (cover: string | null) => void
}

async function fileToCoverDataUrl(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('请选择图片文件（JPG / PNG / WebP）')
  if (file.size > 12 * 1024 * 1024) throw new Error('图片过大，请选择 12MB 以内的图片')
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('图片读取失败'))
      img.src = url
    })
    const size = 512
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('当前环境不支持图片处理')
    const side = Math.min(img.naturalWidth, img.naturalHeight)
    const sx = (img.naturalWidth - side) / 2
    const sy = (img.naturalHeight - side) / 2
    ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size)
    return canvas.toDataURL('image/jpeg', 0.82)
  } finally {
    URL.revokeObjectURL(url)
  }
}

export function PlaylistCoverPicker({ cover, tracks, onChange }: PlaylistCoverPickerProps) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [busy, setBusy] = useState(false)
  const [showTrackCovers, setShowTrackCovers] = useState(false)

  const trackCovers = useMemo(() => {
    const seen = new Set<string>()
    const list: string[] = []
    for (const t of tracks) {
      const pic = t.pic
      if (!pic || !/^https?:\/\//i.test(pic) || pic.includes('localhost')) continue
      if (seen.has(pic)) continue
      seen.add(pic)
      list.push(pic)
      if (list.length >= 12) break
    }
    return list
  }, [tracks])

  const onFile = async (file: File | undefined) => {
    if (!file) return
    setBusy(true)
    try {
      const dataUrl = await fileToCoverDataUrl(file)
      onChange(dataUrl)
      toast.success('封面已更新', '保存歌单后会随歌单一起加密同步到云端')
    } catch (err: any) {
      toast.error('设置封面失败', String(err?.message || err))
    } finally {
      setBusy(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  return (
    <div className="cover-picker">
      <div className="cover-picker-preview">
        <Cover src={cover} seed="playlist-cover" size={96} radius={16} />
      </div>
      <div className="cover-picker-main">
        <div className="cover-picker-actions">
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => inputRef.current?.click()} disabled={busy}>
            <Upload size={15} />
            {busy ? '处理中…' : '上传封面'}
          </button>
          <button
            type="button"
            className={cn('btn btn-secondary btn-sm', showTrackCovers && 'active')}
            onClick={() => setShowTrackCovers((v) => !v)}
            disabled={!trackCovers.length}
          >
            <ImageIcon size={15} />
            从歌曲封面选择
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onChange(null)} disabled={!cover}>
            <RotateCcw size={15} />
            恢复默认
          </button>
        </div>
        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          className="cover-picker-file"
          onChange={(e) => onFile(e.target.files?.[0]).catch(() => undefined)}
        />
        {showTrackCovers && trackCovers.length > 0 && (
          <div className="cover-picker-grid">
            {trackCovers.map((pic) => {
              const active = cover === pic
              return (
                <button
                  key={pic}
                  type="button"
                  className={cn('cover-picker-option', active && 'active')}
                  onClick={() => onChange(pic)}
                  title="使用这首歌曲的封面"
                >
                  <Cover src={pic} size={46} radius={9} />
                  {active && (
                    <span className="cover-picker-check">
                      <Check size={12} />
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        )}
        <div className="cover-picker-note">
          上传的图片会居中裁剪并压缩为 512×512 JPEG，随歌单一起端到端加密同步到云端；也可以直接选用歌单内歌曲的封面。
        </div>
      </div>
    </div>
  )
}
