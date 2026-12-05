import { lstat } from 'fs/promises'
import { getDb, prepareCached } from '../db/connection'
import type { ScannedItem } from '../../shared/types'
import { isAmbiguousMpeg } from '../../shared/mpeg'
import { resolveMediaBinary } from './mediaBinaries'
import { runMediaProcess } from './mediaProcess'
import { LOCAL_DEMUXERS, mediaPath } from './ffmpegPolicy'
import { PROBE_TIMEOUT_MS } from './ffmpeg'
import { physicalIdentity } from './filesystemIdentity'

type Metadata = NonNullable<ScannedItem['mpegMetadata']>
export const MPEG_PROBE_REVISION = 2

export function setMpegType(id: string, type: 'sound' | 'video' | null): void {
  if (typeof id !== 'string' || ![null, 'sound', 'video'].includes(type)) throw new Error('Ungültige Medienzuordnung.')
  const media = prepareCached('SELECT path FROM media WHERE id = ?').get(id) as { path: string } | undefined
  if (!media || !isAmbiguousMpeg(media.path)) throw new Error('Diese Zuordnung ist nur für MPG- und MPEG-Dateien verfügbar.')
  getDb().transaction(() => {
    if (type) prepareCached('INSERT OR REPLACE INTO mpeg_type_override(media_id, type) VALUES (?, ?)').run(id, type)
    else prepareCached('DELETE FROM mpeg_type_override WHERE media_id = ?').run(id)
    prepareCached('UPDATE scan_file_state SET mpeg_probed = 0 WHERE media_id = ?').run(id)
    prepareCached('UPDATE media SET type = ?, thumb_path = NULL WHERE id = ?').run(type ?? 'unknown', id)
  })()
}

export function parseMpegMetadata(json: string): Metadata | undefined {
  const { streams, format } = JSON.parse(json) as {
    streams?: { codec_type?: string; codec_name?: string; nb_frames?: string; disposition?: { attached_pic?: number; still_image?: number } }[]
    format?: { duration?: string }
  }
  if (!Array.isArray(streams)) return
  const video = streams.some(stream => stream.codec_type === 'video' &&
    !stream.disposition?.attached_pic && !stream.disposition?.still_image &&
    !(stream.nb_frames === '1' && /^(mjpeg|png|bmp|webp)$/.test(stream.codec_name ?? '')))
  if (!video && !streams.some(stream => stream.codec_type === 'audio')) return
  const duration = Number(format?.duration)
  return { type: video ? 'video' : 'sound', duration: Number.isFinite(duration) && duration > 0 ? duration : null }
}

/** Internal scan inputs only. Capture stable metadata before any SQLite write. */
export async function classifyMpeg(items: ScannedItem[], cancelled: () => boolean): Promise<void> {
  const candidates = items.filter(item => isAmbiguousMpeg(item.path))
  if (!candidates.length || cancelled()) return
  const previous = prepareCached(`SELECT m.type, m.duration_secs AS duration, s.identity, s.version, s.mpeg_probed,
    o.type AS override
    FROM media m LEFT JOIN scan_file_state s ON s.media_id = m.id LEFT JOIN mpeg_type_override o ON o.media_id = m.id
    WHERE m.path = ? COLLATE NOCASE`)
  const binary = resolveMediaBinary('ffprobe')
  const pending = candidates.filter(item => {
    const cached = previous.get(item.path) as (Metadata & { identity: string; version: string; mpeg_probed: number; override?: Metadata['type'] }) | undefined
    item.type = cached?.override && cached.identity === item.fileIdentity ? cached.override : 'unknown'
    if (cached?.mpeg_probed !== MPEG_PROBE_REVISION || !['sound', 'video'].includes(cached.type) ||
      cached.identity !== item.fileIdentity || cached.version !== item.fileVersion) return true
    item.type = cached.type
    item.mpegMetadata = { type: cached.type, duration: cached.duration }
    return false
  })
  if (!binary || !pending.length) return
  const abort = new AbortController()
  const timer = setInterval(() => { if (cancelled()) abort.abort() }, 50)
  const classify = async (item: ScannedItem): Promise<void> => {
    const path = mediaPath(item.path)
    const matches = async (): Promise<boolean> => {
      const stat = await lstat(path, { bigint: true })
      return stat.isFile() && Number(stat.size) === item.size && String(stat.ctimeNs) === item.fileVersion &&
        physicalIdentity(stat) === item.fileIdentity
    }
    if (!await matches() || cancelled()) return
    const result = await runMediaProcess(binary, ['-v', 'error', '-format_whitelist', LOCAL_DEMUXERS,
      '-protocol_whitelist', 'file,crypto,data', '-show_entries', 'stream=codec_type,codec_name,nb_frames:stream_disposition=attached_pic,still_image:format=duration',
      '-of', 'json', 'file:' + path], PROBE_TIMEOUT_MS, abort.signal)
    if (result.code !== 0 || result.closed !== true || result.cancelled || cancelled() || !await matches()) return
    const metadata = parseMpegMetadata(result.stdout ?? '')
    if (metadata) { item.type = metadata.type; item.mpegMetadata = metadata }
  }
  try {
    for (let i = 0; i < pending.length && !cancelled(); i += 2) {
      await Promise.allSettled(pending.slice(i, i + 2).map(classify))
    }
  } finally { clearInterval(timer) }
}
