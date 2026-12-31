import { useState, type MouseEvent, type ReactNode } from 'react'
import { Heart, MessageCircle } from 'lucide-react'
import { cn, formatCount } from '@/lib/utils'

/**
 * 社交操作按钮（评论 / 收藏）移动端统一实现。
 * 刷歌页、播放页封面页、歌词页等所有带数量的评论/收藏入口必须复用本组件，
 * 保证图标、数量格式、角标位置与点击弹跳动效一致。
 */

export function socialCountLabel(count?: number | string | null): string {
  const value = Number(count || 0)
  return Number.isFinite(value) && value > 0 ? formatCount(value) : ''
}

/** 读取歌曲收藏/热度数量（与刷歌页保持同一数据源）。 */
export function trackFavoriteCount(track: { popularity?: number } | null | undefined): number {
  const value = Number(track?.popularity || 0)
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

interface CommonActionProps {
  className?: string
  iconClassName?: string
  badgeClassName?: string
  label?: string
  title?: string
  tabIndex?: number
  disabled?: boolean
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void
}

export interface CommentActionButtonProps extends CommonActionProps {
  count?: number | string | null
  /** 可覆盖自动格式化的角标文本 */
  badgeText?: string
  size?: number
  strokeWidth?: number
  /** 自定义图标节点（播放页/歌词页气泡等）；传入后不再渲染默认 Lucide 评论图标 */
  icon?: ReactNode
}

export function CommentActionButton({
  count,
  badgeText,
  size = 24,
  strokeWidth = 1.8,
  icon,
  className,
  iconClassName,
  badgeClassName,
  label = '评论',
  title,
  tabIndex,
  disabled,
  onClick
}: CommentActionButtonProps) {
  const text = badgeText ?? socialCountLabel(count)
  return (
    <button
      type="button"
      className={cn('social-action-btn', 'social-comment-btn', className)}
      onClick={onClick}
      aria-label={label}
      title={title ?? label}
      tabIndex={tabIndex}
      disabled={disabled}
    >
      {icon ?? <MessageCircle className={iconClassName} size={size} strokeWidth={strokeWidth} aria-hidden="true" />}
      {text ? <em className={cn('social-count-badge', badgeClassName)}>{text}</em> : null}
    </button>
  )
}

export interface FavoriteActionButtonProps extends CommonActionProps {
  filled?: boolean
  count?: number | string | null
  size?: number
  strokeWidth?: number
}

export function FavoriteActionButton({
  filled = false,
  count,
  size = 28,
  strokeWidth = 1.9,
  className,
  iconClassName,
  badgeClassName,
  label,
  title,
  tabIndex,
  disabled,
  onClick
}: FavoriteActionButtonProps) {
  const [pulse, setPulse] = useState(0)
  const text = socialCountLabel(count)
  const textLabel = label ?? (filled ? '取消喜欢' : '喜欢')
  return (
    <button
      type="button"
      className={cn('social-action-btn', 'social-favorite-btn', filled && 'active', className)}
      onClick={(e) => {
        setPulse((n) => n + 1)
        onClick?.(e)
      }}
      aria-label={textLabel}
      aria-pressed={filled}
      title={title ?? textLabel}
      tabIndex={tabIndex}
      disabled={disabled}
    >
      <Heart
        key={pulse}
        className={cn(iconClassName, pulse > 0 && 'social-heart-pop')}
        size={size}
        strokeWidth={strokeWidth}
        fill={filled ? 'currentColor' : 'none'}
        aria-hidden="true"
      />
      {text ? <em className={cn('social-count-badge', badgeClassName)}>{text}</em> : null}
    </button>
  )
}
