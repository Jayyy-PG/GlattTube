import { PROFILE_ICONS, PROFILE_COLORS, profileIcon, profileColor, type ProfileIcon as IconKey } from '../../shared/profileAppearance'
import { AppIcon, type AppIconName } from './AppIcon'

const labels: Record<IconKey, string> = { film: 'Film', controller: 'Controller', camera: 'Kamera', video: 'Video', tv: 'TV', audio: 'Musik', microphone: 'Mikrofon', headphones: 'Kopfhörer', car: 'Auto', flag: 'Racing', folder: 'Ordner', star: 'Stern', mountain: 'Berg', plane: 'Flugzeug', image: 'Bild', heart: 'Herz', monitor: 'Monitor', archive: 'Archiv' }
const paths: Partial<Record<IconKey, string>> = {
  controller: 'M7 8h10c3 0 5 10 3 12-2 2-5-3-5-3H9s-3 5-5 3C2 18 4 8 7 8ZM6 12h5M8.5 9.5v5M16 12h.01M18 15h.01',
  camera: 'M3 7h5l2-3h4l2 3h5v14H3ZM16 14a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  tv: 'M3 7h18v13H3ZM8 2l4 5 4-5', microphone: 'M9 3h6v11a3 3 0 0 1-6 0ZM5 11v3a7 7 0 0 0 14 0v-3M12 21v-3M8 21h8',
  headphones: 'M3 17v-5a9 9 0 0 1 18 0v5M3 13h4v8H3ZM17 13h4v8h-4Z',
  car: 'M3 10l3-6h12l3 6v9H3ZM3 10h18M6 14h2M16 14h2M5 19v3M19 19v3',
  flag: 'M4 22V3h7l2 3h7v10h-7l-2-3H4', star: 'm12 2 3 7 7 1-5 5 1 7-6-4-6 4 1-7-5-5 7-1Z',
  mountain: 'M2 21 9 5l4 9 3-6 6 13ZM6 12l3 2 3-2', plane: 'm22 2-7 20-4-9-9-4ZM11 13 22 2',
  monitor: 'M2 3h20v14H2ZM12 17v5M7 22h10', archive: 'M2 3h20v5H2ZM4 8v13h16V8M9 12h6'
}
export function ProfileGlyph({ icon, color, size = 20 }: { icon?: string; color?: string; size?: number }): JSX.Element {
  const key = profileIcon(icon), path = paths[key]
  return <span className="inline-flex shrink-0" style={{ color: profileColor(color) }} data-profile-icon={key}>
    {path ? <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path}/></svg> : <AppIcon name={(key === 'film' ? 'video' : key) as AppIconName} size={size}/>}
  </span>
}
export function ProfileAppearance({ icon, color, disabled, onChange }: { icon?: string; color?: string; disabled: boolean; onChange: (opts: { icon?: string; color?: string }) => void }): JSX.Element {
  return <>
    <fieldset disabled={disabled}><legend className="text-xs text-dim mb-2">Profilsymbol</legend><div className="grid grid-cols-6 gap-1">
      {PROFILE_ICONS.map(key => <button type="button" key={key} title={labels[key]} aria-label={`Symbol: ${labels[key]}`} aria-pressed={profileIcon(icon) === key} onClick={() => onChange({ icon: key })} className="icon-button border border-transparent aria-pressed:border-accent aria-pressed:bg-accent/10"><ProfileGlyph icon={key} color={color}/></button>)}
    </div></fieldset>
    <fieldset disabled={disabled}><legend className="text-xs text-dim mb-2">App-Akzentfarbe · sofort gespeichert</legend><div className="grid grid-cols-4 gap-1">
      {PROFILE_COLORS.map(entry => <button type="button" key={entry.value} title={entry.name} aria-label={`Farbe: ${entry.name}`} aria-pressed={profileColor(color) === entry.value} onClick={() => onChange({ color: entry.value })} className="h-8 rounded-md border border-transparent aria-pressed:border-text flex items-center justify-center gap-1"><span className="w-4 h-4 rounded-full" style={{ backgroundColor: entry.value }}/>{profileColor(color) === entry.value && <AppIcon name="check" size={12}/>}</button>)}
    </div></fieldset>
  </>
}
