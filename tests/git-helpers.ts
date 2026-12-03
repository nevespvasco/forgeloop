import { execFileSync } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { tempDir } from './helpers'

/** The absolute path of the `git` CLI, found once on PATH, or undefined when it is not installed. */
const gitBinary = (() => {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    const candidate = join(dir, 'git')
    try {
      accessSync(candidate, constants.X_OK)
      return candidate
    } catch {
      /* not in this directory */
    }
  }
  return undefined
})()

/** Whether the `git` CLI is installed; git tests skip when it is not. */
export const hasGit = gitBinary !== undefined

/** Runs git in `cwd` with a fixed identity and no signing, returning trimmed stdout. */
export const git = (cwd: string, ...args: string[]) =>
  execFileSync(gitBinary as string, ['-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
  }).trim()

/**
 * A project (`work`, on `main`, one commit, tracking `origin`) whose `origin` is a local bare repository laid out as
 * `<root>/acme/api.git`, so that it reads as the repository `acme/api`.
 */
export async function projectWithRemote(prefix: string): Promise<{ root: string; bare: string; work: string }> {
  const root = await tempDir(prefix)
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
  git(work, 'push', '-q', '-u', 'origin', 'main')
  return { root, bare, work }
}
