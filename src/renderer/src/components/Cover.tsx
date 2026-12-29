import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { Music2 } from 'lucide-react'
import { cn, gradientFor } from '@/lib/utils'

interface CoverProps {
  src?: string | null
  alt?: string
  seed?: string
  size?: number | string
  radius?: number | string
  className?: string
  iconSize?: number
  children?: ReactNode
  style?: CSSProperties
}

export function Cover({
  src,
  alt = '',
  seed = '',
  size,
  radius,
  className,
  iconSize,
  children,
  style
}: CoverProps) {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    setFailed(false)
  }, [src])
  const showImage = Boolean(src) && !failed
  const numericSize = typeof size === 'number' ? size : undefined
  const fallbackIcon = iconSize ?? (numericSize ? Math.max(14, Math.round(numericSize * 0.34)) : 22)
  return (
    <div
      className={cn('cover', className)}
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        background: showImage ? undefined : gradientFor(seed || alt || 'pulque'),
        ...style
      }}
    >
      {showImage ? (
        <img
          src={src as string}
          alt={alt}
          loading="lazy"
          draggable={false}
          onError={() => setFailed(true)}
        />
      ) : (
        <div className="cover-fallback">
          <Music2 size={fallbackIcon} strokeWidth={1.6} />
        </div>
      )}
      {children}
    </div>
  )
}
