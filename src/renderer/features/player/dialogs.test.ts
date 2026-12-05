import { afterAll, describe, expect, it, vi } from 'vitest'
vi.hoisted(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
  vi.stubGlobal('window', { api: { session: { bind: () => ({ isCurrent: () => true }) } } })
})
vi.mock('@/stores/ui', async original => {
  const actual = await original<typeof import('@/stores/ui')>()
  return { ...actual, useUi: Object.assign((selector: (s: ReturnType<typeof actual.useUi.getState>) => unknown) => selector(actual.useUi.getState()), actual.useUi) }
})
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { MediaItem } from '@shared/types'
import { TrimDialog } from './TrimDialog'
import { AudioTrackSelect } from './AudioTrackSelect'
import { MediaEditor } from '@/features/edit/MediaEditor'
import { Settings } from '@/features/settings/Settings'
import { AudioOutputMenu } from '@/components/AudioOutputMenu'
import { useUi } from '@/stores/ui'
const item = { id: 'fixture', path: 'G:/temporary/fixture.mp4', title: 'Fixture', durationSecs: 60, size: 1024, category: 'Tests', tags: [] } as unknown as MediaItem
afterAll(() => vi.unstubAllGlobals())
describe('M6 real dialog capability rendering', () => {
  it('keeps native trim preview and both export modes with editable keyboard boundaries', () => {
    const html = renderToStaticMarkup(createElement(TrimDialog, { item, onClose: () => {} }))
    expect(html).toContain('<video'); expect(html).toContain('controls=""'); expect(html).toContain('glatt-media://local/G%3A%2Ftemporary%2Ffixture.mp4')
    expect(html).toContain('Start (Sekunden)'); expect(html).toContain('Ende (Sekunden)'); expect(html.match(/type="number"/g)).toHaveLength(2)
    expect(html).toContain('Vorschauposition'); expect(html).toContain('aria-valuetext='); expect(html).toContain('Original überschreiben'); expect(html).toContain('Als neue Datei')
  })
  it('keeps original audio tracks selected and exposes native checkbox focus', () => {
    const html = renderToStaticMarkup(createElement(AudioTrackSelect, { tracks: [{ ordinal: 0, label: 'Deutsch', language: 'deu' }, { ordinal: 1, label: 'English', language: 'eng' }], actionLabel: 'Zuschneiden', onClose: () => {}, onConfirm: () => {} }))
    expect(html.match(/type="checkbox"/g)).toHaveLength(2); expect(html.match(/checked=""/g)).toHaveLength(2)
    expect(html).not.toContain('sr-only'); expect(html).toContain('aria-pressed="true"')
  })
  it('retains the real filename extension and labelled metadata editing', () => {
    const html = renderToStaticMarkup(createElement(MediaEditor, { item, onClose: () => {} }))
    expect(html).toContain('<form'); expect(html).toContain('aria-label="Dateiname"'); expect(html).toContain('value="fixture"'); expect(html).toContain('.mp4')
    expect(html).toContain('aria-label="Kategorie"'); expect(html).toContain('aria-label="Tag hinzufügen"'); expect(html).toContain('type="submit"')
  })
  it('provides settings navigation without losing maintenance actions or output-device semantics', () => {
    useUi.setState({ settingsOpen: true })
    const html = renderToStaticMarkup(createElement(Settings))
    for (const label of ['Einstellungsbereiche', 'Bibliothek', 'Sichtbarkeit', 'Updates &amp; Hilfe', 'Wartung', 'Doppelte bereinigen', 'Auf Werkszustand zurücksetzen']) expect(html).toContain(label)
    const output = renderToStaticMarkup(createElement(AudioOutputMenu, { sinkId: '', onPick: () => {} }))
    expect(output).toContain('aria-haspopup="menu"'); expect(output).toContain('aria-expanded="false"'); expect(output).toContain('Audioausgabe wählen')
  })
})
