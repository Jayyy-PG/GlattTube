import { afterAll, expect, it, vi } from 'vitest'
import { spawnSync } from 'child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { cleanupMediaOutput, resolveFfmpegPath, resolveFfprobePath } from './ffmpeg'
import { parseMpegMetadata } from './mpegMetadata'
import { stopMediaProcesses } from './mediaProcess'
import * as mediaProcess from './mediaProcess'
import { ingest, importFolders } from './import'
import { getMedia } from '../db/queries'
import { getDb } from '../db/connection'
import { mediaId } from '../db/id'
import { createLocalResourceHandlers } from './localResources'
import { APP_ORIGIN, mediaResourceUrl } from '../../shared/mediaUrl'
import { registerMediaIpc } from '../ipc/media'
import { registerContentIpc } from '../ipc/content'
import { ipc, setupProfiles } from '../test/fixtures'

afterAll(async () => { await stopMediaProcesses() })

it('reclassifies old MPEG rows by real streams, preserves their metadata and caches the result', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gt-mpeg-types-'))
  setupProfiles(['A'], { A: { folders: [root] } })
  const make = (name: string, args: string[]) => {
    const path = join(root, name)
    const result = spawnSync(resolveFfmpegPath()!, ['-v', 'error', ...args, '-t', '1.2', path], { windowsHide: true, encoding: 'utf8' })
    expect(result.status, result.stderr).toBe(0)
    return path
  }
  const audio = make('audio.mpeg', ['-f', 'lavfi', '-i', 'sine=sample_rate=44100', '-c:a', 'mp2', '-f', 'mpeg'])
  const video = make('video.mpg', ['-f', 'lavfi', '-i', 'testsrc2=size=80x60:rate=25', '-c:v', 'mpeg2video', '-f', 'mpeg'])
  const cover = make('covered.mpg', ['-f', 'lavfi', '-i', 'sine=sample_rate=44100', '-f', 'lavfi', '-i', 'color=red:size=64x64',
    '-map', '0:a', '-map', '1:v', '-frames:v', '1', '-c:v', 'mjpeg', '-c:a', 'libmp3lame', '-disposition:v', 'attached_pic', '-f', 'mp3'])
  const aiff = make('mislabelled.mpeg', ['-f', 'lavfi', '-i', 'sine=sample_rate=44100', '-c:a', 'pcm_s16be', '-f', 'aiff'])
  const original = readFileSync(audio)
  ingest([{ path: audio, name: 'audio.mpeg', root, ext: 'mpeg', type: 'video', category: 'Allgemein', size: original.length, mtime: '' }], undefined, 'A')
  const id = mediaId(audio)
  getDb().prepare("UPDATE media SET title = 'Meine Aufnahme', liked = 1 WHERE id = ?").run(id)
  getDb().prepare("INSERT INTO media_tags VALUES (?, 'Testtag')").run(id)
  const probe = vi.spyOn(mediaProcess, 'runMediaProcess')
  try {
    await importFolders([root], 'A')
    expect(getMedia(id)).toMatchObject({ id, type: 'sound', title: 'Meine Aufnahme', liked: true, tags: ['Testtag'] })
    expect(getMedia(id)?.durationSecs).toBeCloseTo(1.2, 0)
    expect(getMedia(mediaId(video))?.type).toBe('video')
    expect(getMedia(mediaId(cover))?.type).toBe('sound')
    expect(getMedia(mediaId(aiff))?.type).toBe('sound')
    expect(probe).toHaveBeenCalledTimes(4)
    await importFolders([root], 'A')
    expect(probe).toHaveBeenCalledTimes(4)
    const request = Object.assign(new Request(mediaResourceUrl(audio), { method: 'HEAD' }), { initiatorOrigin: APP_ORIGIN })
    expect((await createLocalResourceHandlers(root).media(request)).headers.get('Content-Type')).toBe('audio/mpeg')
    registerMediaIpc(() => null)
    expect(await ipc('media:mpegAudio', video, { __profile: 'A' })).toBeNull()
    const output = await ipc<string>('media:mpegAudio', audio, { __profile: 'A' })
    expect(output).toMatch(/glatttube-mpegAudio-.*\.mp4$/)
    try {
      const reread = spawnSync(resolveFfprobePath()!, ['-v', 'error', '-show_entries', 'stream=codec_type:format=duration', '-of', 'json', output], { windowsHide: true, encoding: 'utf8' })
      expect(reread.status).toBe(0)
      const meta = JSON.parse(reread.stdout)
      expect(meta.streams).toEqual([{ codec_type: 'audio' }])
      expect(parseMpegMetadata(reread.stdout)?.duration).toBeCloseTo(1.2, 0)
    } finally { await cleanupMediaOutput(output) }
    expect(readFileSync(audio)).toEqual(original)
    registerContentIpc()
    await ipc('media:setMpegType', id, 'video', { __profile: 'A' })
    await importFolders([root], 'A')
    expect(getMedia(id)).toMatchObject({ id, type: 'video', liked: true, tags: ['Testtag'] })
    getDb().prepare("UPDATE media SET root = '' WHERE id = ?").run(id)
    await ipc('media:setMpegType', id, null, { __profile: 'A' })
    expect(getMedia(id)).toMatchObject({ id, type: 'sound', root: '' })
    const unknown = join(root, 'unknown.mpg')
    writeFileSync(unknown, 'no readable media streams')
    await importFolders([root], 'A')
    expect(getMedia(id)?.type).toBe('sound')
    expect(getMedia(mediaId(unknown))?.type).toBe('unknown')
    await expect(ipc('media:setMpegType', id, 'video', { __profile: 'B' })).rejects.toThrow('anderen Profil')
  } finally { probe.mockRestore() }
}, 30000)
