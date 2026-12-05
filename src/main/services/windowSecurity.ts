import type { BrowserWindow, IpcMain, WebContents } from 'electron'
import { isAbsolute, win32 } from 'path'

export const hardenedWebPreferences = Object.freeze({ contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false, allowRunningInsecureContent: false,
  webSecurity: true })

export const productionCsp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' glatt-media: data: blob:; media-src 'self' glatt-media: data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'"
export function applyProductionCsp(html: string): string {
  return html.replace(/(<meta\s+http-equiv="Content-Security-Policy"\s+content=")[^"]*("\s*\/?>)/i, (_match, start, end) => start + productionCsp + end)
}
const documentUrl = (value: string): string => { const url = new URL(value); url.hash = ''; return url.href }
export function rendererEntry(fileUrl: string, developmentUrl?: string): string {
  if (!developmentUrl) return fileUrl
  const url = new URL(developmentUrl)
  if (!['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password) throw new Error('Entwicklungsrenderer muss einen lokalen Loopback-Server verwenden.')
  return url.href
}
export function protectWindow(contents: WebContents): void {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', event => event.preventDefault())
  contents.on('will-redirect', event => event.preventDefault())
  contents.on('will-frame-navigate', event => event.preventDefault())
  contents.on('will-attach-webview', event => event.preventDefault())
}
/** Installed before IPC registration; profile-bound handlers retain their own token checks. */
export function installWindowSecurity(ipc: IpcMain, getWindow: () => BrowserWindow | null, entry: string): void {
  const expected = documentUrl(entry)
  const trusted = (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): boolean => {
    const win = getWindow()
    try {
      return !!win && !win.isDestroyed?.() && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame && documentUrl(event.senderFrame.url) === expected
    } catch { return false }
  }
  const handle = ipc.handle.bind(ipc), on = ipc.on.bind(ipc)
  ipc.handle = (channel, listener) => handle(channel, (event, ...args) => {
    if (!trusted(event)) throw new Error('IPC-Absender ist kein vertrauenswürdiger Hauptframe.')
    return listener(event, ...args)
  })
  ipc.on = (channel, listener) => on(channel, (event, ...args) => { if (trusted(event)) listener(event, ...args) })
  const existing = getWindow(); if (existing) protectWindow(existing.webContents)
}
export function requireLocalPath(value: unknown): string {
  const invalid = (): never => { throw new Error('Eindeutiger absoluter Datei- oder UNC-Pfad ohne Geräte-/Streamnamen erforderlich.') }
  if (typeof value !== 'string' || !value || value.length > 32768 || /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value)) return invalid()
  const windows=value.replace(/\//g,'\\'),drive=/^[A-Za-z]:\\/.test(windows),unc=/^\\\\(?![?.]\\)[^\\]+\\[^\\]+(?:\\|$)/.test(windows)
  if (!drive && !unc && !(process.platform!=='win32' && isAbsolute(value) && !win32.isAbsolute(value))) return invalid()
  if ((drive ? windows.slice(2) : windows).includes(':')) return invalid()
  for(const part of windows.split('\\').filter(Boolean).slice(drive?1:0)) if(part==='.'||part==='..'||/[ .]$/.test(part)||/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))return invalid()
  return value
}
export function githubUpdateUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 8192 || /[\x00-\x1f\x7f-\x9f\u2028\u2029]|%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(value)) return null
  try { const url = new URL(value); return url.protocol === 'https:' && url.hostname === 'github.com' && !url.port && !url.username && !url.password ? url.href : null } catch { return null }
}
