import { Titlebar } from '@/components/Titlebar'
import { Splash } from '@/components/Splash'
import { DropOverlay } from '@/components/DropOverlay'
import { Toast } from '@/components/Toast'
import { TubeView } from '@/features/tube/TubeView'
import { PlayerOverlay } from '@/features/player/PlayerOverlay'
import { ImageViewer } from '@/features/player/ImageViewer'
import { MiniPlayer } from '@/features/player/MiniPlayer'
import { SoundBar } from '@/components/SoundBar'
import { Settings } from '@/features/settings/Settings'
import { PatchNotes } from '@/components/PatchNotes'
import { Tutorial } from '@/components/Tutorial'
import { NewFolderPrompt } from '@/components/NewFolderPrompt'
import { MediaContextMenu } from '@/components/MediaContextMenu'
import { EditModeBanner } from '@/components/EditModeBanner'
import { useUi } from '@/stores/ui'
import { useProfiles } from '@/stores/profiles'

export default function App(): JSX.Element {
  const cloud = useUi((s) => s.view === 'cloud')
  const editMode = useUi((s) => s.editMode)
  const areaClass = cloud ? 'area-cloud' : editMode ? 'area-edit' : ''
  // Everything that can hold media of a profile in LOCAL component state
  // (editor/trim/share dialogs, the player, the image viewer, the context
  // menu's modals) is remounted after every profile switch attempt, so no
  // dialog of the old profile survives into the new one.
  const generation = useProfiles((s) => s.generation)
  const switching = useProfiles((s) => s.switching)
  return (
    <div className={`h-screen flex flex-col bg-bg text-text overflow-hidden ${areaClass}`}>
      <Splash />
      <DropOverlay />
      <Titlebar />
      <EditModeBanner />
      <main className="flex-1 min-h-0">
        <TubeView />
      </main>
      <SoundBar />
      <PlayerOverlay key={`player-${generation}`} />
      <ImageViewer key={`viewer-${generation}`} />
      <MiniPlayer key={`mini-${generation}`} />
      <Settings key={`settings-${generation}`} />
      <PatchNotes />
      <Tutorial />
      <NewFolderPrompt key={`folders-${generation}`} />
      <MediaContextMenu key={`menu-${generation}`} />
      {switching && (
        // Opaque and above everything: while a switch runs, no card, list or
        // dialog of the old profile is visible or clickable under the new
        // profile's name.
        <div className="fixed inset-0 z-[500] grid place-items-center bg-bg text-dim text-sm" role="status" aria-live="polite">
          Profil wird gewechselt …
        </div>
      )}
      <Toast />
    </div>
  )
}
