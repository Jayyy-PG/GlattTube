import { describe, it, expect } from 'vitest'
import { splitExt, sanitizeFilename } from './fileOps'

describe('splitExt', () => {
  it('separates base and extension', () => {
    expect(splitExt('clip.mp4')).toEqual({ base: 'clip', ext: '.mp4' })
  })
  it('handles no extension', () => {
    expect(splitExt('README')).toEqual({ base: 'README', ext: '' })
  })
  it('handles leading-dot files', () => {
    expect(splitExt('.env')).toEqual({ base: '.env', ext: '' })
  })
})

describe('sanitizeFilename', () => {
  it('strips characters illegal on Windows', () => {
    expect(sanitizeFilename('a/b:c*?"<>|d')).toBe('abcd')
  })
  it('trims and collapses whitespace, drops trailing dots', () => {
    expect(sanitizeFilename('  my  clip .. ')).toBe('my clip')
  })
  it('falls back to a default when empty', () => {
    expect(sanitizeFilename('///')).toBe('unbenannt')
  })
})
