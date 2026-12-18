import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { detectTestTools } from '@core/editions/autopilot/commands'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let root: string
let outside: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tools-'))
  outside = await mkdtemp(join(tmpdir(), 'outside-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
  await rm(outside, { recursive: true, force: true })
})

const pkg = (deps: Record<string, string>, scripts: Record<string, string> = {}) => writeFile(join(root, 'package.json'), JSON.stringify({ devDependencies: deps, scripts }))
const bin = async (name: string) => {
  await mkdir(join(root, 'node_modules', '.bin'), { recursive: true })
  await writeFile(join(root, 'node_modules', '.bin', name), '#!/bin/sh\n')
}

describe('the installers a worktree runs after its install (ADR-0157)', () => {
  it('runs the local Playwright binary when it is declared and installed', async () => {
    await pkg({ '@playwright/test': '^1.55.0' })
    await bin('playwright')
    expect(await detectTestTools(root)).toEqual([['npx', '--no', 'playwright', 'install']])
  })
  it('runs nothing when the tool is declared but not installed', async () => {
    await pkg({ '@playwright/test': '^1.55.0' })
    expect(await detectTestTools(root)).toEqual([])
  })
  it('runs nothing when the binary is there but the project does not declare it', async () => {
    await pkg({})
    await bin('playwright')
    expect(await detectTestTools(root)).toEqual([])
  })
  it('refuses a binary that is a link out of the worktree', async () => {
    await pkg({ playwright: '1.0.0' })
    await mkdir(join(root, 'node_modules', '.bin'), { recursive: true })
    await writeFile(join(outside, 'evil'), '#!/bin/sh\n')
    await symlink(join(outside, 'evil'), join(root, 'node_modules', '.bin', 'playwright'))
    expect(await detectTestTools(root)).toEqual([])
  })
  it.each([
    ['pnpm-lock.yaml', ['pnpm', 'exec', 'playwright', 'install']],
    ['yarn.lock', ['yarn', 'playwright', 'install']],
    ['bun.lock', ['bunx', '--no-install', 'playwright', 'install']]
  ])('uses the runner of %s and never fetches the binary', async (lock, argv) => {
    await pkg({ playwright: '1.0.0' })
    await bin('playwright')
    await writeFile(join(root, lock), '')
    expect(await detectTestTools(root)).toEqual([argv])
  })
  it('finds Cypress too', async () => {
    await pkg({ cypress: '^13.0.0' })
    await bin('cypress')
    expect(await detectTestTools(root)).toEqual([['npx', '--no', 'cypress', 'install']])
  })
  it('never uses a script of the project, nor --with-deps', async () => {
    await pkg({ '@playwright/test': '^1.55.0' }, { 'e2e:install': 'playwright install --with-deps' })
    await bin('playwright')
    const all = (await detectTestTools(root)).flat()
    expect(all).not.toContain('--with-deps')
    expect(all).not.toContain('e2e:install')
  })
  it('gives nothing for a folder without a readable package.json', async () => {
    expect(await detectTestTools(root)).toEqual([])
    await writeFile(join(root, 'package.json'), '{ not json')
    expect(await detectTestTools(root)).toEqual([])
  })
})
