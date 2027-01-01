import { useEffect, useRef } from 'react'
import { cn } from '@/lib/utils'
import { QqLoading } from './QqLoading'

interface InfiniteScrollTriggerProps {
  hasMore: boolean
  loading?: boolean
  onLoadMore: () => void
  root?: { current: HTMLElement | null }
  endText?: string
  className?: string
}

export function InfiniteScrollTrigger({
  hasMore,
  loading = false,
  onLoadMore,
  root,
  endText,
  className
}: InfiniteScrollTriggerProps) {
  const ref = useRef<HTMLDivElement | null>(null)
  const callbackRef = useRef(onLoadMore)
  callbackRef.current = onLoadMore

  useEffect(() => {
    if (!hasMore || loading) return
    const el = ref.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) callbackRef.current()
      },
      { root: root?.current || null, rootMargin: '280px 0px', threshold: 0.01 }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasMore, loading, root])

  if (!hasMore && !loading) {
    if (!endText) return null
    return <div className={cn('infinite-scroll-trigger end', className)}>{endText}</div>
  }

  return (
    <div ref={ref} className={cn('infinite-scroll-trigger', loading && 'loading', className)}>
      {loading ? (
        <QqLoading compact label="正在加载更多…" />
      ) : (
        <span className="infinite-scroll-sentinel" aria-hidden="true" />
      )}
    </div>
  )
}
