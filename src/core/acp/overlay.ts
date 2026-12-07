/**
 * The staging layer behind an ACP agent's file access (ADR-0054). When the agent reads and writes files through the app,
 * a write lands here first: reads see the staged version, then the workspace, and what was staged is stored in the run and
 * reaches the project the way the policy says (a diff to apply, applied at the end of the step, or written at once).
 *
 * Every path goes through the same confinement as the rest of the app (`isSafeRelativePath`, `readProjectFile`): a plain
 * relative path inside the workspace, no symbolic links, size caps. Credential files are not readable by the agent.
 */
import { basename, isAbsolute, relative, sep } from 'node:path'
import type { StagedFile } from '@shared/domain'
import { SECRET_IGNORE_EXCEPTIONS, SECRET_IGNORE_PATTERNS } from '@shared/context-defaults'
import { isSafeRelativePath } from '@shared/paths'
import { AppError } from '../errors'
import { matchesGlob } from '../policy/decide'
import { readProjectFile } from '../project-files'

/** Largest file the agent may stage, and most it may stage in one step in total. */
export const MAX_STAGED_FILE_BYTES = 512 * 1024
export const MAX_STAGED_STEP_BYTES = 4 * 1024 * 1024

const EXCEPTIONS = new Set(SECRET_IGNORE_EXCEPTIONS.map((p) => p.slice(1)))

/** Whether a project-relative path looks like a credential file (ADR-0030). */
export function isCredentialPath(file: string): boolean {
  const name = basename(file)
  if (EXCEPTIONS.has(name)) return false
  return SECRET_IGNORE_PATTERNS.some((p) => matchesGlob(name, p) || matchesGlob(file, p))
}

export class StagingOverlay {
  private readonly files = new Map<string, string>()

  constructor(private readonly root: string) {}

  /** The project-relative form of a path the agent gave (absolute inside the workspace, or already relative). */
  toRelative(path: string): string {
    if (typeof path !== 'string' || path.includes('\0')) throw new AppError('Refusing an invalid path.', 'invalid')
    const rel = isAbsolute(path) ? relative(this.root, path).split(sep).join('/') : path.replace(/^\.\//, '')
    if (!isSafeRelativePath(rel)) throw new AppError(`Refusing a path outside the workspace: ${path.slice(0, 200)}`, 'invalid')
    return rel
  }

  /** Text of a file as the agent should see it: staged version first, then the workspace. `line` is 1-based. */
  async read(path: string, opts: { line?: number | null; limit?: number | null } = {}): Promise<string> {
    const rel = this.toRelative(path)
    if (isCredentialPath(rel)) throw new AppError('Credential files are not readable by the agent.', 'invalid')
    let content = this.files.get(rel)
    if (content === undefined) {
      const file = await readProjectFile(this.root, rel)
      if (!file.exists) throw new AppError(`${rel} does not exist.`, 'not-found')
      if (file.binary || file.content === undefined) throw new AppError(`${rel} is not a text file.`, 'invalid')
      content = file.content
    }
    if (opts.line == null && opts.limit == null) return content
    const lines = content.split('\n')
    const start = Math.max((opts.line ?? 1) - 1, 0)
    return lines.slice(start, opts.limit == null ? undefined : start + Math.max(opts.limit, 0)).join('\n')
  }

  /** Stage a write. The caller has already asked the policy; this enforces the size limits and the path rules. */
  stage(path: string, content: string, limits: { maxFilesPerStep?: number | undefined; alreadyStaged: ReadonlySet<string>; stepBytes: number }): string {
    const rel = this.toRelative(path)
    if (isCredentialPath(rel)) throw new AppError('Credential files are not writable by the agent.', 'invalid')
    const bytes = Buffer.byteLength(content)
    if (bytes > MAX_STAGED_FILE_BYTES) throw new AppError(`${rel} is too large to stage (limit ${MAX_STAGED_FILE_BYTES / 1024} KB).`, 'invalid')
    if (limits.stepBytes + bytes > MAX_STAGED_STEP_BYTES) throw new AppError('This step has staged as much as it may.', 'invalid')
    if (limits.maxFilesPerStep !== undefined && !limits.alreadyStaged.has(rel) && limits.alreadyStaged.size >= limits.maxFilesPerStep)
      throw new AppError(`This step may change at most ${limits.maxFilesPerStep} files.`, 'invalid')
    this.files.set(rel, content)
    return rel
  }

  has(rel: string): boolean {
    return this.files.has(rel)
  }

  /** What is staged for the given files, as records for the run. */
  snapshot(files: Iterable<string>): StagedFile[] {
    const out: StagedFile[] = []
    for (const file of files) {
      const content = this.files.get(file)
      if (content !== undefined) out.push({ file, content })
    }
    return out
  }

  /** Forget a file once it has reached the project, so later reads come from disk. */
  release(file: string): void {
    this.files.delete(file)
  }
}
