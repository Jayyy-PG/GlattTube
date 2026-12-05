// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import { Settings } from './Settings'
import { useUi } from '../../stores/ui'
import { usePreview, readPreviewPreference } from '../../stores/preview'

it('offers and persists all three preview choices in Settings, without reopening the tour', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const api = { isCurrent: () => true, library: { getFolders: async () => [], hiddenMediaList: async () => [] } }
  Object.assign(window, { api: { app: { version: async () => '4.0.0' }, session: { bind: () => api } } })
  useUi.setState({ settingsOpen: true, tutorialOpen: false })
  usePreview.setState({ preference: 'system' })
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  try {
    await act(async () => root.render(createElement(Settings)))
    const select = document.querySelector<HTMLSelectElement>('#hover-preview')!
    expect(select.options.length).toBe(3); expect(select.value).toBe('system')
    for (const value of ['on', 'off', 'system']) {
      await act(async () => { select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })) })
      expect(readPreviewPreference()).toBe(value)
    }
    expect(useUi.getState().tutorialOpen).toBe(false)
    expect(document.body.textContent).not.toContain('Release Candidate')
  } finally {
    await act(async () => root.unmount()); host.remove()
    localStorage.removeItem('gt.hoverPreview'); useUi.setState({ settingsOpen: false })
  }
})
