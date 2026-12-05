import { describe, it, expect } from 'vitest'
import { resolveCategory, renameAliases, mergeAliases } from './categories'

describe('resolveCategory', () => {
  it('returns the name unchanged when not aliased', () => {
    expect(resolveCategory('OBS', {})).toBe('OBS')
  })
  it('follows an alias', () => {
    expect(resolveCategory('FN', { FN: 'Fortnite' })).toBe('Fortnite')
  })
  it('follows a chain', () => {
    expect(resolveCategory('a', { a: 'b', b: 'c' })).toBe('c')
  })
  it('is cycle-safe (terminates)', () => {
    expect(resolveCategory('a', { a: 'b', b: 'a' })).toBe('a')
  })
})

describe('renameAliases', () => {
  it('adds a rename', () => {
    expect(renameAliases({}, 'FN', 'Fortnite')).toEqual({ FN: 'Fortnite' })
  })
  it('re-points aliases that targeted the old name (collapses chains)', () => {
    // FN→Fortnite already; renaming Fortnite→"Fortnite Clips" must carry FN along
    expect(renameAliases({ FN: 'Fortnite' }, 'Fortnite', 'Fortnite Clips')).toEqual({
      FN: 'Fortnite Clips',
      Fortnite: 'Fortnite Clips'
    })
  })
  it('drops the alias when renaming a name to itself', () => {
    expect(renameAliases({ a: 'b' }, 'a', 'a')).toEqual({})
  })
})

describe('mergeAliases', () => {
  it('points every source at the target', () => {
    expect(mergeAliases({}, ['FN', 'fortnite'], 'Fortnite')).toEqual({
      FN: 'Fortnite',
      fortnite: 'Fortnite'
    })
  })
  it('ignores a source equal to the target', () => {
    expect(mergeAliases({}, ['Fortnite', 'FN'], 'Fortnite')).toEqual({ FN: 'Fortnite' })
  })
})
