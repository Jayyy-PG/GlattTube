import { expect, it, vi } from 'vitest'
import { execFile } from 'child_process'
import { readLibraryVolumes, stopLibraryVolumeReads } from './libraryVolumes'
vi.mock('child_process', () => ({ execFile: vi.fn() }))

it.skipIf(process.platform !== 'win32')('coalesces metadata reads and backs off after a bounded hidden process fails', async () => {
  let finish!: (error: Error, stdout: string) => void
  vi.mocked(execFile).mockImplementation(((file: string, args: string[], options: object, callback: typeof finish) => {
    expect(file.toLowerCase()).toMatch(/windowspowershell.*powershell\.exe$/)
    expect(args).toContain('-NonInteractive')
    expect(options).toMatchObject({ windowsHide: true, timeout: 4000, maxBuffer: 65536 })
    finish = callback
    return {} as never
  }) as never)
  const first = readLibraryVolumes(['H:\\fixture-a'])
  const second = readLibraryVolumes(['H:\\fixture-b'])
  expect(execFile).toHaveBeenCalledTimes(1)
  finish(new Error('timeout'), '')
  const [a, b] = await Promise.all([first, second])
  expect(a[0].available).toBe(null); expect(b[0].available).toBe(null)
  await readLibraryVolumes(['H:\\fixture-c'])
  expect(execFile).toHaveBeenCalledTimes(1)
})

it.skipIf(process.platform !== 'win32')('aborts and awaits the metadata process on shutdown', async () => {
  let finish!: (error: Error, stdout: string) => void, signal!: AbortSignal
  vi.mocked(execFile).mockImplementation(((_file: string, _args: string[], options: { signal: AbortSignal }, callback: typeof finish) => {
    signal = options.signal; finish = callback
    return {} as never
  }) as never)
  const reading = readLibraryVolumes(['J:\\fixture'])
  let settled = false
  const closing = stopLibraryVolumeReads().then(() => { settled = true })
  expect(signal.aborted).toBe(true)
  await Promise.resolve(); expect(settled).toBe(false)
  finish(new Error('aborted'), '')
  await closing; await reading
  const count = vi.mocked(execFile).mock.calls.length
  await readLibraryVolumes(['K:\\fixture'])
  expect(execFile).toHaveBeenCalledTimes(count)
})
