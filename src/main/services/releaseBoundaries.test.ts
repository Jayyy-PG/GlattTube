import { expect, it } from 'vitest'
import { hardenedWebPreferences, productionCsp, requireLocalPath } from './windowSecurity'
it('enables browser security and excludes direct file media from the production CSP', () => {
  expect(hardenedWebPreferences.webSecurity).toBe(true)
  expect(productionCsp).not.toContain('file:')
})
it.each(['C:clip.mp4', '\\clip.mp4', '/clip.mp4', '\\\\?\\C:\\clip.mp4', '\\\\.\\PhysicalDrive0', '\\??\\C:\\clip.mp4', 'C:\\clip.mp4:secret', 'C:\\CON.mp4', 'C:\\a\t.mp4', 'C:\\a\x7f.mp4'])('rejects ambiguous, device or controlled local paths: %s', value => {
  expect(() => requireLocalPath(value)).toThrow()
})
