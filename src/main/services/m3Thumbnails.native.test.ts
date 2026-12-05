import { afterEach, expect, it, vi } from 'vitest'
import { promises as fs } from 'fs'
import { join } from 'path'
import { createHash } from 'crypto'
import { gate, ipc, makeTree as makeFixtureTree, setupProfiles, until } from '../test/fixtures'
import { registerThumbnailIpc } from '../ipc/thumbnails'
import { setActiveProfileId, setProfileArchiveMode, updateActiveProfileSettings } from './config'
import { performSwitch } from './profileSession'
import { switchProfileDb } from '../db/connection'
import { paths } from './paths'
import { getMedia, setDuration, setThumb, upsertMedia } from '../db/queries'
const ff = vi.hoisted(() => ({ times: [] as number[], owned:new Map<string,{path:string;ino:bigint;dev:bigint}>(),calls: [] as string[], run: null as null | ((out: string) => Promise<{ ok: boolean; durationSecs: number | null; poorFrame?: boolean }>) }))
vi.mock('./ffmpeg', () => ({
  generateThumb: async(_source:string,out:string,_time:number,_compat:boolean,signal:AbortSignal,publication:string)=>{ff.times.push(_time);ff.calls.push(out);const result=await ff.run!(out);const st=await fs.stat(out,{bigint:true});ff.owned.set(out,{path:out,ino:st.ino,dev:st.dev});let path=out;if(result.ok&&!signal.aborted){try{await fs.link(out,publication);await fs.unlink(out);ff.owned.delete(out);path=publication}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error}}return{...result,path}},
  probeDuration: async () => null,
  cleanupMediaOutput:async(file:string)=>{const identity=ff.owned.get(file);if(!identity)return false;return (await import('./fileTransferIo')).removeOwnedFile(identity).then(r=>r==='removed')}
}))
function makeTree(spec:Record<string,string>):string{const root=makeFixtureTree(spec);updateActiveProfileSettings(settings=>({...settings,folders:[root]}));return root}
const roots: string[] = []
afterEach(async () => { ff.times = []; ff.calls = []; ff.run = null;ff.owned.clear(); for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }) })

it.each([0.4, 120, 14400])('starts a %s-second video thumbnail at its midpoint and reuses its warm cache', async duration => {
  setupProfiles(['A']); registerThumbnailIpc()
  const root = makeTree({ 'clip.mp4': 'synthetic' }); roots.push(root)
  const src = join(root, 'clip.mp4'), id = `midpoint-${duration}`
  upsertMedia({ id, path: src, type: 'video', title: 'Clip', category: '', sourceCategory: '', root, added: '2020', filedate: '2020', size: 9 })
  setDuration(id, duration)
  ff.run = async file => { await fs.writeFile(file, Buffer.from([255,216,255,217])); return { ok: true, durationSecs: duration } }
  await ipc('thumb:ensure', id, src, { __profile: 'A' })
  await ipc('thumb:ensure', id, src, { __profile: 'A' })
  expect(ff.times).toEqual([duration / 2])
})

it('tries only three fast midpoint-region frames when all frames are black', async () => {
  setupProfiles(['A']); registerThumbnailIpc()
  const root = makeTree({ 'black.mp4': 'synthetic' }); roots.push(root)
  const src = join(root, 'black.mp4'), id = 'black'
  upsertMedia({ id, path: src, type: 'video', title: 'Black', category: '', sourceCategory: '', root, added: '2020', filedate: '2020', size: 9 })
  setDuration(id, 100)
  ff.run = async file => { await fs.writeFile(file, Buffer.from([255,216,255,217])); return { ok: true, durationSecs: 100, poorFrame: true } }
  expect(await ipc('thumb:ensure', id, src, { __profile: 'A' })).toMatchObject({ duration: 100 })
  expect(ff.times).toEqual([50, 35, 65])
})

it('keeps an old video cache for background requests and upgrades only the demanded visible card', async () => {
  setupProfiles(['A']); registerThumbnailIpc()
  const root = makeTree({ 'old.mp4': 'synthetic' }); roots.push(root)
  const src = join(root, 'old.mp4'), id = 'old-cache'
  upsertMedia({ id, path: src, type: 'video', title: 'Old', category: '', sourceCategory: '', root, added: '2020', filedate: '2020', size: 9 })
  setDuration(id, 100)
  const stat = await fs.stat(src), stamp = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
  const hash = createHash('sha256').update(`${id}\0${src}\0${stamp}`).digest('hex')
  const legacy = join(paths.thumbsDir(), `${hash}.jpg`)
  await fs.writeFile(legacy, Buffer.from([255,216,255,217])); setThumb(id, legacy)
  ff.run = async file => { await fs.writeFile(file, Buffer.from([255,216,255,217])); return { ok: true, durationSecs: 100 } }
  expect(await ipc('thumb:ensure', id, src, false, { id: 'background', priority: 'background' }, { __profile: 'A' })).toMatchObject({ thumb: legacy })
  expect(ff.times).toEqual([])
  const visible = await ipc<{ thumb: string }>('thumb:ensure', id, src, false, { id: 'visible', priority: 'visible' }, { __profile: 'A' })
  expect(visible.thumb).not.toBe(legacy)
  expect(ff.times).toEqual([50])
  await ipc('thumb:ensure', id, src, false, { id: 'visible2', priority: 'visible' }, { __profile: 'A' })
  expect(ff.times).toEqual([50])
})

it('keeps the video cache identity separate across profiles sharing an ID and physical source', async () => {
  const { dbPath } = setupProfiles(['A', 'B']); registerThumbnailIpc()
  const root = makeTree({ 'shared.mp4': 'synthetic' }); roots.push(root)
  const src = join(root, 'shared.mp4'), id = 'shared-profile-id'
  const row = { id, path: src, type: 'video' as const, title: 'Shared', category: '', sourceCategory: '', root, added: '2020', filedate: '2020', size: 9 }
  upsertMedia(row); setDuration(id, 100)
  ff.run = async file => { await fs.writeFile(file, Buffer.from([255,216,255,217])); return { ok: true, durationSecs: 100 } }
  const a = await ipc<{ thumb: string }>('thumb:ensure', id, src, { __profile: 'A' })
  await performSwitch('B', { stopWatcher() {}, openDb: profile => switchProfileDb(dbPath(profile)), persistActive: setActiveProfileId, startWatcher() {} })
  updateActiveProfileSettings(settings => ({ ...settings, folders: [root] }))
  upsertMedia(row); setDuration(id, 100)
  const b = await ipc<{ thumb: string }>('thumb:ensure', id, src, { __profile: 'B' })
  expect(a.thumb).not.toBeNull(); expect(b.thumb).not.toBeNull()
  expect(a.thumb).not.toBe(b.thumb)
  expect(ff.times).toEqual([50, 50])
})

it('upgrades a legacy thumbnail after queued background demand is promoted to visible', async () => {
  setupProfiles(['A']); registerThumbnailIpc()
  const root = makeTree({ 'clip.mp4': 'synthetic', 'busy.png': 'synthetic' }); roots.push(root)
  const src = join(root, 'clip.mp4'), id = 'promoted-legacy'
  upsertMedia({ id, path: src, type: 'video', title: 'Clip', category: '', sourceCategory: '', root, added: '2020', filedate: '2020', size: 9 }); setDuration(id, 100)
  const legacy = join(paths.thumbsDir(), `${id}.jpg`)
  await fs.writeFile(legacy, Buffer.from([255,216,255,217])); await fs.utimes(legacy, new Date(), new Date(Date.now() + 2000))
  const hold = gate()
  ff.run = async file => { await hold.promise; await fs.writeFile(file, Buffer.from([255,216,255,217])); return { ok: true, durationSecs: 100 } }
  const busy = Array.from({ length: 4 }, (_, n) => ipc('thumb:ensure', `promotion-busy-${n}`, join(root, 'busy.png'), { __profile: 'A' }))
  await until(() => ff.calls.length === 4)
  const queued = ipc<{ thumb: string }>('thumb:ensure', id, src, false, { id: 'promoted-card', priority: 'background' }, { __profile: 'A' })
  await ipc('thumb:demand', 'promoted-card', 'visible', { __profile: 'A' })
  hold.open()
  const result = await queued; await Promise.all(busy)
  expect(result.thumb).not.toBe(legacy)
  expect(ff.times).toEqual([0, 0, 0, 0, 50])
})

it('B3 promotes an already queued visible request without starting a duplicate decoder', async () => {
  setupProfiles(['A']); registerThumbnailIpc()
  const root = makeTree({ 'source.png': 'synthetic' }); roots.push(root)
  const holds = Array.from({ length: 4 }, gate), started: number[] = []
  let n = 0
  ff.run = async file => { const index = n++; started.push(index); if (index < 4) await holds[index].promise; await fs.writeFile(file, Buffer.from([255,216,255,217])); return { ok: true, durationSecs: null } }
  const request = (id: string, demand?: object) => ipc<{ thumb: string | null }>('thumb:ensure', id, join(root, 'source.png'), false, demand, { __profile: 'A' })
  const busy = Array.from({ length: 4 }, (_, i) => request(`busy-${i}`))
  await until(() => started.length === 4)
  const order: string[] = []
  const promoted = request('promote', { id: 'visible-card', priority: 'background' }).then(r => { order.push('promote'); return r })
  const background = Array.from({ length: 8 }, (_, i) => request(`background-${i}`).then(r => { order.push('background'); return r }))
  const duplicate = request('promote', { id: 'visible-card', priority: 'visible' })
  holds[0].open()
  try {
    await promoted
    expect(order[0]).toBe('promote')
  } finally { holds.forEach(g => g.open()); await Promise.all([...busy, ...background, duplicate]) }
  expect(ff.calls).toHaveLength(13)
})

it('B3 unmount removes queued demand and preserves an independent caller sharing the same work', async () => {
  setupProfiles(['A']); registerThumbnailIpc()
  const root = makeTree({ 'source.png': 'synthetic' }); roots.push(root)
  const hold = gate()
  ff.run = async file => { await hold.promise; await fs.writeFile(file, Buffer.from([255,216,255,217])); return { ok: true, durationSecs: null } }
  const request = (id: string, demand?: object) => ipc('thumb:ensure', id, join(root, 'source.png'), false, demand, { __profile: 'A' })
  const busy = Array.from({ length: 4 }, (_, i) => request(`unmount-busy-${i}`))
  await until(() => ff.calls.length === 4)
  const abandoned = request('abandoned', { id: 'gone', priority: 'visible' })
  const shared = request('shared', { id: 'shared-card', priority: 'visible' })
  const independent = request('shared')
  await ipc('thumb:demand', 'gone', null, { __profile: 'A' })
  await ipc('thumb:demand', 'shared-card', null, { __profile: 'A' })
  expect(await abandoned).toEqual({ thumb: null, duration: null })
  hold.open(); await Promise.all([...busy, shared, independent])
  expect(ff.calls).toHaveLength(5)
})

it('B3 admits old background work during continuous visible demand', async () => {
  setupProfiles(['A']); registerThumbnailIpc()
  const root = makeTree({ 'source.png': 'synthetic' }); roots.push(root)
  const holds = Array.from({ length: 4 }, gate)
  let started = 0
  ff.run = async file => { const n = started++; if (n < 4) await holds[n].promise; await fs.writeFile(file, Buffer.from([255,216,255,217])); return { ok: true, durationSecs: null } }
  const request = (id: string, demand?: object) => ipc('thumb:ensure', id, join(root, 'source.png'), false, demand, { __profile: 'A' })
  const busy = Array.from({ length: 4 }, (_, i) => request(`fair-busy-${i}`))
  await until(() => started === 4)
  const order: string[] = []
  const old = request('old-background').then(() => order.push('background'))
  const visible = Array.from({ length: 20 }, (_, i) => request(`visible-${i}`, { id: `fair-${i}`, priority: 'visible' }).then(() => order.push('visible')))
  holds[0].open()
  try { await old; expect(order.indexOf('background')).toBeLessThanOrEqual(4) }
  finally { holds.forEach(h => h.open()); await Promise.all([...busy, ...visible]) }
})

it('B3 a remounted card waits for cancelled native work then gets a fresh thumbnail', async () => {
  setupProfiles(['A']); registerThumbnailIpc()
  const root = makeTree({ 'source.png': 'synthetic' }); roots.push(root)
  const hold = gate()
  ff.run = async file => { await hold.promise; await fs.writeFile(file, Buffer.from([255,216,255,217])); return { ok: true, durationSecs: null } }
  const request = (demand: string) => ipc<{ thumb: string | null }>('thumb:ensure', 'remount', join(root, 'source.png'), false, { id: demand, priority: 'visible' }, { __profile: 'A' })
  const old = request('old-card')
  await until(() => ff.calls.length === 1)
  await ipc('thumb:demand', 'old-card', null, { __profile: 'A' })
  const fresh = request('new-card')
  hold.open()
  expect((await old).thumb).toBeNull()
  expect((await fresh).thumb).not.toBeNull()
  expect(ff.calls).toHaveLength(2)
})

it('drops obsolete queued thumbnail work and stale responses after a real SQLite profile switch', async () => {
  const { dbPath } = setupProfiles(['A', 'B']); registerThumbnailIpc()
  const root = makeTree({ 'source.png': 'synthetic' }); roots.push(root)
  const hold = gate()
  ff.run = async out => { await hold.promise; await fs.writeFile(out, Buffer.from([255,216,255,217])); return { ok: true, durationSecs: null } }
  const jobs = Array.from({ length: 8 }, (_, i) => ipc<{ thumb: string | null }>('thumb:ensure', `stale-${i}`, join(root, 'source.png'), { __profile: 'A' }))
  await until(() => ff.calls.length === 4)
  await performSwitch('B', { stopWatcher: () => {}, openDb: id => switchProfileDb(dbPath(id)), persistActive: setActiveProfileId, startWatcher: () => {} })
  hold.open()
  const results = await Promise.all(jobs)
  expect(ff.calls).toHaveLength(4)
  expect(results.every(result => result.thumb === null)).toBe(true)
})

it('regenerates an invalid cached thumbnail instead of treating path existence as success', async () => {
  setupProfiles(['A']); registerThumbnailIpc()
  const root = makeTree({ 'source.png': 'synthetic' }); roots.push(root)
  const id = 'corrupt-m3', out = join(paths.thumbsDir(), `${id}.jpg`)
  await fs.writeFile(out, '')
  ff.run = async file => { await fs.writeFile(file, Buffer.from([255,216,255,217])); return { ok: true, durationSecs: null } }
  await ipc('thumb:ensure', id, join(root, 'source.png'), { __profile: 'A' })
  expect(ff.calls).toHaveLength(1)
})

it('invalidates same-size source edits and reuses an unchanged warm cache', async () => {
  setupProfiles(['A']); registerThumbnailIpc()
  const root = makeTree({ 'source.png': 'AAAA' }); roots.push(root)
  const src = join(root, 'source.png'), id = 'source-edit-m3'
  ff.run = async file => { await fs.writeFile(file, Buffer.from([255,216,255,217])); return { ok: true, durationSecs: null } }
  await ipc('thumb:ensure', id, src, { __profile: 'A' })
  await ipc('thumb:ensure', id, src, { __profile: 'A' })
  expect(ff.calls).toHaveLength(1)
  await fs.writeFile(src, 'BBBB')
  await fs.utimes(src, new Date(), new Date(Date.now() + 2000))
  await ipc('thumb:ensure', id, src, { __profile: 'A' })
  expect(ff.calls).toHaveLength(2)
})

it('invalidates derived thumbnail metadata on a changed scan stamp while retaining the media ID', () => {
  setupProfiles(['A'])
  const row = { id: 'stamp', path: 'synthetic', type: 'video' as const, title: 'Original', category: 'Folder', sourceCategory: 'Folder', root: '', added: '2020', filedate: '2020', size: 4 }
  upsertMedia(row); setThumb(row.id, 'old.jpg'); setDuration(row.id, 12)
  upsertMedia(row)
  expect(getMedia(row.id)).toMatchObject({ thumbPath: 'old.jpg', durationSecs: 12 })
  upsertMedia({ ...row, title: 'scanner-name', filedate: '2021' })
  expect(getMedia(row.id)).toMatchObject({ id: 'stamp', title: 'Original', thumbPath: null, durationSecs: null })
})

it('retains valid legacy cache and deduplicates same-profile cold work', async () => {
  setupProfiles(['A']); registerThumbnailIpc()
  const root = makeTree({ 'source.png': 'synthetic' }); roots.push(root)
  const src = join(root, 'source.png'), legacy = join(paths.thumbsDir(), 'legacy-m3.jpg')
  await fs.writeFile(legacy, Buffer.from([255,216,255,217]))
  await fs.utimes(legacy, new Date(), new Date(Date.now() + 1000))
  expect(await ipc('thumb:ensure', 'legacy-m3', src, { __profile: 'A' })).toMatchObject({ thumb: legacy })
  expect(ff.calls).toHaveLength(0)
  const hold = gate()
  ff.run = async file => { await hold.promise; await fs.writeFile(file, Buffer.from([255,216,255,217])); return { ok: true, durationSecs: null } }
  const jobs = Array.from({ length: 3 }, () => ipc('thumb:ensure', 'duplicate-m3', src, { __profile: 'A' }))
  await until(() => ff.calls.length > 0)
  hold.open(); await Promise.all(jobs)
  expect(ff.calls).toHaveLength(1)
})

it('keeps archive decoding at two jobs and drops excess queued work under fast scrolling', async () => {
  setupProfiles(['A']); setProfileArchiveMode('A', true); registerThumbnailIpc()
  const root = makeTree({ 'source.png': 'synthetic' }); roots.push(root)
  const hold = gate()
  let active = 0, peak = 0, settled = 0
  ff.run = async file => {
    peak = Math.max(peak, ++active); await hold.promise
    await fs.writeFile(file, Buffer.from([255,216,255,217])); active--
    return { ok: true, durationSecs: null }
  }
  const jobs = Array.from({ length: 1000 }, (_, n) => ipc('thumb:ensure', `scroll-${n}`, join(root, 'source.png'), { __profile: 'A' }).then(result => { settled++; return result }))
  await until(() => ff.calls.length === 2 && settled === 798)
  hold.open(); await Promise.all(jobs)
  expect(peak).toBe(2)
  expect(ff.calls).toHaveLength(202)
  expect(settled).toBe(1000)
}, 30000)
