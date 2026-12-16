import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { gitCheckTaskBase } from '@core/git'

let dir: string
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env }).trim()
const hasGit = (() => {
  try {
    execFileSync('git', ['--version'])
    return true
  } catch {
    return false
  }
})()

/** A repository with `develop`, and `feature/nav` on top of it adding `web/Home.tsx`. */
async function repo(): Promise<string> {
  const root = join(dir, 'repo')
  await mkdir(join(root, 'web'), { recursive: true })
  git(root, 'init', '-q', '-b', 'develop')
  await writeFile(join(root, 'README.md'), 'hi\n')
  git(root, 'add', '.')
  git(root, 'commit', '-q', '-m', 'first')
  git(root, 'switch', '-q', '-c', 'feature/nav')
  await writeFile(join(root, 'web', 'Home.tsx'), 'export {}\n')
  git(root, 'add', '.')
  git(root, 'commit', '-q', '-m', 'nav')
  git(root, 'switch', '-q', 'develop')
  return root
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'git-task-base-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe.skipIf(!hasGit)('checking the branch a step named as the task’s base (ADR-0138)', () => {
  it('accepts an unmerged branch that holds a file the integration branch lacks', async () => {
    const root = await repo()
    expect(await gitCheckTaskBase(root, { branch: 'feature/nav', integration: 'develop', missing: ['web/Home.tsx'] })).toEqual({ ok: true })
  })

  it('accepts a branch that only exists as origin/<branch>', async () => {
    const root = await repo()
    const clone = join(dir, 'clone')
    git(dir, 'clone', '-q', '--branch', 'develop', root, clone)
    expect(git(clone, 'branch', '--list', 'feature/nav')).toBe('')
    expect(await gitCheckTaskBase(clone, { branch: 'feature/nav', integration: 'develop', missing: ['web/Home.tsx'] })).toEqual({ ok: true })
  })

  it('refuses a branch that is not here', async () => {
    const root = await repo()
    expect(await gitCheckTaskBase(root, { branch: 'feature/other', integration: 'develop', missing: ['web/Home.tsx'] })).toEqual({ ok: false, why: 'not-found' })
  })

  it('refuses the integration branch itself', async () => {
    const root = await repo()
    expect(await gitCheckTaskBase(root, { branch: 'develop', integration: 'develop', missing: ['web/Home.tsx'] })).toEqual({ ok: false, why: 'is-integration' })
  })

  it('refuses a branch already merged into the integration branch', async () => {
    const root = await repo()
    git(root, 'merge', '-q', '--ff-only', 'feature/nav')
    expect(await gitCheckTaskBase(root, { branch: 'feature/nav', integration: 'develop', missing: ['web/Home.tsx'] })).toEqual({ ok: false, why: 'already-merged' })
  })

  it('refuses when no named path is missing on the integration branch and present on the other', async () => {
    const root = await repo()
    expect(await gitCheckTaskBase(root, { branch: 'feature/nav', integration: 'develop', missing: ['README.md'] })).toEqual({ ok: false, why: 'nothing-missing' })
    expect(await gitCheckTaskBase(root, { branch: 'feature/nav', integration: 'develop', missing: ['web/Nope.tsx', '../web/Home.tsx'] })).toEqual({ ok: false, why: 'nothing-missing' })
  })

  it('refuses a branch name git does not accept', async () => {
    const root = await repo()
    await expect(gitCheckTaskBase(root, { branch: '--upload-pack=x', integration: 'develop', missing: ['web/Home.tsx'] })).rejects.toThrow()
  })
})
