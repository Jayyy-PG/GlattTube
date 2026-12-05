import { expect, it, vi } from 'vitest'
import { readFileSync } from 'fs'
import { setupProfiles } from '../test/fixtures'
import { getProfiles, setProfileAppearance, getProfileSettings } from './config'
import { paths } from './paths'

it('adds safe red defaults to legacy profiles without losing their independent settings', () => {
  setupProfiles(['Gaming', 'IRL'], { Gaming: { folders: ['X:/synthetic'] }, IRL: { folders: [] } })
  expect(getProfiles().map(p => [p.color, p.icon])).toEqual([['#d63a3a', 'film'], ['#d63a3a', 'film']])
  expect(getProfileSettings('Gaming').folders).toEqual(['X:/synthetic'])
})
it('rejects invalid CSS and unknown icons before any write', () => {
  setupProfiles(['Gaming', 'IRL'])
  const before = readFileSync(paths.configFile(), 'utf8')
  expect(() => setProfileAppearance('IRL', { color: 'url(https://example.invalid)' })).toThrow()
  expect(() => setProfileAppearance('IRL', { icon: '<svg>' })).toThrow()
  expect(readFileSync(paths.configFile(), 'utf8')).toBe(before)
})
it('persists controller/red and camera/blue independently across config module restart', async () => {
  setupProfiles(['Gaming', 'IRL'])
  setProfileAppearance('Gaming', { color: '#d63a3a', icon: 'controller' })
  setProfileAppearance('IRL', { color: '#3979dc', icon: 'camera' })
  vi.resetModules()
  const restarted = await import('./config')
  expect(restarted.getProfiles().map(p => [p.id, p.color, p.icon])).toEqual([
    ['Gaming', '#d63a3a', 'controller'], ['IRL', '#3979dc', 'camera']
  ])
})
