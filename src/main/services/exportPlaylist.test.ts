import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { copyOrMoveFile, uniqueDest } from './exportPlaylist'

let work: string
let src: string
let dest: string

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'gt-export-'))
  src = join(work, 'src')
  dest = join(work, 'dest')
  mkdirSync(src)
  mkdirSync(dest)
})
afterEach(() => rmSync(work, { recursive: true, force: true }))

describe('copyOrMoveFile', () => {
  it('copy: keeps the original and creates an identical copy', async () => {
    const f = join(src, 'clip.mp4')
    writeFileSync(f, 'hello-video')
    const r = await copyOrMoveFile(f, dest, 'copy')
    expect(r.ok).toBe(true)
    expect(r.moved).toBe(false)
    expect(existsSync(f)).toBe(true) // original untouched
    expect(readFileSync(join(dest, 'clip.mp4'), 'utf8')).toBe('hello-video')
  })

  it('move: creates a verified copy, THEN removes the original', async () => {
    const f = join(src, 'clip.mp4')
    writeFileSync(f, 'data')
    const r = await copyOrMoveFile(f, dest, 'move')
    expect(r.ok).toBe(true)
    expect(r.moved).toBe(true)
    expect(existsSync(f)).toBe(false) // original removed only after verified copy
    expect(readFileSync(join(dest, 'clip.mp4'), 'utf8')).toBe('data')
  })

  it('never overwrites: a name collision produces a " (2)" copy', async () => {
    const f = join(src, 'clip.mp4')
    writeFileSync(f, 'new')
    writeFileSync(join(dest, 'clip.mp4'), 'existing')
    await copyOrMoveFile(f, dest, 'copy')
    expect(readFileSync(join(dest, 'clip.mp4'), 'utf8')).toBe('existing') // untouched
    expect(existsSync(join(dest, 'clip (2).mp4'))).toBe(true)
  })

  it('missing source: reports failure without throwing and loses nothing', async () => {
    const r = await copyOrMoveFile(join(src, 'gone.mp4'), dest, 'move')
    expect(r.ok).toBe(false)
    expect(r.error).toContain('nicht gefunden')
  })

  it('works for images and sounds too (extension-agnostic)', async () => {
    for (const nm of ['pic.png', 'tune.mp3']) {
      const f = join(src, nm)
      writeFileSync(f, nm)
      const r = await copyOrMoveFile(f, dest, 'copy')
      expect(r.ok).toBe(true)
      expect(existsSync(join(dest, nm))).toBe(true)
    }
  })
})

describe('uniqueDest', () => {
  it('returns the plain path when nothing exists', () => {
    expect(uniqueDest(dest, 'a.mp4')).toBe(join(dest, 'a.mp4'))
  })
  it('increments the suffix past multiple collisions', () => {
    writeFileSync(join(dest, 'a.mp4'), '1')
    writeFileSync(join(dest, 'a (2).mp4'), '2')
    expect(uniqueDest(dest, 'a.mp4')).toBe(join(dest, 'a (3).mp4'))
  })
})
