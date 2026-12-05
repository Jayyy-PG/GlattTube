import { expect, it } from 'vitest'
import { setupProfiles, ipc } from '../test/fixtures'
import { registerThumbnailIpc } from '../ipc/thumbnails'
import { tracePreviewRequests } from './previewDiagnostics'
import { setActiveProfileId } from './config'
import { currentActionGeneration } from './profileSession'
it('serves protocol evidence only through the original profile-bound production IPC context', async () => {
  setupProfiles(['A','B']); registerThumbnailIpc()
  const context={__profile:'A',__generation:currentActionGeneration()}
  const handler=tracePreviewRequests(async()=>new Response(null,{status:403}),'glatt-app://bundle')
  await handler(new Request('glatt-media://local/fixture?preview=aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'))
  expect(await ipc('thumb:previewDiagnostics',context)).toMatchObject([{status:403,profile:'A'}])
  setActiveProfileId('B')
  await expect(ipc('thumb:previewDiagnostics',context)).rejects.toThrow(/anderen Profil/)
  expect(await ipc('thumb:previewDiagnostics',{__profile:'B',__generation:currentActionGeneration()})).toEqual([])
})
