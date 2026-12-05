import { AppIcon, type AppIconName } from './AppIcon'
import { ProfileSwitcher } from './ProfileSwitcher'
import { FolderNav } from './FolderNav'
import { useUi, type View } from '@/stores/ui'
import { useLibrary } from '@/stores/library'
import { useProfiles } from '@/stores/profiles'
import type { MediaType } from '@shared/types'
const types: {type:MediaType|'all';label:string;icon:AppIconName}[]=[{type:'video',label:'Videos',icon:'video'},{type:'image',label:'Bilder',icon:'image'},{type:'sound',label:'Audio',icon:'audio'}]
const destinations:{view:View;label:string;icon:AppIconName}[]=[{view:'liked',label:'Favoriten',icon:'heart'},{view:'playlists',label:'Playlists',icon:'playlist'},{view:'history',label:'Verlauf',icon:'history'},{view:'categories',label:'Kategorien',icon:'filter'}]
export function IconRail():JSX.Element {
  const view=useUi(s=>s.view),setView=useUi(s=>s.setView),collapsed=useUi(s=>s.sidebarCollapsed),toggle=useUi(s=>s.toggleSidebar)
  const edit=useUi(s=>s.editMode),toggleEdit=useUi(s=>s.toggleEditMode),cloudTab=useUi(s=>s.cloudTab),setCloudTab=useUi(s=>s.setCloudTab)
  const type=useLibrary(s=>s.type),setFilters=useLibrary(s=>s.setFilters)
  const generation=useProfiles(s=>s.generation)
  const item=(label:string,icon:AppIconName,active:boolean,action:()=>void):JSX.Element=><button type="button" className={`nav-item ${icon === 'edit' ? 'edit-accent' : ''}`} aria-label={label} title={collapsed?label:undefined} aria-current={active?'page':undefined} onClick={action}><AppIcon name={icon}/><span className="nav-label truncate">{label}</span></button>
  return <aside className="app-sidebar flex shrink-0 min-h-0 flex-col border-r border-line bg-panel" data-collapsed={collapsed} aria-label="Navigation und Ordner">
    <div className="flex-1 min-h-0 overflow-y-auto">
    <nav aria-label="Hauptnavigation" className="px-2 pt-3 shrink-0 space-y-0.5">
      {item('Mediathek','home',view==='home'&&type==='all',()=>{setView('home');setFilters({type:'all',folder:'',directory:'',folders:[],volumeId:'',category:'',srcCategory:'',search:'',likedOnly:false})})}
      {types.map(t=><div key={t.type}>{item(t.label,t.icon,view==='home'&&type===t.type,()=>{setView('home');setFilters({type:t.type,likedOnly:false})})}</div>)}
      {destinations.map(n=><div key={n.view}>{item(n.label,n.icon,view===n.view,()=>setView(n.view))}</div>)}
    </nav>
    <div className="mt-3 border-t border-line">
      {collapsed?<div className="p-2">{item('Ordner anzeigen','folder',false,toggle)}</div>:view==='cloud'?<nav aria-label="Cloud-Navigation" className="p-2 space-y-1">{(['browse','marked','recent'] as const).map((tab,i)=><div key={tab}>{item(['Ordner','Markiert','Zuletzt hinzugefügt'][i],['folder','heart','history'][i] as AppIconName,cloudTab===tab,()=>setCloudTab(tab))}</div>)}</nav>:<FolderNav key={generation}/>}
    </div>
    </div>
    <div className="border-t border-line p-2 space-y-1 shrink-0">
      {item('Glatt Cloud','cloud',view==='cloud',()=>setView('cloud'))}
      {item(edit?'Bearbeitungsmodus beenden':'Bearbeitungsmodus','edit',edit,toggleEdit)}
      <div className="flex items-center gap-1 pt-1 border-t border-line"><div className="flex-1 min-w-0"><ProfileSwitcher collapsed={collapsed}/></div>{!collapsed&&<button className="icon-button" type="button" aria-label="Navigation einklappen" title="Navigation einklappen" onClick={toggle}><AppIcon name="collapse"/></button>}</div>
      {collapsed&&<button className="icon-button mx-auto flex" type="button" aria-label="Navigation ausklappen" title="Navigation ausklappen" onClick={toggle}><AppIcon name="expand"/></button>}
    </div>
  </aside>
}
