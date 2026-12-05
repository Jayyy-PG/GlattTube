// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { previewAllowed, readPreviewPreference, usePreview } from './preview'

afterEach(() => { localStorage.removeItem('gt.hoverPreview'); usePreview.setState({ preference: 'system', activeId: null }); vi.restoreAllMocks() })
it.each([
  ['system', false, true], ['system', true, false],
  ['on', false, true], ['on', true, true], ['off', false, false], ['off', true, false]
] as const)('%s with reduced=%s allows=%s', (mode, reduced, allowed) => {
  expect(previewAllowed(mode, reduced)).toBe(allowed)
})
it('persists explicit choices and restores the default for missing or invalid storage', () => {
  localStorage.removeItem('gt.hoverPreview'); expect(readPreviewPreference()).toBe('system')
  for (const choice of ['on', 'off', 'system'] as const) {
    usePreview.setState({ activeId: 'owned' }); usePreview.getState().setPreference(choice)
    expect(readPreviewPreference()).toBe(choice); expect(usePreview.getState().activeId).toBeNull()
  }
  localStorage.setItem('gt.hoverPreview', 'unexpected'); expect(readPreviewPreference()).toBe('system')
})
it('remains usable when storage is unavailable', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw Error('blocked') })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw Error('blocked') })
  expect(readPreviewPreference()).toBe('system')
  usePreview.getState().setPreference('off'); expect(usePreview.getState().preference).toBe('off')
})
