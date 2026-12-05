import { promises as fs, constants } from 'fs'
import { execSync } from 'child_process'
import { join, relative, basename, dirname } from 'path'
import type { MediaItem, MarkedItem, CloudBrowse, CloudFolderEntry } from '../../shared/types'
import { mediaId } from '../db/id'
import { scanFolder } from './scanner'
import { titleFromName } from './import'
import { ALL_EXTS, extOf, typeForExt } from './extensions'

// ── Network-drive validation ────────────────────────────────────────────────
/** True for UNC paths or mapped network drives; false for local fixed drives. */
export function isNetworkPath(p: string): boolean {
  if (/^\\\\/.test(p)) return true // UNC \\server\share
  const m = /^([A-Za-z]):/.exec(p)
  if (!m) return false
  try {
    const out = execSync(`wmic logicaldisk where "DeviceID='${m[1]}:'" get DriveType /value`, {
      timeout: 5000,
      windowsHide: true
    }).toString()
    const dt = /DriveType=(\d+)/.exec(out)
    if (dt) return dt[1] === '4' // 4 = network drive
  } catch {
    /* wmic unavailable → fall through */
  }
  // Unknown → reject local-looking single fixed letters conservatively is hard;
  // allow when we genuinely can't tell, but UNC/known-network already returned true.
  return false
}

// ── Identity ────────────────────────────────────────────────────────────────
/** The user's own writable immediate subfolder under the cloud root. */
export async function writableSub(cloud: string): Promise<string | null> {
  let entries
  try {
    entries = await fs.readdir(cloud, { withFileTypes: true })
  } catch {
    return null
  }
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue
    try {
      await fs.access(join(cloud, e.name), constants.W_OK)
      return e.name
    } catch {
      /* not mine */
    }
  }
  return null
}

function ownerOf(cloud: string, abs: string): string {
  const rel = relative(cloud, abs).replace(/\\/g, '/')
  return rel.split('/')[0] || ''
}

// ── Sidecar metadata (rename / tags) — never touches the original files ──────
interface MetaFile {
  items: Record<string, { title?: string; tags?: string[] }>
}

function metaPath(cloud: string, owner: string): string {
  return join(cloud, owner, '.glatttube', 'meta.json')
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T
  } catch {
    return fallback
  }
}

async function ownerMeta(cloud: string, owner: string, cache: Map<string, MetaFile>): Promise<MetaFile> {
  let m = cache.get(owner)
  if (!m) {
    m = await readJson<MetaFile>(metaPath(cloud, owner), { items: {} })
    cache.set(owner, m)
  }
  return m
}

async function toItem(
  abs: string,
  cloud: string,
  cache: Map<string, MetaFile>,
  stat?: { size: number; mtime: string; type: MediaItem['type'] }
): Promise<MediaItem | null> {
  const name = basename(abs)
  const ext = extOf(name)
  const type = stat?.type ?? typeForExt(ext)
  if (!type) return null
  let size = stat?.size ?? 0
  let mtime = stat?.mtime ?? ''
  if (!stat) {
    try {
      const s = await fs.stat(abs)
      size = s.size
      mtime = s.mtime.toISOString()
    } catch {
      return null
    }
  }
  const owner = ownerOf(cloud, abs)
  const meta = await ownerMeta(cloud, owner, cache)
  const keyWithinOwner = relative(join(cloud, owner), abs).replace(/\\/g, '/')
  const ov = meta.items[keyWithinOwner] ?? {}
  return {
    id: mediaId(abs),
    path: abs,
    type,
    title: ov.title?.trim() || titleFromName(name),
    description: '',
    category: dirname(abs) === cloud ? 'Allgemein' : basename(dirname(abs)),
    root: cloud,
    liked: false,
    added: '',
    filedate: mtime,
    size,
    durationSecs: null,
    thumbPath: null,
    tags: ov.tags ?? []
  }
}

// ── Browsing (Explorer-style) ────────────────────────────────────────────────
export async function browse(cloud: string, rel: string): Promise<CloudBrowse> {
  const dir = rel ? join(cloud, rel) : cloud
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return { rel, folders: [], media: [] }
  }
  const cache = new Map<string, MetaFile>()
  const folders: CloudFolderEntry[] = []
  const media: MediaItem[] = []
  for (const e of entries) {
    if (e.name.startsWith('.')) continue
    const abs = join(dir, e.name)
    if (e.isDirectory()) {
      folders.push({ name: e.name, rel: relative(cloud, abs).replace(/\\/g, '/') })
    } else if (e.isFile() && ALL_EXTS.has(extOf(e.name))) {
      const item = await toItem(abs, cloud, cache)
      if (item) media.push(item)
    }
  }
  folders.sort((a, b) => a.name.localeCompare(b.name))
  return { rel, folders, media }
}

/** Recently added across the whole cloud (by file mtime). */
export async function recent(cloud: string, limit = 60): Promise<MediaItem[]> {
  const scanned = await scanFolder(cloud)
  scanned.sort((a, b) => (a.mtime < b.mtime ? 1 : -1))
  const cache = new Map<string, MetaFile>()
  const out: MediaItem[] = []
  for (const s of scanned.slice(0, limit)) {
    const item = await toItem(s.path, cloud, cache, { size: s.size, mtime: s.mtime, type: s.type })
    if (item) out.push(item)
  }
  return out
}

/** All media under a subpath (recursive, flat) — for the "all media" view mode. */
export async function flat(cloud: string, rel: string): Promise<MediaItem[]> {
  const base = rel ? join(cloud, rel) : cloud
  const scanned = await scanFolder(base)
  const cache = new Map<string, MetaFile>()
  const out: MediaItem[] = []
  for (const s of scanned) {
    const item = await toItem(s.path, cloud, cache, { size: s.size, mtime: s.mtime, type: s.type })
    if (item) out.push(item)
  }
  return out
}

// ── Marks (shared) ───────────────────────────────────────────────────────────
interface MarkFile {
  marks: { path: string; at: string; note: string }[]
}
function marksPath(cloud: string, sub: string): string {
  return join(cloud, sub, '.glatttube', 'marks.json')
}

export async function readMarks(cloud: string): Promise<MarkedItem[]> {
  let entries
  try {
    entries = await fs.readdir(cloud, { withFileTypes: true })
  } catch {
    return []
  }
  const cache = new Map<string, MetaFile>()
  const out: MarkedItem[] = []
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue
    const mf = await readJson<MarkFile>(marksPath(cloud, e.name), { marks: [] })
    for (const m of mf.marks) {
      const abs = join(cloud, m.path)
      const media = await toItem(abs, cloud, cache)
      if (media) out.push({ media, markedBy: e.name, note: m.note || '', at: m.at })
    }
  }
  out.sort((a, b) => (a.at < b.at ? 1 : -1))
  return out
}

export async function writeMark(cloud: string, absPath: string, note: string): Promise<boolean> {
  const sub = await writableSub(cloud)
  if (!sub) return false
  const file = marksPath(cloud, sub)
  await fs.mkdir(dirname(file), { recursive: true })
  const mf = await readJson<MarkFile>(file, { marks: [] })
  const rel = relative(cloud, absPath).replace(/\\/g, '/')
  if (!mf.marks.some((m) => m.path === rel)) {
    mf.marks.push({ path: rel, at: new Date().toISOString(), note })
    await fs.writeFile(file, JSON.stringify(mf, null, 2), 'utf8')
  }
  return true
}

export async function removeMark(cloud: string, absPath: string): Promise<boolean> {
  const sub = await writableSub(cloud)
  if (!sub) return false
  const file = marksPath(cloud, sub)
  const mf = await readJson<MarkFile>(file, { marks: [] })
  const rel = relative(cloud, absPath).replace(/\\/g, '/')
  mf.marks = mf.marks.filter((m) => m.path !== rel)
  await fs.writeFile(file, JSON.stringify(mf, null, 2), 'utf8')
  return true
}

// ── Edit own metadata (rename / tags) ────────────────────────────────────────
/** Set title/tags for one of MY OWN files (sidecar only — original untouched). */
export async function setMeta(
  cloud: string,
  absPath: string,
  edit: { title: string; tags: string[] }
): Promise<boolean> {
  const sub = await writableSub(cloud)
  if (!sub) return false
  // Only allow editing files inside my own folder.
  if (ownerOf(cloud, absPath) !== sub) return false
  const file = metaPath(cloud, sub)
  await fs.mkdir(dirname(file), { recursive: true })
  const meta = await readJson<MetaFile>(file, { items: {} })
  const key = relative(join(cloud, sub), absPath).replace(/\\/g, '/')
  meta.items[key] = { title: edit.title.trim() || undefined, tags: edit.tags.filter(Boolean) }
  await fs.writeFile(file, JSON.stringify(meta, null, 2), 'utf8')
  return true
}
