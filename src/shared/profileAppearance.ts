/** Stable persisted keys; icons are bundled SVGs, never remote resources. */
export const PROFILE_ICONS = ['film', 'controller', 'camera', 'video', 'tv', 'audio', 'microphone', 'headphones', 'car', 'flag', 'folder', 'star', 'mountain', 'plane', 'image', 'heart', 'monitor', 'archive'] as const
export type ProfileIcon = typeof PROFILE_ICONS[number]
export const DEFAULT_PROFILE_COLOR = '#d63a3a'
export const PROFILE_COLORS = [
  { name: 'GlattTube-Rot', value: DEFAULT_PROFILE_COLOR }, { name: 'Blau', value: '#3979dc' },
  { name: 'Grün', value: '#258354' }, { name: 'Violett', value: '#8654cf' },
  { name: 'Orange', value: '#c56524' }, { name: 'Türkis', value: '#198a91' },
  { name: 'Pink', value: '#c34586' }, { name: 'Gold', value: '#c49a36' }
] as const
export function profileColor(value?: string): string { return typeof value === 'string' && /^#[\da-f]{6}$/i.test(value) ? value.toLowerCase() : DEFAULT_PROFILE_COLOR }
export function profileIcon(value?: string): ProfileIcon { return PROFILE_ICONS.includes(value as ProfileIcon) ? value as ProfileIcon : 'film' }
export function validateAppearance(opts: { color?: string; icon?: string }): void {
  if (!opts || (opts.color !== undefined && (typeof opts.color !== 'string' || !/^#[\da-f]{6}$/i.test(opts.color)))) throw new Error('Ungültige Profilfarbe')
  if (opts.icon !== undefined && !PROFILE_ICONS.includes(opts.icon as ProfileIcon)) throw new Error('Ungültiges Profilsymbol')
}
