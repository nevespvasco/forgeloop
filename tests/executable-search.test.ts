import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { extraSearchDirs, nodeManagerDirs } from '../src/core/providers/executable'

describe('node version manager folders', () => {
  let home = ''
  afterEach(async () => {
    if (home) await rm(home, { recursive: true, force: true })
  })

  it('finds nvm versions, newest first, so a desktop launch still finds npm', async () => {
    home = await mkdtemp(join(tmpdir(), 'fl-home-'))
    const root = join(home, '.nvm', 'versions', 'node')
    for (const v of ['v20.1.0', 'v24.12.0', 'v9.0.0', 'not-a-version']) await mkdir(join(root, v), { recursive: true })
    const dirs = nodeManagerDirs(home)
    expect(dirs.slice(0, 3)).toEqual([join(root, 'v24.12.0', 'bin'), join(root, 'v20.1.0', 'bin'), join(root, 'v9.0.0', 'bin')])
    expect(dirs.some((d) => d.includes('not-a-version'))).toBe(false)
    expect(extraSearchDirs(home)).toContain(join(root, 'v24.12.0', 'bin'))
  })

  it('works without nvm', async () => {
    home = await mkdtemp(join(tmpdir(), 'fl-home-'))
    expect(nodeManagerDirs(home)).toContain(join(home, '.volta', 'bin'))
  })
})
