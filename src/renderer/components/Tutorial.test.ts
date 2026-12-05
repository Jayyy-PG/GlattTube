// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import { Tutorial } from './Tutorial'
import { useUi } from '../stores/ui'
it('never forces existing users into a tour after an update, even if browser markers are absent', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Object.assign(window, { api: { app: { version: async () => '4.0.0-rc.1' } } })
  localStorage.clear(); useUi.setState({ tutorialOpen: false })
  const host = document.createElement('div'), root = createRoot(host)
  try {
    await act(async () => root.render(createElement(Tutorial)))
    expect(host.textContent).toBe('')
    await act(async () => useUi.getState().setTutorialOpen(true))
    expect(host.textContent).toContain('Willkommen')
    expect(host.querySelector('[aria-label="Tutorial überspringen"]')).not.toBeNull()
  } finally { await act(async () => root.unmount()); useUi.setState({ tutorialOpen: false }) }
})
