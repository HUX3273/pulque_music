import { createPortal } from 'react-dom'
import { QqTarget } from './QqIcons'

export function LocatePlayingButton({ onClick }: { onClick: () => void }) {
  return createPortal(
    <button type="button" className="qq-locate-btn" onClick={onClick} aria-label="定位正在播放" title="定位正在播放">
      <QqTarget size={24} />
    </button>,
    document.body
  )
}
