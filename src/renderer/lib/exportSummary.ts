import type { ExportMode, FileOpResult, PlaylistExportResult } from '@shared/types'

/** Partial/uncertain results take precedence over the boolean acknowledgement. */
export function fileOpSummary(results: FileOpResult[], mode: ExportMode): { text: string; ok: boolean } {
  const complete = results.filter((r) => r.ok && !r.partial).length
  return exportSummary({
    total: results.length, destDir: '',
    copied: mode === 'copy' ? complete : 0,
    moved: mode === 'move' ? complete : 0,
    partial: results.filter((r) => r.partial).length,
    failed: results.filter((r) => !r.ok && !r.partial).length,
    errors: results.filter((r) => r.partial || !r.ok).map((r) => r.error || r.newPath || 'Ergebnis ungewiss')
  }, mode)
}

/**
 * Toast text for a playlist export. Distinguishes moved / copied / partial
 * (source removal or temporary cleanup incomplete) / failed.
 * "failed === 0" is NOT proof that everything was moved,
 * so "sicher verschoben" is only claimed when every file really moved.
 */
export function exportSummary(res: PlaylistExportResult, mode: ExportMode): { text: string; ok: boolean } {
  const partial = res.partial ?? 0
  const parts: string[] = []
  if (mode === 'move') {
    if (res.moved) parts.push(`${res.moved} Datei(en) sicher verschoben`)
  } else if (res.copied) {
    parts.push(`${res.copied} Datei(en) kopiert`)
  }
  if (partial) parts.push(`${partial} teilweise abgeschlossen`)
  if (res.failed) parts.push(`${res.failed} fehlgeschlagen`)
  const ok = partial === 0 && res.failed === 0
  if (!parts.length) parts.push(mode === 'move' ? '0 Datei(en) verschoben' : '0 Datei(en) kopiert')
  const detail = !ok && res.errors[0] ? ` – ${res.errors[0]}` : ''
  return { text: parts.join(' · ') + detail, ok }
}
