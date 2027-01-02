import type { CSSProperties } from 'react'

interface IconProps {
  size?: number | string
  className?: string
  style?: CSSProperties
}

const base = (size: number | string | undefined, className?: string, style?: CSSProperties) => ({
  width: size ?? 24,
  height: size ?? 24,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  className,
  style
})

export function QqNote(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M9.5 17.5V6.8l7-1.6v10.4" />
      <ellipse cx="7.2" cy="17.7" rx="2.3" ry="1.9" fill="currentColor" stroke="none" />
      <ellipse cx="14.2" cy="15.8" rx="2.3" ry="1.9" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function QqNoteRing(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <circle cx="12" cy="12" r="10" />
      <path d="M10.4 16V8.6l4.6-1.1v7.2" strokeWidth="1.7" />
      <ellipse cx="9" cy="16.2" rx="1.7" ry="1.4" fill="currentColor" stroke="none" />
      <ellipse cx="13.6" cy="15" rx="1.7" ry="1.4" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function QqDownloadCircle(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 6.8v7.4" />
      <path d="M9 11.5l3 3 3-3" />
      <path d="M8.2 17.2h7.6" />
    </svg>
  )
}

export function QqCalendar(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <rect x="3.2" y="5" width="17.6" height="15.8" rx="3.4" />
      <path d="M8 3.2v3.6M16 3.2v3.6" />
      <text
        x="12"
        y="16.4"
        textAnchor="middle"
        fontSize="7.8"
        fontWeight="800"
        fill="currentColor"
        stroke="none"
        fontFamily="system-ui, sans-serif"
      >
        1
      </text>
    </svg>
  )
}

export function QqShirt(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M8.7 4.2L4 6.7l1.9 3.7 2.1-.9V20h8V9.5l2.1.9L20 6.7l-4.7-2.5c-.5 1.4-1.8 2.2-3.3 2.2s-2.8-.8-3.3-2.2Z" />
    </svg>
  )
}

export function QqMail(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <rect x="3" y="5.4" width="18" height="13.2" rx="2.6" />
      <path d="M4.2 7l7.8 5.8L19.8 7" />
    </svg>
  )
}

export function QqMenu(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M4 7h16M4 12h16M4 17h16" strokeWidth="2.2" />
    </svg>
  )
}

export function QqHeart({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path
        d="M12 20.2S4.6 15.7 4.6 10.3A4.2 4.2 0 0 1 12 7.8a4.2 4.2 0 0 1 7.4 2.5c0 5.4-7.4 9.9-7.4 9.9Z"
        fill={filled ? 'currentColor' : 'none'}
      />
    </svg>
  )
}

export function QqPlay(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M8.2 5.3v13.4L19 12 8.2 5.3Z" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function QqPause(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <rect x="7" y="5.2" width="3.6" height="13.6" rx="1.1" fill="currentColor" stroke="none" />
      <rect x="13.4" y="5.2" width="3.6" height="13.6" rx="1.1" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function QqQueue(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M4 7h10.5M4 12h8M4 17h6" strokeWidth="2" />
      <path d="M17 9.2v6.6" />
      <ellipse cx="15.3" cy="16.1" rx="1.8" ry="1.5" fill="currentColor" stroke="none" />
      <path d="M17 9.2l2.6-.6" />
    </svg>
  )
}

export function QqBag(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M5.4 8.2h13.2l1 11.2H4.4l1-11.2Z" />
      <path d="M8.6 9V7.4a3.4 3.4 0 0 1 6.8 0V9" />
    </svg>
  )
}

export function QqSearch(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <circle cx="10.8" cy="10.8" r="6.8" />
      <path d="M16 16l5 5" strokeWidth="2" />
    </svg>
  )
}

export function QqMore(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <circle cx="12" cy="5" r="1.6" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
      <circle cx="12" cy="19" r="1.6" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function QqClose(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M6 6l12 12M18 6L6 18" strokeWidth="2" />
    </svg>
  )
}

export function QqChevronLeft(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M14.5 5.5L8 12l6.5 6.5" strokeWidth="2" />
    </svg>
  )
}

export function QqChevronRight(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M9.5 5.5L16 12l-6.5 6.5" strokeWidth="2" />
    </svg>
  )
}

export function QqChevronDown(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M5.5 9.5L12 16l6.5-6.5" strokeWidth="2" />
    </svg>
  )
}

export function QqUser(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <circle cx="12" cy="8" r="4" />
      <path d="M4.5 20.2c1.2-4.1 4-6.2 7.5-6.2s6.3 2.1 7.5 6.2" />
    </svg>
  )
}

export function QqSettings(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  )
}

export function QqCamera(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M4 8.5h3l1.4-2h7.2L17 8.5h3v10.2H4V8.5Z" />
      <circle cx="12" cy="13.3" r="3.2" />
    </svg>
  )
}

export function QqPlus(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M12 5v14M5 12h14" strokeWidth="2" />
    </svg>
  )
}

export function QqImport(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M4 15.5v3.2A1.8 1.8 0 0 0 5.8 20.5h12.4a1.8 1.8 0 0 0 1.8-1.8v-3.2" />
      <path d="M12 4.5v10.2M8.4 11.2L12 14.8l3.6-3.6" />
    </svg>
  )
}

export function QqDownload(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M12 4.5v10.4M8 11.3l4 4 4-4M4.5 19.2h15" />
    </svg>
  )
}

export function QqComment(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M20 11.6c0 4-3.6 7.2-8 7.2-1 0-2-.2-2.9-.5L4.5 20l1.3-3.7A6.8 6.8 0 0 1 4 11.6c0-4 3.6-7.2 8-7.2s8 3.2 8 7.2Z" />
      <path d="M8.5 11.8h.01M12 11.8h.01M15.5 11.8h.01" strokeWidth="2.4" />
    </svg>
  )
}

export function QqMoon(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M20 14.2A8.4 8.4 0 0 1 9.8 4 8.6 8.6 0 1 0 20 14.2Z" />
    </svg>
  )
}

export function QqGauge(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M4.2 16.5a8.4 8.4 0 1 1 15.6 0" />
      <path d="M12 13.2l3.8-4.2" strokeWidth="2" />
      <circle cx="12" cy="13.6" r="1.5" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function QqLyrics(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M5 6.2h14M12 6.2v13M8.2 19.2h7.6" strokeWidth="1.9" />
    </svg>
  )
}

export function QqShare(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <circle cx="17.5" cy="6" r="2.4" />
      <circle cx="6.5" cy="12" r="2.4" />
      <circle cx="17.5" cy="18" r="2.4" />
      <path d="M8.7 10.8l6.6-3.6M8.7 13.2l6.6 3.6" />
    </svg>
  )
}

export function QqRepeat(props: IconProps & { one?: boolean }) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M5 9.5A3.5 3.5 0 0 1 8.5 6H18M15 3l3 3-3 3M19 14.5a3.5 3.5 0 0 1-3.5 3.5H6M9 21l-3-3 3-3" />
      {props.one ? <path d="M11.2 10.2l1.6-1v5.4" strokeWidth="1.6" /> : null}
    </svg>
  )
}

export function QqShuffle(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M4 7h2.6c3.8 0 5.2 10 9 10H20M4 17h2.6c1.2 0 2.2-1 3-2.2M14.2 9.2c.8-1.2 1.8-2.2 3.4-2.2H20" />
      <path d="M17.5 4.5L20 7l-2.5 2.5M17.5 14.5L20 17l-2.5 2.5" />
    </svg>
  )
}

export function QqPrev(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M7.2 6.2v11.6" strokeWidth="2.2" />
      <path d="M19 6.2L9.6 12 19 17.8V6.2Z" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function QqNext(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M16.8 6.2v11.6" strokeWidth="2.2" />
      <path d="M5 6.2l9.4 5.8L5 17.8V6.2Z" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function QqRefresh(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M19.2 9.2A8 8 0 0 0 5.5 7.4L4 9M4.8 14.8A8 8 0 0 0 18.5 16.6L20 15" />
      <path d="M4 5v4h4M20 19v-4h-4" />
    </svg>
  )
}

export function QqHeadphones(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M4.5 14v-2a7.5 7.5 0 0 1 15 0v2" />
      <rect x="3.5" y="13" width="3.6" height="6.4" rx="1.8" />
      <rect x="16.9" y="13" width="3.6" height="6.4" rx="1.8" />
    </svg>
  )
}

export function QqLeaf(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M20 4.5c-8.2.3-13 4.2-13 9.6 0 2.5 1.7 4.4 4.2 4.4 5.2 0 8.5-5.3 8.8-14Z" fill="currentColor" stroke="none" />
      <path d="M4.5 20c2.2-4.6 5.6-7.5 10.2-9.2" stroke="currentColor" strokeWidth="1.4" fill="none" />
    </svg>
  )
}

export function QqHistory(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M4.2 12a7.8 7.8 0 1 0 2.3-5.5L4 9" />
      <path d="M4 4.8V9h4.2M12 7.6V12l3 1.8" />
    </svg>
  )
}

export function QqFlame(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M12.4 3.5c.5 3.3-2.8 4.7-2.8 8.1 0 1.4.9 2.4 2 2.4 1.5 0 2.3-1.2 2.1-2.8 2 1.4 3.3 3.2 3.3 5.2 0 2.8-2.2 4.6-5 4.6s-5.3-2-5.3-5.3c0-4.8 4.3-7 5.7-12.2Z" />
    </svg>
  )
}

export function QqHome(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M4 10.6L12 4l8 6.6V20a1 1 0 0 1-1 1h-4.6v-6.2H9.6V21H5a1 1 0 0 1-1-1v-9.4Z" />
    </svg>
  )
}

export function QqAi(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M12 3.6l1.6 4.5 4.5 1.6-4.5 1.6L12 15.8l-1.6-4.5-4.5-1.6 4.5-1.6L12 3.6Z" fill="currentColor" stroke="none" />
      <path d="M18.2 14.4l.8 2.1 2.1.8-2.1.8-.8 2.1-.8-2.1-2.1-.8 2.1-.8.8-2.1Z" fill="currentColor" stroke="none" />
      <path d="M6 15.2l.6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6.6-1.6Z" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function QqFilter(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M3.8 5.2h16.4l-6.2 7.4v5.6l-4 2v-7.6L3.8 5.2Z" />
    </svg>
  )
}

export function QqSort(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M7.5 4.5v15M4.5 7.5l3-3 3 3M16.5 19.5v-15M13.5 16.5l3 3 3-3" />
    </svg>
  )
}

export function QqCheckList(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M4.2 6.6l1.5 1.5 2.6-2.8M4.2 12l1.5 1.5 2.6-2.8M4.2 17.4l1.5 1.5 2.6-2.8M11 6.4h8.8M11 12h8.8M11 17.6h8.8" />
    </svg>
  )
}

export function QqAddPlaylist(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M4 7.2h10.4M4 12h8.2M4 16.8h6.2M17 10.4v8M13 14.4h8" strokeWidth="1.9" />
    </svg>
  )
}

export function QqBell(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M6.4 16.8V11a5.6 5.6 0 0 1 11.2 0v5.8l1.6 2H4.8l1.6-2Z" />
      <path d="M10.2 20.2a2 2 0 0 0 3.6 0" />
    </svg>
  )
}

export function QqTarget(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <circle cx="12" cy="12" r="7" />
      <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" />
      <path d="M12 2.6v3.2M12 18.2v3.2M2.6 12h3.2M18.2 12h3.2" />
    </svg>
  )
}

export function QqStack(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M12 3.4L21 8l-9 4.6L3 8l9-4.6Z" />
      <path d="M3.6 12.2L12 16.5l8.4-4.3M3.6 16.2L12 20.5l8.4-4.3" />
    </svg>
  )
}

export function QqEye(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M2.8 12s3.4-6 9.2-6 9.2 6 9.2 6-3.4 6-9.2 6-9.2-6-9.2-6Z" />
      <circle cx="12" cy="12" r="2.6" />
    </svg>
  )
}

export function QqDiamond(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M7.2 4.2h9.6l3.6 5.2L12 20.2 3.6 9.4l3.6-5.2Z" />
      <path d="M3.6 9.4h16.8M9.6 4.4l2.4 15.6 2.4-15.6" />
    </svg>
  )
}

export function QqPauseBars(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M8.2 5.5v13M15.8 5.5v13" strokeWidth="2.6" />
    </svg>
  )
}

export function QqList(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M8.5 6.2h11.5M8.5 12h11.5M8.5 17.8h11.5" />
      <circle cx="4.2" cy="6.2" r="1.3" fill="currentColor" stroke="none" />
      <circle cx="4.2" cy="12" r="1.3" fill="currentColor" stroke="none" />
      <circle cx="4.2" cy="17.8" r="1.3" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function QqCloud(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M7.2 18.2h9.6a4.2 4.2 0 0 0 .7-8.3A6 6 0 0 0 6 9.2a4.5 4.5 0 0 0 1.2 9Z" />
    </svg>
  )
}

/** 自建云端曲库上传：云朵 + 向上箭头（仅管理员手动上传入口） */
export function QqCloudUpload(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M7.4 17.8h9.2a4 4 0 0 0 .8-7.9A5.8 5.8 0 0 0 6.1 9a4.5 4.5 0 0 0 1.3 8.8Z" />
      <path d="M12 15.4V9.6" strokeWidth="1.9" />
      <path d="M9.4 12l2.6-2.6L14.6 12" strokeWidth="1.9" />
    </svg>
  )
}

/** 自建云端音源标识：云朵内带对勾，用于歌曲列表徽标/已上传状态 */
export function QqCloudCheck(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M7.4 18h9.2a4.1 4.1 0 0 0 .7-8.1A5.8 5.8 0 0 0 6.1 9.2a4.5 4.5 0 0 0 1.3 8.8Z" />
      <path d="M9.3 12.7l1.9 1.9 3.5-3.9" strokeWidth="1.85" />
    </svg>
  )
}

/** 自建云端曲库同步：云朵下方双向刷新箭头，用于管理面板刷新/同步状态 */
export function QqCloudSync(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M7.2 14.8h8.9a3.5 3.5 0 0 0 .7-6.9A5.1 5.1 0 0 0 6.7 7.3a3.9 3.9 0 0 0 .5 7.5Z" />
      <path d="M9.4 18.4a4.4 4.4 0 0 0 5.6 0" strokeWidth="1.75" />
      <path d="M14.3 18.2l.9.4-.2-.9" strokeWidth="1.65" />
    </svg>
  )
}

/** 云端缓存占用：三层圆柱数据库 + 清空横线 */
export function QqCloudCache(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <ellipse cx="12" cy="6.4" rx="6.2" ry="2.7" />
      <path d="M5.8 6.4v5c0 1.5 2.8 2.7 6.2 2.7s6.2-1.2 6.2-2.7v-5" />
      <path d="M5.8 11.4v5c0 1.5 2.8 2.7 6.2 2.7 1.1 0 2.1-.1 3-.3" />
      <path d="M15.2 19.2h5.2" strokeWidth="1.85" />
    </svg>
  )
}

export function QqFolder(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M3.4 7.4a2 2 0 0 1 2-2h4.2l2 2.4h7a2 2 0 0 1 2 2v8.4a2 2 0 0 1-2 2H5.4a2 2 0 0 1-2-2V7.4Z" />
      <path d="M9.6 14.2h4.8M12 11.8v4.8" strokeWidth="1.7" />
    </svg>
  )
}

export function QqTrash(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M4.5 7h15M9.5 7V4.8h5V7M6.8 7l.9 12.2h8.6L17.2 7M10 10.5v5.5M14 10.5v5.5" />
    </svg>
  )
}

/** 播放页操作栏音效/桌面歌词波形图标（连续起伏曲线） */
/** 播放页声音/桌面歌词开关图标（连续波浪，与参考图一致） */
export function QqSoundWave(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M3.6 16.6c1.6 0 1.8-1.4 2.1-2.8.3-1.3.9-2.4 1.8-2.4 1.1 0 1.3 1.5 1.5 3 .2 1.4.6 2.4 1.5 2.4 1 0 1.2-1.8 1.3-4.1.2-2.9.7-6.2 1.9-6.2 1.4 0 1.7 3.3 1.8 6.2.1 2.3.4 4.1 1.4 4.1.9 0 1.3-1 1.5-2.4.2-1.4.5-3 1.4-3 1 0 1.5 1.3 1.8 2.6" strokeWidth="1.8" />
    </svg>
  )
}

/** 桌面歌词开关（旧波浪图标保留兼容，造型与声音波形一致） */
export function QqWave(props: IconProps) {
  return <QqSoundWave {...props} />
}

/** 已下载完成：下箭头 + 弧形托 + 右下角小圆勾 */
export function QqDownloadDone(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M11.2 4.6v9.2M7.8 10.6l3.4 3.4 3.4-3.4" strokeWidth="1.8" />
      <path d="M4.2 16.2c.5 1.9 2.5 3.1 5.1 3.1 1.2 0 2.3-.2 3.2-.6" strokeWidth="1.8" />
      <circle cx="17.6" cy="17.1" r="3.1" fill="currentColor" stroke="none" />
      <path d="M16.3 17.1l.9.9 1.7-1.8" strokeWidth="1.5" style={{ stroke: 'var(--player-bg-deep, #2f6152)' }} />
    </svg>
  )
}

/** 操作栏评论气泡（空轮廓，无三点） */
export function QqCommentBubble(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M20 11.3c0 4-3.6 7.2-8 7.2-1 0-2-.2-2.8-.5L4.8 19.7l1.3-3.5A6.8 6.8 0 0 1 4 11.3c0-4 3.6-7.2 8-7.2s8 3.2 8 7.2Z" strokeWidth="1.3" />
    </svg>
  )
}

/** 播放页评论右侧「更多」：两枚竖点 */
export function QqMore2(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <circle cx="12" cy="8.2" r="1.65" fill="currentColor" stroke="none" />
      <circle cx="12" cy="15.8" r="1.65" fill="currentColor" stroke="none" />
    </svg>
  )
}

/** 歌词页 Dock 评论气泡（气泡轮廓内嵌「弹」字） */
export function QqCommentDan(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M21.4 11.4c0 4.3-4.1 7.8-9 7.8-1.1 0-2.2-.2-3.2-.5l-6 2.1 1.7-4.2a7.4 7.4 0 0 1-2.5-5.2c0-4.3 4.1-7.8 9-7.8s10 3.5 10 7.8Z" strokeWidth="1.35" />
      <text x="12.4" y="14.9" textAnchor="middle" fontSize="8.8" fontWeight="500" fill="currentColor" stroke="none" fontFamily="system-ui, -apple-system, 'PingFang SC', sans-serif">弹</text>
    </svg>
  )
}

/** 歌词页 Dock 队列：圆角方框 + 两横线 + 右下四角星 */
export function QqQueueBoxSparkle(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M10.8 3.6H8.2a4.6 4.6 0 0 0-4.6 4.6v7.6a4.6 4.6 0 0 0 4.6 4.6h4.9" strokeWidth="1.45" />
      <path d="M20.4 11.2V8.2a4.6 4.6 0 0 0-4.6-4.6" strokeWidth="1.45" />
      <path d="M7.6 8.9h6.8M7.6 12.7h4.8" strokeWidth="1.45" />
      <path d="M17.3 12.9l1.05 2.65 2.65 1.05-2.65 1.05-1.05 2.65-1.05-2.65-2.65-1.05 2.65-1.05 1.05-2.65Z" fill="currentColor" stroke="none" />
    </svg>
  )
}

/** 不喜欢（带斜线的心） */
export function QqHeartOff(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M12 20.2S4.6 15.7 4.6 10.3A4.2 4.2 0 0 1 12 7.8a4.2 4.2 0 0 1 7.4 2.5c0 5.4-7.4 9.9-7.4 9.9Z" />
      <path d="M5 4.8l14 14.4" strokeWidth="1.8" />
    </svg>
  )
}

/** 歌词页右上角 2x2 圆角网格（歌曲信息/更多） */
export function QqGrid(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <rect x="4.2" y="4.2" width="6.2" height="6.2" rx="2.1" fill="currentColor" stroke="none" />
      <rect x="13.6" y="4.2" width="6.2" height="6.2" rx="2.1" fill="currentColor" stroke="none" />
      <rect x="4.2" y="13.6" width="6.2" height="6.2" rx="2.1" fill="currentColor" stroke="none" />
      <rect x="13.6" y="13.6" width="6.2" height="6.2" rx="2.1" fill="currentColor" stroke="none" />
    </svg>
  )
}

/** 右上角分享/外跳图标（圆角方框 + 右上箭头） */
export function QqShareOut(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M13.2 5.4h5.4v5.4M18.3 5.7l-6.4 6.4" strokeWidth="2" />
      <path d="M10.2 6.4H6.6a2 2 0 0 0-2 2v8.9a2 2 0 0 0 2 2h8.9a2 2 0 0 0 2-2v-3.4" />
    </svg>
  )
}

/** 手动换源：环形双箭头围绕音符，表达切换歌曲音源 */
export function QqSwitchSource(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M4.4 10.2a7.9 7.9 0 0 1 13.9-3.5" strokeWidth="1.65" />
      <path d="M18.7 3.7v3.4h-3.4" strokeWidth="1.65" />
      <path d="M19.6 13.8a7.9 7.9 0 0 1-13.9 3.5" strokeWidth="1.65" />
      <path d="M5.3 20.3v-3.4h3.4" strokeWidth="1.65" />
      <path d="M12.4 15V8.9l2.7-.8" strokeWidth="1.55" />
      <ellipse cx="10.7" cy="15.1" rx="1.9" ry="1.55" fill="currentColor" stroke="none" />
    </svg>
  )
}

/** 桌面歌词：悬浮屏幕内显示两行歌词 */
export function QqDesktopLyric(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <rect x="3.4" y="4.4" width="17.2" height="12.2" rx="2.4" strokeWidth="1.65" />
      <path d="M9.2 20h5.6M12 16.6V20" strokeWidth="1.65" />
      <path d="M6.9 8.4h5.4M6.9 11.7h8.6" strokeWidth="1.65" />
    </svg>
  )
}

/** 歌词页底部播放队列入口（列表 + 星光） */
export function QqQueueSparkle(props: IconProps) {
  return (
    <svg {...base(props.size, props.className, props.style)}>
      <path d="M4.6 6.4h12.2M4.6 12h9.2M4.6 17.6h7.4" strokeWidth="2" />
      <path
        d="M17.4 11.2l.9 2.2 2.2.9-2.2.9-.9 2.2-.9-2.2-2.2-.9 2.2-.9.9-2.2Z"
        fill="currentColor"
        stroke="none"
      />
    </svg>
  )
}
