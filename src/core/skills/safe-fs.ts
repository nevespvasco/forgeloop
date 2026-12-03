import { lstat, readdir, realpath } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { isSafeRelativePath } from '@shared/paths'
import { AppError } from '../errors'
import { readProjectFile } from '../project-files'

/**
 * Reading a skill folder follows the same rules as every other read of the user's files
 * (`core/project-files.ts`): a plain relative path, the real path stays inside the root, symbolic links are
 * never followed, sizes are capped. Directory listings skip links instead of following them.
 */

export interface DirEntry {
  name: string
  kind: 'file' | 'dir'
}

export interface DirListing {
  entries: DirEntry[]
  /** Names of symbolic links that were skipped. */
  links: string[]
}

const MAX_ENTRIES = 500

/** Lists one directory below `root` (`rel` is `''` for the root itself). Null when it does not exist. */
export async function listDir(root: string, rel: string): Promise<DirListing | null> {
  if (rel !== '' && !isSafeRelativePath(rel)) throw new AppError(`Refusing unsafe path "${rel}".`, 'invalid')
  const realRoot = await realpath(root).catch(() => null)
  if (!realRoot) return null
  const target = rel === '' ? realRoot : join(realRoot, ...rel.split('/'))
  const info = await lstat(target).catch(() => null)
  if (!info || info.isSymbolicLink() || !info.isDirectory()) return null
  const real = await realpath(target).catch(() => null)
  if (!real || (real !== realRoot && !real.startsWith(realRoot + sep))) return null

  const entries: DirEntry[] = []
  const links: string[] = []
  for (const entry of (await readdir(real, { withFileTypes: true })).slice(0, MAX_ENTRIES)) {
    if (entry.isSymbolicLink()) links.push(entry.name)
    else if (entry.isDirectory()) entries.push({ name: entry.name, kind: 'dir' })
    else if (entry.isFile()) entries.push({ name: entry.name, kind: 'file' })
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  return { entries, links }
}

export interface ReadResult {
  text?: string
  skipped?: string
}

/** Reads one text file below `root`, refusing links, binaries and anything over `maxBytes`. */
export async function readText(root: string, rel: string, maxBytes: number): Promise<ReadResult> {
  const file = await readProjectFile(root, rel)
  if (!file.exists) return { skipped: 'missing' }
  if (file.binary) return { skipped: 'binary file' }
  if (file.truncated || (file.content ?? '').length > maxBytes) return { skipped: `larger than ${Math.round(maxBytes / 1024)} KB` }
  return { text: file.content ?? '' }
}
