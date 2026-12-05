import { getActiveProfileId } from './config'
import { currentActionGeneration } from './profileSession'
import type { PreviewResponse } from '../../shared/types'
const events: PreviewResponse[] = []
/** Correlation only. Never weakens origin checks, caches bytes or records paths. */
export function tracePreviewRequests(handler: (request: Request & { initiatorOrigin?: string }) => Promise<Response>, origin: string) {
  return async (request: Request & { initiatorOrigin?: string }): Promise<Response> => {
    if (!request.url.includes('preview=')) return handler(request)
    const token = new URL(request.url).searchParams.get('preview')
    if (!token || !/^[\da-f-]{36}$/i.test(token)) return handler(request)
    const profile = getActiveProfileId(), generation = currentActionGeneration()
    const response = await handler(request)
    events.push({ at: Date.now(), token, profile, generation, status: response.status, ranged: request.headers.has('range'), trustedInitiator: request.initiatorOrigin === origin })
    if (events.length > 64) events.shift()
    return response
  }
}
export function getPreviewResponses(): PreviewResponse[] {
  return events.filter(e => e.profile === getActiveProfileId() && e.generation === currentActionGeneration()).map(e => ({ ...e }))
}
