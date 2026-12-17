import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { namesPathOutside } from '../src/core/providers/tool-paths'
import { tempDir } from './helpers'

describe('a CLI tool call that names a file outside its folder (ADR-0140)', () => {
  it('keeps relative and absolute paths inside the folder, new files included', async () => {
    const root = await tempDir('aif-paths-')
    await mkdir(join(root, 'src'))
    await writeFile(join(root, 'src', 'a.ts'), '')
    for (const input of [{ file_path: 'src/a.ts' }, { file_path: join(root, 'src', 'a.ts') }, { file_path: join(root, 'src', 'new', 'deep', 'b.ts') }, { path: 'src' }, { command: 'npm test' }, null])
      expect(await namesPathOutside(root, input), JSON.stringify(input)).toBe(false)
  })

  it('catches absolute paths elsewhere, climbing out, the home shortcut and links that point out', async () => {
    const root = await tempDir('aif-paths-')
    const elsewhere = await tempDir('aif-elsewhere-')
    await symlink(elsewhere, join(root, 'out'))
    for (const input of [{ file_path: join(elsewhere, 'x') }, { file_path: '../x' }, { file_path: 'src/../../x' }, { file_path: '~/.bashrc' }, { notebook_path: '/tmp/n.ipynb' }, { file_path: 'out/x.ts' }, { path: 'out' }])
      expect(await namesPathOutside(root, input), JSON.stringify(input)).toBe(true)
  })
})
