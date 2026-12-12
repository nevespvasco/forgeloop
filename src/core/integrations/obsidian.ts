import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, mkdir, open, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { FrontmatterError, parseFrontmatter, replaceScalar, type FrontmatterValue } from '@shared/frontmatter'
import { hasControlChar, normalizeObsidianFolder, OBSIDIAN_PATH_LIMIT, obsidianFolderProblem } from '@shared/obsidian-helpers'
import { safeNoteName } from '@shared/obsidian-markdown'
import { isSafeRelativePath } from '@shared/paths'
import { AppError } from '../errors'
import { atomicWrite } from '../store/fs-util'

/**
 * Reading and writing the notes of an Obsidian vault (ADR-0109). A vault is a folder of Markdown files on this machine, so
 * there is no network and no secret; the rules that matter are the file ones:
 *  - every path is relative to the vault, plain, and has no hidden segment (`.obsidian`, `.trash`, `.git`);
 *  - no folder on the way and no note is a symbolic link, and a note is opened with `O_NOFOLLOW`;
 *  - sizes are capped, and only valid UTF-8 text is read, so writing a note back never damages it;
 *  - a write compares the note's hash again right before the rename, so a note edited meanwhile is never overwritten;
 *  - a new note never replaces an existing one.
 */

export const NOTE_READ_LIMIT = 1024 * 1024
export const NOTE_WRITE_LIMIT = 2 * 1024 * 1024
export const NOTE_LIST_LIMIT = 500
export const NOTE_HEAD_BYTES = 16 * 1024
const WALK_ENTRY_LIMIT = 5_000
const WALK_DEPTH_LIMIT = 8

/** The message of the refusal when a note changed between looking at it and writing it. Callers may match it. */
export const NOTE_CHANGED = 'The note changed since you looked at it. Review it again before sending.'

export interface VaultConfig {
  id: string
  name: string
  /** Absolute path of the vault's folder. */
  path: string
}

export interface Note {
  /** Path relative to the vault, with `/`. */
  path: string
  abs: string
  text: string
  sha256: string
  mode: number
  mtimeMs: number
  size: number
}

export interface NoteSummary {
  path: string
  /** The file name without `.md`. */
  name: string
  mtimeMs: number
  size: number
  /** The header's fields; absent when the note has none or the header is one this reader refuses. */
  fields?: Map<string, FrontmatterValue>
  problem?: string
}

export const noteHash = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex')

/** A vault-relative folder: `''` is the vault itself. Hidden segments are refused. Returns it without a trailing slash. */
export function checkFolder(folder: string): string {
  const problem = obsidianFolderProblem(folder)
  if (problem) throw new AppError(`"${folder}": ${problem}`, 'invalid')
  return normalizeObsidianFolder(folder)
}

/** A vault-relative note path: plain, ends in `.md`, no hidden segment. */
export function checkNotePath(path: string): string {
  if (path.length > OBSIDIAN_PATH_LIMIT || hasControlChar(path) || !isSafeRelativePath(path) || !path.endsWith('.md')) {
    throw new AppError(`"${path}" is not a note inside the vault.`, 'invalid')
  }
  if (path.split('/').some((segment) => segment.startsWith('.'))) throw new AppError('Hidden folders and files are never used.', 'invalid')
  return path
}

const CONFLICT_COPY = [/ \((?:[^)]*\s)?conflicted copy[^)]*\)/i, /\.sync-conflict-/i, /\.conflict(?:ed)?[ .-]/i, / \(\d{1,3}\)\.md$/i]

/** Names that sync tools give to the other side of an edit conflict. A copy keeps the original's header, so it must not count as a second task. */
export function isConflictCopy(fileName: string): boolean {
  return CONFLICT_COPY.some((pattern) => pattern.test(fileName))
}

const dirOf = (rel: string): string => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '')

function mapOpenError(error: NodeJS.ErrnoException, rel: string): never {
  if (error.code === 'ELOOP') throw new AppError('Refusing to read a symbolic link.', 'invalid')
  if (error.code === 'ENOENT') throw new AppError(`The note "${rel}" does not exist.`, 'not-found')
  throw new AppError(`Could not read the note "${rel}": ${error.message}`, 'invalid')
}

export class ObsidianVault {
  private constructor(
    readonly id: string,
    readonly name: string,
    /** The real path of the vault folder. */
    readonly root: string
  ) {}

  static async open(config: VaultConfig): Promise<ObsidianVault> {
    const root = await realpath(config.path).catch(() => {
      throw new AppError(`The vault folder for "${config.name}" was not found.`, 'not-found')
    })
    if (!(await stat(root)).isDirectory()) throw new AppError(`The vault "${config.name}" is not a folder.`, 'config')
    return new ObsidianVault(config.id, config.name, root)
  }

  /** Walks `folder` one segment at a time. A missing folder is created when `create` is set; a link is never followed. */
  private async dir(folder: string, create: boolean): Promise<string> {
    let current = this.root
    for (const segment of folder === '' ? [] : folder.split('/')) {
      const next = join(current, segment)
      let info = await lstat(next).catch(() => null)
      if (!info && create) {
        await mkdir(next).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'EEXIST') throw error
        })
        info = await lstat(next).catch(() => null)
      }
      if (!info) throw new AppError(`The folder "${folder}" does not exist in the vault.`, 'not-found')
      if (info.isSymbolicLink()) throw new AppError('Refusing to follow a symbolic link inside the vault.', 'invalid')
      if (!info.isDirectory()) throw new AppError(`"${folder}" is not a folder.`, 'invalid')
      current = next
    }
    return current
  }

  async readNote(path: string): Promise<Note> {
    const rel = checkNotePath(path)
    const parent = await this.dir(dirOf(rel), false)
    const abs = join(parent, basename(rel))
    const info = await lstat(abs).catch(() => null)
    if (!info) throw new AppError(`The note "${rel}" does not exist.`, 'not-found')
    if (info.isSymbolicLink()) throw new AppError('Refusing to read a symbolic link.', 'invalid')
    if (!info.isFile()) throw new AppError(`"${rel}" is not a note.`, 'invalid')
    const handle = await open(abs, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch((error: NodeJS.ErrnoException) => mapOpenError(error, rel))
    try {
      const opened = await handle.stat()
      if (!opened.isFile() || opened.size > NOTE_READ_LIMIT) throw new AppError(`The note "${rel}" is over 1 MB.`, 'invalid')
      const data = await handle.readFile()
      if (data.length > NOTE_READ_LIMIT) throw new AppError(`The note "${rel}" is over 1 MB.`, 'invalid')
      const text = data.toString('utf8')
      if (!Buffer.from(text, 'utf8').equals(data)) throw new AppError(`The note "${rel}" is not valid UTF-8 text.`, 'invalid')
      return { path: rel, abs, text, sha256: noteHash(data), mode: opened.mode & 0o777, mtimeMs: opened.mtimeMs, size: data.length }
    } finally {
      await handle.close()
    }
  }

  /** Reads only the start of a note, enough for its header. Returns null for anything that is not a plain readable note. */
  private async summarize(abs: string, rel: string): Promise<NoteSummary | null> {
    const info = await lstat(abs).catch(() => null)
    if (!info || !info.isFile()) return null
    const handle = await open(abs, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => null)
    if (!handle) return null
    try {
      const buffer = Buffer.alloc(Math.min(NOTE_HEAD_BYTES, info.size))
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
      const head = parseFrontmatter(buffer.subarray(0, bytesRead).toString('utf8'))
      const summary: NoteSummary = { path: rel, name: basename(rel, '.md'), mtimeMs: info.mtimeMs, size: info.size }
      if (head.ok) summary.fields = head.frontmatter.fields
      else if (head.reason === 'invalid') summary.problem = head.message
      return summary
    } finally {
      await handle.close()
    }
  }

  /**
   * The notes of a folder (and, with `recursive`, below it), oldest change first. Hidden folders and links are skipped, sync
   * conflict copies too unless asked, and the scan stops at 500 notes or 5,000 entries (`truncated`).
   */
  async listNotes(folder = '', options: { recursive?: boolean; skipConflicts?: boolean } = {}): Promise<{ notes: NoteSummary[]; truncated: boolean }> {
    const start = checkFolder(folder)
    const base = await this.dir(start, false)
    const notes: NoteSummary[] = []
    let scanned = 0
    let truncated = false
    const walk = async (dirAbs: string, rel: string, depth: number): Promise<void> => {
      const entries = await readdir(dirAbs, { withFileTypes: true }).catch(() => [])
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      for (const entry of entries) {
        if (truncated) return
        if (++scanned > WALK_ENTRY_LIMIT) {
          truncated = true
          return
        }
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
        const relPath = rel === '' ? entry.name : `${rel}/${entry.name}`
        if (entry.isDirectory()) {
          if (options.recursive && depth < WALK_DEPTH_LIMIT) await walk(join(dirAbs, entry.name), relPath, depth + 1)
          continue
        }
        if (!entry.isFile() || !entry.name.endsWith('.md') || hasControlChar(entry.name)) continue
        if (options.skipConflicts !== false && isConflictCopy(entry.name)) continue
        if (notes.length >= NOTE_LIST_LIMIT) {
          truncated = true
          return
        }
        const summary = await this.summarize(join(dirAbs, entry.name), relPath)
        if (summary) notes.push(summary)
      }
    }
    await walk(base, start, 0)
    notes.sort((a, b) => a.mtimeMs - b.mtimeMs || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    return { notes, truncated }
  }

  /**
   * A new note called `fileName` (made safe, `.md` added) in `folder`, created if needed. It never replaces a note: a taken
   * name gets " 2" to " 9", and after that the call fails.
   */
  async createNote(folder: string, fileName: string, text: string): Promise<{ path: string; sha256: string }> {
    const rel = checkFolder(folder)
    const data = text.endsWith('\n') ? text : `${text}\n`
    if (Buffer.byteLength(data, 'utf8') > NOTE_WRITE_LIMIT) throw new AppError('The note is over 2 MB.', 'invalid')
    const parent = await this.dir(rel, true)
    const stem = safeNoteName(fileName)
    for (let n = 1; n <= 9; n++) {
      const name = `${n === 1 ? stem : `${stem} ${n}`}.md`
      if (await this.place(join(parent, name), data)) return { path: rel === '' ? name : `${rel}/${name}`, sha256: noteHash(data) }
    }
    throw new AppError(`There are already several notes called "${stem}" in that folder.`, 'invalid')
  }

  /** Writes a file that did not exist: a hidden temporary file, then a hard link, which fails if the name is taken. false = taken. */
  private async place(abs: string, data: string): Promise<boolean> {
    const tmp = join(dirname(abs), `.${basename(abs)}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`)
    await writeFile(tmp, data, { encoding: 'utf8', flag: 'wx', mode: 0o666 })
    try {
      await link(tmp, abs)
      return true
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'EEXIST') return false
      if (code === 'EPERM' || code === 'ENOTSUP' || code === 'EOPNOTSUPP' || code === 'ENOSYS' || code === 'EXDEV') {
        // this file system has no hard links: create the file directly, which still refuses to replace one
        try {
          await writeFile(abs, data, { encoding: 'utf8', flag: 'wx', mode: 0o666 })
          return true
        } catch (inner) {
          if ((inner as NodeJS.ErrnoException).code === 'EEXIST') return false
          throw inner
        }
      }
      throw error
    } finally {
      await rm(tmp, { force: true })
    }
  }

  /** Replaces a note's text, keeping its permissions, unless it changed since `note` was read. */
  private async commit(note: Note, next: string): Promise<{ sha256: string }> {
    if (Buffer.byteLength(next, 'utf8') > NOTE_READ_LIMIT) throw new AppError('The note would be over 1 MB.', 'invalid')
    // Look once more right before the write: an edit made while we were working must win over ours.
    const again = await this.readNote(note.path)
    if (again.sha256 !== note.sha256) throw new AppError(NOTE_CHANGED, 'invalid')
    await atomicWrite(note.abs, next, { mode: note.mode, hidden: true })
    return { sha256: noteHash(next) }
  }

  /** Adds `text` at the end of a note, after a blank line. Refused unless the note still has the hash `baseSha`. */
  async appendToNote(path: string, text: string, baseSha: string): Promise<{ path: string; sha256: string }> {
    const note = await this.readNote(path)
    if (note.sha256 !== baseSha) throw new AppError(NOTE_CHANGED, 'invalid')
    const gap = note.text === '' || note.text.endsWith('\n\n') ? '' : note.text.endsWith('\n') ? '\n' : '\n\n'
    const next = note.text + gap + (text.endsWith('\n') ? text : `${text}\n`)
    return { path: note.path, ...(await this.commit(note, next)) }
  }

  /**
   * Changes one single-value header field and nothing else (`replaceScalar`). `baseSha`, when given, must still be the note's hash.
   * The field must already exist; a header the reader refuses is never rewritten.
   */
  async setField(path: string, key: string, value: string, baseSha?: string): Promise<{ path: string; sha256: string; changed: boolean }> {
    const note = await this.readNote(path)
    if (baseSha !== undefined && note.sha256 !== baseSha) throw new AppError(NOTE_CHANGED, 'invalid')
    let next: string
    try {
      next = replaceScalar(note.text, key, value)
    } catch (error) {
      if (error instanceof FrontmatterError) throw new AppError(error.message, 'invalid')
      throw error
    }
    if (next === note.text) return { path: note.path, sha256: note.sha256, changed: false }
    return { path: note.path, ...(await this.commit(note, next)), changed: true }
  }
}
