import { describe, it, expect } from 'vitest'
import { computeWheelRedirect, type ScrollBoxState } from './useHorizontalWheel'

/**
 * Simulates a chip row with N chips of a fixed width, exactly the scenario
 * from the real bug report: a root folder with 100+ subfolders where only the
 * ones that fit on screen were reachable because a plain mouse wheel does
 * nothing on an overflow-x-auto row.
 */
function chipRowScrollWidth(chipCount: number, chipWidth = 90): number {
  return chipCount * chipWidth
}

describe('computeWheelRedirect', () => {
  const CLIENT_WIDTH = 900 // fits ~10 chips at a time

  it('does nothing when the row has no overflow at all (few chips)', () => {
    const box: ScrollBoxState = { scrollLeft: 0, scrollWidth: chipRowScrollWidth(5), clientWidth: CLIENT_WIDTH }
    expect(computeWheelRedirect(box, { deltaX: 0, deltaY: 100 })).toBeNull()
  })

  it('redirects a vertical wheel to horizontal scroll when 100 chips overflow the row', () => {
    const scrollWidth = chipRowScrollWidth(100)
    const box: ScrollBoxState = { scrollLeft: 0, scrollWidth, clientWidth: CLIENT_WIDTH }
    const redirect = computeWheelRedirect(box, { deltaX: 0, deltaY: 120 })
    expect(redirect).toBe(120)
  })

  it('lets the user reach the LAST chip of a 100-chip row by repeated wheel scrolling', () => {
    const scrollWidth = chipRowScrollWidth(100)
    let scrollLeft = 0
    const maxScrollLeft = scrollWidth - CLIENT_WIDTH
    // Simulate ~60 wheel notches of 150px each — comfortably more than needed.
    for (let i = 0; i < 60 && scrollLeft < maxScrollLeft; i++) {
      const box: ScrollBoxState = { scrollLeft, scrollWidth, clientWidth: CLIENT_WIDTH }
      const redirect = computeWheelRedirect(box, { deltaX: 0, deltaY: 150 })
      if (redirect === null) break
      scrollLeft = Math.min(maxScrollLeft, scrollLeft + redirect)
    }
    expect(scrollLeft).toBe(maxScrollLeft) // the final chip is now fully reachable
  })

  it('stops redirecting once already at the right edge (does not hijack further scroll)', () => {
    const scrollWidth = chipRowScrollWidth(100)
    const maxScrollLeft = scrollWidth - CLIENT_WIDTH
    const box: ScrollBoxState = { scrollLeft: maxScrollLeft, scrollWidth, clientWidth: CLIENT_WIDTH }
    expect(computeWheelRedirect(box, { deltaX: 0, deltaY: 150 })).toBeNull()
  })

  it('stops redirecting once already at the left edge when scrolling up/left', () => {
    const box: ScrollBoxState = { scrollLeft: 0, scrollWidth: chipRowScrollWidth(100), clientWidth: CLIENT_WIDTH }
    expect(computeWheelRedirect(box, { deltaX: 0, deltaY: -150 })).toBeNull()
  })

  it('leaves a genuine horizontal trackpad swipe alone (native behavior)', () => {
    const box: ScrollBoxState = { scrollLeft: 100, scrollWidth: chipRowScrollWidth(100), clientWidth: CLIENT_WIDTH }
    expect(computeWheelRedirect(box, { deltaX: 80, deltaY: 5 })).toBeNull()
  })

  it('scrolling back up/left from the middle of a 100-chip row also works', () => {
    const scrollWidth = chipRowScrollWidth(100)
    const box: ScrollBoxState = { scrollLeft: scrollWidth / 2, scrollWidth, clientWidth: CLIENT_WIDTH }
    expect(computeWheelRedirect(box, { deltaX: 0, deltaY: -100 })).toBe(-100)
  })
})
