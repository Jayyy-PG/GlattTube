import { expect, it } from 'vitest'
import { searchFolders } from './folderSearch'

it('finds case-insensitive partial names and full paths while retaining hierarchy', () => {
  const root = 'C:\\Media'
  const indexed = { [root]: ['C:\\Media\\Clips', 'C:\\Media\\Clips\\Final', 'C:\\Media\\Photos'] }
  const result = searchFolders([root, 'D:\\Archive'], indexed, 'fInAl', 20)
  expect(result.count).toBe(1)
  expect(result.roots).toEqual([{ path: root, children: [
    { path: indexed[root][0], children: [{ path: indexed[root][1], children: [] }] }
  ] }])
  expect(searchFolders([root], indexed, 'c:/media/clips', 1).count).toBe(2)
  expect(searchFolders([root], indexed, 'absent', 20).roots).toEqual([])
})
