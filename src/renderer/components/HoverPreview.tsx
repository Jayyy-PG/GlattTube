import { useEffect, useRef, useState } from 'react'
import { recordPreview } from '@/lib/previewDiagnostics'

/** One owned decoder. Readiness, playback requests and presented frames are distinct. */
export function HoverPreview({ src, format, token, onFailure }: { src: string; format: string; token: string; onFailure: (reason: string) => void }): JSX.Element {
  const ref = useRef<HTMLVideoElement>(null), failure = useRef(onFailure)
  failure.current = onFailure
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const video = ref.current!, api = window.api.session.bind()
    let alive = true, failed = false, target: number | null = null, frame: number | undefined, firstFrame: number | null = null, samples = 0, moving = false
    const log = (stage: string, extra: Record<string, string | number | boolean | null> = {}): void => recordPreview(token, stage, { readyState: video.readyState, networkState: video.networkState, currentTime: video.currentTime, seeking: video.seeking, muted: video.muted, ...extra }, api.context)
    const valid = (): boolean => alive && api.isCurrent()
    const fail = (reason: string): void => { if (!valid() || failed) return; failed = true; log(reason, { mediaError: video.error?.code ?? 0 }); failure.current(reason) }
    const data = (): void => {
      if (valid() && target !== null && !video.seeking && video.readyState >= 2 && video.currentTime >= target - .25) setReady(true)
    }
    const play = (): void => {
      if (!valid() || !Number.isFinite(video.duration) || video.duration <= 0) return
      target = video.duration / 2
      video.muted = true; video.defaultMuted = true
      try {
        video.currentTime = target
        log('seek-requested', { target })
        void video.play().then(() => { if (valid()) log('play-resolved') }).catch((error: unknown) => fail(`play-rejected:${error instanceof Error ? error.name : 'unknown'}`))
      } catch { fail('seek-failed') }
    }
    const presented = (_now: number, metadata: VideoFrameCallbackMetadata): void => {
      if (!valid()) return
      if (target !== null && metadata.mediaTime >= target - .25) {
        if (firstFrame === null) { firstFrame = metadata.mediaTime; log('frame-presented', { mediaTime: metadata.mediaTime, presentedFrames: metadata.presentedFrames }); data() }
        else if (metadata.mediaTime > firstFrame + .01) { moving = true; clearTimeout(deadline); log('moving-frames', { mediaTime: metadata.mediaTime, presentedFrames: metadata.presentedFrames }); return }
      }
      if (++samples < 16) frame = video.requestVideoFrameCallback(presented)
    }
    const progress = (): void => {
      data()
      // Older engines without frame callbacks: report decoder counters distinctly.
      if (!video.requestVideoFrameCallback && valid() && target !== null && !video.paused && video.currentTime > target + .1 && video.getVideoPlaybackQuality?.().totalVideoFrames >= 2) {
        if (!moving) log('decoded-progress', { decodedFrames: video.getVideoPlaybackQuality().totalVideoFrames })
        moving = true; clearTimeout(deadline)
      }
    }
    const playing = (): void => { if (valid()) { log('playing'); data() } }
    const error = (): void => fail('media-error')
    const stalled = (): void => { if (valid()) log('stalled') }
    const deadline = setTimeout(() => fail(moving ? 'timeout' : 'no-moving-frames'), 8000)
    video.muted = true; video.defaultMuted = true; video.playsInline = true
    video.addEventListener('loadedmetadata', play); video.addEventListener('ended', play)
    for (const name of ['loadeddata', 'canplay', 'seeked']) video.addEventListener(name, data)
    video.addEventListener('playing', playing); video.addEventListener('timeupdate', progress); video.addEventListener('error', error); video.addEventListener('stalled', stalled)
    if (video.requestVideoFrameCallback) frame = video.requestVideoFrameCallback(presented)
    log('mounted', { format, h264: video.canPlayType('video/mp4; codecs="avc1.42E01E"'), vp9: video.canPlayType('video/webm; codecs="vp9"') })
    video.src = `${src}${src.includes('?') ? '&' : '?'}preview=${token}`
    video.load()
    return () => {
      log('stopped', { moving }); alive = false; clearTimeout(deadline)
      if (frame !== undefined) video.cancelVideoFrameCallback?.(frame)
      video.removeEventListener('loadedmetadata', play); video.removeEventListener('ended', play)
      for (const name of ['loadeddata', 'canplay', 'seeked']) video.removeEventListener(name, data)
      video.removeEventListener('playing', playing); video.removeEventListener('timeupdate', progress); video.removeEventListener('error', error); video.removeEventListener('stalled', stalled)
      video.pause(); video.removeAttribute('src'); video.load()
    }
  }, [src, format, token])
  return <video ref={ref} muted playsInline disablePictureInPicture preload="auto" aria-hidden="true" className="absolute inset-0 w-full h-full object-cover z-10 bg-black pointer-events-none" style={{ opacity: ready ? 1 : 0 }}/>
}
