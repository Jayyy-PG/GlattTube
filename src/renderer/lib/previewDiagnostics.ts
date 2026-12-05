import type { ProfileContext } from '@shared/types'
type Event = { at: number; token: string; stage: string; profile: string; generation: number; data: Record<string, string | number | boolean | null> }
const events: Event[] = []
/** Bounded, volatile, path/title-free evidence. No console or disk logging. */
export function recordPreview(token: string, stage: string, data: Event['data'], context?: ProfileContext | null): void {
  events.push({ at: Math.round(performance.timeOrigin + performance.now()), token, stage, profile: context?.__profile ?? '', generation: context?.__generation ?? -1, data })
  if (events.length > 160) events.splice(0, events.length - 160)
}
export function previewDiagnostics(context: ProfileContext | null): object {
  const controls = [...document.querySelectorAll<HTMLElement>('.filter-controls > *, .category-fields > *')].filter(node => node.getClientRects().length && getComputedStyle(node).display !== 'contents')
  return { userAgent: navigator.userAgent, reducedMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
    viewport: { width: window.innerWidth, height: window.innerHeight, devicePixelRatio: window.devicePixelRatio },
    toolbar: controls.map(node => { const r = node.getBoundingClientRect(); return { control: node.getAttribute('aria-label'), x:r.x,y:r.y,width:r.width,height:r.height } }),
    horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
    events: events.filter(e => e.profile === (context?.__profile ?? '') && e.generation === (context?.__generation ?? -1)) }
}
