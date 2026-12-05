import { expect, it } from 'vitest'
import { PROFILE_COLORS, profileColor, profileIcon } from '../../shared/profileAppearance'
import { themeTokens, contrast } from './profileTheme'
it.each(PROFILE_COLORS)('keeps $name text/primary controls readable on graphite', ({ value }) => {
  const tokens = themeTokens(value)
  const parse = (text: string) => text.split(' ').map(Number) as [number, number, number]
  const base = parse(tokens['--accent-rgb']), ink = parse(tokens['--accent-text-rgb'])
  expect(contrast(ink, [29, 34, 42])).toBeGreaterThanOrEqual(4.5)
  expect(contrast(base, tokens['--on-accent'] === '#ffffff' ? [255,255,255] : [0,0,0])).toBeGreaterThanOrEqual(4.5)
  expect(tokens).not.toHaveProperty('--brand-rgb')
  expect(tokens).not.toHaveProperty('--danger-rgb')
})
it('supports safe legacy colours with legible ink and defaults invalid legacy values without rendering arbitrary icons', () => {
  expect(profileColor('red; background:url(x)')).toBe('#d63a3a')
  expect(profileIcon('🎮')).toBe('film')
  expect(themeTokens('#000000')['--accent-text-rgb']).not.toBe('0 0 0')
})
