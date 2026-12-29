import logo from '@/assets/logo.png'

export function Logo({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <img
      src={logo}
      width={size}
      height={size}
      className={className}
      alt="谱雀音乐"
      draggable={false}
      style={{ flexShrink: 0, display: 'block', borderRadius: Math.round(size * 0.22) }}
    />
  )
}
