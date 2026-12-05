import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { dialog, type BrowserWindow } from 'electron'
import { rmSync } from 'fs'
import { join } from 'path'
import { getDb, switchProfileDb } from '../db/connection'
import { mediaId } from '../db/id'
import { upsertMedia } from '../db/queries'
import { registerCategoriesIpc } from '../ipc/categories'
import { registerContentIpc } from '../ipc/content'
import { registerLibraryIpc } from '../ipc/library'
import { registerMediaIpc } from '../ipc/media'
import { switchToProfile } from '../ipc/profiles'
import { getProfileSettings } from './config'
import { gate, ipc, makeTree, queryFile, setupProfiles, until } from '../test/fixtures'
import { isSwitching, runProfileOperation } from './profileSession'

const trees: string[] = []
vi.mock('./ffmpeg', async (importOriginal) => ({
  ...await importOriginal<typeof import('./ffmpeg')>(),
  runFfmpeg: () => ({ promise: Promise.resolve(), cancel: () => undefined }),
  remuxAudio: async () => false,
  remuxToMp4: async () => false,
  remuxTranscodeToMp4: async () => false
}))
const win = { isDestroyed: () => false, webContents: { send: () => undefined } } as unknown as BrowserWindow
beforeAll(() => {
  registerCategoriesIpc(); registerContentIpc(); registerLibraryIpc(() => win); registerMediaIpc(() => win)
})
afterEach(() => {
  vi.restoreAllMocks()
  for (const t of trees.splice(0)) rmSync(t, { recursive: true, force: true })
})

const mutations: [string, unknown[]][] = [
  ['categories:rename', ['Original', 'Changed']], ['categories:merge', [['Original'], 'Changed']],
  ['categories:hide', ['Original']], ['categories:show', ['Original']],
  ['categories:dissolve', ['Original']], ['categories:pin', ['Original']], ['categories:unpin', ['Original']],
  ['playlist:view', ['playlist', {}]], ['playlist:rename', ['playlist', 'Renamed']], ['library:playbackView', [{ type: 'sound' }, 'shared']], ['library:directoryRoots', []], ['library:directoryChildren', ['root', 'root/sub']],
  ['history:clear', []], ['playlist:create', ['New']], ['playlist:delete', ['playlist']],
  ['library:showMedia', ['shared']], ['library:setFolderOrder', [['new']]],
  ['library:renameCategory', ['root', 'Original', 'Changed']], ['library:renameCategoryGlobal', ['Original', 'Changed']],
  ['library:setHidden', ['root', 'Original', true]], ['library:removeSubfolder', ['root', 'Original']],
  ['library:addFolders', []], ['library:addFiles', []], ['library:importPaths', [[]]],
  ['library:removeFolder', ['root']], ['library:rescanAll', [true]], ['library:dedupe', []],
  ['library:setLiked', [mediaId('shared'), true]], ['library:setCategory', [mediaId('shared'), 'Changed']],
  ['library:remove', [mediaId('shared')]], ['library:hideMedia', [mediaId('shared')]],
  ['media:update', [mediaId('shared'), { title: 'Changed', category: 'Changed', tags: [] }]],
  ['playlist:addItem', ['playlist', mediaId('shared')]], ['playlist:removeItem', ['playlist', mediaId('shared')]]
]

function profiles() {
  const fixture = setupProfiles(['A', 'B'], Object.fromEntries(['A', 'B'].map((id) => [id, {
    folders: ['root'], hiddenMediaPaths: ['shared'], hiddenCategories: ['Original'], pinnedCategories: ['Original']
  }])))
  for (const id of ['B', 'A']) {
    switchProfileDb(fixture.dbPath(id))
    upsertMedia({ id: mediaId('shared'), path: 'shared', title: 'Original', category: 'Original', sourceCategory: 'Original',
      type: 'video', root: 'root', added: '2020', filedate: '2020', size: 1 })
    getDb().exec("INSERT INTO playlists VALUES ('playlist', 'Original', '2020')")
    getDb().prepare('INSERT INTO history VALUES (?, ?)').run(mediaId('shared'), '2020')
  }
  return fixture
}
function snapshot(db: string, id: string) {
  return { settings: getProfileSettings(id), media: queryFile(db, 'SELECT * FROM media'),
    playlists: queryFile(db, 'SELECT * FROM playlists'), history: queryFile(db, 'SELECT * FROM history'),
    items: queryFile(db, 'SELECT * FROM playlist_items') }
}

describe('M1.2 delayed profile-bound mutations', () => {
  it.each(['media:trim', 'media:compress', 'media:cancel', 'media:audioSwap', 'media:remux', 'media:remuxTranscode'])(
    '%s refuses delayed media work from A before launching file activity', async (channel) => {
      const t = makeTree({ 'clip.mp4': 'SOURCE' }); trees.push(t)
      setupProfiles(['A', 'B'])
      const path = join(t, 'clip.mp4')
      const args = channel === 'media:cancel' ? [] : ['media:trim', 'media:compress'].includes(channel)
        ? [{ input: path, output: join(t, 'out.mp4'), start: 0, end: 1, durationSecs: 1, targetMB: 1 }]
        : [path, 0]
      expect((await switchToProfile('B', () => null)).ok).toBe(true)
      await expect(ipc(channel, ...args, { __profile: 'A' })).rejects.toThrow(/Profil/)
    }
  )
  it.each(mutations)('%s rejects delayed A delivery after B becomes active', async (channel, args) => {
    const { dbPath } = profiles()
    const beforeA = snapshot(dbPath('A'), 'A'), beforeB = snapshot(dbPath('B'), 'B')
    const deliver = gate()
    const pending = deliver.promise.then(() => ipc(channel, ...args, { __profile: 'A' }))
    const observed = pending.then(() => 'accepted', () => 'refused')
    expect((await switchToProfile('B', () => null)).ok).toBe(true)
    deliver.open()
    expect(await observed).toBe('refused')
    expect(snapshot(dbPath('B'), 'B')).toEqual(beforeB)
    expect(snapshot(dbPath('A'), 'A')).toEqual(beforeA)
  })

  it.each(mutations)('%s refuses a missing origin token', async (channel, args) => {
    const { dbPath } = profiles()
    const before = snapshot(dbPath('A'), 'A')
    await expect(ipc(channel, ...args)).rejects.toThrow(/Profil/)
    expect(snapshot(dbPath('A'), 'A')).toEqual(before)
  })

  it.each(['library:addFolders', 'library:addFiles'])('%s captures A before its dialog, rejecting a late selection', async (channel) => {
    const t = makeTree({ 'clip.mp4': 'MEDIA' }); trees.push(t)
    const picked = channel.endsWith('Folders') ? t : join(t, 'clip.mp4')
    const { dbPath } = setupProfiles(['A', 'B'], { A: { ignoredPaths: [picked] }, B: { ignoredPaths: [picked] } })
    const beforeA = snapshot(dbPath('A'), 'A'), beforeB = snapshot(dbPath('B'), 'B')
    const selected = gate()
    vi.spyOn(dialog, 'showOpenDialog').mockImplementation((async () => {
      await selected.promise
      return { canceled: false, filePaths: [picked] }
    }) as never)
    const pending = ipc(channel, { __profile: 'A' }).then(() => 'accepted', () => 'refused')
    expect((await switchToProfile('B', () => null)).ok).toBe(true)
    selected.open()
    expect(await pending).toBe('refused')
    expect(snapshot(dbPath('B'), 'B')).toEqual(beforeB)
    expect(snapshot(dbPath('A'), 'A')).toEqual(beforeA)
  })

  it('rejects a picker from the previous A session even after A becomes active again', async () => {
    const { dbPath } = setupProfiles(['A', 'B'])
    const before = snapshot(dbPath('A'), 'A')
    const selected = gate()
    vi.spyOn(dialog, 'showOpenDialog').mockImplementation((async () => {
      await selected.promise
      return { canceled: true, filePaths: [] }
    }) as never)
    const pending = ipc('library:addFiles', { __profile: 'A' }).then(() => 'accepted', () => 'refused')
    expect((await switchToProfile('B', () => null)).ok).toBe(true)
    expect((await switchToProfile('A', () => null)).ok).toBe(true)
    selected.open()
    expect(await pending).toBe('refused')
    expect(snapshot(dbPath('A'), 'A')).toEqual(before)
  })

  it('still imports a selected file into the original active profile', async () => {
    const t = makeTree({ 'clip.mp4': 'MEDIA' }); trees.push(t)
    const file = join(t, 'clip.mp4')
    const { dbPath } = setupProfiles(['A', 'B'], { A: { ignoredPaths: [file] } })
    vi.spyOn(dialog, 'showOpenDialog').mockResolvedValue({ canceled: false, filePaths: [file] })
    await ipc('library:addFiles', { __profile: 'A' })
    expect(queryFile(dbPath('A'), 'SELECT path FROM media')).toEqual([{ path: file }])
    expect(queryFile(dbPath('B'), 'SELECT path FROM media')).toEqual([])
    expect(getProfileSettings('A').ignoredPaths).toEqual([])
  })

  it.each(['library:addFiles', 'library:addFolders'])('%s refuses a dialog result while a switch is waiting for a writer', async (channel) => {
    const t = makeTree({ 'clip.mp4': 'MEDIA' }); trees.push(t)
    const picked = channel.endsWith('Folders') ? t : join(t, 'clip.mp4')
    const { dbPath } = setupProfiles(['A', 'B'], { A: { ignoredPaths: [picked] } })
    const before = snapshot(dbPath('A'), 'A')
    const selected = gate(), writer = gate()
    vi.spyOn(dialog, 'showOpenDialog').mockImplementation((async () => {
      await selected.promise
      return { canceled: false, filePaths: [picked] }
    }) as never)
    const held = runProfileOperation('fileop', 'A', () => writer.promise)
    const pending = ipc(channel, { __profile: 'A' }).then(() => 'accepted', () => 'refused')
    const switching = switchToProfile('B', () => null)
    try {
      await until(isSwitching)
      selected.open()
      expect(await pending).toBe('refused')
      expect(snapshot(dbPath('A'), 'A')).toEqual(before)
    } finally {
      selected.open(); writer.open()
      await held; await pending; await switching
    }
  })
})
