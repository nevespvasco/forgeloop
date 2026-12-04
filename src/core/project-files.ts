import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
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
  if (!isSafeRelativePath(file)) throw new AppError(`Refusing unsafe path "${file}".`, 'invalid')
  const root = await realpath(projectPath).catch(() => {
    throw new AppError(`Project folder not found: ${projectPath}`, 'not-found')
  })

  const target = join(root, ...file.split('/'))
  const parent = await realpath(dirname(target)).catch(() => null)
  if (!parent) return { exists: false }
  if (parent !== root && !parent.startsWith(root + sep)) throw new AppError('Refusing to read outside the project folder.', 'invalid')

  const real = join(parent, basename(target))
  const info = await lstat(real).catch(() => null)
  if (!info) return { exists: false }
  if (info.isSymbolicLink()) throw new AppError('Refusing to read a symbolic link.', 'invalid')
  if (!info.isFile()) throw new AppError('That path is not a regular file.', 'invalid')

  const handle = await open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ELOOP') throw new AppError('Refusing to read a symbolic link.', 'invalid')
    if (error.code === 'ENOENT') return null
    throw new AppError(`Could not read the file: ${error.message}`, 'invalid')
  })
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
