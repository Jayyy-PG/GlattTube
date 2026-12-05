import { afterEach, expect, it, vi } from 'vitest'
import * as net from 'net'
import * as threads from 'worker_threads'
import { promises as fs } from 'fs'
import { join } from 'path'
import { makeTree } from '../test/fixtures'
vi.mock('net', async original => ({ ...await original<typeof import('net')>() }))
vi.mock('worker_threads', async original => ({ ...await original<typeof import('worker_threads')>() }))
afterEach(() => vi.restoreAllMocks())

it.each(['transfer-command', 'transfer-reply', 'media-command', 'media-reply'])('preserves a split UTF-8 code point over the real %s pipe', async mode => {
  vi.resetModules()
  const root = makeTree({ 'Grüezi.txt': 'Grüezi' })
  const fragment = (socket: net.Socket): void => {
    const write = socket.write.bind(socket)
    socket.write = ((value: string) => {
      const bytes = Buffer.from(value), index = bytes.indexOf(Buffer.from('ü'))
      if (index < 0) return write(value)
      write(bytes.subarray(0,index+1))
      setTimeout(() => write(bytes.subarray(index+1)), 25)
      return true
    }) as typeof socket.write
  }
  if (mode.endsWith('command')) {
    const create = net.createServer
    vi.spyOn(net, 'createServer').mockImplementation(((listener: (socket: net.Socket) => void) => create(socket => { fragment(socket); listener(socket) })) as never)
  } else {
    const RealWorker = threads.Worker
    vi.spyOn(threads, 'Worker').mockImplementation((function (script: string, options: threads.WorkerOptions) {
      const data = options.workerData, key = mode.startsWith('transfer') ? 'source' : 'supervisor'
      const inject = `const write = socket.write.bind(socket); socket.write = value => {
        const bytes=Buffer.from(value), index=bytes.indexOf(Buffer.from('ü'));
        if(index<0) return write(value); write(bytes.subarray(0,index+1));
        setTimeout(()=>write(bytes.subarray(index+1)),25); return true;
      };`
      return new RealWorker(script, { ...options, workerData: { ...data,
        [key]: data[key].replace('const socket = net.connect(pipe);', 'const socket = net.connect(pipe);\n'+inject) } })
    }) as never)
  }
  const args = ['-e', "process.stderr.write(require('fs').readFileSync(process.argv[1],'utf8'))", join(root,'Grüezi.txt')]
  try {
    if (mode.startsWith('transfer')) {
      const { dispatchTransfer, drainTransfers } = await import('./transferDispatch')
      const result = await dispatchTransfer({ executable: process.execPath, args, input: '', timeout: 3000, maxBuffer: 65536 })
      await drainTransfers()
      expect(result.error).toBeUndefined()
      expect(result.stderr).toBe('Grüezi')
    } else {
      const { runMediaProcess, stopMediaProcesses } = await import('./mediaProcess')
      const result = await runMediaProcess(process.execPath,args,3000)
      await stopMediaProcesses()
      expect(result).toMatchObject({ code: 0, closed: true, stderr: 'Grüezi' })
    }
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})
