import { describe, expect, it, vi } from 'vitest'
import { groupLibraryVolumes, readLibraryVolumes } from './libraryVolumes'

describe('registered library volume navigation', () => {
  it('groups overlapping roots without adding drive-wide indexing roots', () => {
    expect(groupLibraryVolumes(['H:\\OBS', 'h:\\OBS\\Clips', 'H:\\OBS', 'E:\\Audio'], [
      { DeviceID: 'H:', VolumeName: 'Extern V', Size: 1000 },
      { DeviceID: 'E:', VolumeName: null, Size: null }
    ])).toEqual([
      { id: 'H:', label: 'H:  Extern V', kind: 'drive', roots: ['H:\\OBS', 'h:\\OBS\\Clips'], available: true },
      { id: 'E:', label: 'E:', kind: 'drive', roots: ['E:\\Audio'], available: false }
    ])
  })
  it('groups NAS per share, never probes them and excludes ambiguous/device paths', () => {
    const volumes = groupLibraryVolumes(['\\\\nas\\media\\clips', '\\\\NAS\\media\\music', 'C:relative', '\\\\?\\C:\\secret'])
    expect(volumes).toEqual([{ id: '\\\\nas\\media', label: '\\\\nas\\media', kind: 'network',
      roots: ['\\\\nas\\media\\clips', '\\\\NAS\\media\\music'], available: null }])
  })
  it('requests only registered drive letters and retains unknown status on failure', async () => {
    const query = vi.fn(async () => { throw new Error('unavailable') })
    const groups = await readLibraryVolumes(['E:\\Audio', 'E:\\Video', '\\\\nas\\share'], query)
    expect(query).toHaveBeenCalledExactlyOnceWith(['E:'])
    expect(groups.map(v => v.available)).toEqual([null, null])
    expect(groups.flatMap(v => v.roots)).toHaveLength(3)
  })
  it('does no volume query for network-only or empty profiles', async () => {
    const query = vi.fn(async () => [])
    expect(await readLibraryVolumes([], query)).toEqual([])
    await readLibraryVolumes(['\\\\nas\\share'], query)
    expect(query).not.toHaveBeenCalled()
  })
})
