import { describe, it, expect } from 'vitest'
import { findRoot, categoryForFile } from './categorize'

describe('findRoot', () => {
  const roots = ['C:/Media', 'C:/Media/Sub', 'D:/Other']

  it('returns the longest matching root', () => {
    expect(findRoot('C:/Media/Sub/clip.mp4', roots)).toBe('C:/Media/Sub')
    expect(findRoot('C:/Media/top.mp4', roots)).toBe('C:/Media')
  })

  it('is separator/case-insensitive', () => {
    expect(findRoot('c:\\media\\x.mp4', roots)).toBe('C:/Media')
  })

  it('returns null when outside all roots', () => {
    expect(findRoot('E:/nope/x.mp4', roots)).toBeNull()
  })
})

describe('categoryForFile', () => {
  it('uses Allgemein for files directly in root', () => {
    expect(categoryForFile('C:/Media/top.mp4', 'C:/Media')).toBe('Allgemein')
  })

  it('uses the immediate parent folder name otherwise', () => {
    expect(categoryForFile('C:/Media/Urlaub/beach.jpg', 'C:/Media')).toBe('Urlaub')
  })
})
