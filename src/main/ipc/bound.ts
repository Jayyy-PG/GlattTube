import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { getActiveProfileId } from '../services/config'
import { isSwitching, currentActionGeneration } from '../services/profileSession'

/**
 * Profile context of a profile-bound IPC call: the profile the renderer was
 * showing when the user acted. The preload appends it as the LAST argument of
 * every profile-bound call (see preload `invokeBound`).
 */
export interface ProfileToken {
  __profile: string
  __generation: number
}

export function isProfileToken(x: unknown): x is ProfileToken {
  return typeof x === 'object' && x !== null && typeof (x as ProfileToken).__profile === 'string' && Number.isSafeInteger((x as ProfileToken).__generation)
}

/** Why a bound call was refused, or null if it may run. */
export function profileMismatch(token: unknown): string | null {
  if (!isProfileToken(token)) return 'Profilkontext fehlt.'
  if (isSwitching()) return 'Profilwechsel läuft – Aktion nicht ausgeführt.'
  if (token.__profile !== getActiveProfileId()) return 'Diese Ansicht gehört zu einem anderen Profil – Aktion nicht ausgeführt.'
  if (token.__generation !== currentActionGeneration()) return 'Diese Aktion gehört zu einer abgelaufenen Profilsitzung.'
  return null
}

/**
 * ipcMain.handle for a call that acts on the ACTIVE profile's media. The
 * main process — not React — enforces that the renderer acted in the profile
 * that is open right now: a call made from profile A's UI is refused while a
 * switch is running or once B is active, instead of being silently applied to
 * B (ids are path hashes, so an A id can exist in B for the same file).
 * `refused` produces the handler's normal "nothing done" result.
 */
export function handleBound<A extends unknown[], R>(
  channel: string,
  fn: (e: IpcMainInvokeEvent, ...args: A) => R | Promise<R>,
  refused: (reason: string) => R = throwRefused
): void {
  ipcMain.handle(channel, (e, ...raw: unknown[]) => {
    const token = raw.length ? raw[raw.length - 1] : undefined
    const reason = profileMismatch(token)
    if (reason) return refused(reason)
    return fn(e, ...(raw.slice(0, -1) as A))
  })
}

/** `refused` for handlers that report failure by throwing. */
export function throwRefused(reason: string): never {
  throw new Error(reason)
}
