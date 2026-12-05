import { describe, it, expect } from 'vitest'
import { mediaId } from './id'

describe('mediaId', () => {
  it('is stable and case/separator-insensitive', () => {
    expect(mediaId('C:\\A\\b.mp4')).toBe(mediaId('c:/a/b.mp4'))
  })

  it('differs for different paths', () => {
    expect(mediaId('C:/a.mp4')).not.toBe(mediaId('C:/b.mp4'))
  })

  it('returns a non-empty string', () => {
    expect(mediaId('C:/some/file.mp4').length).toBeGreaterThan(0)
  })
})
