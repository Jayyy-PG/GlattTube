import { describe, it, expect } from 'vitest'
import { ALL_EXTS, VIDEO_EXTS, extOf, typeForExt } from './extensions'

describe('extOf', () => {
  it('lowercases the extension regardless of input case', () => {
    expect(extOf('clip.MP4')).toBe('mp4')
    expect(extOf('old.MPG')).toBe('mpg')
    expect(extOf('old.MPEG')).toBe('mpeg')
    expect(extOf('old.mpg')).toBe('mpg')
    expect(extOf('old.mpeg')).toBe('mpeg')
  })

  it('returns an empty string for a name with no extension', () => {
    expect(extOf('noext')).toBe('')
  })
})

describe('typeForExt: MPG/MPEG are recognized as video', () => {
  it('classifies .mpg and .mpeg as video', () => {
    expect(typeForExt('mpg')).toBe('video')
    expect(typeForExt('mpeg')).toBe('video')
  })

  it('recognizes MPG/MPEG through the real discovery path (extOf -> typeForExt), any case', () => {
    for (const name of ['clip.mpg', 'clip.MPG', 'clip.mpeg', 'clip.MPEG', 'CLIP.Mpg', 'CLIP.MpEg']) {
      expect(typeForExt(extOf(name))).toBe('video')
    }
  })

  it('mpg/mpeg are present in VIDEO_EXTS and ALL_EXTS', () => {
    expect(VIDEO_EXTS.has('mpg')).toBe(true)
    expect(VIDEO_EXTS.has('mpeg')).toBe(true)
    expect(ALL_EXTS.has('mpg')).toBe(true)
    expect(ALL_EXTS.has('mpeg')).toBe(true)
  })
})

describe('typeForExt: other formats unaffected', () => {
  it('still classifies common video/image/sound extensions correctly', () => {
    expect(typeForExt('mp4')).toBe('video')
    expect(typeForExt('mkv')).toBe('video')
    expect(typeForExt('jpg')).toBe('image')
    expect(typeForExt('mp3')).toBe('sound')
  })

  it('returns null for an unsupported extension', () => {
    expect(typeForExt('txt')).toBeNull()
    expect(typeForExt('')).toBeNull()
  })
})
