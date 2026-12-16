import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { configIssues, EditionProjectConfigSchema } from '@core/editions/autopilot/config'
import { ObsidianEditionClient, obsidianTaskId } from '@core/integrations/obsidian-edition'
import { parseFrontmatter } from '@shared/frontmatter'
import { defaultProjectConfig, type EditionProjectConfig } from '@autopilot/shared/types'
import { sourceCheckLabel, sourceLabel } from '@autopilot/shared/source-label'
import { tempDir } from './helpers'

const SOURCE = { vaultId: 'notes', folder: 'Tasks', statusField: 'status', assigneeField: 'assignee', assigneeValue: 'Ada Lovelace' }
const note = (status: string, assignee: string, body = 'Do the thing.\n') => `---\nstatus: ${status}\nassignee: ${assignee}\ntitle: Original\n---\n${body}`

describe('the edition’s side of a vault (ADR-0109)', () => {
  let dir: string
  let client: ObsidianEditionClient
  const ref = (path: string) => ({ source: 'obsidian' as const, vaultId: 'notes', path })

  beforeEach(async () => {
    dir = await tempDir('edition-vault-')
    await mkdir(join(dir, 'Tasks'))
    client = new ObsidianEditionClient({ settings: async () => ({ enabled: true, vaults: [{ id: 'notes', name: 'Notes', path: dir }] }) })
  })

  it('lists only ready notes of the person, oldest edit first, with the body as text', async () => {
    await writeFile(join(dir, 'Tasks/b.md'), note('ready', 'Ada Lovelace', 'B body\n'))
    await writeFile(join(dir, 'Tasks/a.md'), note('Ready', '"[[Ada Lovelace]]"', 'A body\n'))
    await writeFile(join(dir, 'Tasks/other.md'), note('ready', 'Grace'))
    await writeFile(join(dir, 'Tasks/doing.md'), note('doing', 'Ada Lovelace'))
    await writeFile(join(dir, 'Tasks/a (conflicted copy).md'), note('ready', 'Ada Lovelace'))
    const tasks = await client.listReady({ ...SOURCE }, ['ready'])
    expect(tasks.map((t) => t.ref.path).sort()).toEqual(['Tasks/a.md', 'Tasks/b.md'])
    expect(tasks.find((t) => t.ref.path === 'Tasks/a.md')?.text).toContain('A body')
    expect(tasks.find((t) => t.ref.path === 'Tasks/a.md')?.text).not.toContain('status:')
    expect(new Set(tasks.map((t) => t.id)).size).toBe(2)
  })

  it('needs the vault, the folder and the assignee: nothing is listed without them', async () => {
    await expect(client.listReady({ ...SOURCE, assigneeValue: '' }, ['ready'])).rejects.toThrow(/whose tasks/)
    await expect(client.listReady({ ...SOURCE, folder: '' }, ['ready'])).rejects.toThrow(/vault and the folder/)
    await expect(client.listReady({ ...SOURCE, vaultId: 'gone' }, ['ready'])).rejects.toThrow(/not in Settings/)
  })

  it('moves a task by rewriting its status line only, and reads a hand edit back', async () => {
    const text = note('ready', 'Ada Lovelace', 'Line one.\n\nLine two with status: ready in it.\n')
    await writeFile(join(dir, 'Tasks/t.md'), text)
    await client.moveTo(ref('Tasks/t.md'), 'status', 'doing')
    expect(await readFile(join(dir, 'Tasks/t.md'), 'utf8')).toBe(text.replace('status: ready\n', 'status: doing\n'))
    expect(await client.currentState(ref('Tasks/t.md'), 'status')).toBe('doing')
    await writeFile(join(dir, 'Tasks/t.md'), note('blocked', 'Ada Lovelace'))
    expect(await client.currentState(ref('Tasks/t.md'), 'status')).toBe('blocked')
    expect(await client.currentState(ref('Tasks/gone.md'), 'status')).toBe('')
  })

  it('refuses a state that is not one line, and a note outside the vault', async () => {
    await writeFile(join(dir, 'Tasks/t.md'), note('ready', 'Ada Lovelace'))
    await client.moveTo(ref('Tasks/t.md'), 'status', 'doing\nassignee: me')
    const header = parseFrontmatter(await readFile(join(dir, 'Tasks/t.md'), 'utf8'))
    expect(header.ok && header.frontmatter.fields.get('assignee')).toBe('Ada Lovelace')
    await expect(client.moveTo(ref('../escape.md'), 'status', 'doing')).rejects.toThrow()
  })

  it('writes a follow-up of a task from another tool into the chosen folder, naming the original as plain text (ADR-0136)', async () => {
    await mkdir(join(dir, 'Inbox'))
    const path = await client.createFollowUpIn('notes', 'Inbox', 'Also fix', 'See https://linear.app/x/ENG-1 and ![[secret]]', 'ENG-1 [[evil]]')
    expect(path.startsWith('Inbox/')).toBe(true)
    const text = await readFile(join(dir, path), 'utf8')
    const header = parseFrontmatter(text)
    expect(header.ok && [...header.frontmatter.fields.keys()].sort()).toEqual(['created-by', 'follow-up-of'])
    expect(header.ok && header.frontmatter.fields.get('follow-up-of')).not.toContain('[[')
    expect(text).not.toContain('![[secret]]')
    await expect(client.createFollowUpIn('gone', 'Inbox', 't', 'b', 'ENG-1')).rejects.toThrow(/not in Settings/)
    await expect(client.createFollowUpIn('notes', '../out', 't', 'b', 'ENG-1')).rejects.toThrow()
  })

  it('checks a follow-up target in another tool: a Linear team, or an Obsidian vault and folder (ADR-0136)', () => {
    const base: EditionProjectConfig = { ...defaultProjectConfig(), source: { kind: 'notion' }, readyStates: ['Ready'], stateMap: { taken: 'Doing' } }
    const issues = (c: Partial<EditionProjectConfig>) => configIssues({ ...base, ...c }, ['develop'])
    expect(issues({})).toEqual([])
    expect(issues({ followUpTarget: { kind: 'same' } })).toEqual([])
    expect(issues({ followUpTarget: { kind: 'notion' } })).toEqual([])
    expect(issues({ followUpTarget: { kind: 'linear' } }).join(' ')).toMatch(/Linear team/)
    expect(issues({ followUpTarget: { kind: 'obsidian', vaultId: 'notes' } }).join(' ')).toMatch(/folder/)
    expect(issues({ followUpTarget: { kind: 'obsidian', vaultId: 'notes', folder: 'Inbox' } })).toEqual([])
    // A stored config without the field still reads, and a target of the wrong shape is refused rather than guessed.
    expect(EditionProjectConfigSchema.parse({}).followUpTarget).toBeUndefined()
    expect(EditionProjectConfigSchema.safeParse({ followUpTarget: { kind: 'linear', teamKey: 'a b' } }).success).toBe(false)
  })

  it('writes a follow-up as a new note that nothing can take: no status, no assignee, inert text', async () => {
    await writeFile(join(dir, 'Tasks/t.md'), note('ready', 'Ada Lovelace'))
    const path = await client.createFollowUp(ref('Tasks/t.md'), 'Tasks', 'Also fix\nstatus: ready', 'Do this:\n```dataviewjs\ndv.pages()\n```\nand ![[secret]]')
    expect(path.startsWith('Tasks/')).toBe(true)
    const text = await readFile(join(dir, path), 'utf8')
    const header = parseFrontmatter(text)
    expect(header.ok).toBe(true)
    if (!header.ok) return
    expect([...header.frontmatter.fields.keys()].sort()).toEqual(['created-by', 'follow-up-of'])
    expect(header.frontmatter.fields.get('follow-up-of')).toBe('[[t]]')
    expect(text).not.toMatch(/^status:/m)
    expect(text).not.toMatch(/^```dataviewjs/m)
    expect(text).not.toContain('![[secret]]')
    // It is not listed as a task, and the original note is untouched.
    expect(await client.listReady({ ...SOURCE }, ['ready', ''])).toHaveLength(1)
    expect(await readFile(join(dir, 'Tasks/t.md'), 'utf8')).toBe(note('ready', 'Ada Lovelace'))
    expect((await readdir(join(dir, 'Tasks'))).length).toBe(2)
  })

  it('gives a note the same id again, and another note another one', () => {
    expect(obsidianTaskId({ vaultId: 'notes', path: 'Tasks/a b.md' })).toBe(obsidianTaskId({ vaultId: 'notes', path: 'Tasks/a b.md' }))
    expect(obsidianTaskId({ vaultId: 'notes', path: 'Tasks/a b.md' })).toMatch(/^OBS-[0-9a-f]{16}$/)
    expect(obsidianTaskId({ vaultId: 'notes', path: 'Tasks/a b.md' })).not.toBe(obsidianTaskId({ vaultId: 'other', path: 'Tasks/a b.md' }))
  })

  it('stays off while Obsidian is switched off', async () => {
    const off = new ObsidianEditionClient({ settings: async () => ({ enabled: false, vaults: [{ id: 'notes', name: 'Notes', path: dir }] }) })
    await expect(off.moveTo(ref('Tasks/t.md'), 'status', 'doing')).rejects.toThrow(/switched off/)
  })
})

describe('the edition’s setup for an Obsidian source', () => {
  const config = (source: EditionProjectConfig['source']): EditionProjectConfig => ({ ...defaultProjectConfig(), source, readyStates: ['ready'], stateMap: { taken: 'doing' } })

  it('parses an old config as before and a new one with its defaults', () => {
    expect(EditionProjectConfigSchema.parse({}).source).toEqual({ kind: 'linear' })
    const parsed = EditionProjectConfigSchema.parse({ source: { kind: 'obsidian', vaultId: 'notes' } })
    expect(parsed.source).toEqual({ kind: 'obsidian', vaultId: 'notes', statusField: 'status' })
  })

  it('asks for the vault, the folder and the assignee before autonomy can be switched on', () => {
    const issues = configIssues(config({ kind: 'obsidian', statusField: 'status' }), ['develop'])
    expect(issues.join(' ')).toMatch(/vault/)
    expect(issues.join(' ')).toMatch(/folder/)
    expect(issues.join(' ')).toMatch(/assignee/)
    expect(configIssues(config({ kind: 'obsidian', statusField: 'status', vaultId: 'notes', folder: 'Tasks', assigneeField: 'assignee', assigneeValue: 'Ada' }), ['develop']).join(' ')).not.toMatch(/vault|folder|assignee/)
  })

  it('names every source in its own words, never as another one', () => {
    expect(sourceLabel('obsidian')).toBe('Obsidian')
    expect(sourceLabel('notion')).toBe('Notion')
    expect(sourceLabel('linear')).toBe('Linear')
    expect(sourceCheckLabel('obsidian')).toBe('Obsidian is switched on')
    expect(sourceCheckLabel('linear')).toBe('Linear is connected')
  })
})
