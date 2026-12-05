import { ipcMain } from 'electron'
import { handleBound } from './bound'
import { getMedia, listDestFolders } from '../db/queries'
import { moveFile, copyFile, renameFile, trashFile, patchForDest, type FileOpResult } from '../services/fileOps'
import { getActiveProfileId, getProfileSettings } from '../services/config'
import { OperationRejectedError, runProfileOperation, type ProfileOperation } from '../services/profileSession'
import { assertTransferAdmission } from '../services/transferDispatch'

/**
 * These operations do `read active DB -> await filesystem work -> write DB`.
 * Each runs as a tracked, NON-cancellable operation bound to the active
 * profile: a profile switch waits for it to finish (or refuses to switch if
 * it takes too long) instead of racing it, and every DB write inside is
 * guarded by op.assertWritable() — see services/profileSession.ts.
 */
async function asFileOp(work: (op: ProfileOperation, profileId: string) => Promise<FileOpResult>): Promise<FileOpResult> {
  const profileId = getActiveProfileId()
  try {
    assertTransferAdmission()
    return await runProfileOperation('fileop', profileId, (op) => work(op, profileId))
  } catch (e) {
    if (e instanceof OperationRejectedError) return { ok: false, error: e.message }
    return { ok: false, code:(e as {code?:string}).code, error: (e as Error).message }
  }
}

const refusedOp = (reason: string): FileOpResult => ({ ok: false, error: reason })

export function registerFileOpsIpc(): void {
  ipcMain.handle('fileops:destFolders', () => listDestFolders())

  handleBound('fileops:move', (_e, id: string, destDir: string) =>
    asFileOp(async (op, profileId) => {
      const m = getMedia(id)
      if (!m) return { ok: false, error: 'Nicht gefunden' }
      return moveFile(m.path, destDir, patchForDest(destDir, getProfileSettings(profileId).folders), op)
    }),
    refusedOp
  )

  handleBound('fileops:copy', (_e, id: string, destDir: string) =>
    asFileOp(async () => {
      const m = getMedia(id)
      if (!m) return { ok: false, error: 'Nicht gefunden' }
      return copyFile(m.path, destDir)
    }),
    refusedOp
  )

  handleBound('fileops:rename', (_e, id: string, newBaseName: string) =>
    asFileOp(async (op) => {
      const m = getMedia(id)
      if (!m) return { ok: false, error: 'Nicht gefunden' }
      return renameFile(m.path, newBaseName, op)
    }),
    refusedOp
  )

  handleBound('fileops:trash', (_e, id: string) =>
    asFileOp(async (op) => {
      const m = getMedia(id)
      if (!m) return { ok: false, error: 'Nicht gefunden' }
      return trashFile(m.path, op)
    }),
    refusedOp
  )
}
