import { handleBound, throwRefused } from './bound'
import { getActiveProfileId, getProfileSettings } from '../services/config'
import { admitWriter } from '../services/profileSession'
import { readLibraryVolumes } from '../services/libraryVolumes'

export function registerVolumesIpc(): void {
  handleBound('library:volumes', async () => {
    const profileId = getActiveProfileId(), context = admitWriter(profileId)
    const roots = [...getProfileSettings(profileId).folders]
    const result = await readLibraryVolumes(roots)
    if (!context?.isValid()) throwRefused('Profilkontext der Laufwerksansicht ist abgelaufen.')
    return result
  })
}
