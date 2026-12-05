import type { SortField } from '@shared/types'
import { useLibrary } from '@/stores/library'
import { AppIcon } from './AppIcon'
import { Select } from './Select'
import { CategoryFilterActions } from './CategoryFilterActions'
import { useProfiles } from '@/stores/profiles'
const SORTS: { field: SortField; label: string }[] = [{ field: 'filedate', label: 'Dateidatum' }, { field: 'added', label: 'Hinzugefügt' }, { field: 'title', label: 'Name' }, { field: 'size', label: 'Grösse' }]
export function SortBar(): JSX.Element {
 const sort = useLibrary(s => s.sort), dir = useLibrary(s => s.dir), setSort = useLibrary(s => s.setSort)
 const category = useLibrary(s => s.category), folder = useLibrary(s => s.folder), directory = useLibrary(s => s.directory), search = useLibrary(s => s.search), srcCategory = useLibrary(s => s.srcCategory)
 const setFilters = useLibrary(s => s.setFilters)
 const volumeId = useLibrary(s => s.volumeId)
 const generation = useProfiles(s => s.generation)
 const active = !!(category || folder || directory || volumeId || search || srcCategory)
 return <div className="toolbar filter-toolbar" aria-label="Filter und Sortierung">
   <div className="filter-controls">
   <CategoryFilterActions key={generation}>
   <div className="filter-sort" role="group" aria-label="Sortierung">
   <Select label="Sortieren" value={sort} onChange={value => setSort(value as SortField)} options={SORTS.map(s => ({ value: s.field, label: s.label }))}/>
   <button type="button" className="icon-button" onClick={() => setSort(sort, dir === 'desc' ? 'asc' : 'desc')} title={dir === 'desc' ? 'Absteigend' : 'Aufsteigend'} aria-label={`Sortierrichtung umschalten: ${dir === 'desc' ? 'absteigend' : 'aufsteigend'}`}><span style={{ transform: dir === 'asc' ? 'rotate(180deg)' : undefined }}><AppIcon name="sort" /></span></button>
   </div></CategoryFilterActions></div>
   {active && <div className="filter-chips" role="group" aria-label="Aktive Filter">
   {(folder || directory) && <button type="button" className="btn btn-secondary text-xs max-w-64" title={directory || folder} onClick={() => setFilters({ folder: '', directory: '' })}><span className="truncate">{(directory || folder).split(/[\\/]/).filter(Boolean).pop()}</span><AppIcon name="close" /></button>}
   {volumeId && <button type="button" className="btn btn-secondary text-xs max-w-64" onClick={() => setFilters({ folders: [], volumeId: '' })}><span className="truncate">Laufwerk: {volumeId}</span><AppIcon name="close" /></button>}
   {search && <button type="button" className="btn btn-secondary text-xs max-w-64" onClick={() => setFilters({ search: '' })}><span className="truncate">Suche: {search}</span><AppIcon name="close" /></button>}
   <button type="button" className="text-[13px] text-accent hover:underline px-1 min-h-[28px]" onClick={() => setFilters({ folder: '', directory: '', folders: [], volumeId: '', category: '', srcCategory: '', search: '' })}>Filter zurücksetzen</button>
   </div>}
 </div>
}
