import { describe, it, expect } from 'vitest'
import { isNewerVersion } from './updates'

describe('isNewerVersion', () => {
  it('detects a newer version', () => {
    expect(isNewerVersion('3.1.0', '3.0.0')).toBe(true)
    expect(isNewerVersion('3.0.1', '3.0.0')).toBe(true)
    expect(isNewerVersion('4.0.0', '3.9.9')).toBe(true)
  })
  it('returns false for same or older', () => {
    expect(isNewerVersion('3.0.0', '3.0.0')).toBe(false)
    expect(isNewerVersion('2.9.9', '3.0.0')).toBe(false)
  })
})
