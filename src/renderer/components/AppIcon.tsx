import type { SVGProps } from 'react'
export type AppIconName = 'home'|'grid'|'video'|'image'|'audio'|'heart'|'playlist'|'history'|'folder'|'chevron-right'|'chevron-down'|'menu'|'search'|'filter'|'more'|'plus'|'check'|'close'|'settings'|'download'|'edit'|'cloud'|'collapse'|'expand'|'sort'|'trash'|'rename'|'play'|'volume'|'fullscreen'|'arrow-left'|'minimize'|'maximize'|'warning'
const paths: Record<AppIconName,string> = {
  home:'M3 10 12 3l9 7v10H5V10M9 20v-7h6v7',grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  video:'M3 5h18v14H3zM8 5v14M16 5v14M3 10h5M3 14h5M16 10h5M16 14h5',image:'M3 4h18v16H3zM3 16l5-5 5 5 3-3 5 5M15 8h.01',
  audio:'M9 18V5l11-2v13M9 9l11-2M9 18c0 3-6 4-6 1s6-4 6-1M20 16c0 3-6 4-6 1s6-4 6-1',heart:'M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z',
  playlist:'M4 6h16M4 12h16M4 18h10M18 15l4 3-4 3z',history:'M3 11a9 9 0 1 1 2 7M3 4v7h7M12 7v5l3 2',folder:'M3 6h6l2 2h10v12H3z',
  'chevron-right':'m9 5 7 7-7 7','chevron-down':'m5 9 7 7 7-7',menu:'M4 6h16M4 12h16M4 18h16',search:'M20 20l-5-5M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0',
  filter:'M3 4h18l-7 8v7l-4 2V12z',more:'M5 12h.01M12 12h.01M19 12h.01',plus:'M12 5v14M5 12h14',check:'m5 12 4 4L19 6',close:'m6 6 12 12M6 18 18 6',
  settings:'M10 2h4l.7 3 1.5.9 2.9-.9 2 3.5-2.2 2.1v1.8l2.2 2.1-2 3.5-2.9-.9-1.5.9-.7 3h-4l-.7-3-1.5-.9-2.9.9-2-3.5 2.2-2.1v-1.8L2.9 8.5l2-3.5 2.9.9L9.3 5zM15 11.5a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  warning:'M12 3 2.5 20h19zM12 9v4m0 3h.01',download:'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
  edit:'m16 3 5 5-12 12-6 1 1-6zM14 5l5 5',cloud:'M7 19a6 6 0 1 1 2-11 5 5 0 0 1 10 3 4 4 0 0 1 0 8z',collapse:'m14 6-6 6 6 6M4 4v16',expand:'m10 6 6 6-6 6M20 4v16',
  sort:'M6 4v16m-4-4 4 4 4-4M14 5h7M14 10h5M14 15h3',trash:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7',rename:'M4 8h11v12H4zM13 3h8M17 3v14M14 17h6',
  play:'m8 4 13 8-13 8z',volume:'M3 9h4l5-5v16l-5-5H3zM16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14',fullscreen:'M3 9V3h6M15 3h6v6M21 15v6h-6M9 21H3v-6','arrow-left':'M20 12H4m6-6-6 6 6 6',minimize:'M5 12h14',maximize:'M4 4h16v16H4z'
}
export function AppIcon({name,size=18,...props}:Omit<SVGProps<SVGSVGElement>,'name'> & {name:AppIconName;size?:number}):JSX.Element {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...props}><path d={paths[name]}/></svg>
}
