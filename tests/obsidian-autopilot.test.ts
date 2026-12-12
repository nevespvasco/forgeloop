import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { describeVault, listAssignedNotes } from '../src/core/integrations/obsidian-work'
import { normalizeAssignee, obsidianFilterProblem, type ObsidianIntakeFilter } from '../src/shared/autopilot-helpers'
import type { Factory, ObsidianSettings, Project, Run } from '../src/shared/domain'

const github = { enabled: true, ci: { watch: true, autoFix: true } } as never

const filter = (over: Partial<ObsidianIntakeFilter> = {}): ObsidianIntakeFilter => ({
  vaultId: 'notes',
  folder: 'Tasks',
  statusField: 'status',
  readyValues: ['ready'],
  assigneeField: 'assignee',
  assigneeValue: 'Ada Lovelace',
  ...over
})

describe('Obsidian as an autopilot source (ADR-0109)', () => {
  let dir: string
  let vaultDir: string
  let settings: ObsidianSettings

  const note = async (path: string, text: string) => {
    await mkdir(join(vaultDir, path, '..'), { recursive: true })
    await writeFile(join(vaultDir, path), text)
  }
  const header = (status: string, assignee: string) => `---\nstatus: ${status}\nassignee: ${assignee}\n---\nDo the thing.\n`

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'obs-autopilot-'))
    vaultDir = join(dir, 'vault')
    await mkdir(vaultDir)
    settings = { enabled: true, vaults: [{ id: 'notes', name: 'Notes', path: vaultDir }] }
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  it('compares names the way people write them', () => {
    expect(normalizeAssignee('[[Ada Lovelace|Ada]]')).toBe('ada lovelace')
    expect(normalizeAssignee('"x"'.slice(1, 2))).toBe('x')
    expect(normalizeAssignee('  ADA Lovelace ')).toBe('ada lovelace')
  })

  it('takes only notes in the folder that are ready and assigned to the chosen person', async () => {
    await note('Tasks/mine.md', header('ready', '"[[Ada Lovelace|Ada]]"'))
    await note('Tasks/Sub/also mine.md', header('Ready', 'ada lovelace'))
    await note('Tasks/other.md', header('ready', 'Grace Hopper'))
    await note('Tasks/not-ready.md', header('doing', 'Ada Lovelace'))
    await note('Tasks/nobody.md', '---\nstatus: ready\n---\nNo assignee.\n')
    await note('Elsewhere/outside.md', header('ready', 'Ada Lovelace'))
    await note('Tasks/mine (conflicted copy 2026-01-01).md', header('ready', 'Ada Lovelace'))
    const items = await listAssignedNotes(settings, filter())
    expect(items.map((i) => (i.ref.source === 'obsidian' ? i.ref.path : '')).sort()).toEqual(['Tasks/Sub/also mine.md', 'Tasks/mine.md'])
  })

  it('refuses an incomplete filter, a missing assignee and a vault that is off or gone', async () => {
    await expect(listAssignedNotes(settings, filter({ assigneeValue: '' }))).rejects.toThrow(/whose tasks/)
    await expect(listAssignedNotes(settings, filter({ assigneeField: '' }))).rejects.toThrow(/assignee/)
    await expect(listAssignedNotes(settings, filter({ readyValues: [] }))).rejects.toThrow(/ready/)
    await expect(listAssignedNotes(settings, filter({ folder: '../out' }))).rejects.toThrow()
    await expect(listAssignedNotes(settings, filter({ folder: '.obsidian' }))).rejects.toThrow()
    await expect(listAssignedNotes(settings, filter({ vaultId: 'gone' }))).rejects.toThrow(/not in Settings/)
    await expect(listAssignedNotes({ ...settings, enabled: false }, filter())).rejects.toThrow(/switched off/)
    expect(obsidianFilterProblem(filter())).toBeUndefined()
  })

  it('describes folders, fields and values for the pickers without writing', async () => {
    await note('Tasks/a.md', header('ready', 'Ada Lovelace'))
    await note('Tasks/b.md', header('done', 'Grace Hopper'))
    const before = (await stat(join(vaultDir, 'Tasks/a.md'))).mtimeMs
    const info = await describeVault(settings, 'notes')
    expect(info.folders).toEqual(['Tasks'])
    expect(info.fields.find((f) => f.name === 'status')?.values).toEqual(['done', 'ready'])
    expect(info.fields.find((f) => f.name === 'assignee')?.values).toEqual(['Ada Lovelace', 'Grace Hopper'])
    expect((await stat(join(vaultDir, 'Tasks/a.md'))).mtimeMs).toBe(before)
  })
})
