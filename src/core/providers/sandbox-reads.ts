import { readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { findExecutable } from './executable'

/** Tools a task commonly runs whose install may live in the home folder (a version manager, a user install). */
const TOOLS = ['node', 'npm', 'npx', 'pnpm', 'yarn', 'bun', 'deno', 'python3', 'python', 'pip', 'pip3', 'uv', 'git', 'ffmpeg', 'ffprobe', 'go', 'cargo', 'rustc', 'java']

/** Browser and test-tool caches in the home folder: what an installed test runner starts its browsers from. Read only. */
const HOME_CACHES = ['.cache/ms-playwright', 'Library/Caches/ms-playwright', '.cache/Cypress', 'Library/Caches/Cypress', '.cache/puppeteer']

const MAX_READABLE = 40

/** How deep a path is below the home folder, or -1 when it is not inside it. */
function depthBelow(home: string, path: string): number {
  const rel = relative(home, path)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return -1
  return rel.split(sep).length
}

/**
 * The repository folder a linked worktree belongs to: git keeps a worktree's history in the main repository's `.git`, outside the worktree,
 * and every git command needs to read it. Undefined for a plain checkout or anything unreadable.
 */
export function gitCommonDir(worktree: string, read: (path: string) => string = (p) => readFileSync(p, 'utf8')): string | undefined {
  let text: string
  try {
    text = read(resolve(worktree, '.git'))
  } catch {
    return undefined
  }
  const line = text.split('\n').find((l) => l.startsWith('gitdir:'))
  const target = line?.slice('gitdir:'.length).trim()
  if (!target) return undefined
  const gitdir = resolve(worktree, target)
  // `<repo>/.git/worktrees/<name>`: the common folder is two levels up.
  const parts = gitdir.split(sep)
  return parts.at(-2) === 'worktrees' ? parts.slice(0, -2).join(sep) : undefined
}

/** The folders in the home folder a tool found on the PATH needs to start: its install, and the folder of the link that names it. */
function toolFolders(home: string, found: string | null, real: (path: string) => string): string[] {
  if (!found) return []
  let file: string
  try {
    file = real(found)
  } catch {
    return []
  }
  if (depthBelow(home, file) < 0) return []
  const bin = dirname(file)
  const install = dirname(bin)
  // `<install>/bin/node`: the install folder holds the libraries the binary loads (npm's own modules live there too).
  const folders = [depthBelow(home, install) >= 3 ? install : bin]
  // A link on the PATH (`~/.local/bin/x` to somewhere else): its own folder must be readable to be found.
  const linkDir = dirname(found)
  if (linkDir !== bin) folders.push(linkDir)
  return folders
}

/**
 * The folders outside the working folder that a sandboxed command may read when every other read outside it is blocked (ADR-0158). The
 * computation is fixed and runs in the app; the model chooses nothing here.
 * - Each common tool found on the PATH: when it lives in the home folder, the folder of its real file, or the install it belongs to when that
 *   install is at least three levels below home (`~/.nvm/versions/node/v26`), never a wide folder such as `~/.local`.
 * - The browser caches test runners start from.
 * - The main repository's `.git` of a linked worktree.
 * Paths outside the home folder are readable anyway and are not listed. Never the home folder itself.
 */
export function sandboxReadable(
  folder: string,
  options: { home?: string; find?: (command: string) => string | null; real?: (path: string) => string; exists?: (path: string) => boolean; commonDir?: (folder: string) => string | undefined } = {}
): string[] {
  const home = options.home ?? homedir()
  const find = options.find ?? ((c: string) => findExecutable(c))
  const real = options.real ?? ((p: string) => realpathSync(p))
  const exists = options.exists ?? ((p: string) => {
    try {
      return statSync(p).isDirectory()
    } catch {
      return false
    }
  })
  const out = new Set<string>()
  const add = (path: string): void => {
    if (depthBelow(home, path) >= 1) out.add(path)
  }
  for (const tool of TOOLS) for (const path of toolFolders(home, find(tool), real)) add(path)
  for (const cache of HOME_CACHES) {
    const path = resolve(home, cache)
    if (exists(path)) add(path)
  }
  const common = (options.commonDir ?? gitCommonDir)(folder)
  if (common) add(common)
  return [...out].filter((p) => p !== home).slice(0, MAX_READABLE)
}
