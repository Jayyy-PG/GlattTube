import { expect, it, vi } from 'vitest'
import { installWindowSecurity, productionCsp, applyProductionCsp, rendererEntry, githubUpdateUrl, hardenedWebPreferences } from './windowSecurity'

function surface() {
  const listeners = new Map<string, (...args: any[]) => void>(), handlers = new Map<string, (...args: any[]) => any>(), events = new Map<string, (...args: any[]) => any>()
  let popup!: (details: unknown) => { action: string }
  const mainFrame = { url: 'file:///G:/app/out/renderer/index.html' }
  const contents = { mainFrame, on: (name: string, fn: (...args: any[]) => void) => listeners.set(name, fn), setWindowOpenHandler: (fn: typeof popup) => { popup = fn } }
  const ipc = { handle: (name: string, fn: (...args: any[]) => any) => { handlers.set(name, fn) }, on: (name: string, fn: (...args: any[]) => any) => { events.set(name, fn); return ipc } }
  return { listeners, handlers, events, contents, ipc, mainFrame, popup: () => popup({}) }
}
it('denies navigation/new windows/webviews without opening an external browser', () => {
  const s = surface(); installWindowSecurity(s.ipc as never, () => ({ webContents: s.contents }) as never, s.mainFrame.url)
  const preventDefault = vi.fn()
  s.listeners.get('will-navigate')!({ preventDefault }, 'https://untrusted.invalid/')
  s.listeners.get('will-attach-webview')!({ preventDefault }, {}, {})
  s.listeners.get('will-redirect')!({ preventDefault }, 'https://untrusted.invalid/')
  s.listeners.get('will-frame-navigate')!({ preventDefault })
  expect(preventDefault).toHaveBeenCalledTimes(4); expect(s.popup()).toEqual({ action: 'deny' })
})
it('rejects forged, subframe and navigated senders before invoke and event handlers run', async () => {
  const s = surface(); installWindowSecurity(s.ipc as never, () => ({ webContents: s.contents }) as never, s.mainFrame.url)
  const effect = vi.fn(() => 'ok'); s.ipc.handle('mutate', effect); s.ipc.on('win:close', effect)
  for (const sender of [{}, { sender: s.contents, senderFrame: { url: s.mainFrame.url } }]) {
    await expect(async () => s.handlers.get('mutate')!(sender)).rejects.toThrow(); s.events.get('win:close')!(sender)
  }
  const trusted = { sender: s.contents, senderFrame: s.mainFrame }
  expect(s.handlers.get('mutate')!(trusted)).toBe('ok')
  s.mainFrame.url = 'https://untrusted.invalid/'
  await expect(async () => s.handlers.get('mutate')!(trusted)).rejects.toThrow(); expect(effect).toHaveBeenCalledTimes(1)
})
it('tightens only built HTML while retaining required file media, data images and inline styles', () => {
  const input = '<meta http-equiv="Content-Security-Policy" content="old">'
  const html = applyProductionCsp(input)
  expect(html).toContain(productionCsp); expect(productionCsp).toContain("script-src 'self'")
  expect(productionCsp).toContain("style-src 'self' 'unsafe-inline'"); expect(productionCsp).toContain('media-src \'self\' glatt-media: data: blob:')
  expect(productionCsp).toContain("object-src 'none'"); expect(productionCsp).not.toContain("script-src 'self' 'unsafe-inline'")
})
it('retains isolation/sandbox boundaries and permits development only on loopback', () => {
  expect(hardenedWebPreferences).toMatchObject({ contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false, allowRunningInsecureContent: false })
  expect(rendererEntry('file:///app/index.html')).toBe('file:///app/index.html')
  expect(rendererEntry('file:///app/index.html', 'http://127.0.0.1:5173')).toBe('http://127.0.0.1:5173/')
  expect(() => rendererEntry('', 'https://remote.invalid/')).toThrow()
  expect(() => rendererEntry('', 'http://localhost.evil.invalid/')).toThrow()
})
it.each(['https://github.com.evil.invalid/a', 'https://github.com@evil.invalid/a', 'https://user:pass@github.com/a', 'javascript:alert(1)', 42])('rejects an unsafe external update target: %s', value => {
  expect(githubUpdateUrl(value)).toBeNull()
})
it('retains HTTPS links to the original update host', () => { expect(githubUpdateUrl('https://github.com/Jayyy-PG/glatttube-releases/releases')).toBe('https://github.com/Jayyy-PG/glatttube-releases/releases') })
