import { afterEach, expect, it, vi } from 'vitest'
import * as threads from 'worker_threads'
import { existsSync, promises as fs, readFileSync } from 'fs'
import { join } from 'path'
import { makeTree } from '../test/fixtures'
vi.mock('worker_threads', async original => ({ ...await original<typeof import('worker_threads')>() }))
afterEach(() => vi.restoreAllMocks())

it('B3 reuses native decoder ownership across sequential jobs without completion files', async () => {
  vi.resetModules()
  const RealWorker = threads.Worker
  const launches = vi.spyOn(threads, 'Worker').mockImplementation((function (source: string, options: threads.WorkerOptions) { return new RealWorker(source, options) }) as never)
  const { runMediaProcess, stopMediaProcesses } = await import('./mediaProcess')
  try {
    for (let n = 0; n < 3; n++) expect(await runMediaProcess(process.execPath, ['-e', "process.stderr.write('closed')"], 3000)).toMatchObject({ code: 0, closed: true, stderr: 'closed' })
    expect(launches).toHaveBeenCalledTimes(1)
  } finally { await stopMediaProcesses() }
})

it('B3 shares one independent owner across four concurrent decoders and cancels only its requested child', async () => {
  vi.resetModules()
  const RealWorker = threads.Worker
  const launches = vi.spyOn(threads, 'Worker').mockImplementation((function (source: string, options: threads.WorkerOptions) { return new RealWorker(source, options) }) as never)
  const root = makeTree({}), { until } = await import('../test/fixtures')
  const { runMediaProcess, stopMediaProcesses } = await import('./mediaProcess')
  const controllers = Array.from({ length: 4 }, () => new AbortController())
  const jobs = controllers.map((controller,n) => runMediaProcess(process.execPath, ['-e', `require('fs').writeFileSync(${JSON.stringify(join(root,String(n)))},String(process.pid));setInterval(()=>{},1000)`], 5000, controller.signal))
  try {
    await until(() => controllers.every((_,n) => existsSync(join(root,String(n)))), 5000)
    controllers[0].abort(); expect((await jobs[0]).closed).toBe(true)
    for (const n of [1,2,3]) expect(() => process.kill(Number(readFileSync(join(root,String(n)),'utf8')),0)).not.toThrow()
    expect(launches).toHaveBeenCalledTimes(1)
  } finally { controllers.forEach(c=>c.abort()); await Promise.all(jobs); await stopMediaProcesses(); await fs.rm(root,{recursive:true,force:true}) }
})

it('B3 completion no longer depends on a writable marker and a lost owner channel reports uncertainty', async () => {
  vi.resetModules()
  const root = makeTree({}), marker = join(root, 'pid')
  const RealWorker = threads.Worker
  vi.spyOn(threads, 'Worker').mockImplementation((function (source: string, options: threads.WorkerOptions) {
    const data = options.workerData
    // The old completion marker path is deliberately unavailable. A direct
    // channel loss after authorization must never manufacture a CLOSE receipt.
    const supervisor = `require('fs').writeFileSync = () => { throw new Error('marker denied') };\n` + data.supervisor.replace('child.jobId = job.id;', "if (job.args.some(arg => arg.includes('setInterval'))) setTimeout(() => socket.destroy(), 250); child.jobId = job.id;")
    return new RealWorker(source, { ...options, workerData: { ...data, supervisor } })
  }) as never)
  const { runMediaProcess, stopMediaProcesses } = await import('./mediaProcess')
  try {
    expect(await runMediaProcess(process.execPath, ['-e', "process.stderr.write('without marker')"], 2000)).toMatchObject({ code: 0, closed: true, stderr: 'without marker' })
    const result = await runMediaProcess(process.execPath, ['-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid)); setInterval(()=>{},1000)`], 2000)
    expect(result.closed).toBe(false)
    expect((await runMediaProcess(process.execPath, ['-e', ''], 1000)).cancelled).toBe(true)
    const pid = Number(readFileSync(marker, 'utf8'))
    const { until } = await import('../test/fixtures')
    await until(() => { try { process.kill(pid, 0); return false } catch { return true } }, 5000)
  } finally { await stopMediaProcesses(); await fs.rm(root, { recursive: true, force: true }) }
})

it('closes a real native child after its orchestration worker crashes', async () => {
  vi.resetModules()
  const root = makeTree({}), marker = join(root, 'started.json'), late = join(root, 'late')
  let pid: number | undefined
  const RealWorker = threads.Worker
  vi.spyOn(threads, 'Worker').mockImplementation((function (script: string, options: threads.WorkerOptions) {
    const fault = `\nconst crash = setInterval(() => { if (require('fs').existsSync(${JSON.stringify(marker)})) { clearInterval(crash); throw new Error('M3 injected isolate loss'); } }, 5);`
    return new RealWorker(script + fault, options)
  }) as never)
  try {
    const { runMediaProcess } = await import('./mediaProcess')
    const result = await runMediaProcess(process.execPath, ['-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, JSON.stringify({pid:process.pid})); setTimeout(() => require('fs').writeFileSync(${JSON.stringify(late)}, 'UNCONTROLLED'), 5000)`], 1000)
    expect(existsSync(marker)).toBe(true)
    pid = JSON.parse(readFileSync(marker, 'utf8')).pid
    let alive = false
    try { process.kill(pid!, 0); alive = true } catch { /* expected: native close */ }
    expect(result.cancelled).toBe(true)
    expect(alive, 'native child survived the worker failure/settlement').toBe(false)
    expect(existsSync(late)).toBe(false)
  } finally {
    if (!pid && existsSync(marker)) pid = JSON.parse(readFileSync(marker, 'utf8')).pid
    if (pid) { try { process.kill(pid) } catch { /* already closed */ } }
    await fs.rm(root, { recursive: true, force: true })
  }
}, 30000)

it.each(['timeout', 'abort'] as const)('acknowledges real native close on %s before settlement', async mode => {
  vi.resetModules()
  const root = makeTree({}), marker = join(root, 'started.json')
  let pid: number | undefined
  try {
    const { launchMediaProcess } = await import('./mediaSupervisor')
    const run = launchMediaProcess(process.execPath, ['-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, JSON.stringify({pid:process.pid})); setInterval(() => {}, 1000)`], mode === 'timeout' ? 500 : 5000)
    if (mode === 'abort') {
      const deadline = Date.now() + 4000
      while (!existsSync(marker) && Date.now() < deadline) await new Promise(done => setTimeout(done, 10))
      run.cancel()
    }
    const result = await run.promise
    expect(existsSync(marker)).toBe(true)
    pid = JSON.parse(readFileSync(marker, 'utf8')).pid
    let alive = false
    try { process.kill(pid!, 0); alive = true } catch { /* expected */ }
    expect(result).toMatchObject({ cancelled: true, closed: true })
    expect(alive).toBe(false)
  } finally {
    if (!pid && existsSync(marker)) pid = JSON.parse(readFileSync(marker, 'utf8')).pid
    if (pid) { try { process.kill(pid) } catch { /* already closed */ } }
    await fs.rm(root, { recursive: true, force: true })
  }
}, 15000)
