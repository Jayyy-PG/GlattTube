import { beforeAll, expect, it, vi } from 'vitest'
import { readLibraryVolumes } from './libraryVolumes'
import { registerVolumesIpc } from '../ipc/volumes'
import { ipc, setupProfiles, gate } from '../test/fixtures'
import { switchToProfile } from '../ipc/profiles'

vi.mock('./libraryVolumes', () => ({ readLibraryVolumes: vi.fn(async () => []) }))
beforeAll(() => registerVolumesIpc())
it('takes sources only from the calling profile and rejects late results after switching', async () => {
  setupProfiles(['A', 'B'], { A: { folders: ['H:\\fixture-a'] }, B: { folders: ['E:\\fixture-b'] } })
  const delayed = gate()
  vi.mocked(readLibraryVolumes).mockImplementationOnce(async roots => { await delayed.promise; return roots.map(root => ({ id: 'H:', label: 'H:', roots: [root], kind: 'drive', available: null })) })
  const pending = ipc('library:volumes', { __profile: 'A' }).then(() => 'accepted', () => 'refused')
  expect(readLibraryVolumes).toHaveBeenLastCalledWith(['H:\\fixture-a'])
  await switchToProfile('B', () => null)
  delayed.open()
  expect(await pending).toBe('refused')
  await expect(ipc('library:volumes', { __profile: 'A' })).rejects.toThrow(/Profil/)
  await ipc('library:volumes', { __profile: 'B' })
  expect(readLibraryVolumes).toHaveBeenLastCalledWith(['E:\\fixture-b'])
})
