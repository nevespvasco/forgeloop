import { constants } from 'node:fs'
import { createHash } from 'node:crypto'
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises'
import { basename, dirname, join, sep } from 'node:path'
import type { FileContent } from '@shared/domain'
import { isSafeRelativePath } from '@shared/paths'
import { AppError } from './errors'

export const READ_FILE_LIMIT = 1024 * 1024
const BINARY_PROBE_BYTES = 8 * 1024

/**
 * Read one file inside a project, for diffs and previews.
 *
 * Confinement mirrors `writeArtifact` and the context builder: a plain relative path, the parent
 * directory's `realpath` must stay inside the project root, symbolic links are refused outright,
 * and the file is opened with `O_NOFOLLOW` so a link swapped in after the check is not followed.
 */
export async function readProjectFile(projectPath: string, file: string): Promise<FileContent> {
  const handle = await openProjectFile(projectPath, file)
  if (!handle) return { exists: false }
  try {
    const buffer = Buffer.alloc(READ_FILE_LIMIT + 1)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    const data = buffer.subarray(0, bytesRead)
    if (data.subarray(0, BINARY_PROBE_BYTES).includes(0)) return { exists: true, binary: true }
    const truncated = bytesRead > READ_FILE_LIMIT
    let text = data.subarray(0, Math.min(bytesRead, READ_FILE_LIMIT)).toString('utf8')
    if (truncated) text = text.replace(/�$/, '') // the cut may split a multi-byte character
    return truncated ? { exists: true, content: text, truncated: true } : { exists: true, content: text }
  } finally {
    await handle.close()
  }
}

/**
 * Opens one regular file inside a project for reading, or returns null when it does not exist. A plain relative path, the parent's
 * `realpath` inside the root, a symbolic link refused, and `O_NOFOLLOW` so a link swapped in after the check is not followed.
 */
async function openProjectFile(projectPath: string, file: string): Promise<FileHandle | null> {
  if (!isSafeRelativePath(file)) throw new AppError(`Refusing unsafe path "${file}".`, 'invalid')
  const root = await realpath(projectPath).catch(() => {
    throw new AppError(`Project folder not found: ${projectPath}`, 'not-found')
  })

  const target = join(root, ...file.split('/'))
  const parent = await realpath(dirname(target)).catch(() => null)
  if (!parent) return null
  if (parent !== root && !parent.startsWith(root + sep)) throw new AppError('Refusing to read outside the project folder.', 'invalid')

  const real = join(parent, basename(target))
  const info = await lstat(real).catch(() => null)
  if (!info) return null
  if (info.isSymbolicLink()) throw new AppError('Refusing to read a symbolic link.', 'invalid')
  if (!info.isFile()) throw new AppError('That path is not a regular file.', 'invalid')

  return open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ELOOP') throw new AppError('Refusing to read a symbolic link.', 'invalid')
    if (error.code === 'ENOENT') return null
    throw new AppError(`Could not read the file: ${error.message}`, 'invalid')
  })
}

/** Files hashed for a stamp; a bigger one is stamped by its size and time of change instead of its bytes. */
const STAMP_HASH_LIMIT = 8 * 1024 * 1024
/** More changed paths than this and the stamps are not taken at all: the caller then treats everything as changed. */
export const MAX_STAMPED_FILES = 2_000

/**
 * A stamp of each file (ADR-0155): a SHA-256 of its bytes, `deleted` when it is gone, and `null` when it cannot be read safely (an
 * unsafe path, a link, a folder), which the engine never counts as unchanged. Same confinement as `readProjectFile`.
 */
export async function stampProjectFiles(projectPath: string, files: readonly string[]): Promise<Record<string, string | null>> {
  if (files.length > MAX_STAMPED_FILES) throw new AppError(`Too many changed files to stamp (${files.length}).`, 'invalid')
  const stamps: Record<string, string | null> = {}
  for (const file of files) stamps[file] = await stampProjectFile(projectPath, file).catch(() => null)
  return stamps
}

async function stampProjectFile(projectPath: string, file: string): Promise<string> {
  const handle = await openProjectFile(projectPath, file)
  if (!handle) return 'deleted'
  try {
    const info = await handle.stat()
    if (info.size > STAMP_HASH_LIMIT) return `large:${info.size}:${info.mtimeMs}`
    const hash = createHash('sha256')
    const buffer = Buffer.alloc(64 * 1024)
    for (let position = 0; ; ) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position)
      if (bytesRead === 0) break
      hash.update(buffer.subarray(0, bytesRead))
      position += bytesRead
    }
    return `sha256:${hash.digest('hex')}`
  } finally {
    await handle.close()
  }
}

/**
 * Resolve a project-relative path to the real path of an existing file or folder, for something a tool will be handed
 * (the app to install, the Xcode project). Same confinement as `readProjectFile`: a plain relative path, the parent's
 * `realpath` inside the project root, and a symbolic link at the path itself is refused.
 */
export async function resolveProjectPath(projectPath: string, file: string, kind: 'file' | 'directory'): Promise<string> {
  if (!isSafeRelativePath(file)) throw new AppError(`Refusing unsafe path "${file}".`, 'invalid')
  const root = await realpath(projectPath).catch(() => {
    throw new AppError(`Project folder not found: ${projectPath}`, 'not-found')
  })
  const target = join(root, ...file.split('/'))
  const parent = await realpath(dirname(target)).catch(() => null)
  if (!parent) throw new AppError(`${file} does not exist in the project folder. Build it first (an earlier step can).`, 'not-found')
  if (parent !== root && !parent.startsWith(root + sep)) throw new AppError('Refusing to use a path outside the project folder.', 'invalid')
  const real = join(parent, basename(target))
  const info = await lstat(real).catch(() => null)
  if (!info) throw new AppError(`${file} does not exist in the project folder. Build it first (an earlier step can).`, 'not-found')
  if (info.isSymbolicLink()) throw new AppError(`${file} is a symbolic link, which is not followed.`, 'invalid')
  if (kind === 'file' ? !info.isFile() : !info.isDirectory()) throw new AppError(`${file} is not a ${kind === 'file' ? 'file' : 'folder'}.`, 'invalid')
  return real
}
