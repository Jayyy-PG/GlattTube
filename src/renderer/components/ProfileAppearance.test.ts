// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import { ProfileAppearance, ProfileGlyph } from './ProfileAppearance'
it('renders bundled icons and saves the selected camera/blue appearance with accessible selection state', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.createElement('div'), root = createRoot(host)
  let state = { icon: 'controller', color: '#d63a3a' }
  const render = () => root.render(createElement(ProfileAppearance, { ...state, disabled: false, onChange: opts => { state = { ...state, ...opts }; render() } }))
  try {
    await act(async () => render())
    expect(host.querySelectorAll('[aria-label^="Symbol:"]')).toHaveLength(18)
    await act(async () => (host.querySelector('[aria-label="Symbol: Kamera"]') as HTMLElement).click())
    await act(async () => (host.querySelector('[aria-label="Farbe: Blau"]') as HTMLElement).click())
    expect(state).toEqual({ icon: 'camera', color: '#3979dc' })
    expect(host.querySelector('[aria-label="Symbol: Kamera"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(host.querySelector('[aria-label="Farbe: Blau"]')?.getAttribute('aria-pressed')).toBe('true')
    await act(async () => root.render(createElement(ProfileGlyph, { icon: 'legacy-emoji' })))
    expect(host.querySelector('[data-profile-icon="film"] svg')).not.toBeNull()
    expect(host.textContent).toBe('')
  } finally { await act(async () => root.unmount()) }
})
