import { create } from 'zustand'

export type View = 'home' | 'liked' | 'history' | 'playlists' | 'categories' | 'cloud'

export type CloudTab = 'browse' | 'marked' | 'recent'

interface UiState {
  sidebarCollapsed: boolean
  toggleSidebar: () => void
  view: View
  cloudTab: CloudTab
  settingsOpen: boolean
  openUpdates: boolean
  showUpdates: () => void
  cloudSettingsOpen: boolean
  /** Edit Mode: turns the accent orange and reveals real file operations. */
  editMode: boolean
  /** The onboarding tutorial overlay (also re-openable from Settings). */
  tutorialOpen: boolean
  setView: (view: View) => void
  setCloudTab: (tab: CloudTab) => void
  setSettingsOpen: (open: boolean) => void
  setCloudSettingsOpen: (open: boolean) => void
  toggleEditMode: () => void
  setEditMode: (on: boolean) => void
  setTutorialOpen: (open: boolean) => void
}

export const useUi = create<UiState>((set) => ({
  sidebarCollapsed: (()=>{try{return localStorage.getItem('gt.sidebarCollapsed')==='1'}catch{return false}})(),
  toggleSidebar: ()=>set(s=>{const sidebarCollapsed=!s.sidebarCollapsed;try{localStorage.setItem('gt.sidebarCollapsed',sidebarCollapsed?'1':'0')}catch{/* layout remains usable when storage is unavailable */}return {sidebarCollapsed}}),
  view: 'home',
  cloudTab: 'browse',
  settingsOpen: false,
  openUpdates: false,
  showUpdates: () => set({ settingsOpen: true, openUpdates: true }),
  cloudSettingsOpen: false,
  editMode: false,
  tutorialOpen: false,
  setView: (view) => set({ view }),
  setCloudTab: (cloudTab) => set({ cloudTab }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen, openUpdates: false }),
  setCloudSettingsOpen: (cloudSettingsOpen) => set({ cloudSettingsOpen }),
  toggleEditMode: () => set((s) => ({ editMode: !s.editMode })),
  setEditMode: (editMode) => set({ editMode }),
  setTutorialOpen: (tutorialOpen) => set({ tutorialOpen })
}))
