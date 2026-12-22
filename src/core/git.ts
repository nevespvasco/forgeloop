import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdir, realpath, unlink } from 'node:fs/promises'
import { delimiter, isAbsolute, join, resolve, sep } from 'node:path'
import type { GitBranches, GitPullResult, GitStatus } from '@shared/domain'
import { BUILTIN_CONTEXT_IGNORE } from '@shared/context-defaults'
import { compileIgnore, isSecretFile, type IgnoreMatcher } from '@shared/context-ignore'
import { isSafeRelativePath, trimTrailingSlashes } from '@shared/paths'
import { AppError } from './errors'
import { searchPath } from './providers/executable'

/**
 * Thin, shell-free wrapper around the `git` CLI.
 *
 * Every call is `execFile('git', args)`: arguments are never parsed by a shell. Anything that
 * came from outside (file names, branch names, messages) is validated first and placed after
 * `--` or as the value of an option, and `GIT_LITERAL_PATHSPECS` stops git from interpreting
 * `:(magic)` or glob characters in file names.
 */

const GIT_TIMEOUT_MS = 20_000
const PUSH_TIMEOUT_MS = 120_000
const DIFF_LIMIT = 200 * 1024
/** `gitStatus` lists at most this many changes and says nothing of the rest: a caller that must see every one checks for it. */
export const MAX_STATUS_ENTRIES = 2000
const MAX_COMMIT_FILES = 500
const MAX_MESSAGE_CHARS = 20_000

interface GitResult {
  stdout: string
  stderr: string
  code: number
}

function gitEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    PATH: searchPath().join(delimiter),
    GIT_TERMINAL_PROMPT: '0',
    GIT_LITERAL_PATHSPECS: '1',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_PAGER: 'cat',
    LC_ALL: 'C'
  }
}

/** Run git; resolves with the exit code instead of rejecting on non-zero. Rejects only if git cannot run. */
function run(cwd: string, args: string[], maxBuffer = 8 * 1024 * 1024, timeout = GIT_TIMEOUT_MS): Promise<GitResult & { overflow: boolean }> {
  return new Promise((resolve, reject) => {
    execFile(
      'git', // NOSONAR: the user's own git from their PATH, run with an argument vector and an allow-listed environment (ADR-0014)
      // fsmonitor is a repo-config hook that can launch arbitrary programs on `git status`.
      ['-c', 'core.fsmonitor=false', ...args],
      { cwd, env: gitEnv(), timeout, maxBuffer, encoding: 'utf8', windowsHide: true },
      (error, stdout, stderr) => {
        if (!error) return resolve({ stdout, stderr, code: 0, overflow: false })
        const e = error as NodeJS.ErrnoException & { code?: string | number; killed?: boolean; stdout?: string; stderr?: string }
        if (e.code === 'ENOENT') return reject(new AppError('Git is not installed (or not on PATH).', 'config'))
        if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
          return resolve({ stdout: e.stdout ?? stdout ?? '', stderr: e.stderr ?? stderr ?? '', code: 0, overflow: true })
        if (e.killed) return reject(new AppError(`Git took too long (${Math.round(timeout / 1000)} s) and was stopped.`, 'timeout'))
        resolve({ stdout: stdout ?? '', stderr: stderr ?? '', code: typeof e.code === 'number' ? e.code : 1, overflow: false })
      }
    )
  })
}

/** The project folder as a real directory. */
async function projectRoot(projectPath: string): Promise<string> {
  try {
    const real = await realpath(projectPath)
    if (!(await lstat(real)).isDirectory()) throw new Error('not a directory')
    return real
  } catch {
    throw new AppError(`Project folder not found or not a directory: ${projectPath}`, 'not-found')
  }
}

const firstLine = (text: string) => text.trim().split('\n')[0] ?? ''
const failure = (r: GitResult, fallback: string) =>
  new AppError(`${fallback}${r.stderr.trim() ? `: ${r.stderr.trim().split('\n').slice(0, 4).join(' ')}` : ''}`, 'invalid')

async function isRepo(root: string): Promise<boolean> {
  const r = await run(root, ['rev-parse', '--is-inside-work-tree'])
  return r.code === 0 && r.stdout.trim() === 'true'
}

async function hasHead(root: string): Promise<boolean> {
  return (await run(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])).code === 0
}

/** `git --version`, or null when git is not installed. Used by the setup check. */
export async function gitVersion(): Promise<string | null> {
  try {
    const r = await run(process.cwd(), ['--version'])
    return r.code === 0 ? firstLine(r.stdout) : null
  } catch {
    return null
  }
}

export async function gitStatus(projectPath: string): Promise<GitStatus> {
  const root = await projectRoot(projectPath)
  let repo: boolean
  try {
    repo = await isRepo(root)
  } catch {
    return { isRepo: false, changes: [] } // git missing: the UI shows "not a repository"; the doctor reports the cause
  }
  if (!repo) return { isRepo: false, changes: [] }

  const abbrev = await run(root, ['rev-parse', '--abbrev-ref', 'HEAD'])
  // An empty repository has no commit to abbreviate (git exits non-zero but still prints "HEAD"); ask for the unborn branch instead.
  const branch = abbrev.code === 0 ? firstLine(abbrev.stdout) : firstLine((await run(root, ['symbolic-ref', '--short', 'HEAD'])).stdout)
  const head = firstLine((await run(root, ['rev-parse', '--short', 'HEAD'])).stdout) || undefined

  // Paths in porcelain output are relative to the repository root; the project may be a subfolder.
  const prefix = firstLine((await run(root, ['rev-parse', '--show-prefix'])).stdout)
  const porcelain = await run(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.'])
  const changes: GitStatus['changes'] = []
  const fields = porcelain.stdout.split('\0')
  for (let i = 0; i < fields.length && changes.length < MAX_STATUS_ENTRIES; i++) {
    const entry = fields[i] as string
    if (entry.length < 4) continue
    const code = entry.slice(0, 2)
    let path = entry.slice(3)
    if (code.includes('R') || code.includes('C')) i++ // the original path follows as its own field
    if (prefix && path.startsWith(prefix)) path = path.slice(prefix.length)
    changes.push({ path, code })
  }

  const status: GitStatus = { isRepo: true, branch: branch || undefined, head, changes }
  const counts = await run(root, ['rev-list', '--left-right', '--count', '@{upstream}...HEAD'])
  if (counts.code === 0) {
    const [behind, ahead] = counts.stdout.trim().split(/\s+/).map(Number)
    if (Number.isFinite(ahead) && Number.isFinite(behind)) Object.assign(status, { ahead, behind })
  }
  return status
}

/**
 * The files the work in this folder added or changed since it left `base` (ADR-0156): what differs between the working tree and the
 * commit where HEAD and the branch `base` meet, committed or not, plus untracked files that are not ignored. Deleted files are left out.
 * Without a usable base (none given, not a valid branch name, not a local or `origin` branch) it is the change against HEAD. Read only;
 * paths are relative to the folder, as git prints them, and still hostile text for the caller to check.
 */
export async function gitChangedSince(projectPath: string, base?: string): Promise<string[]> {
  const root = await projectRoot(projectPath)
  if (!(await isRepo(root)) || !(await hasHead(root))) return []
  let since = 'HEAD'
  const name = base ? await validBranchName(root, base).catch(() => undefined) : undefined
  if (name) since = (await forkPoint(root, name)) ?? since
  const changed = await run(root, ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=d', '--relative', '--no-ext-diff', since, '--', '.'])
  if (changed.code !== 0) throw failure(changed, 'Could not list the changed files')
  const untracked = await run(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', '.'])
  const paths = [...changed.stdout.split('\0'), ...(untracked.code === 0 ? untracked.stdout.split('\0') : [])].filter((p) => p.length > 0)
  return [...new Set(paths)].slice(0, MAX_STATUS_ENTRIES)
}

/** Working-tree diff against HEAD (staged and unstaged). Output is capped; untracked files are not included. */
export async function gitDiff(projectPath: string, file?: string, limit = DIFF_LIMIT): Promise<string> {
  const root = await projectRoot(projectPath)
  if (file !== undefined && !isSafeRelativePath(file)) throw new AppError(`Refusing unsafe path "${file}".`, 'invalid')
  if (!(await isRepo(root))) throw new AppError('This folder is not a git repository.', 'invalid')

  const common = ['--no-color', '--no-ext-diff', '--no-textconv', '--relative']
  const tail = file !== undefined ? ['--', file] : []
  let text: string
  let overflow = false
  if (await hasHead(root)) {
    const r = await run(root, ['diff', 'HEAD', ...common, ...tail])
    if (r.code !== 0) throw failure(r, 'Could not read the diff')
    ;({ stdout: text, overflow } = r)
  } else {
    // No commit yet: show what is staged, then what is changed in the working tree.
    const staged = await run(root, ['diff', '--cached', ...common, ...tail])
    const unstaged = await run(root, ['diff', ...common, ...tail])
    text = staged.stdout + unstaged.stdout
    overflow = staged.overflow || unstaged.overflow
  }
  if (text.length > limit || overflow) return `${text.slice(0, limit)}\n… [diff truncated at ${Math.round(limit / 1024)} KB]\n${CUT_HINT}\n`
  return text
}

/** The text of a tracked file at HEAD, or undefined when there is none (a new file, or no commit yet). Read only. */
export async function gitShowHead(projectPath: string, file: string): Promise<string | undefined> {
  const root = await projectRoot(projectPath)
  if (!isSafeRelativePath(file)) throw new AppError(`Refusing unsafe path "${file}".`, 'invalid')
  const r = await run(root, ['show', `HEAD:${file}`])
  return r.code === 0 ? r.stdout : undefined
}

/** Validate a branch name from the UI. Returns the trimmed name or throws. */
async function validBranchName(root: string, raw: string): Promise<string> {
  const name = raw.trim()
  if (!name) throw new AppError('Enter a branch name.', 'invalid')
  if (name.startsWith('-')) throw new AppError('A branch name cannot start with "-".', 'invalid')
  if (name.includes('@{') || name === 'HEAD' || name === '@') throw new AppError(`"${name}" is not a valid branch name.`, 'invalid')
  if (name.length > 200) throw new AppError('That branch name is too long.', 'invalid')
  const check = await run(root, ['check-ref-format', '--branch', name])
  if (check.code !== 0) throw new AppError(`"${name}" is not a valid branch name.`, 'invalid')
  return name
}

export async function gitCreateBranch(projectPath: string, rawName: string): Promise<GitStatus> {
  const root = await projectRoot(projectPath)
  const name = await validBranchName(root, rawName)
  if (!(await isRepo(root))) throw new AppError('This folder is not a git repository.', 'invalid')
  const made = await run(root, ['switch', '-c', name])
  if (made.code !== 0) throw failure(made, `Could not create branch "${name}"`)
  return gitStatus(projectPath)
}

/**
 * A new branch at the current commit, WITHOUT switching to it: the project's own checkout stays exactly as the person left it
 * (the Autopilot edition makes its integration branch this way, ADR-0094).
 */
export async function gitBranchCreate(projectPath: string, rawName: string): Promise<void> {
  const root = await projectRoot(projectPath)
  const name = await validBranchName(root, rawName)
  if (!(await isRepo(root))) throw new AppError('This folder is not a git repository.', 'invalid')
  if ((await run(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`])).code === 0) throw new AppError(`The branch "${name}" already exists.`, 'invalid')
  const made = await run(root, ['branch', name, 'HEAD'])
  if (made.code !== 0) throw failure(made, `Could not create branch "${name}"`)
}

/** Names of the local branches. */
export async function gitLocalBranches(projectPath: string): Promise<string[]> {
  const root = await projectRoot(projectPath)
  if (!(await isRepo(root))) return []
  return (await run(root, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])).stdout.split('\n').map((l) => l.trim()).filter(Boolean)
}

/**
 * A file the user wants to commit: a safe relative path inside the project whose real location is
 * still inside it. Files deleted from the working tree are allowed when git tracks them.
 */
async function checkCommitFile(root: string, file: string): Promise<void> {
  if (!isSafeRelativePath(file)) throw new AppError(`Refusing unsafe path "${file}".`, 'invalid')
  if (file.split('/').some((part) => part.toLowerCase() === '.git')) throw new AppError(`Refusing to commit "${file}".`, 'invalid')
  const abs = join(root, ...file.split('/'))
  const info = await lstat(abs).catch(() => null)
  if (!info) {
    // Deleted file: acceptable only if the parent is inside the project and git knows the path.
    const tracked = await run(root, ['ls-files', '--error-unmatch', '--', file])
    if (tracked.code === 0) return
    throw new AppError(`"${file}" does not exist in the project.`, 'not-found')
  }
  if (info.isDirectory()) throw new AppError(`"${file}" is a folder; list its files instead.`, 'invalid')
  const real = await realpath(abs).catch(() => null)
  if (!real || (real !== root && !real.startsWith(root + sep))) throw new AppError(`"${file}" resolves outside the project.`, 'invalid')
}

export interface CommitInput {
  projectPath: string
  message: string
  files: string[]
}

export async function gitCommit(input: CommitInput): Promise<{ sha: string }> {
  const message = input.message.trim()
  if (!message) throw new AppError('Write a commit message.', 'invalid')
  if (message.length > MAX_MESSAGE_CHARS || message.includes('\0')) throw new AppError('That commit message is not acceptable.', 'invalid')
  if (!Array.isArray(input.files) || input.files.length === 0) throw new AppError('Select at least one file to commit.', 'invalid')
  if (input.files.length > MAX_COMMIT_FILES) throw new AppError(`Too many files (max ${MAX_COMMIT_FILES}).`, 'invalid')
  if (input.files.some((f) => typeof f !== 'string')) throw new AppError('Invalid file list.', 'invalid')
  const files = [...new Set(input.files)]

  const root = await projectRoot(input.projectPath)
  if (!(await isRepo(root))) throw new AppError('This folder is not a git repository.', 'invalid')
  for (const file of files) await checkCommitFile(root, file)

  const added = await run(root, ['add', '--', ...files])
  if (added.code !== 0) throw failure(added, 'Could not stage the files')
  // `-- <files>` commits exactly these paths even if other files are staged.
  const committed = await run(root, ['commit', '-m', message, '--', ...files])
  if (committed.code !== 0) {
    const detail = (committed.stderr || committed.stdout).trim().split('\n').slice(0, 4).join(' ')
    throw new AppError(`Commit failed${detail ? `: ${detail}` : ''}`, 'invalid')
  }
  const sha = firstLine((await run(root, ['rev-parse', '--short', 'HEAD'])).stdout)
  return { sha }
}

/** One line naming every changed file (new ones too), so a reviewer knows what exists even where the text below is cut. */
async function changedFilesHeader(projectPath: string, ignore: IgnoreMatcher): Promise<string> {
  try {
    // The same files `{{diff}}` may show: a new file that the context ignores, or that looks like credentials, is not named here either,
    // because the reviewers are told to open what this line names (ADR-0115).
    const listed = (await gitStatus(projectPath)).changes.filter((c) => isSafeRelativePath(c.path) && !(c.code === '??' && skipUntracked(c.path, ignore)) && isSecretFile(c.path, c.path.split('/').pop() as string, false) === undefined)
    if (listed.length === 0) return ''
    const names = listed.slice(0, MAX_LISTED_FILES).map((c) => c.path).join(', ')
    const more = listed.length > MAX_LISTED_FILES ? ` and ${listed.length - MAX_LISTED_FILES} more` : ''
    return `Files changed (${listed.length}): ${names}${more}\n\n`
  } catch {
    return ''
  }
}

/** `{{diff}}` for prompts: capped working-tree diff, new files included, or '' when there is no project / repository / change. */
export async function buildDiffBlock(projectPath: string | undefined, budget = 30 * 1024, ignore?: IgnoreMatcher): Promise<string> {
  if (!projectPath) return ''
  try {
    const tracked = await gitDiff(projectPath, undefined, budget)
    // A file the run created is part of what changed: without it a reviewer judges a change that writes only new files as empty.
    const fresh = await gitUntrackedDiff(projectPath, Math.max(0, budget - tracked.length), ignore).catch(() => '')
    return (await changedFilesHeader(projectPath, ignore ?? builtinIgnore)) + tracked + fresh
  } catch {
    return ''
  }
}

/** Said after every cut: a copy that ends early proves nothing is missing, so the reader is told where the rest is. */
const CUT_HINT = '(A cut here is only the prompt’s copy. Open the file in the project folder to read the rest before saying anything is missing.)'
/** How many changed file names `{{diff}}` lists before it shows any text. */
const MAX_LISTED_FILES = 80
const MAX_UNTRACKED_FILES = 100
const MAX_UNTRACKED_NAMES = 40
/** Without a factory's matcher: the built-in context ignore list (dependency and build folders, lockfiles, credential files). */
const builtinIgnore = compileIgnore(BUILTIN_CONTEXT_IGNORE)

/**
 * Whether a new file stays out of `{{diff}}`: a folder on its path or the file itself is ignored by the context's matcher, or it looks
 * like credentials. The credential check applies even where a factory switched those defaults off for `{{files}}`.
 */
function skipUntracked(rel: string, ignore: IgnoreMatcher): boolean {
  const parts = rel.split('/')
  for (let i = 1; i < parts.length; i++) if (ignore(parts.slice(0, i).join('/'), parts[i - 1] as string, true)) return true
  const name = parts[parts.length - 1] as string
  return ignore(rel, name, false) !== undefined || isSecretFile(rel, name, false) !== undefined
}

/**
 * New files (untracked and not git-ignored) as "new file" diffs, within `limit` characters. Reads nothing itself: git renders each file
 * (`diff --no-index` against /dev/null, so a symlink shows its target text and is never followed, and a binary file is one line). The
 * index is never touched. Credential files and what `ignore` (the factory's context matcher; default the built-in list) ignores are left
 * out; what does not fit is named, not shown, and a cut file says that only the prompt's copy is short.
 */
export async function gitUntrackedDiff(projectPath: string, limit = DIFF_LIMIT, ignore: IgnoreMatcher = builtinIgnore): Promise<string> {
  const root = await projectRoot(projectPath)
  if (!(await isRepo(root))) throw new AppError('This folder is not a git repository.', 'invalid')
  const listed = await run(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', '.'])
  if (listed.code !== 0) throw failure(listed, 'Could not list new files')
  // A nested repository is listed as a folder ("sub/"): it is not a file to show.
  // Sorted by code unit, the same on every machine (not by the user's locale), so the same files are cut at the same place.
  const files = listed.stdout.split('\0').filter((f) => f && !f.endsWith('/') && isSafeRelativePath(f) && !skipUntracked(f, ignore)).sort((x, y) => (x < y ? -1 : x > y ? 1 : 0))
  let text = ''
  const unshown: string[] = []
  for (const [index, file] of files.entries()) {
    const room = limit - text.length
    if (room <= 0 || index >= MAX_UNTRACKED_FILES) {
      unshown.push(file)
      continue
    }
    const r = await run(root, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-index', '--', '/dev/null', file], room + 1024)
    // `--no-index` exits 1 when the two sides differ, which a new file always does.
    if (r.code !== 0 && r.code !== 1) continue
    if (r.overflow || r.stdout.length > room) {
      text += `${r.stdout.slice(0, Math.max(0, room))}\n… [prompt budget reached: only the start of ${file} is shown here; the file on disk is complete]\n${CUT_HINT}\n`
      continue
    }
    text += r.stdout
  }
  if (unshown.length > 0) {
    const names = unshown.slice(0, MAX_UNTRACKED_NAMES).join(', ')
    const more = unshown.length > MAX_UNTRACKED_NAMES ? ` and ${unshown.length - MAX_UNTRACKED_NAMES} more` : ''
    text += `\n… [new files not shown, the diff is full: ${names}${more}]\n`
  }
  return text
}

/* -------------------------------------------------------------------------- */
/* Worktrees and pending changes (ADR-0033)                                   */
/* -------------------------------------------------------------------------- */

export interface WorktreeInput {
  projectPath: string
  /** Absolute folder the worktree is made in (created if missing). */
  root: string
  /** The new branch. Validated like any branch name from outside. */
  branch: string
  /** What the new branch starts from. Default: where the project is now. */
  base?: string
  /** The remote whose copy of `base` also counts (default `origin`), and whether it wins when the two have diverged (ADR-0174). */
  remote?: string
  preferRemote?: boolean
  /** A full commit hash to start from instead of `base` (ADR-0148): checked by git before anything is made. */
  commit?: string
}

/**
 * A new branch in its own git worktree, a folder of its own inside `root`, so the user's checkout is not touched.
 * The folder is named after the branch, must not exist yet and cannot leave `root`.
 */
export async function gitWorktreeAdd(input: WorktreeInput): Promise<{ path: string; branch: string }> {
  const repo = await projectRoot(input.projectPath)
  if (!(await isRepo(repo))) throw new AppError('This folder is not a git repository.', 'invalid')
  if (!(await hasHead(repo))) throw new AppError('This repository has no commit yet, so a worktree cannot be made from it.', 'invalid')
  const branch = await validBranchName(repo, input.branch)
  const base = input.base ? await validBranchName(repo, input.base) : undefined
  if (!input.root || !isAbsolute(input.root)) throw new AppError('Choose an absolute folder for the worktrees.', 'invalid')
  await mkdir(input.root, { recursive: true })
  const root = await realpath(input.root).catch(() => {
    throw new AppError(`The worktree folder is not usable: ${input.root}`, 'not-found')
  })
  const dir = resolve(root, branch.replace(/\//g, '-'))
  if (!dir.startsWith(root + sep)) throw new AppError('That worktree would be outside its folder.', 'invalid')
  if (await lstat(dir).then(() => true, () => false)) throw new AppError(`${dir} already exists. Choose another branch name or remove the folder.`, 'invalid')
  const start = input.commit ? await commitStart(repo, input.commit) : base ? await baseRef(repo, base, input.remote, input.preferRemote) : undefined
  // `--no-track`: the new branch never follows its base, so nothing it pushes can land on the base branch by default.
  const made = await run(repo, ['worktree', 'add', '--no-track', '-b', branch, '--', dir, ...(start ? [start] : [])], 1024 * 1024, PUSH_TIMEOUT_MS)
  if (made.code !== 0) throw failure(made, `Could not make a worktree for "${branch}"`)
  return { path: await realpath(dir), branch }
}

const refExists = async (repo: string, ref: string): Promise<boolean> => (await run(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).code === 0
const isAncestor = async (repo: string, older: string, newer: string): Promise<boolean> => (await run(repo, ['merge-base', '--is-ancestor', older, newer])).code === 0

/**
 * The ref a base branch name stands for (ADR-0174): the local branch or the same branch of the remote as last fetched, whichever
 * holds the other's commits. Merges happen on the remote, so a local branch that was never pulled is behind it. When the two
 * have diverged the local one wins, unless `preferRemote` says the work lands on the remote. Full ref names, so a tag or a file of
 * the same name can never be taken instead.
 */
async function baseRef(repo: string, base: string, remote = 'origin', preferRemote = false): Promise<string> {
  const local = `refs/heads/${base}`
  const far = `refs/remotes/${remote}/${base}`
  const [here, there] = [await refExists(repo, local), await refExists(repo, far)]
  if (here && there) {
    if (await isAncestor(repo, local, far)) return far
    return preferRemote && !(await isAncestor(repo, far, local)) ? far : local
  }
  if (here) return local
  if (there) return far
  throw new AppError(`The branch "${base}" does not exist here or on ${remote}. Create it, or fetch it, before starting.`, 'invalid')
}

/**
 * Where the checked-out branch left a base branch: of the merge bases with the local branch and with each remote's copy, the newest.
 * A branch cut from the remote would otherwise be compared with a stale local one, and what was merged since would look like its own.
 */
async function forkPoint(repo: string, branch: string): Promise<string | undefined> {
  const remotes = (await run(repo, ['for-each-ref', '--format=%(refname)', `refs/remotes/*/${branch}`])).stdout.split('\n').map((l) => l.trim()).filter(Boolean)
  let newest: string | undefined
  for (const ref of [`refs/heads/${branch}`, ...remotes]) {
    const found = await run(repo, ['merge-base', 'HEAD', ref])
    const sha = firstLine(found.stdout)
    if (found.code !== 0 || !/^[0-9a-f]{7,64}$/.test(sha)) continue
    if (!newest || (await isAncestor(repo, newest, sha))) newest = sha
  }
  return newest
}

/** A full commit hash that exists in this repository, as a worktree start (ADR-0148). Never a name: a hash only. */
async function commitStart(repo: string, commit: string): Promise<string> {
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(commit)) throw new AppError('That is not a commit this app recorded.', 'invalid')
  if ((await run(repo, ['rev-parse', '--verify', '--quiet', `${commit}^{commit}`])).code !== 0)
    throw new AppError('That commit is no longer in this repository, so the run cannot be repeated at the same point.', 'invalid')
  return commit
}

/**
 * The commit a folder is at and whether it has changes that are not committed (ADR-0148). Undefined outside a repository, in one
 * without a commit, or when git is missing: a run then records no base.
 */
export async function gitBaseCommit(projectPath: string): Promise<{ commit: string; dirty: boolean } | undefined> {
  try {
    const root = await projectRoot(projectPath)
    if (!(await isRepo(root)) || !(await hasHead(root))) return undefined
    const commit = firstLine((await run(root, ['rev-parse', '--verify', 'HEAD'])).stdout)
    if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(commit)) return undefined
    const status = await run(root, ['status', '--porcelain=v1', '--untracked-files=normal', '--', '.'], 64 * 1024)
    return { commit, dirty: status.stdout.trim() !== '' || status.overflow }
  } catch {
    return undefined
  }
}

/** Why a branch a step named as a task's real base was not accepted (ADR-0138). Fixed words: the lifecycle may show them. */
export type BaseRefusal = 'not-found' | 'is-integration' | 'already-merged' | 'nothing-missing'

/**
 * Checks a branch a model named as the place a task's code is on (ADR-0138), with what is already on this machine: no fetch.
 * Accepted only when the branch exists (locally or as `origin/<branch>`), is not the integration branch, is not already merged
 * into it, and holds at least one of `missing` that the integration branch lacks. `branch` and `integration` are validated by git,
 * every path by `isSafeRelativePath`; the paths are only looked up, never read. The production check is the caller's (branch guard).
 */
export async function gitCheckTaskBase(projectPath: string, input: { branch: string; integration: string; missing: readonly string[] }): Promise<{ ok: true } | { ok: false; why: BaseRefusal }> {
  const root = await projectRoot(projectPath)
  const branch = await validBranchName(root, input.branch)
  const integration = await validBranchName(root, input.integration)
  if (branch === integration) return { ok: false, why: 'is-integration' }
  const refOf = (name: string): Promise<string | undefined> => baseRef(root, name, 'origin', true).catch(() => undefined)
  const target = await refOf(branch)
  const base = await refOf(integration)
  if (!target || !base) return { ok: false, why: 'not-found' }
  if ((await run(root, ['merge-base', '--is-ancestor', target, base])).code === 0) return { ok: false, why: 'already-merged' }
  const has = async (ref: string, file: string): Promise<boolean> => (await run(root, ['cat-file', '-e', `${ref}:${file}`])).code === 0
  for (const file of input.missing.slice(0, 20)) {
    if (!isSafeRelativePath(file)) continue
    if (!(await has(base, file)) && (await has(target, file))) return { ok: true }
  }
  return { ok: false, why: 'nothing-missing' }
}

/**
 * Removes a worktree made by `gitWorktreeAdd`. Only the folder goes; the branch stays, because a pull request may still point at it.
 * `dir` must be a registered worktree of this repository and never the repository itself.
 */
export async function gitWorktreeRemove(projectPath: string, dir: string): Promise<void> {
  const repo = await projectRoot(projectPath)
  const target = await realpath(dir).catch(() => undefined)
  if (!target) return
  if (target === (await realpath(repo))) throw new AppError('That is the project folder, not a worktree.', 'invalid')
  const listed = await run(repo, ['worktree', 'list', '--porcelain'])
  const known = listed.stdout.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice('worktree '.length))
  if (!known.includes(target)) throw new AppError('That folder is not a worktree of this project.', 'invalid')
  const removed = await run(repo, ['worktree', 'remove', '--force', '--', target], 1024 * 1024, PUSH_TIMEOUT_MS)
  if (removed.code !== 0) throw failure(removed, 'Could not remove the worktree')
}

/**
 * Deletes a local branch that a run made and never pushed, after its worktree is gone. Refuses the branch the project folder is on,
 * and a branch with a remote-tracking counterpart (that one was published: it stays).
 */
export async function gitDeleteUnpushedBranch(projectPath: string, rawBranch: string): Promise<boolean> {
  const root = await projectRoot(projectPath)
  const branch = await validBranchName(root, rawBranch)
  if (firstLine((await run(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).stdout) === branch) return false
  const remotes = (await run(root, ['for-each-ref', '--format=%(refname:short)', 'refs/remotes'])).stdout.split('\n').map((l) => l.trim())
  if (remotes.some((r) => r.endsWith(`/${branch}`))) return false
  return (await run(root, ['branch', '-D', '--', branch])).code === 0
}

/** True when `branch` exists locally. */
export async function gitBranchExists(projectPath: string, rawBranch: string): Promise<boolean> {
  const root = await projectRoot(projectPath)
  const branch = await validBranchName(root, rawBranch)
  return (await run(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])).code === 0
}

/** The commit a local branch points at, or undefined when there is no such branch. */
export async function gitBranchTip(projectPath: string, rawBranch: string): Promise<string | undefined> {
  const root = await projectRoot(projectPath)
  const branch = await validBranchName(root, rawBranch)
  const tip = await run(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])
  return tip.code === 0 ? firstLine(tip.stdout) : undefined
}

/** How many commits `head` has that `base` lacks, or undefined when git cannot tell (no such branch, no common history). */
export async function gitCommitsAhead(projectPath: string, rawBase: string, rawHead: string): Promise<number | undefined> {
  const root = await projectRoot(projectPath)
  const base = await validBranchName(root, rawBase)
  const head = await validBranchName(root, rawHead)
  for (const ref of [`refs/remotes/origin/${base}`, `refs/heads/${base}`]) {
    const counted = await run(root, ['rev-list', '--count', `${ref}..refs/heads/${head}`])
    const n = Number(counted.stdout.trim())
    if (counted.code === 0 && Number.isInteger(n)) return n
  }
  return undefined
}

/** The repository the project's remotes point at (`origin` first), by the same rules a push uses. */
export async function gitRepoOfFolder(projectPath: string, allowLocal = false): Promise<{ repo: string; remote: string } | null> {
  const root = await projectRoot(projectPath)
  if (!(await isRepo(root))) return null
  const names = (await run(root, ['remote'])).stdout.split('\n').map((n) => n.trim()).filter((n) => /^[A-Za-z0-9._][A-Za-z0-9._-]{0,99}$/.test(n))
  names.sort((a, b) => Number(b === 'origin') - Number(a === 'origin'))
  for (const name of names) {
    const url = firstLine((await run(root, ['remote', 'get-url', '--push', '--', name])).stdout)
    const repo = remoteRepoOf(url, allowLocal)
    if (repo) return { repo, remote: name }
  }
  return null
}

export interface PendingTree {
  branch?: string
  head?: string
  files: { path: string; code: string }[]
  /** Fingerprint of the branch, the head commit and every changed file's path, state and content. */
  digest: string
}

/**
 * The files a commit of "everything the run changed" would contain, with a fingerprint of their content. Opening a
 * pull request commits exactly what was approved: if the fingerprint no longer matches, it stops instead.
 */
export async function gitPendingFiles(projectPath: string): Promise<PendingTree> {
  const status = await gitStatus(projectPath)
  if (!status.isRepo) throw new AppError('This folder is not a git repository.', 'invalid')
  if (status.changes.length > MAX_COMMIT_FILES) throw new AppError(`Too many changed files (${status.changes.length}; the limit is ${MAX_COMMIT_FILES}).`, 'invalid')
  const root = await projectRoot(projectPath)
  const files = status.changes.map(({ path, code }) => ({ path, code }))
  for (const { path } of files) await checkCommitFile(root, path)
  const present: string[] = []
  for (const { path } of files) if (await lstat(join(root, ...path.split('/'))).then(() => true, () => false)) present.push(path)
  const hashes = new Map<string, string>()
  if (present.length > 0) {
    const hashed = await run(root, ['hash-object', '--', ...present])
    if (hashed.code !== 0) throw failure(hashed, 'Could not read the changed files')
    const lines = hashed.stdout.trim().split('\n')
    present.forEach((path, i) => hashes.set(path, lines[i] ?? ''))
  }
  const digest = createHash('sha256')
    .update(JSON.stringify([status.branch ?? null, status.head ?? null, files.map((f) => [f.path, f.code, hashes.get(f.path) ?? null])]))
    .digest('hex')
    .slice(0, 32)
  return { ...(status.branch ? { branch: status.branch } : {}), ...(status.head ? { head: status.head } : {}), files, digest }
}

/* -------------------------------------------------------------------------- */
/* Push (ADR-0016)                                                            */
/* -------------------------------------------------------------------------- */

/**
 * `owner/name` a remote URL points at, or null when the URL is not one we are willing to push to: only https and ssh
 * (plus plain paths and `file:` when `allowLocal`, for tests), never `ext::` or other helper transports, never anything
 * that could be read as an option. Hosts are not checked here; the repository name is, by the caller.
 */
export function remoteRepoOf(url: string, allowLocal = false): string | null {
  const text = url.trim()
  if (!text || text.startsWith('-') || /[\s\0]/.test(text) || text.includes('::')) return null
  const lastTwo = (path: string): string | null => {
    const parts = trimTrailingSlashes(path).replace(/\.git$/, '').split('/').filter(Boolean)
    const [owner, name] = parts.slice(-2)
    return owner && name && /^[A-Za-z0-9_-]+$/.test(owner) && /^(?!\.{1,2}$)[A-Za-z0-9_.-]+$/.test(name) ? `${owner}/${name}` : null
  }
  const scp = /^(?:[A-Za-z0-9_.-]+@)?[A-Za-z0-9.-]+:(?!\/\/)(.+)$/.exec(text)
  if (scp && !/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return lastTwo(scp[1] as string)
  try {
    const parsed = new URL(text)
    if (parsed.protocol === 'https:' || parsed.protocol === 'ssh:') return lastTwo(parsed.pathname)
    if (allowLocal && parsed.protocol === 'file:') return lastTwo(decodeURIComponent(parsed.pathname))
  } catch {
    /* not a URL: maybe a path */
  }
  return allowLocal && text.startsWith('/') ? lastTwo(text) : null
}

async function refuseHostileRemoteConfig(root: string, verb: 'push' | 'fetch'): Promise<void> {
  const hostile = await run(root, ['config', '--local', '--get-regexp', '.'])
  if (hostile.code === 0 && HOSTILE_REMOTE_CONFIG.test(hostile.stdout))
    throw new AppError(`This repository's own git configuration would run a program during a ${verb} (core.sshCommand, a credential helper or a proxy command). Use a terminal for this instead.`, 'invalid')
}

/** Repository config that makes git run a program when it talks to a remote. Refused: a cloned repository could carry it. */
const HOSTILE_REMOTE_CONFIG = /^(core\.sshcommand|core\.gitproxy|credential\.(?:.*\.)?helper|remote\.[^\s]*\.(?:receivepack|uploadpack|proxy|vcs))\s/im

export interface PushInput {
  projectPath: string
  /** The pull request's head branch. It must be the branch checked out in the project folder. */
  branch: string
  /** `owner/name` of the repository that owns that branch. The remote used must point at it. */
  repo: string
  /** Tests only: accept local paths and `file:` URLs as remotes. */
  allowLocalRemote?: boolean
  /** Default true: `branch` must be the branch checked out. False pushes a local branch that is not checked out (a worktree's branch). */
  requireCheckedOut?: boolean
}

/**
 * Pushes the checked-out PR branch to the remote that points at the PR's repository. It never forces, pushes exactly
 * one explicit refspec, uses only the remote found by matching the repository name (never a name or URL given by the
 * caller), and refuses repositories whose own configuration would run a program during the push.
 */
export async function gitPush(input: PushInput): Promise<{ remote: string; branch: string; sha: string }> {
  const root = await projectRoot(input.projectPath)
  if (!(await isRepo(root))) throw new AppError('This folder is not a git repository.', 'invalid')
  const branch = await validBranchName(root, input.branch)
  if (!/^[A-Za-z0-9_-]+\/(?!\.{1,2}$)[A-Za-z0-9_.-]+$/.test(input.repo)) throw new AppError('That is not a valid repository name.', 'invalid')

  if (input.requireCheckedOut === false) {
    if ((await run(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])).code !== 0)
      throw new AppError(`There is no local branch "${branch}" to push.`, 'not-found')
  } else {
    const current = firstLine((await run(root, ['symbolic-ref', '--short', 'HEAD'])).stdout)
    if (current !== branch)
      throw new AppError(`The project is on "${current || 'no branch'}", but the pull request branch is "${branch}". Switch to it first.`, 'invalid')
  }

  await refuseHostileRemoteConfig(root, 'push')

  const names = (await run(root, ['remote'])).stdout.split('\n').map((n) => n.trim()).filter((n) => /^[A-Za-z0-9._][A-Za-z0-9._-]{0,99}$/.test(n))
  let remote: string | undefined
  for (const name of names) {
    const url = firstLine((await run(root, ['remote', 'get-url', '--push', '--', name])).stdout)
    if (remoteRepoOf(url, input.allowLocalRemote)?.toLowerCase() === input.repo.toLowerCase()) {
      remote = name
      break
    }
  }
  if (!remote) throw new AppError(`No git remote in this project points at ${input.repo}, so nothing was pushed.`, 'invalid')

  const refspec = `refs/heads/${branch}:refs/heads/${branch}`
  const allow = input.allowLocalRemote ? ['-c', 'protocol.file.allow=always'] : ['-c', 'protocol.file.allow=never']
  const pushed = await run(
    root,
    ['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'protocol.ssh.allow=always', ...allow, 'push', '--porcelain', '--no-recurse-submodules', '--', remote, refspec],
    1024 * 1024,
    PUSH_TIMEOUT_MS
  )
  if (pushed.code !== 0) {
    const detail = (pushed.stderr || pushed.stdout).trim().split('\n').filter((l) => !l.startsWith('To ')).slice(0, 4).join(' ')
    throw new AppError(`Push failed${detail ? `: ${detail}` : ''}`, 'invalid')
  }
  return { remote, branch, sha: firstLine((await run(root, ['rev-parse', `refs/heads/${branch}`])).stdout) }
}

/* -------------------------------------------------------------------------- */
/* Fetch and pull (ADR-0032)                                                  */
/* -------------------------------------------------------------------------- */

const REMOTE_NAME = /^[A-Za-z0-9._][A-Za-z0-9._-]{0,99}$/

/** The same transport rules as a push: https and ssh only, nothing a helper or the local disk could answer. */
const FETCH_PROTOCOLS = ['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'protocol.ssh.allow=always']
const protocolFlags = (allowLocal?: boolean): string[] => [...FETCH_PROTOCOLS, '-c', `protocol.file.allow=${allowLocal ? 'always' : 'never'}`]

/** The project's remotes that a fetch may talk to: a plain name and an https or ssh URL. */
async function usableRemotes(root: string, allowLocal?: boolean): Promise<{ name: string; repo: string; url: string }[]> {
  const names = (await run(root, ['remote'])).stdout.split('\n').map((n) => n.trim()).filter((n) => REMOTE_NAME.test(n))
  const found: { name: string; repo: string; url: string }[] = []
  for (const name of names) {
    const url = firstLine((await run(root, ['remote', 'get-url', '--', name])).stdout)
    const repo = remoteRepoOf(url, allowLocal)
    if (repo) found.push({ name, repo, url })
  }
  return found
}

/** Remote-tracking branches of the usable remotes, from local refs only (no network). */
export async function gitBranches(projectPath: string, allowLocalRemote?: boolean): Promise<GitBranches> {
  const root = await projectRoot(projectPath)
  if (!(await isRepo(root))) return { isRepo: false, remotes: [], branches: [] }
  const current = firstLine((await run(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).stdout) || undefined
  const upstream = firstLine((await run(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'])).stdout) || undefined
  const remotes = await usableRemotes(root, allowLocalRemote)
  const refs = (await run(root, ['for-each-ref', '--format=%(refname)', 'refs/remotes'])).stdout.split('\n').map((l) => l.trim()).filter(Boolean)
  const branches: GitBranches['branches'] = []
  for (const ref of refs) {
    const rest = ref.slice('refs/remotes/'.length)
    const remote = remotes.find((r) => rest.startsWith(`${r.name}/`))
    const branch = remote ? rest.slice(remote.name.length + 1) : ''
    if (remote && branch && branch !== 'HEAD') branches.push({ remote: remote.name, branch })
  }
  branches.sort((a, b) => a.remote.localeCompare(b.remote) || a.branch.localeCompare(b.branch))
  return { isRepo: true, ...(current ? { current } : {}), ...(upstream ? { upstream } : {}), remotes: remotes.map(({ name, repo }) => ({ name, repo })), branches }
}

/**
 * Updates the remote-tracking branches of one of the project's remotes. The remote is validated against the project's own
 * remotes (a name from the caller, never a URL), and the fetch runs against that remote's URL with a fixed refspec: git
 * applies a remote's configured refspecs to the refs it fetches by name, so a repository's own `remote.<name>.fetch` could
 * otherwise rewrite local branches. Nothing in the working tree changes.
 */
async function fetchRemote(root: string, rawRemote: string, allowLocal?: boolean): Promise<string> {
  const remote = typeof rawRemote === 'string' ? rawRemote.trim() : ''
  if (!REMOTE_NAME.test(remote)) throw new AppError('That is not a valid remote name.', 'invalid')
  const known = (await usableRemotes(root, allowLocal)).find((r) => r.name === remote)
  if (!known)
    throw new AppError(`"${remote}" is not a git remote of this project that Forgeloop can fetch from (https or ssh only).`, 'invalid')
  await refuseHostileRemoteConfig(root, 'fetch')
  const fetched = await run(
    root,
    [...protocolFlags(allowLocal), 'fetch', '--prune', '--no-tags', '--no-recurse-submodules', '--', known.url, `+refs/heads/*:refs/remotes/${remote}/*`],
    1024 * 1024,
    PUSH_TIMEOUT_MS
  )
  if (fetched.code !== 0) throw failure(fetched, `Could not fetch from "${remote}"`)
  return remote
}

export interface FetchInput {
  projectPath: string
  remote: string
  /** Tests only: accept local paths and `file:` URLs as remotes. */
  allowLocalRemote?: boolean
}

/** User-triggered fetch of one remote, so branches pushed since appear in the list. Returns the refreshed branch list. */
export async function gitFetch(input: FetchInput): Promise<GitBranches> {
  const root = await projectRoot(input.projectPath)
  if (!(await isRepo(root))) throw new AppError('This folder is not a git repository.', 'invalid')
  await fetchRemote(root, input.remote, input.allowLocalRemote)
  return gitBranches(input.projectPath, input.allowLocalRemote)
}

/**
 * What the checked-out branch adds on top of `<remote>/<branch>` as last fetched (no network), as a diff with no context lines, capped.
 * Empty when that branch is unknown here.
 */
export async function gitDiffAgainstBase(projectPath: string, remote: string, branch: string): Promise<string> {
  const root = await projectRoot(projectPath)
  if (!REMOTE_NAME.test(remote)) throw new AppError('That is not a valid remote name.', 'invalid')
  const name = await validBranchName(root, branch)
  const target = `refs/remotes/${remote}/${name}`
  if ((await run(root, ['rev-parse', '--verify', '--quiet', `${target}^{commit}`])).code !== 0) return ''
  const out = await run(root, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '-U0', `${target}...HEAD`, '--'], DIFF_LIMIT * 4)
  return out.stdout.slice(0, DIFF_LIMIT * 4)
}

export interface MergeBaseInput extends FetchInput {
  /** The branch to bring in, such as `develop`. */
  branch: string
}

export type MergeBaseResult =
  | { result: 'current' }
  | { result: 'merged'; sha: string }
  | { result: 'conflict'; files: string[] }

/**
 * Brings `<remote>/<branch>` into the checked-out branch with a merge commit, never a rebase, so nothing already pushed is rewritten
 * and the push stays a plain one. Refuses a detached HEAD and tracked local changes. A merge that conflicts is undone completely and
 * reports the files: it is never left half done, and no hook runs.
 */
export async function gitMergeBase(input: MergeBaseInput): Promise<MergeBaseResult> {
  const root = await projectRoot(input.projectPath)
  if (!(await isRepo(root))) throw new AppError('This folder is not a git repository.', 'invalid')
  const branch = await validBranchName(root, input.branch)
  if (!firstLine((await run(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).stdout)) throw new AppError('The folder is not on a branch (detached HEAD).', 'invalid')
  const dirty = await run(root, ['status', '--porcelain=v1', '--untracked-files=no'])
  if (dirty.stdout.trim()) throw new AppError('There are uncommitted changes to tracked files, so nothing was merged.', 'invalid')
  const remote = await fetchRemote(root, input.remote, input.allowLocalRemote)
  const target = `refs/remotes/${remote}/${branch}`
  if ((await run(root, ['rev-parse', '--verify', '--quiet', `${target}^{commit}`])).code !== 0) throw new AppError(`"${remote}" has no branch "${branch}".`, 'invalid')
  if ((await run(root, ['merge-base', '--is-ancestor', target, 'HEAD'])).code === 0) return { result: 'current' }
  const merged = await run(root, ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', 'merge', '--no-ff', '--no-edit', '--quiet', target])
  if (merged.code === 0) return { result: 'merged', sha: firstLine((await run(root, ['rev-parse', 'HEAD'])).stdout) }
  const files = (await run(root, ['diff', '--name-only', '--diff-filter=U', '-z'])).stdout.split('\0').filter(Boolean).slice(0, 50)
  await run(root, ['merge', '--abort'])
  if (files.length === 0) throw failure(merged, `Could not merge ${remote}/${branch}`)
  return { result: 'conflict', files }
}

export interface PullInput extends FetchInput {
  /** A branch of that remote, such as `develop`. */
  branch: string
}

/**
 * Brings the checked-out branch up to date with `<remote>/<branch>`: fetch, then fast-forward only. It never creates a
 * merge commit, never rebases and never discards anything: it refuses a detached HEAD and tracked local changes, and
 * when the branches have diverged it stops and leaves the branch where it was. No git hook runs.
 */
export async function gitPull(input: PullInput): Promise<GitPullResult> {
  const root = await projectRoot(input.projectPath)
  if (!(await isRepo(root))) throw new AppError('This folder is not a git repository.', 'invalid')
  const branch = await validBranchName(root, input.branch)
  const current = firstLine((await run(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).stdout)
  if (!current) throw new AppError('The project is not on a branch (detached HEAD). Switch to a branch first.', 'invalid')
  if (!(await hasHead(root))) throw new AppError('This repository has no commits yet.', 'invalid')
  const dirty = await run(root, ['status', '--porcelain=v1', '--untracked-files=no'])
  if (dirty.stdout.trim()) throw new AppError('You have uncommitted changes to tracked files. Commit or stash them first, so nothing is overwritten.', 'invalid')

  const remote = await fetchRemote(root, input.remote, input.allowLocalRemote)
  const target = `refs/remotes/${remote}/${branch}`
  if ((await run(root, ['rev-parse', '--verify', '--quiet', `${target}^{commit}`])).code !== 0)
    throw new AppError(`"${remote}" has no branch "${branch}".`, 'invalid')

  const short = async (rev: string): Promise<string> => firstLine((await run(root, ['rev-parse', '--short', rev])).stdout)
  const before = await short('HEAD')
  if ((await run(root, ['merge-base', '--is-ancestor', target, 'HEAD'])).code === 0)
    return { remote, branch, before, after: before, commits: 0, files: 0 }
  if ((await run(root, ['merge-base', '--is-ancestor', 'HEAD', target])).code !== 0)
    throw new AppError(`"${current}" and ${remote}/${branch} have diverged, so they cannot be fast-forwarded. Nothing was changed; merge or rebase in a terminal.`, 'invalid')

  const beforeFull = firstLine((await run(root, ['rev-parse', 'HEAD'])).stdout)
  const merged = await run(root, ['-c', 'core.hooksPath=/dev/null', 'merge', '--ff-only', '--no-edit', '--quiet', target])
  if (merged.code !== 0) throw failure(merged, `Could not update "${current}" from ${remote}/${branch}`)
  const afterFull = firstLine((await run(root, ['rev-parse', 'HEAD'])).stdout)
  const commits = Number(firstLine((await run(root, ['rev-list', '--count', `${beforeFull}..${afterFull}`])).stdout)) || 0
  const changed = (await run(root, ['diff', '--name-only', '-z', beforeFull, afterFull])).stdout.split('\0').filter(Boolean).length
  return { remote, branch, before, after: await short('HEAD'), commits, files: changed }
}

/** A file put back to what the task found, and why. */
export interface RevertedFile {
  path: string
  reason: string
}

const MAX_REVERTED = 200

/**
 * Puts back, to how they are at the point this branch left `rawBase`, the changed files that `reasonOf` names (ADR-0126): committed,
 * staged, unstaged and untracked changes alike. A file the task added is removed; every other one gets the base's content again. Paths
 * come from git, are checked as relative, and are passed after `--` (and git reads them literally). Anything git cannot tell, a branch
 * that is not there or a folder that is no repository, puts nothing back.
 */
/** What the worktree holds at a changed path now: unset when the change removed it. */
export interface ChangedFileInfo {
  symlink: boolean
  bytes: number
}

/** How a path stands in the whole change: whether the task added it, and every path the change holds (committed, staged, unstaged, untracked). */
export interface ChangeContext {
  added: boolean
  paths: ReadonlySet<string>
}

/**
 * A file as the integration branch has it at the point the task's branch left it (the merge base), or undefined when there is none (ADR-0164).
 * `execFile` only, the branch name checked, `--` is not needed for `show` with a `rev:path` argument.
 */
export async function gitShowAtBase(projectPath: string, rawBase: string, file: string): Promise<string | undefined> {
  const root = await projectRoot(projectPath)
  if (!isSafeRelativePath(file) || !(await isRepo(root)) || !(await hasHead(root))) return undefined
  const branch = await validBranchName(root, rawBase)
  const base = await forkPoint(root, branch)
  if (!base) return undefined
  const shown = await run(root, ['show', `${base}:${file}`])
  return shown.code === 0 ? shown.stdout : undefined
}

export async function gitRevertProtected(
  projectPath: string,
  rawBase: string,
  reasonOf: (path: string, file: ChangedFileInfo | undefined, change: ChangeContext) => string | undefined
): Promise<RevertedFile[]> {
  const root = await projectRoot(projectPath)
  if (!(await isRepo(root)) || !(await hasHead(root))) return []
  const branch = await validBranchName(root, rawBase)
  const base = await forkPoint(root, branch)
  if (!base) return []
  const changed = await run(root, ['diff', '--name-status', '-z', '--no-renames', '--no-ext-diff', base, '--'])
  if (changed.code !== 0) return []
  const parts = changed.stdout.split('\0')
  const files = new Map<string, 'added' | 'changed'>()
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const status = parts[i] ?? ''
    const path = parts[i + 1] ?? ''
    if (path) files.set(path, status.startsWith('A') ? 'added' : 'changed')
  }
  const untracked = await run(root, ['ls-files', '--others', '--exclude-standard', '-z'])
  if (untracked.code === 0) for (const path of untracked.stdout.split('\0')) if (path && !files.has(path)) files.set(path, 'added')

  const reverted: RevertedFile[] = []
  const paths: ReadonlySet<string> = new Set(files.keys())
  for (const [path, how] of files) {
    if (reverted.length >= MAX_REVERTED) break
    if (!isSafeRelativePath(path)) continue
    const info = await lstat(join(root, path)).then((st) => ({ symlink: st.isSymbolicLink(), bytes: st.size }), () => undefined)
    const reason = reasonOf(path, info, { added: how === 'added', paths })
    if (!reason) continue
    if (how === 'added') {
      await run(root, ['rm', '--cached', '--force', '--ignore-unmatch', '--quiet', '--', path])
      try {
        // The folder it sits in must really be inside the project, so a link in the way cannot point the removal elsewhere.
        const folder = await realpath(join(root, path, '..'))
        if (folder !== root && !folder.startsWith(root + sep)) continue
        await unlink(join(root, path))
      } catch {
        /* already gone */
      }
    } else {
      const done = await run(root, ['checkout', base, '--', path])
      if (done.code !== 0) continue
    }
    reverted.push({ path, reason })
  }
  return reverted
}
