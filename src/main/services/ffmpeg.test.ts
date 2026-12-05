import { describe, it, expect } from 'vitest'
import {
  buildThumbArgs,
  buildThumbArgsCompat,
  parseDuration,
  isPoorThumbnailFrame,
  buildTrimArgs,
  buildCompressArgs,
  buildAudioMaps,
  buildTranscodeArgs,
  calcVideoBitrate,
  parseProgressTime,
  parseAudioTracks,
  THUMB_TIMEOUT_FAST_MS,
  THUMB_TIMEOUT_COMPAT_MS,
  REMUX_TIMEOUT_MS,
  TRANSCODE_TIMEOUT_MS
} from './ffmpeg'

it('detects nearly black single-frame luminance without rejecting dark scenes with highlights', () => {
  expect(isPoorThumbnailFrame('lavfi.signalstats.YAVG=16\nlavfi.signalstats.YHIGH=16')).toBe(true)
  expect(isPoorThumbnailFrame('lavfi.signalstats.YAVG=22\nlavfi.signalstats.YHIGH=28')).toBe(true)
  expect(isPoorThumbnailFrame('lavfi.signalstats.YAVG=22\nlavfi.signalstats.YHIGH=100')).toBe(false)
  expect(isPoorThumbnailFrame('missing metadata')).toBe(false)
})

describe('buildThumbArgs', () => {
  it('seeks before input for a fast single-frame grab', () => {
    const args = buildThumbArgs('in.mp4', 'out.jpg', 3)
    const ssIdx = args.indexOf('-ss')
    const iIdx = args.indexOf('-i')
    expect(ssIdx).toBeGreaterThanOrEqual(0)
    expect(ssIdx).toBeLessThan(iIdx) // -ss before -i = fast seek
    expect(args[ssIdx + 1]).toBe('3')
    expect(args[iIdx + 1]).toBe('in.mp4')
  })

  it('grabs exactly one frame and overwrites output', () => {
    const args = buildThumbArgs('in.mp4', 'out.jpg', 0)
    expect(args).toContain('-frames:v')
    expect(args[args.indexOf('-frames:v') + 1]).toBe('1')
    expect(args).toContain('-y')
    expect(args[args.length - 1]).toBe('out.jpg')
  })

  it('scales down while preserving aspect ratio', () => {
    const args = buildThumbArgs('in.mp4', 'out.jpg', 1)
    const vf = args[args.indexOf('-vf') + 1]
    expect(vf).toContain('scale=')
    expect(vf).toContain('-1') // height auto → keep aspect
  })
})

describe('parseDuration', () => {
  it('parses HH:MM:SS.xx into seconds', () => {
    const stderr = '  Duration: 00:02:03.50, start: 0.000000, bitrate: 1200 kb/s'
    expect(parseDuration(stderr)).toBeCloseTo(123.5, 1)
  })

  it('returns null when no duration is present', () => {
    expect(parseDuration('no duration here')).toBeNull()
  })
})

describe('buildTrimArgs', () => {
  it('stream-copies the selected range', () => {
    const a = buildTrimArgs('in.mp4', 'out.mp4', 10, 25)
    expect(a[a.indexOf('-ss') + 1]).toBe('10')
    expect(a[a.indexOf('-t') + 1]).toBe('15')
    expect(a).toContain('copy')
    expect(a[a.length - 1]).toBe('out.mp4')
  })

  it('keeps all audio tracks by default', () => {
    const a = buildTrimArgs('in.mp4', 'out.mp4', 0, 5)
    expect(a.join(' ')).toContain('-map 0:v:0? -map 0:a?')
  })

  it('keeps only the selected audio ordinals', () => {
    const a = buildTrimArgs('in.mp4', 'out.mp4', 0, 5, [0, 2])
    const s = a.join(' ')
    expect(s).toContain('-map 0:a:0?')
    expect(s).toContain('-map 0:a:2?')
    expect(s).not.toContain('-map 0:a:1?')
  })

  it('forces the container format when given (temp-file overwrite)', () => {
    const a = buildTrimArgs('in.mp4', 'out.tmp', 0, 5, 'all', 'mp4')
    const s = a.join(' ')
    expect(s).toContain('-f mp4')
    expect(a[a.length - 1]).toBe('out.tmp')
  })
})

describe('buildAudioMaps', () => {
  it('maps every audio track for "all" and undefined', () => {
    expect(buildAudioMaps('all')).toEqual(['-map', '0:v:0?', '-map', '0:a?'])
    expect(buildAudioMaps(undefined)).toEqual(['-map', '0:v:0?', '-map', '0:a?'])
  })
  it('maps just the chosen ordinals', () => {
    expect(buildAudioMaps([1])).toEqual(['-map', '0:v:0?', '-map', '0:a:1?'])
  })
  it('an empty selection maps no audio (silent)', () => {
    expect(buildAudioMaps([])).toEqual(['-map', '0:v:0?'])
  })
})

describe('buildCompressArgs', () => {
  it('encodes h264/aac at the given bitrates', () => {
    const a = buildCompressArgs('in.mp4', 'out.mp4', 800, 128)
    expect(a[a.indexOf('-b:v') + 1]).toBe('800k')
    expect(a[a.indexOf('-b:a') + 1]).toBe('128k')
    expect(a).toContain('libx264')
  })
})

describe('calcVideoBitrate', () => {
  it('fits the target size minus audio + overhead', () => {
    // 10 MB over 60s ≈ 1365 kbps total − 128 audio ≈ ~1230 video
    const v = calcVideoBitrate(10, 60, 128)
    expect(v).toBeGreaterThan(1100)
    expect(v).toBeLessThan(1300)
  })

  it('never returns below the floor', () => {
    expect(calcVideoBitrate(1, 100000, 128)).toBe(100)
  })
})

describe('parseProgressTime', () => {
  it('reads the encode position', () => {
    expect(parseProgressTime('frame= 10 time=00:00:05.00 bitrate=...')).toBeCloseTo(5, 1)
  })
})

describe('parseAudioTracks', () => {
  const stderr = [
    '  Stream #0:0[0x1](und): Video: h264 (High), yuv420p, 1920x1080',
    '  Stream #0:1[0x2](eng): Audio: aac (LC), 48000 Hz, stereo',
    '    Metadata:',
    '      title           : All Audio',
    '  Stream #0:2(und): Audio: aac (LC), 48000 Hz, stereo',
    '    Metadata:',
    '      title           : PC Audio',
    '  Stream #0:3(und): Audio: aac (LC), 48000 Hz, mono',
    '    Metadata:',
    '      title           : Micro'
  ].join('\n')

  it('finds all audio tracks with ordinals and titles', () => {
    const t = parseAudioTracks(stderr)
    expect(t.length).toBe(3)
    expect(t[0]).toMatchObject({ ordinal: 0, label: 'All Audio' })
    expect(t[1]).toMatchObject({ ordinal: 1, label: 'PC Audio' })
    expect(t[2]).toMatchObject({ ordinal: 2, label: 'Micro' })
  })

  it('ignores video streams', () => {
    expect(parseAudioTracks('  Stream #0:0: Video: h264').length).toBe(0)
  })

  it('falls back to a meaningful handler_name when there is no title', () => {
    const s = [
      '  Stream #0:1(und): Audio: aac (LC), 48000 Hz, stereo',
      '    Metadata:',
      '      handler_name    : ALL PC AUDIO'
    ].join('\n')
    expect(parseAudioTracks(s)[0].label).toBe('ALL PC AUDIO')
  })

  it('ignores generic handler names (no misleading label)', () => {
    const s = [
      '  Stream #0:1(und): Audio: aac (LC), 48000 Hz, stereo',
      '    Metadata:',
      '      handler_name    : SoundHandler'
    ].join('\n')
    expect(parseAudioTracks(s)[0].label).toBe('')
  })
})

describe('buildTranscodeArgs (Task 3: MPG/MPEG playback fallback, last resort)', () => {
  it('re-encodes video to H.264 and audio to AAC, not a stream copy', () => {
    const args = buildTranscodeArgs('old.mpg', 'out.mp4')
    expect(args).toContain('libx264')
    expect(args).toContain('aac')
    expect(args).not.toContain('copy') // must NOT be a container-only remux
  })

  it('maps the first video and all audio streams', () => {
    const args = buildTranscodeArgs('old.mpg', 'out.mp4')
    expect(args).toEqual(expect.arrayContaining(['-map', '0:v:0?', '-map', '0:a?']))
  })

  it('faststarts the output for immediate playback', () => {
    expect(buildTranscodeArgs('old.mpg', 'out.mp4')).toContain('+faststart')
  })

  it('works identically regardless of the source extension casing', () => {
    // The function is extension-agnostic by design — MPG/MPEG/AVI/whatever
    // all go through the exact same last-resort path once the browser has
    // reported it can't decode them.
    const a = buildTranscodeArgs('CLIP.MPG', 'out.mp4')
    const b = buildTranscodeArgs('clip.mpg', 'out.mp4')
    expect(a.slice(2)).toEqual(b.slice(2)) // identical apart from '-i' + the input path itself
  })
})

describe('thumbnail timeouts (Suspect 2: worst-case slot occupation)', () => {
  it('the fast-seek attempts use a short timeout — real ffmpeg calls resolve in ms, not minutes', () => {
    expect(THUMB_TIMEOUT_FAST_MS).toBeLessThanOrEqual(10000)
  })

  it('the compat-mode fallback gets more time but still far less than the old 90s', () => {
    expect(THUMB_TIMEOUT_COMPAT_MS).toBeGreaterThan(THUMB_TIMEOUT_FAST_MS)
    expect(THUMB_TIMEOUT_COMPAT_MS).toBeLessThan(90000)
  })

  it('worst case (2 fast attempts + 1 compat attempt, all timing out) stays well under a minute', () => {
    const worstCase = THUMB_TIMEOUT_FAST_MS * 2 + THUMB_TIMEOUT_COMPAT_MS
    expect(worstCase).toBeLessThan(60000)
  })
})

describe('playback fallback timeouts (regression: player must never hang forever)', () => {
  it('the plain remux (stage 1) is bounded — a stream copy should never take minutes', () => {
    expect(REMUX_TIMEOUT_MS).toBeGreaterThan(0)
    expect(REMUX_TIMEOUT_MS).toBeLessThanOrEqual(60000)
  })

  it('the full transcode (stage 2, last resort) is bounded even though it scales with clip length', () => {
    expect(TRANSCODE_TIMEOUT_MS).toBeGreaterThan(REMUX_TIMEOUT_MS)
    // Generous for a real clip, but must still be a FINITE ceiling — this is
    // exactly the bug that made the "Video wird vorbereitet…" overlay spin
    // forever for a real (non-trivial-length) file with no error and no
    // escape: remuxTranscodeToMp4 previously had no timeout at all.
    expect(Number.isFinite(TRANSCODE_TIMEOUT_MS)).toBe(true)
    expect(TRANSCODE_TIMEOUT_MS).toBeLessThanOrEqual(300000)
  })

  it('worst case, both stages timing out, still resolves in a few minutes, not forever', () => {
    const worstCase = REMUX_TIMEOUT_MS + TRANSCODE_TIMEOUT_MS
    expect(worstCase).toBeLessThan(400000)
  })
})

describe('buildThumbArgsCompat still covers MPG/MPEG (thumbnail generation)', () => {
  it('produces valid compat-mode args for an .mpg input', () => {
    const args = buildThumbArgsCompat('old.mpg', 'out.jpg', 1)
    expect(args[0]).toBe('-i') // seek AFTER -i, needed for PS/MPEG containers where
    expect(args).toContain('old.mpg') // fast pre-seek is unreliable
    expect(args).toContain('-frames:v')
  })
})
