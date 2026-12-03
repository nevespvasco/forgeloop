import { accessSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'

/**
 * GUI apps on macOS/Linux do not inherit the interactive shell's PATH, so tools installed in
 * user-level locations (npm global, ~/.local/bin, Homebrew) would not be found. Search the
 * regular PATH plus the usual install locations.
 */
export function extraSearchDirs(home = homedir()): string[] {
  return [
    join(home, '.local', 'bin'),
    join(home, '.claude', 'local'),
    join(home, '.npm-global', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.cargo', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin'
  ]
}

export function searchPath(env: NodeJS.ProcessEnv = process.env): string[] {
  const fromEnv = (env.PATH ?? '').split(delimiter).filter(Boolean)
  return [...new Set([...fromEnv, ...extraSearchDirs()])]
}

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Looking a command up costs a synchronous `stat` per PATH directory on the main thread, and the spend checks, the
 * doctor and every poll ask again and again. A short memo keeps that off the hot path while a tool the user just
 * installed still turns up within seconds.
 */
const LOOKUP_TTL_MS = 10_000
const lookups = new Map<string, { at: number; path: string | null }>()

/** Forget remembered lookups (tests, and after the user changes where a tool lives). */
export function clearExecutableCache(): void {
  lookups.clear()
}

/** Resolve a command name or path to an absolute executable path, or null. */
export function findExecutable(command: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (isAbsolute(command) || command.includes('/')) return isExecutableFile(command) ? command : null
  const key = `${command}\0${env.PATH ?? ''}`
  const known = lookups.get(key)
  if (known && Date.now() - known.at < LOOKUP_TTL_MS) return known.path
  let found: string | null = null
  for (const dir of searchPath(env)) {
    const candidate = join(dir, command)
    if (isExecutableFile(candidate)) {
      found = candidate
      break
    }
  }
  if (lookups.size > 200) lookups.clear()
  lookups.set(key, { at: Date.now(), path: found })
  return found
}

/** Environment for child processes with the augmented PATH. */
export function childEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...env, PATH: searchPath(env).join(delimiter) }
}
