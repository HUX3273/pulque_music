export interface CoverRect {
  left: number
  top: number
  width: number
  height: number
}

let fromRect: CoverRect | null = null

export function setCoverTransitionFrom(rect: CoverRect | DOMRect | null): void {
  fromRect = rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null
}

export function takeCoverTransitionFrom(): CoverRect | null {
  const rect = fromRect
  fromRect = null
  return rect
}
