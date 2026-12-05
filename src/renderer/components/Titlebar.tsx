import type { CSSProperties } from 'react'
import { SearchBox } from './SearchBox'
import { TaskStatus } from './TaskStatus'
import { AppIcon } from './AppIcon'
import { useUi } from '@/stores/ui'
import { useLibrary } from '@/stores/library'
import { UpdateHint } from '@/features/settings/UpdateSettings'
const drag = { WebkitAppRegion: 'drag' } as CSSProperties
const noDrag = { WebkitAppRegion: 'no-drag' } as CSSProperties
const brandLogo = new URL('../../../resources/icon.svg', import.meta.url).href
export function Titlebar(): JSX.Element {
  const collapsed=useUi(s=>s.sidebarCollapsed)
  const settingsOpen = useUi(s => s.settingsOpen)
  const setView=useUi(s=>s.setView), settings=useUi(s=>s.setSettingsOpen)
  const goHome=():void=>{setView('home');useLibrary.getState().setFilters({type:'all',folder:'',directory:'',folders:[],volumeId:'',category:'',srcCategory:'',search:'',likedOnly:false})}
  return <header style={drag} className="h-10 flex items-center bg-panel border-b border-line select-none shrink-0" data-app-titlebar>
    <button type="button" onClick={goHome} style={{...noDrag,width:collapsed?64:'var(--sidebar-width)'}} className="h-10 px-4 flex items-center gap-2.5 shrink-0 text-left" aria-label="Zur Mediathek" title="Zur Mediathek">
      <img src={brandLogo} alt="" aria-hidden="true" width={24} height={24} className="w-6 h-6 shrink-0"/>
      {!collapsed&&<span className="text-[15px] font-extrabold tracking-tight"><span className="text-brand">GLATT</span><span className="text-text">TUBE</span><span className="text-brand">.</span></span>}
    </button>
    <div className="flex-1 min-w-0 px-3 flex justify-center"><SearchBox/></div>
    <div className="flex items-center gap-0.5 pr-2 shrink-0" style={noDrag}>
      <TaskStatus/>
      <UpdateHint/>
      <button className={`icon-button ${settingsOpen ? 'bg-accent/10 text-accent' : ''}`} type="button" aria-pressed={settingsOpen} onClick={()=>settings(true)} title="Einstellungen" aria-label="Einstellungen"><AppIcon name="settings"/></button>
    </div>
    <div className="flex shrink-0" style={noDrag}>
      <button className="w-11 h-10 grid place-items-center text-dim hover:text-text hover:bg-panel2" aria-label="Minimieren" onClick={()=>window.api.win.minimize()}><AppIcon name="minimize" size={14}/></button>
      <button className="w-11 h-10 grid place-items-center text-dim hover:text-text hover:bg-panel2" aria-label="Maximieren" onClick={()=>window.api.win.maximize()}><AppIcon name="maximize" size={13}/></button>
      <button className="w-11 h-10 grid place-items-center text-dim hover:text-white hover:bg-red-600" aria-label="Schliessen" onClick={()=>window.api.win.close()}><AppIcon name="close" size={16}/></button>
    </div>
  </header>
}
