import { realpath } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

/** The input fields of the Claude CLI's file tools that name a path (Read, Edit, Write, NotebookEdit, Grep, Glob, LS). */
const PATH_FIELDS = ['file_path', 'notebook_path', 'path'] as const

/** The real path of `target`, or of its nearest folder that exists with the rest appended: a file about to be created has none of its own. */
async function realTarget(target: string): Promise<string> {
  let existing = target
  for (let i = 0; i < 64; i++) {
    try {
      const real = await realpath(existing)
      return resolve(real, relative(existing, target))
    } catch {
      const up = dirname(existing)
      if (up === existing) return target
      existing = up
    }
  }
  return target
}

/**
 * Whether a tool call names a path outside the folder the tool runs in (ADR-0140). Relative paths are read against that folder; links are
 * followed on the part that exists, so a link inside the folder that points out of it counts as outside. A path starting with `~` is outside.
 * A call that names no path is not outside; one whose path cannot be read is.
 */
export async function namesPathOutside(cwd: string, input: unknown): Promise<boolean> {
  if (!input || typeof input !== 'object') return false
  const record = input as Record<string, unknown>
  const paths = PATH_FIELDS.map((f) => record[f]).filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
  if (!paths.length) return false
  let root: string
  try {
    root = await realpath(cwd)
  } catch {
    return true
  }
  for (const raw of paths) {
    if (raw.startsWith('~') || raw.includes('\0')) return true
    const target = await realTarget(isAbsolute(raw) ? raw : resolve(root, raw))
    if (target !== root && !target.startsWith(root + sep)) return true
  }
  return false
}
