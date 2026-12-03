import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { gitPush, remoteRepoOf } from '../src/core/git'
import { tempDir } from './helpers'

const hasGit = (() => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
  }).trim()

/** A work repository on branch `fix/ci` whose `origin` is a local bare repository laid out as `<root>/acme/api.git`. */
async function fixture() {
  const root = await tempDir('aif-push-')
  const bare = join(root, 'acme', 'api.git')
  await mkdir(bare, { recursive: true })
  git(bare, 'init', '-q', '--bare', '-b', 'main')
  const work = join(root, 'work')
  await mkdir(work)
  git(work, 'init', '-q', '-b', 'main')
  git(work, 'config', 'core.hooksPath', '/dev/null')
  await writeFile(join(work, 'a.txt'), 'one\n')
  git(work, 'add', '.')
  git(work, 'commit', '-q', '-m', 'init')
  git(work, 'remote', 'add', 'origin', bare)
  git(work, 'push', '-q', 'origin', 'main')
  git(work, 'switch', '-q', '-c', 'fix/ci')
  await writeFile(join(work, 'a.txt'), 'two\n')
  git(work, 'commit', '-q', '-am', 'fix ci')
  return { root, bare, work }
}

describe('remoteRepoOf', () => {
  it('reads the repository from the URL forms git accepts', () => {
    expect(remoteRepoOf('https://github.com/acme/api.git')).toBe('acme/api')
    expect(remoteRepoOf('https://ghe.example.com/api/v3/acme/api')).toBe('acme/api')
    expect(remoteRepoOf('git@github.com:acme/api.git')).toBe('acme/api')
    expect(remoteRepoOf('ssh://git@github.com:22/acme/api.git')).toBe('acme/api')
    expect(remoteRepoOf('https://github.com/acme/api/')).toBe('acme/api')
  })
  it('refuses transports that run programs, options, local paths and junk', () => {
    for (const bad of ['ext::sh -c touch /tmp/x', '-oProxyCommand=evil', '--upload-pack=x', 'git://github.com/acme/api.git', 'http://github.com/acme/api', 'file:///tmp/acme/api.git', '/tmp/acme/api.git', 'https://github.com/acme', 'fd::3', '', 'https://github.com/ac me/api', 'https://github.com/a.b/api', 'https://github.com/acme/..'])
      expect(remoteRepoOf(bad), bad).toBeNull()
  })
  it('accepts local paths only when told to (tests)', () => {
    expect(remoteRepoOf('/tmp/x/acme/api.git', true)).toBe('acme/api')
    expect(remoteRepoOf('file:///tmp/x/acme/api.git', true)).toBe('acme/api')
  })
})

describe.skipIf(!hasGit)('gitPush', () => {
  it('pushes the checked-out branch to the remote that points at the pull request repository', async () => {
    const { bare, work } = await fixture()
    const result = await gitPush({ projectPath: work, branch: 'fix/ci', repo: 'acme/api', allowLocalRemote: true })
    expect(result).toMatchObject({ remote: 'origin', branch: 'fix/ci' })
    expect(result.sha).toBe(git(work, 'rev-parse', 'HEAD'))
    expect(git(bare, 'rev-parse', 'refs/heads/fix/ci')).toBe(result.sha)
  })

  it('pushes nothing but the one branch', async () => {
    const { bare, work } = await fixture()
    git(work, 'branch', 'other')
    await gitPush({ projectPath: work, branch: 'fix/ci', repo: 'ACME/API', allowLocalRemote: true })
    expect(git(bare, 'branch', '--list')).not.toContain('other')
  })

  it('refuses when a different branch is checked out', async () => {
    const { work } = await fixture()
    git(work, 'switch', '-q', 'main')
    await expect(gitPush({ projectPath: work, branch: 'fix/ci', repo: 'acme/api', allowLocalRemote: true })).rejects.toThrow(/project is on "main"/)
  })

  it('refuses when no remote points at the pull request repository', async () => {
    const { work } = await fixture()
    await expect(gitPush({ projectPath: work, branch: 'fix/ci', repo: 'someone/else', allowLocalRemote: true })).rejects.toThrow(/No git remote.*someone\/else/)
    // And local remotes are not accepted at all in production use.
    await expect(gitPush({ projectPath: work, branch: 'fix/ci', repo: 'acme/api' })).rejects.toThrow(/No git remote/)
  })

  it('never forces: a diverged remote branch is rejected and left untouched', async () => {
    const { bare, work, root } = await fixture()
    await gitPush({ projectPath: work, branch: 'fix/ci', repo: 'acme/api', allowLocalRemote: true })
    const theirs = git(bare, 'rev-parse', 'refs/heads/fix/ci')
    // Rewrite local history so a plain push would be a non-fast-forward.
    git(work, 'reset', '-q', '--hard', 'main')
    await writeFile(join(work, 'a.txt'), 'rewritten\n')
    git(work, 'commit', '-q', '-am', 'rewrite')
    await expect(gitPush({ projectPath: work, branch: 'fix/ci', repo: 'acme/api', allowLocalRemote: true })).rejects.toThrow(/Push failed/)
    expect(git(bare, 'rev-parse', 'refs/heads/fix/ci')).toBe(theirs)
    void root
  })

  it('validates the branch name', async () => {
    const { work } = await fixture()
    for (const branch of ['--force', '-d', 'a b', 'x@{1}', ''])
      await expect(gitPush({ projectPath: work, branch, repo: 'acme/api', allowLocalRemote: true })).rejects.toThrow(/branch name/)
  })

  it('refuses a repository whose own configuration would run a program during a push', async () => {
    for (const [key, value] of [['core.sshCommand', 'touch /tmp/pwned'], ['credential.helper', '!sh -c evil'], ['core.gitProxy', 'evil']] as const) {
      const { work } = await fixture()
      git(work, 'config', '--local', key, value)
      await expect(gitPush({ projectPath: work, branch: 'fix/ci', repo: 'acme/api', allowLocalRemote: true })).rejects.toThrow(/would run a program/)
    }
  })

  it('uses a remote with an ext:: URL for nothing', async () => {
    const { work } = await fixture()
    git(work, 'remote', 'set-url', 'origin', 'ext::sh -c "touch /tmp/aif-pwned" %S')
    await expect(gitPush({ projectPath: work, branch: 'fix/ci', repo: 'acme/api', allowLocalRemote: true })).rejects.toThrow(/No git remote/)
  })
})
