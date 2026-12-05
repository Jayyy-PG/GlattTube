import { expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ profile: 'A', generation: 0 }))
vi.mock('./config', () => ({ getActiveProfileId: () => state.profile }))
vi.mock('./profileSession', () => ({ currentActionGeneration: () => state.generation }))
import { getPreviewResponses, tracePreviewRequests } from './previewDiagnostics'
it('correlates the actual refused/range response without weakening policy or recording paths', async () => {
  const token = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  const expected = new Response(null, { status: 403 })
  const handler = tracePreviewRequests(async () => expected, 'glatt-app://bundle')
  const request = new Request('glatt-media://local/personal-name.mp4?preview=' + token, { headers: { Range: 'bytes=0-' } })
  expect(await handler(request)).toBe(expected)
  expect(getPreviewResponses().at(-1)).toMatchObject({ token, status: 403, ranged: true, trustedInitiator: false })
  expect(JSON.stringify(getPreviewResponses())).not.toContain('personal-name')
  state.generation++
  expect(getPreviewResponses()).toEqual([])
  state.profile = 'B'
  expect(getPreviewResponses()).toEqual([])
})
it('retains at most 64 entries and ignores unmarked/invalid diagnostic requests', async () => {
  const handler = tracePreviewRequests(async () => new Response(null, { status: 206 }), 'glatt-app://bundle')
  for (let i = 0; i < 70; i++) await handler(Object.assign(new Request('glatt-media://local/x?preview=aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'), { initiatorOrigin: 'glatt-app://bundle' }))
  expect(getPreviewResponses()).toHaveLength(64)
  await handler(new Request('glatt-media://local/x?preview=invalid'))
  await handler(new Request('glatt-media://local/x'))
  expect(getPreviewResponses()).toHaveLength(64)
})
