import { chmod, mkdir, readdir, readFile, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AppError } from '../src/core/errors'
import { NOTE_CHANGED, NOTE_LIST_LIMIT, ObsidianVault, checkFolder, checkNotePath, isConflictCopy, noteHash } from '../src/core/integrations/obsidian'
import { safeNoteName } from '../src/shared/obsidian-markdown'
import { tempDir } from './helpers'

async function vaultWith(files: Record<string, string>): Promise<{ vault: ObsidianVault; dir: string }> {
  const dir = await tempDir('vault-')
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(dir, path, '..'), { recursive: true })
    await writeFile(join(dir, path), text)
  }
  return { vault: await ObsidianVault.open({ id: 'v', name: 'Test', path: dir }), dir }
}

const refuses = async (promise: Promise<unknown>, code?: string): Promise<void> => {
  const error = await promise.then(() => undefined, (e: unknown) => e)
  expect(error).toBeInstanceOf(AppError)
  if (code) expect((error as AppError).code).toBe(code)
}

const task = (status: string, extra = ''): string => `---\nstatus: ${status}\nassignee: "[[Vasco]]"\n${extra}---\nDo the thing.\n`

describe('paths', () => {
  it('accepts plain vault-relative folders and notes only', () => {
    expect(checkFolder('')).toBe('')
    expect(checkFolder('Tasks/Inbox/')).toBe('Tasks/Inbox')
    expect(checkNotePath('Tasks/a b.md')).toBe('Tasks/a b.md')
    for (const bad of ['..', '../x', '/etc', 'a/../b', 'a//b', '.obsidian', 'a/.git', '~/x', 'C:/x', 'a\\b', 'a\0b', '.trash/x']) {
      expect(() => checkFolder(bad), bad).toThrow(AppError)
    }
    for (const bad of ['a.txt', 'a', '../a.md', '/a.md', '.obsidian/a.md', 'x/.hidden.md', 'a\0.md', 'a/b/', 'a'.repeat(450) + '.md']) {
      expect(() => checkNotePath(bad), bad).toThrow(AppError)
    }
  })

  it('names sync conflict copies', () => {
    for (const name of ["Task (Vasco's conflicted copy 2026-12-01).md", 'Task (Conflicted copy 12).md', 'Task.sync-conflict-20261201-101010-ABCDEFG.md', 'Task (1).md']) {
      expect(isConflictCopy(name), name).toBe(true)
    }
    for (const name of ['Task.md', 'Task 2.md', 'Conflict resolution plan.md', 'Release (v1) notes.md']) expect(isConflictCopy(name), name).toBe(false)
  })

  it('makes safe note names from any text', () => {
    expect(safeNoteName('2026-12-12 Fix: the "login" button?')).toBe('2026-12-12 Fix the login button')
    expect(safeNoteName('../../etc/passwd')).toBe('etc passwd')
    expect(safeNoteName('.hidden')).toBe('hidden')
    expect(safeNoteName('Report.md')).toBe('Report')
    expect(safeNoteName('   ')).toBe('Untitled')
    expect(safeNoteName('a'.repeat(300))).toHaveLength(120)
    expect(safeNoteName('x' + String.fromCharCode(0x202e) + 'y\n[[z]]#^')).toBe('x y z')
  })
})

describe('ObsidianVault.open', () => {
  it('refuses a missing folder and a file', async () => {
    const dir = await tempDir('vault-')
    await refuses(ObsidianVault.open({ id: 'v', name: 'Nope', path: join(dir, 'missing') }), 'not-found')
    await writeFile(join(dir, 'file'), 'x')
    await refuses(ObsidianVault.open({ id: 'v', name: 'File', path: join(dir, 'file') }), 'config')
  })
})

describe('readNote', () => {
  it('reads a note with its hash and permissions', async () => {
    const { vault, dir } = await vaultWith({ 'Tasks/a.md': task('ready') })
    await chmod(join(dir, 'Tasks/a.md'), 0o640)
    const note = await vault.readNote('Tasks/a.md')
    expect(note.text).toBe(task('ready'))
    expect(note.sha256).toBe(noteHash(task('ready')))
    expect(note.mode).toBe(0o640)
  })

  it('refuses a symbolic link as the note and as a folder on the way', async () => {
    const { vault, dir } = await vaultWith({ 'real/a.md': 'x', 'Tasks/b.md': 'y' })
    await symlink(join(dir, 'real/a.md'), join(dir, 'Tasks/link.md'))
    await symlink(join(dir, 'real'), join(dir, 'linked'))
    await refuses(vault.readNote('Tasks/link.md'), 'invalid')
    await refuses(vault.readNote('linked/a.md'), 'invalid')
    await refuses(vault.listNotes('linked'), 'invalid')
    await refuses(vault.createNote('linked', 'x', 'y'), 'invalid')
    expect(await readdir(join(dir, 'real'))).toEqual(['a.md'])
  })

  it('refuses a link that points outside the vault', async () => {
    const outside = await tempDir('outside-')
    await writeFile(join(outside, 'secret.md'), 'secret')
    const { vault, dir } = await vaultWith({ 'a.md': 'x' })
    await symlink(join(outside, 'secret.md'), join(dir, 'leak.md'))
    await symlink(outside, join(dir, 'out'))
    await refuses(vault.readNote('leak.md'), 'invalid')
    await refuses(vault.readNote('out/secret.md'), 'invalid')
  })

  it('refuses a missing note, a folder, a big note and text that is not UTF-8', async () => {
    const { vault, dir } = await vaultWith({ 'Folder.md/x.md': 'x' })
    await writeFile(join(dir, 'big.md'), 'a'.repeat(1024 * 1024 + 1))
    await writeFile(join(dir, 'bin.md'), Buffer.from([0x61, 0xff, 0xfe, 0x62]))
    await refuses(vault.readNote('missing.md'), 'not-found')
    await refuses(vault.readNote('Folder.md'), 'invalid')
    await refuses(vault.readNote('big.md'), 'invalid')
    await refuses(vault.readNote('bin.md'), 'invalid')
  })
})

describe('listNotes', () => {
  it('lists notes with their header, oldest change first, and skips what it should', async () => {
    const { vault, dir } = await vaultWith({
      'Tasks/new.md': task('ready'),
      'Tasks/old.md': task('done'),
      'Tasks/plain.md': 'No header at all',
      'Tasks/broken.md': '---\na: 1\na: 2\n---\n',
      'Tasks/notes.txt': 'not a note',
      'Tasks/Task (conflicted copy 2026).md': task('ready'),
      'Tasks/.obsidian/x.md': task('ready'),
      '.obsidian/app.md': 'x',
      'Tasks/Sub/deep.md': task('ready')
    })
    await symlink(join(dir, 'Tasks/old.md'), join(dir, 'Tasks/link.md'))
    await utimes(join(dir, 'Tasks/old.md'), new Date(2020, 0, 1), new Date(2020, 0, 1))
    const { notes, truncated } = await vault.listNotes('Tasks')
    expect(truncated).toBe(false)
    expect(notes[0]?.path).toBe('Tasks/old.md')
    const byPath = Object.fromEntries(notes.map((n) => [n.path, n]))
    expect(byPath['Tasks/new.md']?.fields?.get('status')).toBe('ready')
    expect(byPath['Tasks/plain.md']?.fields).toBeUndefined()
    expect(byPath['Tasks/broken.md']?.problem).toMatch(/twice/)
    expect(Object.keys(byPath).sort()).toEqual(['Tasks/broken.md', 'Tasks/new.md', 'Tasks/old.md', 'Tasks/plain.md'])

    const all = await vault.listNotes('Tasks', { recursive: true })
    expect(all.notes.map((n) => n.path)).toContain('Tasks/Sub/deep.md')
    const withCopies = await vault.listNotes('Tasks', { skipConflicts: false })
    expect(withCopies.notes.some((n) => n.path.includes('conflicted'))).toBe(true)
  })

  it('stops at the cap and says so', async () => {
    const files: Record<string, string> = {}
    for (let i = 0; i < NOTE_LIST_LIMIT + 5; i++) files[`many/n${String(i).padStart(4, '0')}.md`] = 'x'
    const { vault } = await vaultWith(files)
    const { notes, truncated } = await vault.listNotes('many')
    expect(notes).toHaveLength(NOTE_LIST_LIMIT)
    expect(truncated).toBe(true)
  })

  it('only reads the start of a note for its header', async () => {
    const { vault } = await vaultWith({ 'a.md': `---\nstatus: ready\n---\n${'x'.repeat(200_000)}` })
    const { notes } = await vault.listNotes('')
    expect(notes[0]?.fields?.get('status')).toBe('ready')
  })

  it('refuses a folder that is not inside the vault', async () => {
    const { vault } = await vaultWith({ 'a.md': 'x' })
    await refuses(vault.listNotes('..'), 'invalid')
    await refuses(vault.listNotes('.obsidian'), 'invalid')
    await refuses(vault.listNotes('nope'), 'not-found')
  })
})

describe('createNote', () => {
  it('creates folders and a note, and never replaces one', async () => {
    const { vault, dir } = await vaultWith({})
    const first = await vault.createNote('Reports/2026', 'Run: fix "login"', '# Report\n')
    expect(first.path).toBe('Reports/2026/Run fix login.md')
    expect(await readFile(join(dir, first.path), 'utf8')).toBe('# Report\n')
    const second = await vault.createNote('Reports/2026', 'Run: fix "login"', 'second')
    expect(second.path).toBe('Reports/2026/Run fix login 2.md')
    expect(await readFile(join(dir, first.path), 'utf8')).toBe('# Report\n')
    expect(await readFile(join(dir, second.path), 'utf8')).toBe('second\n')
    expect((await readdir(join(dir, 'Reports/2026'))).sort()).toEqual(['Run fix login 2.md', 'Run fix login.md'])
  })

  it('gives up after nine names and leaves nothing behind', async () => {
    const { vault, dir } = await vaultWith({})
    for (let i = 0; i < 9; i++) await vault.createNote('', 'same', String(i))
    await refuses(vault.createNote('', 'same', 'tenth'), 'invalid')
    expect((await readdir(dir)).filter((n) => n.startsWith('.'))).toEqual([])
  })

  it('refuses a hostile folder, a path in the name and an oversized note', async () => {
    const { vault, dir } = await vaultWith({})
    await refuses(vault.createNote('../out', 'x', 'y'), 'invalid')
    await refuses(vault.createNote('.obsidian/plugins', 'x', 'y'), 'invalid')
    await refuses(vault.createNote('', 'x', 'a'.repeat(2 * 1024 * 1024 + 1)), 'invalid')
    const made = await vault.createNote('', '../../escape', 'y')
    expect(made.path).toBe('escape.md')
    expect(await readdir(dir)).toEqual(['escape.md'])
  })
})

describe('appendToNote', () => {
  it('appends after a blank line when the note is unchanged, and keeps its permissions', async () => {
    const { vault, dir } = await vaultWith({ 'a.md': 'Line one\n' })
    await chmod(join(dir, 'a.md'), 0o664)
    const note = await vault.readNote('a.md')
    const result = await vault.appendToNote('a.md', 'Added', note.sha256)
    expect(await readFile(join(dir, 'a.md'), 'utf8')).toBe('Line one\n\nAdded\n')
    expect(result.sha256).toBe(noteHash('Line one\n\nAdded\n'))
    expect((await stat(join(dir, 'a.md'))).mode & 0o777).toBe(0o664)
    expect((await readdir(dir)).filter((n) => n.includes('tmp'))).toEqual([])
  })

  it('refuses when the note was edited after it was read', async () => {
    const { vault, dir } = await vaultWith({ 'a.md': 'one\n' })
    const note = await vault.readNote('a.md')
    await writeFile(join(dir, 'a.md'), 'one\nedited by hand\n')
    await refuses(vault.appendToNote('a.md', 'x', note.sha256))
    expect(await readFile(join(dir, 'a.md'), 'utf8')).toBe('one\nedited by hand\n')
    await expect(vault.appendToNote('a.md', 'x', note.sha256)).rejects.toThrow(NOTE_CHANGED)
  })
})

describe('setField', () => {
  it('changes the status line only, keeping the mode, and refuses a note edited meanwhile', async () => {
    const original = task('ready', '# keep me\n')
    const { vault, dir } = await vaultWith({ 'Tasks/a.md': original })
    await chmod(join(dir, 'Tasks/a.md'), 0o600)
    const note = await vault.readNote('Tasks/a.md')
    const done = await vault.setField('Tasks/a.md', 'status', 'in progress', note.sha256)
    expect(done.changed).toBe(true)
    expect(await readFile(join(dir, 'Tasks/a.md'), 'utf8')).toBe(original.replace('status: ready', 'status: in progress'))
    expect((await stat(join(dir, 'Tasks/a.md'))).mode & 0o777).toBe(0o600)

    await writeFile(join(dir, 'Tasks/a.md'), original.replace('Do the thing.', 'Changed by the person.'))
    await expect(vault.setField('Tasks/a.md', 'status', 'done', done.sha256)).rejects.toThrow(NOTE_CHANGED)
    expect(await readFile(join(dir, 'Tasks/a.md'), 'utf8')).toContain('Changed by the person.')
  })

  it('does nothing when the value is already there, and refuses what it cannot rewrite safely', async () => {
    const { vault, dir } = await vaultWith({ 'a.md': task('ready'), 'noheader.md': 'text', 'list.md': '---\nstatus: [a, b]\n---\n', 'nokey.md': '---\ntitle: x\n---\n' })
    expect((await vault.setField('a.md', 'status', 'ready')).changed).toBe(false)
    await refuses(vault.setField('noheader.md', 'status', 'x'), 'invalid')
    await refuses(vault.setField('list.md', 'status', 'x'), 'invalid')
    await refuses(vault.setField('nokey.md', 'status', 'x'), 'invalid')
    await refuses(vault.setField('a.md', 'status', 'x\nassignee: me'), 'invalid')
    expect(await readFile(join(dir, 'a.md'), 'utf8')).toBe(task('ready'))
  })

  it('never writes through a link that appeared in place of the note', async () => {
    const outside = await tempDir('outside-')
    await writeFile(join(outside, 'target.md'), task('ready'))
    const { vault, dir } = await vaultWith({ 'a.md': task('ready') })
    await symlink(join(outside, 'target.md'), join(dir, 'b.md'))
    await refuses(vault.setField('b.md', 'status', 'done'), 'invalid')
    expect(await readFile(join(outside, 'target.md'), 'utf8')).toBe(task('ready'))
  })
})
