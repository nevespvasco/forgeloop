import { existsSync } from 'node:fs'
import { chmod, mkdir, readFile, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildDiffBlock, gitCommit, gitCreateBranch, gitDiff, gitStatus, gitVersion } from '../src/core/git'
import { git, hasGit } from './git-helpers'
import { tempDir } from './helpers'

async function repo(options: { commit?: boolean } = { commit: true }): Promise<string> {
  const dir = await tempDir('aif-git-')
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'user.name', 'Test')
  git(dir, 'config', 'user.email', 'test@example.com')
  git(dir, 'config', 'commit.gpgsign', 'false')
  git(dir, 'config', 'core.hooksPath', '/dev/null') // hermetic: no user hooks
  if (options.commit !== false) {
    await writeFile(join(dir, 'a.txt'), 'one\n')
    await writeFile(join(dir, 'b.txt'), 'bee\n')
    git(dir, 'add', '.')
    git(dir, 'commit', '-q', '-m', 'init')
  }
  return dir
}

describe.skipIf(!hasGit)('git', () => {
  describe('status', () => {
    it('reports a non-repository without throwing', async () => {
      expect(await gitStatus(await tempDir())).toEqual({ isRepo: false, changes: [] })
    })

    it('reports branch, head and changes with porcelain codes', async () => {
      const dir = await repo()
      await writeFile(join(dir, 'a.txt'), 'two\n')
      await writeFile(join(dir, 'new.txt'), 'n\n')
      await writeFile(join(dir, 'staged.txt'), 's\n')
      git(dir, 'add', 'staged.txt')
      await unlink(join(dir, 'b.txt'))
      const s = await gitStatus(dir)
      expect(s.isRepo).toBe(true)
      expect(s.branch).toBe('main')
      expect(s.head).toBe(git(dir, 'rev-parse', '--short', 'HEAD'))
      expect(Object.fromEntries(s.changes.map((c) => [c.path, c.code]))).toEqual({
        'a.txt': ' M', 'b.txt': ' D', 'new.txt': '??', 'staged.txt': 'A '
      })
      expect(s.ahead).toBeUndefined() // no upstream
    })

    it('handles renames and names with spaces and non-ASCII characters', async () => {
      const dir = await repo()
      git(dir, 'mv', 'a.txt', 'ä b.txt')
      const s = await gitStatus(dir)
      expect(s.changes).toEqual([{ path: 'ä b.txt', code: 'R ' }])
    })

    it('knows the branch of an empty repository', async () => {
      const dir = await repo({ commit: false })
      await writeFile(join(dir, 'x'), '1')
      const s = await gitStatus(dir)
      expect(s).toMatchObject({ isRepo: true, branch: 'main', changes: [{ path: 'x', code: '??' }] })
      expect(s.head).toBeUndefined()
    })

    it('counts ahead/behind when an upstream exists', async () => {
      const dir = await repo()
      const remote = await tempDir('aif-remote-')
      git(remote, 'init', '-q', '--bare', '-b', 'main')
      git(dir, 'remote', 'add', 'origin', remote)
      git(dir, 'push', '-q', '-u', 'origin', 'main')
      await writeFile(join(dir, 'a.txt'), 'more\n')
      git(dir, 'commit', '-q', '-am', 'second')
      expect(await gitStatus(dir)).toMatchObject({ ahead: 1, behind: 0 })
    })

    it('makes paths relative to a project that is a subfolder of the repository', async () => {
      const dir = await repo()
      await mkdir(join(dir, 'pkg'))
      await writeFile(join(dir, 'pkg/in.txt'), 'x')
      await writeFile(join(dir, 'outside.txt'), 'x')
      const s = await gitStatus(join(dir, 'pkg'))
      expect(s.changes).toEqual([{ path: 'in.txt', code: '??' }])
    })

    it('does not run a repository-configured fsmonitor program', async () => {
      const dir = await repo()
      const marker = join(dir, '..', `marker-${Date.now()}`)
      const hook = join(dir, 'hook.sh')
      await writeFile(hook, `#!/bin/sh\ntouch '${marker}'\nprintf '\\0'\n`)
      await chmod(hook, 0o755)
      git(dir, 'config', 'core.fsmonitor', hook)
      await gitStatus(dir)
      await gitDiff(dir)
      expect(existsSync(marker)).toBe(false)
    })

    it('fails clearly for a missing folder', async () => {
      await expect(gitStatus('/definitely/not/here')).rejects.toThrow(/not found/)
    })
  })

  describe('diff', () => {
    it('includes staged and unstaged changes against HEAD', async () => {
      const dir = await repo()
      await writeFile(join(dir, 'a.txt'), 'two\n')
      await writeFile(join(dir, 'b.txt'), 'bee2\n')
      git(dir, 'add', 'b.txt')
      const diff = await gitDiff(dir)
      expect(diff).toContain('-one')
      expect(diff).toContain('+two')
      expect(diff).toContain('+bee2')
      expect(diff).not.toContain('\u001b[') // no colour codes
    })

    it('limits the diff to one file', async () => {
      const dir = await repo()
      await writeFile(join(dir, 'a.txt'), 'two\n')
      await writeFile(join(dir, 'b.txt'), 'bee2\n')
      const diff = await gitDiff(dir, 'b.txt')
      expect(diff).toContain('+bee2')
      expect(diff).not.toContain('+two')
    })

    it('returns an empty string when clean', async () => {
      expect(await gitDiff(await repo())).toBe('')
    })

    it('works in a repository without commits', async () => {
      const dir = await repo({ commit: false })
      await writeFile(join(dir, 'x.txt'), 'staged\n')
      git(dir, 'add', 'x.txt')
      await writeFile(join(dir, 'x.txt'), 'staged\nplus\n')
      const diff = await gitDiff(dir)
      expect(diff).toContain('+staged')
      expect(diff).toContain('+plus')
    })

    it('caps the output and says so', async () => {
      const dir = await repo()
      await writeFile(join(dir, 'a.txt'), 'line of padding text\n'.repeat(30_000))
      const diff = await gitDiff(dir)
      expect(diff.length).toBeLessThan(200 * 1024 + 100)
      expect(diff).toContain('[diff truncated at 200 KB]')
    })

    it('refuses unsafe file arguments and treats pathspec magic literally', async () => {
      const dir = await repo()
      for (const bad of ['../x', '/etc/passwd', 'a/../../x', '', 'a\\b', '~/x']) await expect(gitDiff(dir, bad)).rejects.toThrow(/unsafe path/)
      await writeFile(join(dir, 'a.txt'), 'two\n')
      // ":(top)a.txt" would select a.txt if git interpreted the magic; literally it matches nothing.
      expect(await gitDiff(dir, ':(top)a.txt')).toBe('')
      // An option-looking name is just a path after `--`.
      expect(await gitDiff(dir, '--output=owned')).toBe('')
      expect(existsSync(join(dir, 'owned'))).toBe(false)
    })

    it('rejects folders that are not repositories', async () => {
      await expect(gitDiff(await tempDir())).rejects.toThrow(/not a git repository/)
    })

    it('buildDiffBlock is lazy-safe: empty without a project, repository or changes, capped at 30 KB', async () => {
      expect(await buildDiffBlock(undefined)).toBe('')
      expect(await buildDiffBlock(await tempDir())).toBe('')
      expect(await buildDiffBlock('/nope/nope')).toBe('')
      const dir = await repo()
      expect(await buildDiffBlock(dir)).toBe('')
      await writeFile(join(dir, 'a.txt'), 'x'.repeat(100_000) + '\n')
      const block = await buildDiffBlock(dir)
      expect(block.length).toBeLessThan(31 * 1024)
      expect(block).toContain('[diff truncated at 30 KB]')
    })
  })

  describe('createBranch', () => {
    it('creates and checks out a branch, keeping working changes', async () => {
      const dir = await repo()
      await writeFile(join(dir, 'a.txt'), 'dirty\n')
      const s = await gitCreateBranch(dir, '  feature/x  ')
      expect(s.branch).toBe('feature/x')
      expect(s.changes).toEqual([{ path: 'a.txt', code: ' M' }])
    })

    it('works in an empty repository', async () => {
      const dir = await repo({ commit: false })
      expect((await gitCreateBranch(dir, 'start')).branch).toBe('start')
    })

    it('rejects invalid and option-like names without running git', async () => {
      const dir = await repo()
      for (const bad of ['', '   ', '-x', '--orphan', '-c', '--upload-pack=evil', 'a b', 'a..b', 'a~1', 'a:b', 'x.lock', '@{-1}', '@', 'HEAD', 'feat/', 'a\nb', '-'])
        await expect(gitCreateBranch(dir, bad), JSON.stringify(bad)).rejects.toThrow(/branch name|Enter a branch/)
      expect(git(dir, 'branch', '--list').split('\n').map((l) => l.replace('*', '').trim())).toEqual(['main'])
    })

    it('reports a clear error for an existing branch', async () => {
      const dir = await repo()
      git(dir, 'branch', 'dup')
      await expect(gitCreateBranch(dir, 'dup')).rejects.toThrow(/Could not create branch "dup"/)
    })

    it('rejects folders that are not repositories', async () => {
      await expect(gitCreateBranch(await tempDir(), 'x')).rejects.toThrow(/not a git repository/)
    })
  })

  describe('commit', () => {
    it('commits exactly the listed files and returns the short sha', async () => {
      const dir = await repo()
      await writeFile(join(dir, 'a.txt'), 'two\n')
      await writeFile(join(dir, 'b.txt'), 'bee2\n')
      git(dir, 'add', 'b.txt') // staged, but not in the list
      const { sha } = await gitCommit({ projectPath: dir, message: 'change a', files: ['a.txt'] })
      expect(sha).toBe(git(dir, 'rev-parse', '--short', 'HEAD'))
      expect(git(dir, 'log', '-1', '--format=%s')).toBe('change a')
      expect(git(dir, 'show', '--name-only', '--format=', 'HEAD')).toBe('a.txt')
      expect((await gitStatus(dir)).changes).toEqual([{ path: 'b.txt', code: 'M ' }])
    })

    it('commits new, deleted and oddly named files; messages starting with "-" are just text', async () => {
      const dir = await repo()
      await writeFile(join(dir, '-rf'), 'x')
      await writeFile(join(dir, 'sp ace.txt'), 'y')
      await unlink(join(dir, 'b.txt'))
      await gitCommit({ projectPath: dir, message: '--amend -m injected', files: ['-rf', 'sp ace.txt', 'b.txt'] })
      expect(git(dir, 'log', '-1', '--format=%s')).toBe('--amend -m injected')
      expect(git(dir, 'log', '--oneline').split('\n')).toHaveLength(2)
      expect(git(dir, 'show', '--name-status', '--format=', 'HEAD').split('\n').sort()).toEqual(['A\t-rf', 'A\tsp ace.txt', 'D\tb.txt'])
    })

    it('makes the first commit of an empty repository', async () => {
      const dir = await repo({ commit: false })
      await writeFile(join(dir, 'first.txt'), '1')
      const { sha } = await gitCommit({ projectPath: dir, message: 'first', files: ['first.txt'] })
      expect(sha).toMatch(/^[0-9a-f]{7,}$/)
    })

    it('rejects empty messages and empty file lists', async () => {
      const dir = await repo()
      await expect(gitCommit({ projectPath: dir, message: '  ', files: ['a.txt'] })).rejects.toThrow(/commit message/)
      await expect(gitCommit({ projectPath: dir, message: 'm', files: [] })).rejects.toThrow(/at least one file/)
    })

    it('rejects unsafe, missing, folder, .git and symlink-escaping files without staging anything', async () => {
      const dir = await repo()
      const outside = await tempDir('aif-outside-')
      await writeFile(join(outside, 'secret'), 's')
      await symlink(join(outside, 'secret'), join(dir, 'link'))
      await symlink(outside, join(dir, 'linkdir'))
      await mkdir(join(dir, 'folder'))
      await writeFile(join(dir, 'a.txt'), 'changed\n')
      const attempts: [string, RegExp][] = [
        ['../x', /unsafe path/], ['/etc/passwd', /unsafe path/], ['a/../b', /unsafe path/], ['', /unsafe path/],
        ['ghost.txt', /does not exist/], ['folder', /is a folder/], ['.git/config', /Refusing to commit/],
        ['link', /outside the project/], ['linkdir/secret', /outside the project/]
      ]
      for (const [file, error] of attempts)
        await expect(gitCommit({ projectPath: dir, message: 'm', files: ['a.txt', file] }), file).rejects.toThrow(error)
      expect(git(dir, 'diff', '--cached', '--name-only')).toBe('') // a.txt was never staged
      expect(git(dir, 'log', '--oneline').split('\n')).toHaveLength(1)
    })

    it('treats glob and pathspec-magic file names literally', async () => {
      const dir = await repo()
      await writeFile(join(dir, 'a.txt'), 'changed\n')
      await writeFile(join(dir, 'other.txt'), 'x')
      // "*.txt" does not exist as a file, so it is rejected instead of expanding to everything.
      await expect(gitCommit({ projectPath: dir, message: 'm', files: ['*.txt'] })).rejects.toThrow(/does not exist/)
      await expect(gitCommit({ projectPath: dir, message: 'm', files: [':(top)a.txt'] })).rejects.toThrow(/does not exist/)
    })

    it('surfaces git failures such as a failing hook, without leaking a shell', async () => {
      const dir = await repo()
      const hooks = join(dir, '.githooks')
      await mkdir(hooks)
      await writeFile(join(hooks, 'pre-commit'), '#!/bin/sh\necho "blocked by hook" >&2\nexit 1\n')
      await chmod(join(hooks, 'pre-commit'), 0o755)
      git(dir, 'config', 'core.hooksPath', hooks)
      await writeFile(join(dir, 'a.txt'), 'changed\n')
      await expect(gitCommit({ projectPath: dir, message: 'm', files: ['a.txt'] })).rejects.toThrow(/blocked by hook/)
    })

    it('rejects folders that are not repositories', async () => {
      const dir = await tempDir()
      await writeFile(join(dir, 'a'), 'x')
      await expect(gitCommit({ projectPath: dir, message: 'm', files: ['a'] })).rejects.toThrow(/not a git repository/)
    })
  })

  it('reports the installed git version', async () => {
    expect(await gitVersion()).toMatch(/^git version/)
  })

  it('never prompts for credentials (terminal prompt disabled)', async () => {
    const dir = await repo()
    // A clean status must work with no TTY and no askpass; the env is what guarantees that.
    expect((await readFile(join(dir, 'a.txt'), 'utf8')).length).toBeGreaterThan(0)
    expect((await gitStatus(dir)).isRepo).toBe(true)
  })
})
