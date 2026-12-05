import { writeFileSync } from 'fs'
import { join } from 'path'
import { vi } from 'vitest'
import * as factory from './watcherWorkerFactory'

/** Pause a real worker at its first root listing, without blocking Main. */
export function pauseInitialListing(root: string) {
  const signal = new Int32Array(new SharedArrayBuffer(8))
  const hook = join(root, 'worker-listing-fault.cjs')
  writeFileSync(hook, `
const fs = require('fs'), { workerData } = require('worker_threads');
const signal = new Int32Array(workerData.testPause);
let paused = false;
function pause(path) {
  if (paused || String(path) !== workerData.roots[0]) return;
  paused = true; Atomics.store(signal, 0, 1); Atomics.wait(signal, 1, 0, 10000);
}
const callback = fs.readdir;
fs.readdir = function(...args) { pause(args[0]); return callback.apply(this, args); };
const promise = fs.promises.readdir;
fs.promises.readdir = function(...args) { pause(args[0]); return promise.apply(this, args); };
`)
  const original = factory.default
  vi.spyOn(factory, 'default').mockImplementation(options => original({ ...options,
    workerData: { ...options?.workerData, testPause: signal.buffer }, execArgv: ['--require', hook]
  }))
  return { entered: () => Atomics.load(signal, 0) === 1,
    release: () => { Atomics.store(signal, 1, 1); Atomics.notify(signal, 1) } }
}
