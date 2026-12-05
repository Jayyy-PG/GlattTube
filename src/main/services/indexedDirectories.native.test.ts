import { expect, it, afterAll } from 'vitest'
import { join } from 'path'
import { registerLibraryIpc } from '../ipc/library'
import { ipc, makeTree, setupProfiles } from '../test/fixtures'
import { importFolders } from './import'
import { stopSearchReads } from './searchRead'

afterAll(async () => { await stopSearchReads() })

it('reads only registered, indexed folder paths with ancestors through profile-bound IPC', async () => {
  const source = makeTree({ 'Matches/Deep/clip.mp4': 'fixture', 'Other/skip.txt': 'not indexed' })
  setupProfiles(['A', 'B'], { A: { folders: [source] } })
  await importFolders([source], 'A')
  registerLibraryIpc(() => null)
  expect(await ipc('library:indexedDirectories', { __profile: 'A' })).toEqual({
    [source]: [join(source, 'Matches'), join(source, 'Matches', 'Deep')]
  })
  await expect(ipc('library:indexedDirectories', { __profile: 'B' })).rejects.toThrow('anderen Profil')
})
