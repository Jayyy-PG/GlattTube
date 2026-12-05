import { parentPort, workerData } from 'worker_threads'
import chokidar from 'chokidar'
import { WatchQueue, type WatchStart, type WatchCommand, type WatchMessage, type WatchKind } from './watcherProtocol'

const { roots, id } = workerData as WatchStart
const port = parentPort!
const queue = new WatchQueue()
let inFlight = false, stopped = false
const send = (message: WatchMessage): void => port.postMessage(message)
const watcher = chokidar.watch(roots, {
  ignoreInitial: true, persistent: true, depth: 12,
  awaitWriteFinish: { stabilityThreshold: 1500, pollInterval: 200 }
})
function flush(): void {
  if (stopped || inFlight) return
  const batch = queue.take()
  if (!batch) return
  inFlight = true
  send({ type: 'batch', id, ...batch, queuePeak: queue.peak })
}
const timer = setInterval(flush, 100)
watcher.on('all', (kind, path) => queue.push({ kind: kind as WatchKind, path }))
watcher.once('ready', () => send({ type: 'ready', id }))
watcher.on('error', (error: NodeJS.ErrnoException) => send({
  type: 'error', id, message: String(error), code: error.code, path: error.path
}))
port.on('message', async (message: WatchCommand) => {
  if (message.type === 'ack' && message.id === id) { inFlight = false; flush() }
  if (message.type === 'stop' && !stopped) {
    stopped = true; clearInterval(timer)
    await watcher.close()
    send({ type: 'stopped', id }); port.close()
  }
})
