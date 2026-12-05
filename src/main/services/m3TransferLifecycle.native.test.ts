import { afterEach, expect, it, vi } from 'vitest'
import * as threads from 'worker_threads'
import { existsSync, readFileSync, writeFileSync, rmSync } from 'fs'
import { join } from 'path'
import { makeTree, until } from '../test/fixtures'
vi.mock('worker_threads', async original => ({ ...await original<typeof import('worker_threads')>() }))
afterEach(() => vi.restoreAllMocks())

it.each(['before-publication', 'after-publication', 'before-deletion'] as const)('B1 keeps drain and the Move outstanding when its JS worker dies %s', async stage => {
  vi.resetModules()
  const root = makeTree({ 'source/clip.mp4': 'B1-SAFE-CONTENT' })
  const source = join(root, 'source', 'clip.mp4'), destination = join(root, 'target')
  const ready = join(root, 'ready'), release = join(root, 'release'), finished = join(root, 'finished')
  const workers: threads.Worker[] = [], RealWorker = threads.Worker
  vi.spyOn(threads, 'Worker').mockImplementation((function (script: string, options: threads.WorkerOptions) {
    const worker = new RealWorker(script, options); workers.push(worker); return worker
  }) as never)
  const service = await import('./transferDispatch')
  const real = service.dispatchTransfer
  vi.spyOn(service, 'dispatchTransfer').mockImplementation(command => {
    const request = JSON.parse(command.input)
    if (stage === 'before-deletion' ? request.action !== 'remove' || request.path !== source : request.action !== 'link') return real(command)
    const pause = `
        System.IO.File.WriteAllText(${JSON.stringify(ready)}, System.Diagnostics.Process.GetCurrentProcess().Id.ToString());
        while (!System.IO.File.Exists(${JSON.stringify(release)})) System.Threading.Thread.Sleep(5);
    `
    const boundary = stage === 'before-publication' ? 'PublicationAttempted = true;' : stage === 'after-publication' ? 'return "linked";' : 'uint delete = destructive'
    const script = Buffer.from(command.args.at(-1)!, 'base64').toString('utf16le')
      .replace(boundary, pause + boundary)
      .replace('return "removed";', `System.IO.File.WriteAllText(${JSON.stringify(finished)}, "closed"); return "removed";`)
    return real({ ...command, args: [...command.args.slice(0, -1), Buffer.from(script, 'utf16le').toString('base64')] })
  })
  const { transferFile } = await import('./fileOps')
  const { runProfileOperation, performSwitch } = await import('./profileSession')
  const { setupProfiles } = await import('../test/fixtures')
  const { dbPath } = setupProfiles(['A', 'B'])
  const { switchProfileDb } = await import('../db/connection')
  const { setActiveProfileId, getActiveProfileId } = await import('./config')
  let settled = false, drained = false
  const move = runProfileOperation('fileop', 'A', () => transferFile(source, destination, 'move'), { cancellable: true })
    .then(result => { settled = true; return result })
  let drain: Promise<void> | undefined
  let observed: { settled: boolean; drained: boolean } | undefined
  try {
    await until(() => existsSync(ready), 15000)
    await workers.at(-1)!.terminate() // ONLY the orchestration isolate, not the native process
    drain = service.drainTransfers().then(() => { drained = true })
    await new Promise(done => setTimeout(done, 150))
    observed = { settled, drained }
    expect(existsSync(source)).toBe(true)
    const switching = await performSwitch('B', { stopWatcher: () => {}, openDb: id => switchProfileDb(dbPath(id)), persistActive: setActiveProfileId, startWatcher: () => {} }, { waitMs: 30 })
    expect(switching.ok).toBe(false)
    expect(getActiveProfileId()).toBe('A')
  } finally {
    writeFileSync(release, 'go')
    const result = await move
    expect(result).toMatchObject({ ok: true, moved: true })
    expect(existsSync(source)).toBe(false)
    expect(readFileSync(join(destination, 'clip.mp4'), 'utf8')).toBe('B1-SAFE-CONTENT')
    await drain
    if (existsSync(ready)) {
      const pid = Number(readFileSync(ready, 'utf8'))
      await until(() => { try { process.kill(pid, 0); return false } catch { return true } }, 15000)
    }
    rmSync(root, { recursive: true, force: true })
    ;(await import('../db/connection')).closeDb()
  }
  expect(observed, 'neither the operation nor drain may settle while the native owner is paused').toEqual({ settled: false, drained: false })
}, 45000)

it('B1 native timeout still closes a destructive helper after launcher loss, before the queued helper starts', async () => {
  vi.resetModules()
  const root = makeTree({ source: 'KEEP' }), marker = join(root, 'pid'), release = join(root, 'release')
  const workers: threads.Worker[] = [], RealWorker = threads.Worker
  vi.spyOn(threads, 'Worker').mockImplementation((function (script: string, options: threads.WorkerOptions) {
    const worker = new RealWorker(script, options); workers.push(worker); return worker
  }) as never)
  const service = await import('./transferDispatch')
  const command = { executable: process.execPath, input: '', maxBuffer: 65536, timeout: 15000,
    args: ['-e', `const fs=require('fs');fs.writeFileSync(${JSON.stringify(marker)},String(process.pid));const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){fs.unlinkSync(${JSON.stringify(join(root, 'source'))});clearInterval(timer)}},5)`] }
  const first = service.dispatchTransfer(command)
  let secondStarted = false
  const second = service.dispatchTransfer({ ...command, args: ['-e', "console.log('next')"] }).then(r => { secondStarted = true; return r })
  try {
    await until(() => existsSync(marker), 10000)
    await workers[0].terminate()
    let drained = false
    const draining = service.drainTransfers().then(() => { drained = true })
    await new Promise(done => setTimeout(done, 100))
    expect(drained).toBe(false); expect(secondStarted).toBe(false)
    const result = await first
    expect(result.error).toBeTruthy()
    const pid = Number(readFileSync(marker, 'utf8'))
    expect(() => process.kill(pid, 0), 'timeout must own and close the actual native process').toThrow()
    writeFileSync(release, 'late release must not delete')
    expect((await second).stdout.trim()).toBe('next')
    await draining
    expect(readFileSync(join(root, 'source'), 'utf8')).toBe('KEEP')
  } finally { writeFileSync(release, 'go'); await first; await second; rmSync(root, { recursive: true, force: true }) }
}, 40000)

it('B1 repeated launcher crashes never release a native slot before its independent close', async () => {
  vi.resetModules()
  const root = makeTree({}), workers: threads.Worker[] = [], RealWorker = threads.Worker
  vi.spyOn(threads, 'Worker').mockImplementation((function (script: string, options: threads.WorkerOptions) {
    const worker = new RealWorker(script, options); workers.push(worker); return worker
  }) as never)
  const service = await import('./transferDispatch')
  const jobs: Promise<import('./transferDispatch').TransferReply>[] = []
  try {
    for (const n of [0, 1]) {
      jobs.push(service.dispatchTransfer({ executable: process.execPath, input: '', maxBuffer: 1024, timeout: 10000,
        args: ['-e', `const fs=require('fs');fs.writeFileSync(${JSON.stringify(join(root, `ready${n}`))},'ready');const t=setInterval(()=>{if(fs.existsSync(${JSON.stringify(join(root, `go${n}`))})){clearInterval(t);console.log('closed${n}')}},5)`] }))
      await until(() => existsSync(join(root, `ready${n}`)), 10000)
      await workers[n].terminate()
      if (n === 0) expect(existsSync(join(root, 'ready1'))).toBe(false)
      let drained = false
      const drain = service.drainTransfers().then(() => { drained = true })
      await new Promise(done => setTimeout(done, 60))
      expect(drained).toBe(false)
      writeFileSync(join(root, `go${n}`), 'go')
      expect((await jobs[n]).stdout.trim()).toBe(`closed${n}`)
      await drain
    }
  } finally {
    for (const n of [0, 1]) writeFileSync(join(root, `go${n}`), 'go')
    await Promise.all(jobs); rmSync(root, { recursive: true, force: true })
  }
}, 30000)

it('B1 loss of the independent close channel fails closed instead of claiming the native owner is drained', async () => {
  vi.resetModules()
  const root = makeTree({}), marker = join(root, 'pid'), release = join(root, 'release'), RealWorker = threads.Worker
  vi.spyOn(threads, 'Worker').mockImplementation((function (script: string, options: threads.WorkerOptions) {
    const data = options.workerData
    return new RealWorker(script, { ...options, workerData: { ...data,
      source: data.source.replace('running = true; clearTimeout(startup);', 'running = true; setTimeout(() => socket.destroy(), 100); clearTimeout(startup);') } })
  }) as never)
  const service = await import('./transferDispatch')
  let settled = false, drained = false
  void service.dispatchTransfer({ executable: process.execPath, input: '', maxBuffer: 1024, timeout: 5000,
    args: ['-e', `const fs=require('fs');fs.writeFileSync(${JSON.stringify(marker)},String(process.pid));const t=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)}))clearInterval(t)},5)`] }).then(() => { settled = true }, () => { settled = true })
  try {
    await until(() => existsSync(marker), 10000)
    void service.drainTransfers().then(() => { drained = true })
    await new Promise(done => setTimeout(done, 250))
    expect({ settled, drained }).toEqual({ settled: false, drained: false })
  } finally {
    writeFileSync(release, 'go')
    if (existsSync(marker)) {
      const pid = Number(readFileSync(marker, 'utf8'))
      await until(() => { try { process.kill(pid, 0); return false } catch { return true } }, 10000)
    }
    rmSync(root, { recursive: true, force: true })
  }
  expect({ settled, drained }).toEqual({ settled: false, drained: false })
}, 20000)

it('B1 cannot authorize a late owner connection after the launcher failed before authorization', async () => {
  vi.resetModules()
  const root = makeTree({}), marker = join(root, 'owner-pid'), touched = join(root, 'unauthorized')
  const RealWorker = threads.Worker
  let launcher: threads.Worker | undefined
  vi.spyOn(threads, 'Worker').mockImplementation((function (script: string, options: threads.WorkerOptions) {
    const data = options.workerData
    launcher = new RealWorker(script, { ...options, workerData: { ...data,
      source: data.source.replace('const socket = net.connect(pipe);', `require('fs').writeFileSync(${JSON.stringify(marker)},String(process.pid)); const socket = new net.Socket(); setTimeout(()=>socket.connect(pipe), 400);`) } })
    return launcher
  }) as never)
  const service = await import('./transferDispatch')
  const job = service.dispatchTransfer({ executable: process.execPath, input: '', maxBuffer: 1024, timeout: 1000,
    args: ['-e', `require('fs').writeFileSync(${JSON.stringify(touched)}, 'UNAUTHORIZED')`] }).catch(error => error)
  try {
    await until(() => existsSync(marker), 10000)
    await launcher!.terminate()
    expect(await job).toBeInstanceOf(Error)
    await service.drainTransfers()
    const pid = Number(readFileSync(marker, 'utf8'))
    await until(() => { try { process.kill(pid, 0); return false } catch { return true } }, 5000)
    expect(existsSync(touched)).toBe(false)
  } finally { await job; rmSync(root, { recursive: true, force: true }) }
}, 20000)

it('B1 does not infer completion when a real helper outlives the old 15-second observation window', async () => {
  vi.resetModules()
  const root = makeTree({ source: 'KEEP UNTIL AUTHORIZED COMPLETION' })
  const ready = join(root,'pid'), release = join(root,'release'), source = join(root,'source')
  const RealWorker = threads.Worker
  let launcher: threads.Worker | undefined
  vi.spyOn(threads,'Worker').mockImplementation((function (script: string, options: threads.WorkerOptions) { return (launcher = new RealWorker(script,options)) }) as never)
  const service = await import('./transferDispatch')
  let settled = false, drained = false
  const job = service.dispatchTransfer({ executable: process.execPath, input:'', timeout:25000, maxBuffer:65536,
    args:['-e',`const fs=require('fs');fs.writeFileSync(${JSON.stringify(ready)},String(process.pid));const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){fs.unlinkSync(${JSON.stringify(source)});clearInterval(timer);console.log('closed')}},5)`] }).then(r=>{settled=true;return r})
  let drain: Promise<void> | undefined
  try {
    await until(()=>existsSync(ready),5000)
    await launcher!.terminate()
    drain = service.drainTransfers().then(()=>{drained=true})
    await new Promise(done=>setTimeout(done,16050))
    expect({settled,drained}).toEqual({settled:false,drained:false})
    expect(()=>process.kill(Number(readFileSync(ready,'utf8')),0)).not.toThrow()
    expect(existsSync(source)).toBe(true)
  } finally {
    writeFileSync(release,'go')
    const result = await job; await drain
    expect(result.stdout.trim()).toBe('closed')
    expect(existsSync(source)).toBe(false)
    rmSync(root,{recursive:true,force:true})
  }
},35000)
