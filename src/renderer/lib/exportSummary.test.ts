import { describe, expect, it } from 'vitest'
import type { PlaylistExportResult } from '@shared/types'
import { exportSummary } from './exportSummary'

const res = (r: Partial<PlaylistExportResult>): PlaylistExportResult => ({
  total: 0, copied: 0, moved: 0, partial: 0, failed: 0, errors: [], destDir: 'D:/x', ...r
})

describe('exportSummary (M1.1 G: honest partial results)', () => {
  it('only claims "sicher verschoben" when every file really moved', () => {
    expect(exportSummary(res({ total: 3, moved: 3 }), 'move')).toEqual({ text: '3 Datei(en) sicher verschoben', ok: true })
  })

  it('a copied-but-not-deleted file is reported as partial and NOT as a success', () => {
    const s = exportSummary(res({ total: 3, moved: 2, partial: 1, errors: ['a.mp4: kopiert, Original konnte nicht entfernt werden'] }), 'move')
    expect(s.ok).toBe(false)
    expect(s.text).toBe('2 Datei(en) sicher verschoben · 1 teilweise abgeschlossen – a.mp4: kopiert, Original konnte nicht entfernt werden')
  })

  it('reports failures with the first error, for copy and move', () => {
    expect(exportSummary(res({ copied: 1, failed: 1, errors: ['x: Quelldatei nicht gefunden'] }), 'copy')).toEqual({
      text: '1 Datei(en) kopiert · 1 fehlgeschlagen – x: Quelldatei nicht gefunden',
      ok: false
    })
    expect(exportSummary(res({ failed: 2, errors: ['e'] }), 'move').ok).toBe(false)
  })
  it('reports partial copies and cleanup problems without claiming source deletion failed', () => {
    for (const mode of ['copy', 'move'] as const) {
      const summary = exportSummary(res({ total: 1, partial: 1, errors: ['temporary cleanup failed'] }), mode)
      expect(summary.ok).toBe(false)
      expect(summary.text).toContain('1 teilweise abgeschlossen')
      expect(summary.text).not.toContain('Original konnte nicht gelöscht')
    }
  })
})
