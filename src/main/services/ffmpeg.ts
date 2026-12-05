import { resolveMediaBinary } from './mediaBinaries'
import { runMediaProcess } from './mediaProcess'
import type { MediaProcessResult } from './mediaSupervisor'
import { secureMediaArgs,mediaPath } from './ffmpegPolicy'
import { dirname } from 'path'
import { removeOwnedFile, type FileIdentity } from './fileTransferIo'

const outputs=new Map<string,FileIdentity>()
export const PROBE_TIMEOUT_MS=8000
export const exportTimeoutMs=(duration:number,compress=false):number=>Math.min(compress?3600000:600000,Math.max(60000,30000+duration*(compress?4000:20)))
export async function cleanupMediaOutput(path:string):Promise<boolean>{const identity=outputs.get(path);if(!identity)return false;const state=await removeOwnedFile(identity);outputs.delete(path);return state==='removed'||state==='missing'}
export function mediaOutputIdentity(path:string):FileIdentity|undefined{return outputs.get(path)}
async function execute(args:string[],timeout:number,signal?:AbortSignal,onStderr?:(text:string)=>void,publication?:string):Promise<MediaProcessResult>{
 const command=secureMediaArgs(args),bin=resolveFfmpegPath();if(!bin)return{code:null,stderr:'FFmpeg fehlt',cancelled:false,closed:true,dispatchMs:0,elapsedMs:0}
 if(publication){mediaPath(publication);if(!command.output||dirname(publication)!==dirname(command.output))throw new Error('Cache-Veröffentlichung muss im selben freigegebenen Ordner liegen.')}
 const result=await runMediaProcess(bin,command.args,timeout,signal,{output:command.output,onStderr,publication,cleanupOnFailure:publication!==undefined})
 if(result.output&&result.closed===true){outputs.set(result.output.path,{path:result.output.path,ino:BigInt(result.output.ino),dev:BigInt(result.output.dev)});if(outputs.size>512)outputs.delete(outputs.keys().next().value!)}
 return result
}
export class MediaExecutionError extends Error{constructor(readonly result:MediaProcessResult){super(result.closed===false?'Prozessende ungewiss; Ausgabe bleibt erhalten.':result.timedOut?'FFmpeg-Zeitlimit erreicht.':result.cancelled?'cancelled':('FFmpeg Fehler: '+result.stderr.slice(-1024)));}}

/** Parse ffmpeg progress "time=HH:MM:SS.xx" into seconds. */
export function parseProgressTime(line: string): number | null {
  const m = line.match(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/)
  if (!m) return null
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
}

export interface FfmpegRun {
  promise: Promise<void>
  cancel: () => void
}

/** Every export is supervised; completion requires a real entire-tree receipt. */
export function runFfmpeg(args:string[],durationSecs:number,onProgress:(pct:number)=>void,options:{signal?:AbortSignal;compress?:boolean}={}):FfmpegRun{
 const abort=new AbortController(),cancel=()=>abort.abort();options.signal?.addEventListener('abort',cancel,{once:true});if(options.signal?.aborted)cancel()
 const promise=(async()=>{if(!Number.isFinite(durationSecs)||durationSecs<=0)throw new Error('Ungültige Mediendauer.');let tail='';const result=await execute(args,exportTimeoutMs(durationSecs,options.compress),abort.signal,text=>{tail=(tail+text).slice(-1024);const secs=parseProgressTime(tail);if(secs!=null)onProgress(Math.min(99,Math.round(secs/durationSecs*100)))});if(result.code!==0||result.cancelled||result.closed!==true)throw new MediaExecutionError(result);onProgress(100)})().finally(()=>options.signal?.removeEventListener('abort',cancel))
 return{promise,cancel}
}

/** Thumbnail render width in px (cards are ~280px, 2× for crisp HiDPI). */
const THUMB_WIDTH = 560

/**
 * Resolve the ffmpeg binary path, accounting for asar packaging
 * (the binary is unpacked to app.asar.unpacked at build time).
 */
export function resolveFfmpegPath(): string | null {
  return resolveMediaBinary('ffmpeg')
}

export function resolveFfprobePath(): string | null { return resolveMediaBinary('ffprobe') }

/**
 * Pure builder for the ffmpeg arguments that grab a single thumbnail frame.
 * `-ss` is placed before `-i` for a fast keyframe seek.
 */
export function buildThumbArgs(input: string, output: string, atSecs: number): string[] {
  return [
    '-ss', String(atSecs),
    '-i', input,
    '-map', '0:v:0?',
    '-frames:v', '1',
    '-an',
    '-vf', `scale=${THUMB_WIDTH}:-1`,
    '-q:v', '4',
    '-y', output
  ]
}

/** Compatibility variant: seek AFTER input. Slower but works when the index/moov
 *  atom isn't at the front (common for non-faststart recordings over a network). */
export function buildThumbArgsCompat(input: string, output: string, atSecs: number): string[] {
  return [
    '-i', input,
    '-ss', String(atSecs),
    '-map', '0:v:0?',
    '-frames:v', '1',
    '-an',
    '-vf', `scale=${THUMB_WIDTH}:-1`,
    '-q:v', '4',
    '-y', output
  ]
}

/**
 * Which audio tracks to keep in the output.
 *  - `undefined` / `'all'` → keep every audio track (the original set)
 *  - `number[]`            → keep exactly these audio-stream ordinals (0-based)
 */
export type AudioSelection = number[] | 'all' | undefined

/** `-map` args: always the first video, plus the chosen audio tracks. */
export function buildAudioMaps(audio: AudioSelection): string[] {
  const maps = ['-map', '0:v:0?']
  if (audio === undefined || audio === 'all') {
    maps.push('-map', '0:a?')
  } else {
    for (const ord of audio) maps.push('-map', `0:a:${ord}?`)
  }
  return maps
}

/**
 * Fast, lossless trim via stream copy. Keeps the selected audio tracks.
 * `format` forces the container (needed when the output uses a temp extension).
 */
export function buildTrimArgs(
  input: string,
  output: string,
  start: number,
  end: number,
  audio: AudioSelection = 'all',
  format?: string
): string[] {
  const dur = Math.max(0, end - start)
  return [
    '-ss', String(start),
    '-i', input,
    '-t', String(dur),
    ...buildAudioMaps(audio),
    '-c', 'copy',
    '-avoid_negative_ts', 'make_zero',
    '-movflags', '+faststart',
    ...(format ? ['-f', format] : []),
    '-y', output
  ]
}

/** H.264 re-encode at a target video/audio bitrate. Keeps the selected audio tracks. */
export function buildCompressArgs(
  input: string,
  output: string,
  videoKbps: number,
  audioKbps: number,
  audio: AudioSelection = 'all'
): string[] {
  return [
    '-i', input,
    ...buildAudioMaps(audio),
    '-c:v', 'libx264',
    '-b:v', `${videoKbps}k`,
    '-c:a', 'aac',
    '-b:a', `${audioKbps}k`,
    '-movflags', '+faststart',
    '-preset', 'fast',
    '-y', output
  ]
}

/**
 * Video bitrate (kbps) so input fits in targetMB given its duration.
 * Reserves the audio bitrate and a small container overhead.
 */
export function calcVideoBitrate(
  targetMB: number,
  durationSecs: number,
  audioKbps = 128
): number {
  if (durationSecs <= 0) return 1000
  const targetBits = targetMB * 1024 * 1024 * 8 * 0.97 // 3% container overhead
  const totalKbps = targetBits / durationSecs / 1000
  return Math.max(100, Math.round(totalKbps - audioKbps))
}

/** Parse the first "Duration: HH:MM:SS.xx" from ffmpeg stderr into seconds. */
export function parseDuration(stderr: string): number | null {
  const m = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
  if (!m) return null
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
}

export interface ThumbResult {
  ok: boolean
  durationSecs: number | null
  closed?: boolean
  path?:string
  poorFrame?: boolean
}

/** Conservative single-frame darkness check; no extra decode or whole-video scan. */
export function isPoorThumbnailFrame(stderr: string): boolean {
  const avg = /lavfi\.signalstats\.YAVG=([\d.]+)/.exec(stderr)
  const high = /lavfi\.signalstats\.YHIGH=([\d.]+)/.exec(stderr)
  return !!avg && !!high && Number(avg[1]) < 24 && Number(high[1]) < 32
}

/**
 * Thumbnail timeout, in ms. Measured against real ffmpeg calls (see
 * services/thumbnails perf notes): both a successful extraction AND a hard
 * failure (corrupted/unreadable input) resolve in well under a second —
 * ffmpeg does not hang on bad local data, it exits with an error almost
 * immediately. A generous timeout only matters for a genuinely unresponsive
 * NETWORK path (an SMB share timing out, a drive waking from sleep).
 *
 * ipc/thumbnails.ts tries up to 3 of these SEQUENTIALLY per video (50%, 35%,
 * 65% fast seeks; unknown duration retains 1s/0s/compat fallback), and each attempt
 * occupies one of only MAX_CONCURRENCY worker slots for its whole duration.
 * At the previous 90s value, three worst-case attempts could occupy a single
 * slot for up to 4.5 MINUTES — on a large old-archive library, a handful of
 * awkward files hitting this simultaneously could starve every other
 * thumbnail request (including ones for clips currently on screen) for that
 * long. The two fast-seek attempts get a short budget (if ffmpeg hasn't
 * produced a frame almost immediately, it isn't going to); the compat-mode
 * fallback — which may genuinely need to decode further into a large file —
 * gets more time, but still an order of magnitude less than before.
 */
export const THUMB_TIMEOUT_FAST_MS = 8000
export const THUMB_TIMEOUT_COMPAT_MS = 20000

/** Generate one thumbnail frame and capture the source duration in one pass. */
export async function generateThumb(
  input: string,
  output: string,
  atSecs: number,
  compat = false,
  signal?: AbortSignal,
  publication?:string,
  inspectFrame = false
): Promise<ThumbResult> {
  const bin = resolveFfmpegPath()
  if (!bin) return { ok: false, durationSecs: null }
  const args = compat
    ? buildThumbArgsCompat(input, output, atSecs)
    : buildThumbArgs(input, output, atSecs)
  if (inspectFrame) args[args.indexOf('-vf') + 1] += ',format=yuv420p,signalstats,metadata=mode=print:key=lavfi.signalstats.YAVG,metadata=mode=print:key=lavfi.signalstats.YHIGH'
  const result = await execute(args, compat ? THUMB_TIMEOUT_COMPAT_MS : THUMB_TIMEOUT_FAST_MS, signal,undefined,publication)
  const ok=result.code===0&&!result.cancelled&&result.closed===true
  if(!ok&&result.closed===true&&result.output?.path===output)await cleanupMediaOutput(output)
  return { ok, durationSecs: parseDuration(result.stderr), closed: result.closed,path:result.output?.path, poorFrame: inspectFrame && isPoorThumbnailFrame(result.stderr) }
}

export interface AudioTrackProbe {
  /** 0-based index among audio streams (for -map 0:a:N). */
  ordinal: number
  label: string
  language: string
}

/** Generic handler names that carry no useful meaning for a track label. */
function isGenericHandler(h: string): boolean {
  const s = h.toLowerCase()
  return (
    !s ||
    s.includes('soundhandler') ||
    s.includes('videohandler') ||
    s.includes('sound media handler') ||
    s.includes('audio media handler') ||
    s.includes('mainconcept') ||
    s.includes('gpac') ||
    s.includes('iso media') ||
    s.includes('handler')
  )
}

/**
 * Parse audio streams from ffmpeg -i stderr. A track's label prefers its
 * `title` tag, then a meaningful `handler_name` (many recorders — e.g. Medal —
 * name tracks there, not in `title`); the language code is kept separately.
 */
export function parseAudioTracks(stderr: string): AudioTrackProbe[] {
  const lines = stderr.split('\n')
  const tracks: AudioTrackProbe[] = []
  let ordinal = 0
  let current: (AudioTrackProbe & { _title?: string; _handler?: string }) | null = null
  const finalize = (t: (AudioTrackProbe & { _title?: string; _handler?: string }) | null): void => {
    if (!t) return
    t.label = t._title || (t._handler && !isGenericHandler(t._handler) ? t._handler : '')
  }
  for (const line of lines) {
    const audio = line.match(/Stream #\d+:\d+(?:\[[^\]]*\])?(?:\(([^)]*)\))?: Audio:/)
    if (audio) {
      finalize(current)
      current = { ordinal: ordinal++, label: '', language: audio[1] || '' }
      tracks.push(current)
      continue
    }
    if (/Stream #\d+:/.test(line)) {
      finalize(current)
      current = null
      continue
    }
    if (current) {
      const title = line.match(/^\s*title\s*:\s*(.+?)\s*$/i)
      if (title) current._title = title[1]
      const handler = line.match(/^\s*handler_name\s*:\s*(.+?)\s*$/i)
      if (handler) current._handler = handler[1]
    }
  }
  finalize(current)
  return tracks
}

/** Probe the audio tracks of a file (header-only ffmpeg pass). */
export async function probeAudioTracks(input:string,signal?:AbortSignal):Promise<AudioTrackProbe[]>{
 const result=await execute(['-hide_banner','-i',input],PROBE_TIMEOUT_MS,signal)
 return result.cancelled||result.closed!==true?[]:parseAudioTracks(result.stderr)
}

/**
 * Timeout for the plain container remux (fallback stage 1) — it only
 * rewrites the container, never re-encodes, so even a large file should
 * finish in seconds; this is a generous ceiling against a genuinely
 * unresponsive network/removable drive, not the expected normal case.
 */
export const REMUX_TIMEOUT_MS = 45000

/**
 * Timeout for the full H.264+AAC re-encode (fallback stage 2, last resort).
 * Unlike a thumbnail (one frame) or a stream-copy remux (no re-encoding),
 * this processes the ENTIRE file — cost scales with the clip's length. A
 * missing bound here previously left the player's "wird vorbereitet…"
 * overlay spinning indefinitely for a real (non-trivial-length) file, with
 * no error and no escape. Bounded so a very long or genuinely stuck file
 * fails cleanly instead — the player then offers "Extern öffnen".
 */
export const TRANSCODE_TIMEOUT_MS = 180000

async function spawnBounded(_bin:string,args:string[],timeoutMs:number,signal?:AbortSignal):Promise<boolean>{const r=await execute(args,timeoutMs,signal);if(r.closed===false)throw new MediaExecutionError(r);return r.code===0&&!r.cancelled&&r.closed===true}

/**
 * Remux a container Chromium can't play (e.g. .mkv) to .mp4 without re-encoding
 * (stream copy, keeps all video+audio). Fast when codecs are mp4-compatible
 * (H.264/H.265 + AAC/MP3); resolves false if the codecs can't go into mp4.
 */
export function remuxToMp4(input: string, output: string, signal?:AbortSignal): Promise<boolean> {
  const bin = resolveFfmpegPath()
  if (!bin) return Promise.resolve(false)
  return spawnBounded(
    bin,
    ['-i', input, '-map', '0:v:0?', '-map', '0:a?', '-c', 'copy', '-movflags', '+faststart', '-y', output],
    REMUX_TIMEOUT_MS,signal
  )
}

/**
 * Pure builder for the last-resort compatibility transcode: a real H.264+AAC
 * re-encode, for containers whose underlying VIDEO CODEC itself isn't
 * browser-decodable. A container remux (remuxToMp4, stream-copy) only ever
 * changes the CONTAINER — it cannot help when the codec itself is the
 * problem, which is exactly the common case for classic .mpg/.mpeg files
 * (MPEG-1/MPEG-2 video): copying that codec into an .mp4 wrapper still
 * leaves an undecodable stream inside it.
 */
export function buildTranscodeArgs(input: string, output: string): string[] {
  return [
    '-i', input,
    '-map', '0:v:0?',
    '-map', '0:a?',
    '-c:v', 'libx264',
    '-preset', 'fast',
    '-crf', '20',
    '-c:a', 'aac',
    '-b:a', '160k',
    '-movflags', '+faststart',
    '-y', output
  ]
}

/**
 * This is only ever used as the last-resort fallback, on demand, after a
 * plain remux has already been tried and still failed to play — never run
 * eagerly during scanning/import, and never touches the original file.
 */
export function remuxTranscodeToMp4(input: string, output: string, signal?:AbortSignal): Promise<boolean> {
  const bin = resolveFfmpegPath()
  if (!bin) return Promise.resolve(false)
  return spawnBounded(bin, buildTranscodeArgs(input, output), TRANSCODE_TIMEOUT_MS,signal)
}

/** Prepare only the first audio stream. Embedded artwork never becomes video. */
export function prepareMpegAudio(input: string, output: string, signal?: AbortSignal): Promise<boolean> {
  const bin = resolveFfmpegPath()
  if (!bin) return Promise.resolve(false)
  return spawnBounded(bin, ['-i', input, '-map', '0:a:0', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', output],
    TRANSCODE_TIMEOUT_MS, signal)
}

/** Remux a file selecting one audio track as the only audio (fast, stream-copy). */
export async function remuxAudio(input:string,output:string,ordinal:number,signal?:AbortSignal):Promise<boolean>{
 if(!Number.isSafeInteger(ordinal)||ordinal<0||ordinal>63)throw new Error('Ungültige Audiospur.')
 const r=await execute(['-i',input,'-map','0:v:0?','-map','0:a:'+ordinal,'-c','copy','-movflags','+faststart','-y',output],REMUX_TIMEOUT_MS,signal)
 if(r.closed===false)throw new MediaExecutionError(r)
 return r.code===0&&!r.cancelled&&r.closed===true
}

/**
 * Read only the media duration via a header-only ffmpeg pass.
 * ffmpeg exits non-zero (no output specified) but still prints Duration.
 */
export async function probeDuration(input: string, signal?: AbortSignal): Promise<number | null> {
  const bin = resolveFfmpegPath()
  if (!bin) return null
  const result = await execute(['-hide_banner','-i',input],PROBE_TIMEOUT_MS,signal)
  return result.cancelled || result.closed!==true ? null : parseDuration(result.stderr)
}
