import { expect, it, vi } from 'vitest'

it('closes admission and drains an already running transfer without invalidating its database writer', async () => {
  vi.resetModules()
  const session = await import('./profileSession')
  session.bindProfileSession({ activeProfileId: () => 'fixture', currentDbFile: () => 'fixture.db' })
  const ctx = session.admitWriter()
  let finish!: () => void
  const held = new Promise<void>(resolve => { finish = resolve })
  const transfer = session.runProfileOperation('fileop', 'fixture', async op => {
    await held
    op.assertWritable()
  })
  await session.closeShutdownAdmission()
  expect(ctx?.isValid()).toBe(false)
  await expect(session.runProfileOperation('fileop', 'fixture', async () => {})).rejects.toThrow()
  expect((await session.waitForOperations(1)).settled).toBe(false)
  finish()
  await transfer
  expect((await session.waitForOperations(100)).settled).toBe(true)
})
