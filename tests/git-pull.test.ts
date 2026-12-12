import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { gitBranches, gitFetch, gitMergeBase, gitPull } from '../src/core/git'
import { git, hasGit, projectWithRemote } from './git-helpers'
import { tempDir } from './helpers'

/** `work` is the project, `other` is a second clone that pushes new commits, and `origin` is a local bare repository. */
async function fixture() {
  const { root, bare, work } = await projectWithRemote('aif-pull-')
  const other = join(root, 'other')
  git(root, 'clone', '-q', bare, other)
  git(other, 'config', 'core.hooksPath', '/dev/null')
  return { root, bare, work, other }
}

/** A commit in `other` that changes `file`, pushed to `branch`. */
async function pushFrom(other: string, branch: string, file: string, text: string): Promise<void> {
  const exists = git(other, 'branch', '--list', branch)
  if (!exists) {
    const remote = git(other, 'ls-remote', '--heads', 'origin', branch)
    if (remote) git(other, 'switch', '-q', '-c', branch, '--track', `origin/${branch}`)
    else git(other, 'switch', '-q', '-c', branch)
  } else git(other, 'switch', '-q', branch)
  await writeFile(join(other, file), text)
  git(other, 'add', '.')
  git(other, 'commit', '-q', '-m', `change ${file}`)
  git(other, 'push', '-q', 'origin', branch)
}

const LOCAL = { allowLocalRemote: true }

describe.skipIf(!hasGit)('git branches, fetch and pull', () => {
  it('lists the usable remotes and their remote-tracking branches, with no network', async () => {
    const { work, other } = await fixture()
    await pushFrom(other, 'develop', 'd.txt', 'd\n')
    const before = await gitBranches(work, true)
    expect(before).toMatchObject({ isRepo: true, current: 'main', upstream: 'origin/main', remotes: [{ name: 'origin', repo: 'acme/api' }] })
    expect(before.branches).toEqual([{ remote: 'origin', branch: 'main' }])
    // A local path is not a remote Forgeloop will talk to: without the test switch nothing is usable.
    expect((await gitBranches(work)).remotes).toEqual([])
    expect((await gitBranches(work)).branches).toEqual([])
  })

  it('says so for a folder that is not a repository', async () => {
    expect(await gitBranches(await tempDir())).toEqual({ isRepo: false, remotes: [], branches: [] })
  })

  it('a fetch makes a branch pushed meanwhile appear, and touches nothing else', async () => {
    const { work, other } = await fixture()
    await pushFrom(other, 'develop', 'd.txt', 'd\n')
    const head = git(work, 'rev-parse', 'HEAD')
    const after = await gitFetch({ projectPath: work, remote: 'origin', ...LOCAL })
    expect(after.branches).toEqual([{ remote: 'origin', branch: 'develop' }, { remote: 'origin', branch: 'main' }])
    expect(git(work, 'rev-parse', 'HEAD')).toBe(head)
    expect(existsSync(join(work, 'd.txt'))).toBe(false)
    expect(git(work, 'branch', '--list', 'develop')).toBe('')
  })

  it("a repository's own fetch refspec cannot write to local branches", async () => {
    const { work, other } = await fixture()
    await pushFrom(other, 'develop', 'd.txt', 'd\n')
    git(work, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/heads/*')
    await gitFetch({ projectPath: work, remote: 'origin', ...LOCAL })
    expect(git(work, 'branch', '--list', 'develop')).toBe('')
    expect(git(work, 'rev-parse', '--verify', 'refs/remotes/origin/develop')).toMatch(/^[0-9a-f]{40}$/)
  })

  it('prunes remote-tracking branches that were deleted on the remote', async () => {
    const { work, other } = await fixture()
    await pushFrom(other, 'develop', 'd.txt', 'd\n')
    await gitFetch({ projectPath: work, remote: 'origin', ...LOCAL })
    git(other, 'push', '-q', 'origin', '--delete', 'develop')
    const after = await gitFetch({ projectPath: work, remote: 'origin', ...LOCAL })
    expect(after.branches).toEqual([{ remote: 'origin', branch: 'main' }])
  })

  it('fast-forwards the current branch to the upstream and updates the files', async () => {
    const { work, other } = await fixture()
    await pushFrom(other, 'main', 'a.txt', 'two\n')
    await pushFrom(other, 'main', 'b.txt', 'new\n')
    const result = await gitPull({ projectPath: work, remote: 'origin', branch: 'main', ...LOCAL })
    expect(result).toMatchObject({ remote: 'origin', branch: 'main', commits: 2, files: 2 })
    expect(result.before).not.toBe(result.after)
    expect(await readFile(join(work, 'a.txt'), 'utf8')).toBe('two\n')
    expect(await readFile(join(work, 'b.txt'), 'utf8')).toBe('new\n')
    expect(git(work, 'rev-list', '--merges', '--count', 'HEAD')).toBe('0')
  })

  it('can bring the current branch up to another branch, such as develop, when that is a fast-forward', async () => {
    const { work, other } = await fixture()
    await pushFrom(other, 'develop', 'd.txt', 'd\n')
    const result = await gitPull({ projectPath: work, remote: 'origin', branch: 'develop', ...LOCAL })
    expect(result).toMatchObject({ branch: 'develop', commits: 1, files: 1 })
    expect(git(work, 'branch', '--show-current')).toBe('main')
    expect(await readFile(join(work, 'd.txt'), 'utf8')).toBe('d\n')
  })

  it('reports an up to date branch without changing anything', async () => {
    const { work } = await fixture()
    const result = await gitPull({ projectPath: work, remote: 'origin', branch: 'main', ...LOCAL })
    expect(result).toMatchObject({ commits: 0, files: 0 })
    expect(result.before).toBe(result.after)
  })

  it('stops when the branches have diverged, leaving the branch and the files as they were', async () => {
    const { work, other } = await fixture()
    await pushFrom(other, 'main', 'remote.txt', 'r\n')
    await writeFile(join(work, 'local.txt'), 'l\n')
    git(work, 'add', '.')
    git(work, 'commit', '-q', '-m', 'local work')
    const head = git(work, 'rev-parse', 'HEAD')
    await expect(gitPull({ projectPath: work, remote: 'origin', branch: 'main', ...LOCAL })).rejects.toThrow(/diverged/)
    expect(git(work, 'rev-parse', 'HEAD')).toBe(head)
    expect(existsSync(join(work, 'remote.txt'))).toBe(false)
  })

  it('refuses tracked local changes, but not untracked files', async () => {
    const { work, other } = await fixture()
    await pushFrom(other, 'main', 'b.txt', 'new\n')
    await writeFile(join(work, 'a.txt'), 'edited\n')
    await expect(gitPull({ projectPath: work, remote: 'origin', branch: 'main', ...LOCAL })).rejects.toThrow(/uncommitted changes/)
    expect(await readFile(join(work, 'a.txt'), 'utf8')).toBe('edited\n')
    git(work, 'checkout', '-q', '--', 'a.txt')
    await writeFile(join(work, 'scratch.txt'), 'mine\n')
    await expect(gitPull({ projectPath: work, remote: 'origin', branch: 'main', ...LOCAL })).resolves.toMatchObject({ commits: 1 })
    expect(await readFile(join(work, 'scratch.txt'), 'utf8')).toBe('mine\n')
  })

  it('refuses a detached HEAD, a branch the remote does not have, and a repository without commits', async () => {
    const { work } = await fixture()
    await expect(gitPull({ projectPath: work, remote: 'origin', branch: 'no/such', ...LOCAL })).rejects.toThrow(/no branch/)
    git(work, 'checkout', '-q', '--detach')
    await expect(gitPull({ projectPath: work, remote: 'origin', branch: 'main', ...LOCAL })).rejects.toThrow(/detached/)
    const empty = await tempDir()
    git(empty, 'init', '-q', '-b', 'main')
    await expect(gitPull({ projectPath: empty, remote: 'origin', branch: 'main', ...LOCAL })).rejects.toThrow(/no commits/)
  })

  it('refuses names that are not plain remotes and branches', async () => {
    const { work } = await fixture()
    for (const remote of ['--upload-pack=touch x', '../origin', 'no-such-remote', '', 'a b', '/tmp/x', 'https://example.com/a/b'])
      await expect(gitPull({ projectPath: work, remote, branch: 'main', ...LOCAL })).rejects.toThrow(/remote/)
    for (const branch of ['-x', '--force', 'a..b', '@{u}', 'HEAD', '', 'x'.repeat(201)])
      await expect(gitPull({ projectPath: work, remote: 'origin', branch, ...LOCAL })).rejects.toThrow()
    await expect(gitFetch({ projectPath: work, remote: 42 as never })).rejects.toThrow(/remote/)
  })

  it('does not talk to a local path or a file: URL unless the test switch is on', async () => {
    const { work, other } = await fixture()
    await pushFrom(other, 'main', 'b.txt', 'new\n')
    await expect(gitPull({ projectPath: work, remote: 'origin', branch: 'main' })).rejects.toThrow(/https or ssh only/)
    await expect(gitFetch({ projectPath: work, remote: 'origin' })).rejects.toThrow(/https or ssh only/)
    expect(existsSync(join(work, 'b.txt'))).toBe(false)
  })

  it('refuses repository configuration that would run a program during a fetch', async () => {
    const { work, other } = await fixture()
    await pushFrom(other, 'main', 'b.txt', 'new\n')
    const marker = join(work, 'ran')
    git(work, 'config', 'core.sshCommand', `touch ${marker}`)
    await expect(gitPull({ projectPath: work, remote: 'origin', branch: 'main', ...LOCAL })).rejects.toThrow(/would run a program during a fetch/)
    await expect(gitFetch({ projectPath: work, remote: 'origin', ...LOCAL })).rejects.toThrow(/would run a program/)
    expect(existsSync(marker)).toBe(false)
  })

  it('runs no git hook while updating the branch', async () => {
    const { work, other } = await fixture()
    await pushFrom(other, 'main', 'b.txt', 'new\n')
    const hooks = join(work, 'hooks')
    await mkdir(hooks)
    const marker = join(work, 'hook-ran')
    await writeFile(join(hooks, 'post-merge'), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 })
    git(work, 'config', 'core.hooksPath', hooks)
    await expect(gitPull({ projectPath: work, remote: 'origin', branch: 'main', ...LOCAL })).resolves.toMatchObject({ commits: 1 })
    expect(existsSync(marker)).toBe(false)
  })
})

describe.skipIf(!hasGit)('merging the integration branch into a task branch', () => {
  it('brings new commits in with a merge commit, and says it is current when there is nothing to bring', async () => {
    const { work, other } = await fixture()
    git(work, 'switch', '-q', '-c', 'task')
    git(work, 'config', 'user.name', 'Test')
    git(work, 'config', 'user.email', 'test@example.com')
    await writeFile(join(work, 't.txt'), 't\n')
    git(work, 'add', '.')
    git(work, 'commit', '-q', '-m', 'task')
    await pushFrom(other, 'main', 'm.txt', 'm\n')
    const result = await gitMergeBase({ projectPath: work, remote: 'origin', branch: 'main', ...LOCAL })
    expect(result.result).toBe('merged')
    expect(await readFile(join(work, 'm.txt'), 'utf8')).toBe('m\n')
    expect(git(work, 'rev-list', '--merges', '--count', 'HEAD')).toBe('1')
    expect((await gitMergeBase({ projectPath: work, remote: 'origin', branch: 'main', ...LOCAL })).result).toBe('current')
  })

  it('undoes a merge that conflicts and names the files; nothing is left half done', async () => {
    const { work, other } = await fixture()
    git(work, 'switch', '-q', '-c', 'task')
    git(work, 'config', 'user.name', 'Test')
    git(work, 'config', 'user.email', 'test@example.com')
    await writeFile(join(work, 'README.md'), 'mine\n')
    git(work, 'add', '.')
    git(work, 'commit', '-q', '-m', 'task')
    const head = git(work, 'rev-parse', 'HEAD')
    await pushFrom(other, 'main', 'README.md', 'theirs\n')
    const result = await gitMergeBase({ projectPath: work, remote: 'origin', branch: 'main', ...LOCAL })
    expect(result).toEqual({ result: 'conflict', files: ['README.md'] })
    expect(git(work, 'rev-parse', 'HEAD')).toBe(head)
    expect(git(work, 'status', '--porcelain')).toBe('')
  })
})
