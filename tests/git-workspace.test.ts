import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { gitBranchExists, gitBranchTip, gitCommitsAhead, gitPendingFiles, gitPush, gitRepoOfFolder, gitWorktreeAdd } from '../src/core/git'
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

/** A work repository on `main` whose `origin` is a local bare repository laid out as `<root>/acme/api.git`. */
async function fixture() {
  const root = await tempDir('aif-ws-')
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
  return { root, bare, work }
}

describe.skipIf(!hasGit)('gitWorktreeAdd', () => {
  it('makes a new branch in a folder of its own and leaves the checkout alone', async () => {
    const { root, work } = await fixture()
    const made = await gitWorktreeAdd({ projectPath: work, root: join(root, 'trees'), branch: 'forgeloop/fix-abc', base: 'main' })
    expect(made.branch).toBe('forgeloop/fix-abc')
    expect(made.path).toBe(join(await realpath(join(root, 'trees')), 'forgeloop-fix-abc'))
    expect(existsSync(join(made.path, 'a.txt'))).toBe(true)
    expect(git(made.path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('forgeloop/fix-abc')
    expect(git(work, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main')
    expect(git(work, 'status', '--porcelain')).toBe('')
  })

  it('refuses a folder that exists, a branch that exists, bad names and a relative root', async () => {
    const { root, work } = await fixture()
    const trees = join(root, 'trees')
    await gitWorktreeAdd({ projectPath: work, root: trees, branch: 'one' })
    await expect(gitWorktreeAdd({ projectPath: work, root: trees, branch: 'one' })).rejects.toThrow(/already exists/)
    git(work, 'branch', 'taken')
    await expect(gitWorktreeAdd({ projectPath: work, root: trees, branch: 'taken' })).rejects.toThrow(/Could not make a worktree/)
    for (const bad of ['--evil', 'a..b', 'HEAD', '', 'x y', '@{u}']) await expect(gitWorktreeAdd({ projectPath: work, root: trees, branch: bad }), bad).rejects.toThrow(/branch name|Enter a branch/)
    await expect(gitWorktreeAdd({ projectPath: work, root: 'relative/trees', branch: 'two' })).rejects.toThrow(/absolute folder/)
    await expect(gitWorktreeAdd({ projectPath: work, root: trees, branch: 'three', base: '--upload-pack=x' })).rejects.toThrow(/branch name/)
  })

  it('starts from the base on origin when a fresh clone has no local copy of it, and never tracks the base', async () => {
    const { root, bare, work } = await fixture()
    git(work, 'checkout', '-q', '-b', 'develop')
    await writeFile(join(work, 'b.txt'), 'develop only\n')
    git(work, 'add', '.')
    git(work, 'commit', '-q', '-m', 'develop')
    git(work, 'push', '-q', 'origin', 'develop')
    const clone = join(root, 'clone')
    git(root, 'clone', '-q', bare, clone)
    expect(git(clone, 'branch', '--list', 'develop')).toBe('')
    const made = await gitWorktreeAdd({ projectPath: clone, root: join(root, 'trees'), branch: 'autopilot/x', base: 'develop' })
    expect(existsSync(join(made.path, 'b.txt'))).toBe(true)
    expect(git(made.path, 'rev-parse', 'HEAD')).toBe(git(clone, 'rev-parse', 'refs/remotes/origin/develop'))
    expect(() => git(made.path, 'rev-parse', '--abbrev-ref', '@{upstream}')).toThrow()
    // A local base with nothing origin lacks is taken as it is here, and a base that is nowhere is refused in words.
    const fromLocal = await gitWorktreeAdd({ projectPath: work, root: join(root, 'trees2'), branch: 'autopilot/y', base: 'develop' })
    expect(() => git(fromLocal.path, 'rev-parse', '--abbrev-ref', '@{upstream}')).toThrow()
    await expect(gitWorktreeAdd({ projectPath: clone, root: join(root, 'trees'), branch: 'autopilot/z', base: 'nowhere' })).rejects.toThrow(/does not exist here or on origin/)
  })

  it('starts from origin when the local base is only behind it, and from the local base when it has commits of its own (ADR-0145)', async () => {
    const { root, bare, work } = await fixture()
    // Someone else moves main on origin; `work` fetches but never pulls, so its main is behind.
    const other = join(root, 'other')
    git(root, 'clone', '-q', bare, other)
    await writeFile(join(other, 'new.txt'), 'from origin\n')
    git(other, 'add', '.')
    git(other, 'commit', '-q', '-m', 'on origin')
    git(other, 'push', '-q', 'origin', 'main')
    git(work, 'fetch', '-q', 'origin')
    const behind = await gitWorktreeAdd({ projectPath: work, root: join(root, 't1'), branch: 'autopilot/behind', base: 'main' })
    expect(git(behind.path, 'rev-parse', 'HEAD')).toBe(git(work, 'rev-parse', 'refs/remotes/origin/main'))
    expect(existsSync(join(behind.path, 'new.txt'))).toBe(true)
    // The same commit on both: either is the same start.
    git(work, 'merge', '-q', '--ff-only', 'origin/main')
    const equal = await gitWorktreeAdd({ projectPath: work, root: join(root, 't2'), branch: 'autopilot/equal', base: 'main' })
    expect(git(equal.path, 'rev-parse', 'HEAD')).toBe(git(work, 'rev-parse', 'refs/heads/main'))
    // A local commit origin does not have: the local base wins, ahead or diverged.
    await writeFile(join(work, 'mine.txt'), 'local only\n')
    git(work, 'add', '.')
    git(work, 'commit', '-q', '-m', 'local')
    const ahead = await gitWorktreeAdd({ projectPath: work, root: join(root, 't3'), branch: 'autopilot/ahead', base: 'main' })
    expect(git(ahead.path, 'rev-parse', 'HEAD')).toBe(git(work, 'rev-parse', 'refs/heads/main'))
    await writeFile(join(other, 'more.txt'), 'more\n')
    git(other, 'add', '.')
    git(other, 'commit', '-q', '-m', 'more on origin')
    git(other, 'push', '-q', 'origin', 'main')
    git(work, 'fetch', '-q', 'origin')
    const diverged = await gitWorktreeAdd({ projectPath: work, root: join(root, 't4'), branch: 'autopilot/diverged', base: 'main' })
    expect(git(diverged.path, 'rev-parse', 'HEAD')).toBe(git(work, 'rev-parse', 'refs/heads/main'))
    expect(existsSync(join(diverged.path, 'mine.txt'))).toBe(true)
  })

  it('refuses a folder that is not a repository, or one with no commit yet', async () => {
    const plain = await tempDir('aif-plain-')
    await expect(gitWorktreeAdd({ projectPath: plain, root: join(plain, 't'), branch: 'x' })).rejects.toThrow(/not a git repository/)
    const empty = await tempDir('aif-empty-')
    git(empty, 'init', '-q', '-b', 'main')
    await expect(gitWorktreeAdd({ projectPath: empty, root: join(empty, '..', 'aif-empty-trees'), branch: 'x' })).rejects.toThrow(/no commit yet/)
  })
})

describe.skipIf(!hasGit)('gitPendingFiles', () => {
  it('lists what a commit would hold and fingerprints content, not just names', async () => {
    const { work } = await fixture()
    const clean = await gitPendingFiles(work)
    expect(clean).toMatchObject({ branch: 'main', files: [] })

    await writeFile(join(work, 'a.txt'), 'two\n')
    await writeFile(join(work, 'new.txt'), 'n\n')
    const first = await gitPendingFiles(work)
    expect(first.files.map((f) => f.path).sort()).toEqual(['a.txt', 'new.txt'])
    expect((await gitPendingFiles(work)).digest).toBe(first.digest)

    await writeFile(join(work, 'a.txt'), 'three\n') // same file, same status, other content
    expect((await gitPendingFiles(work)).digest).not.toBe(first.digest)
  })

  it('notices a deleted file and refuses a symlink that leaves the project', async () => {
    const { root, work } = await fixture()
    git(work, 'rm', '-q', '--cached', 'a.txt')
    await writeFile(join(root, 'outside.txt'), 'secret\n')
    expect((await gitPendingFiles(work)).files.map((f) => f.path)).toContain('a.txt')
    const { symlink } = await import('node:fs/promises')
    await symlink(join(root, 'outside.txt'), join(work, 'link.txt'))
    await expect(gitPendingFiles(work)).rejects.toThrow(/outside the project/)
  })
})

describe.skipIf(!hasGit)('repository, branch and push helpers', () => {
  it('finds the repository the remotes point at, origin first', async () => {
    const { root, work } = await fixture()
    expect(await gitRepoOfFolder(work)).toBeNull() // a local path is not a GitHub remote
    expect(await gitRepoOfFolder(work, true)).toEqual({ repo: 'acme/api', remote: 'origin' })
    git(work, 'remote', 'add', 'aaa', join(root, 'other', 'thing.git'))
    expect((await gitRepoOfFolder(work, true))?.remote).toBe('origin')
    const plain = await tempDir('aif-plain-')
    expect(await gitRepoOfFolder(plain)).toBeNull()
  })

  it('counts commits ahead of a base, and knows which branches exist', async () => {
    const { work } = await fixture()
    git(work, 'switch', '-q', '-c', 'feat')
    await writeFile(join(work, 'b.txt'), 'b\n')
    git(work, 'add', '.')
    git(work, 'commit', '-q', '-m', 'b')
    expect(await gitCommitsAhead(work, 'main', 'feat')).toBe(1)
    expect(await gitCommitsAhead(work, 'main', 'main')).toBe(0)
    expect(await gitCommitsAhead(work, 'nope', 'feat')).toBeUndefined()
    expect(await gitBranchExists(work, 'feat')).toBe(true)
    expect(await gitBranchExists(work, 'missing')).toBe(false)
    expect(await gitBranchTip(work, 'feat')).toBe(git(work, 'rev-parse', 'feat'))
    expect(await gitBranchTip(work, 'missing')).toBeUndefined()
  })

  it('pushes a branch that is not checked out when asked to, and still pushes only that branch', async () => {
    const { bare, work } = await fixture()
    git(work, 'switch', '-q', '-c', 'side')
    await writeFile(join(work, 's.txt'), 's\n')
    git(work, 'add', '.')
    git(work, 'commit', '-q', '-m', 's')
    git(work, 'switch', '-q', 'main')
    git(work, 'branch', 'unrelated')

    await expect(gitPush({ projectPath: work, branch: 'side', repo: 'acme/api', allowLocalRemote: true })).rejects.toThrow(/Switch to it first/)
    const pushed = await gitPush({ projectPath: work, branch: 'side', repo: 'acme/api', allowLocalRemote: true, requireCheckedOut: false })
    expect(pushed).toMatchObject({ remote: 'origin', branch: 'side', sha: git(work, 'rev-parse', 'side') })
    expect(git(bare, 'rev-parse', 'refs/heads/side')).toBe(pushed.sha)
    expect(git(bare, 'branch', '--list')).not.toContain('unrelated')
    await expect(gitPush({ projectPath: work, branch: 'ghost', repo: 'acme/api', allowLocalRemote: true, requireCheckedOut: false })).rejects.toThrow(/no local branch/)
  })
})
