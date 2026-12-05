import { describe, expect, it } from 'vitest'
import { fileOpSummary } from './exportSummary'

describe('M1.3 F5 visible batch outcome', () => {
  it.each(['confirmed', 'uncertain'] as const)('does not count %s publication as complete failure or successful move', (publication) => {
    const result = fileOpSummary([{ ok: false, partial: true, publication, newPath: 'fixture/destination.mp4' }], 'move')
    expect(result.ok).toBe(false)
    expect(result.text).toContain('teilweise')
    expect(result.text).toContain('fixture/destination.mp4')
    expect(result.text).not.toMatch(/fehlgeschlagen|sicher verschoben|nur kopiert/)
  })
  it('keeps completed, partial and failed counts separate', () => {
    const result = fileOpSummary([{ ok: true }, { ok: true, partial: true }, { ok: false, partial: true }, { ok: false }], 'copy')
    expect(result.text).toMatch(/1 Datei\(en\) kopiert.*2 teilweise.*1 fehlgeschlagen/)
    expect(result.ok).toBe(false)
  })
})
