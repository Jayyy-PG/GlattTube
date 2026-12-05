import { afterEach, expect, it } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile, symlink } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { readDirectoryChildren } from './directoryTree'
let root = ''
afterEach(async () => { if (root) await rm(root, { recursive: true, force: true }) })
it('lists immediate real directories including empty ones independently of categories', async () => {
  root = await mkdtemp(join(tmpdir(), 'gt-tree-ui-'))
  await mkdir(join(root, 'Parent', 'Nested'), { recursive: true }); await mkdir(join(root, 'Empty'))
  await writeFile(join(root, 'file.mp4'), '')
  const result = await readDirectoryChildren([root], root, root)
  expect(result.available).toBe(true)
  expect(result.children.map(c => c.name)).toEqual(['Empty', 'Parent'])
  expect((await readDirectoryChildren([root], root, join(root, 'Parent'))).children[0].path).toBe(join(root, 'Parent', 'Nested'))
})
it('rejects unconfigured roots, sibling-prefix escapes, missing directories and links', async () => {
  root = await mkdtemp(join(tmpdir(), 'gt-tree-ui-'))
  expect((await readDirectoryChildren([], root, root)).available).toBe(false)
  expect((await readDirectoryChildren([root], root, root + '-other')).available).toBe(false)
  expect((await readDirectoryChildren([root], root, join(root, 'missing'))).available).toBe(false)
  await mkdir(join(root, 'real'))
  await symlink(join(root, 'real'), join(root, 'link'), process.platform === 'win32' ? 'junction' : 'dir')
  expect((await readDirectoryChildren([root], root, root)).children.map(c => c.name)).toEqual(['real'])
  expect((await readDirectoryChildren([root], root, join(root, 'link'))).available).toBe(false)
})
