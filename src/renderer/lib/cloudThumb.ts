import { fileUrl } from './url'

// Renderer-side thumbnail generation for network (cloud) media.
// The browser reads SMB files with smart partial reads (like the hover preview),
// which is far faster/leaner over a network than streaming whole files to ffmpeg.

export interface CloudThumb {
  thumb: string | null
  duration: number | null
}

const cache = new Map<string, CloudThumb>()
const MAX_W = 480

let active = 0
const queue: (() => void)[] = []
const MAX_CONCURRENT = 2

function runNext(): void {
  if (active >= MAX_CONCURRENT) return
  const job = queue.shift()
  if (!job) return
  active++
  job()
}
function schedule<T>(work: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    queue.push(() => {
      work()
        .then(resolve, reject)
        .finally(() => {
          active--
          runNext()
        })
    })
    runNext()
  })
}

function drawScaled(source: CanvasImageSource, sw: number, sh: number): string | null {
  if (!sw || !sh) return null
  const scale = Math.min(1, MAX_W / sw)
  const w = Math.max(1, Math.round(sw * scale))
  const h = Math.max(1, Math.round(sh * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.drawImage(source, 0, 0, w, h)
  try {
    return canvas.toDataURL('image/jpeg', 0.8)
  } catch {
    return null
  }
}

function imageThumb(url: string): Promise<CloudThumb> {
  return new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve({ thumb: drawScaled(img, img.naturalWidth, img.naturalHeight), duration: null })
    img.onerror = () => resolve({ thumb: null, duration: null })
    img.src = url
  })
}

function videoThumb(url: string): Promise<CloudThumb> {
  return new Promise((resolve) => {
    const v = document.createElement('video')
    v.muted = true
    v.preload = 'metadata'
    v.crossOrigin = 'anonymous'
    let done = false
    const cleanup = (): void => {
      v.removeAttribute('src')
      v.load()
    }
    const finish = (res: CloudThumb): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      cleanup()
      resolve(res)
    }
    const timer = setTimeout(() => finish({ thumb: null, duration: null }), 30000)
    v.onloadedmetadata = () => {
      const d = isFinite(v.duration) ? v.duration : 0
      try {
        v.currentTime = d > 0 ? d / 2 : 0
      } catch {
        finish({ thumb: null, duration: d || null })
      }
    }
    v.onseeked = () => {
      const d = isFinite(v.duration) ? v.duration : null
      finish({ thumb: drawScaled(v, v.videoWidth, v.videoHeight), duration: d })
    }
    v.onerror = () => finish({ thumb: null, duration: null })
    v.src = url
  })
}

export function cloudThumb(path: string, type: 'video' | 'image' | 'sound' | 'unknown'): Promise<CloudThumb> {
  if (type === 'sound' || type === 'unknown') return Promise.resolve({ thumb: null, duration: null })
  const hit = cache.get(path)
  if (hit) return Promise.resolve(hit)
  return schedule(() =>
    (type === 'image' ? imageThumb : videoThumb)(fileUrl(path)).then((r) => {
      if (r.thumb) cache.set(path, r)
      return r
    })
  )
}
