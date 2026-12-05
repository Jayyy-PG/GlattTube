import { afterEach, expect, it, vi } from 'vitest'
const fixture = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => any>(), open: vi.fn(), show: vi.fn(), exec: vi.fn() }))
vi.mock('electron', () => ({ app: {}, BrowserWindow: {}, dialog: {}, ipcMain: { handle: (channel: string, fn: (...args: any[]) => any) => fixture.handlers.set(channel, fn) }, shell: { openPath: fixture.open, showItemInFolder: fixture.show } }))
vi.mock('child_process', () => ({ execFile: fixture.exec }))
import { registerFilesIpc } from './files'
afterEach(() => { fixture.handlers.clear(); vi.clearAllMocks() })
it.each(['https://example.com/a', '--exec=x', 'C:relative.mp4', 'relative.mp4', 'C:/media/clip\0.mp4', null])('rejects non-absolute shell paths without invoking the OS: %s', async value => {
  registerFilesIpc()
  for (const name of ['shell:openFile', 'shell:showInFolder', 'shell:openWithNative']) await expect(async () => fixture.handlers.get(name)!({}, value)).rejects.toThrow()
  expect(fixture.open).not.toHaveBeenCalled(); expect(fixture.show).not.toHaveBeenCalled(); expect(fixture.exec).not.toHaveBeenCalled()
})
it.each(['G:/disposable/clip.mp4', '\\\\fixture-server\\share\\clip.mp4'])('retains explicit Windows drive and UNC media paths: %s', path => {
  registerFilesIpc(); fixture.handlers.get('shell:openFile')!({}, path); expect(fixture.open).toHaveBeenCalledWith(path)
})
it('uses hidden absolute System32 tools for the Open With fallback', async () => {
  fixture.exec.mockImplementationOnce((_exe, _args, _options, callback) => callback(new Error('unavailable')))
    .mockImplementationOnce((_exe, _args, _options, callback) => callback(null))
  registerFilesIpc(); await fixture.handlers.get('shell:openWithNative')!({}, 'G:/disposable/clip.mp4')
  expect(fixture.exec).toHaveBeenCalledTimes(2)
  for (const call of fixture.exec.mock.calls) expect(call[2]).toEqual({ windowsHide: true })
  expect(fixture.exec.mock.calls[1][0].replaceAll('\\', '/')).toMatch(/^[A-Za-z]:\/.*System32\/rundll32\.exe$/)
})
