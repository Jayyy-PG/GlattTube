import { profileColor } from '../../shared/profileAppearance'
type RGB = [number, number, number]
const rgb = (hex: string): RGB => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)) as RGB
const luminance = (color: RGB): number => color.map(v => { const c = v / 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4 }).reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0)
export const contrast = (a: RGB, b: RGB): number => (Math.max(luminance(a), luminance(b)) + .05) / (Math.min(luminance(a), luminance(b)) + .05)
export function themeTokens(color?: string): Record<string, string> {
  const base = rgb(profileColor(color)), ink = [...base] as RGB
  // Lighten only the foreground ink/focus token until it is readable on graphite.
  while (contrast(ink, [29, 34, 42]) < 4.5) for (let i = 0; i < 3; i++) ink[i] = Math.min(255, ink[i] + 1)
  const light = contrast(base, [255, 255, 255]) >= contrast(base, [0, 0, 0])
  const hover = base.map(v => Math.round(light ? v * .9 : v + (255 - v) * .1))
  return { '--accent-rgb': base.join(' '), '--accent-text-rgb': ink.join(' '), '--accent-hover-rgb': hover.join(' '), '--on-accent': light ? '#ffffff' : '#000000' }
}
export function applyProfileTheme(color?: string): void {
  if (typeof document === 'undefined') return
  for (const [name, value] of Object.entries(themeTokens(color))) document.documentElement.style.setProperty(name, value)
}
