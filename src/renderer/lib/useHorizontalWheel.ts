export interface ScrollBoxState {
  scrollLeft: number
  scrollWidth: number
  clientWidth: number
}

export interface WheelDelta {
  deltaX: number
  deltaY: number
}

/**
 * Pure decision: given a scroll container's current geometry and a wheel
 * event's delta, how much (if any) should be added to scrollLeft? Returns
 * null when the event should be left alone entirely (no horizontal overflow,
 * already at the edge in that direction, or the input was already a
 * horizontal trackpad swipe that the browser handles natively).
 *
 * Retained pure regression reference for historical wheel routing.
 */
export function computeWheelRedirect(box: ScrollBoxState, wheel: WheelDelta): number | null {
  // Trackpad horizontal swipes already move deltaX natively — nothing to do.
  if (Math.abs(wheel.deltaX) >= Math.abs(wheel.deltaY)) return null
  const hasOverflow = box.scrollWidth > box.clientWidth + 1
  if (!hasOverflow) return null
  const goingRight = wheel.deltaY > 0
  const canMove = goingRight
    ? box.scrollLeft < box.scrollWidth - box.clientWidth - 1
    : box.scrollLeft > 1
  if (!canMove) return null
  return wheel.deltaY
}
