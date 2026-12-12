import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AutopilotStore } from '../src/core/autopilot/store'
import { autopilotRequestId, createAutopilotService } from '../src/core/autopilot/service'
import { describeVault, listAssignedNotes } from '../src/core/integrations/obsidian-work'
import { AUTOPILOT_TASK_INPUT, autopilotIssues, normalizeAssignee, obsidianFilterProblem, type ObsidianIntakeFilter } from '../src/shared/autopilot-helpers'
import type { Factory, ObsidianSettings, Project, Run } from '../src/shared/domain'
import { projectWith, readyFactory } from './autopilot-fixtures'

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

  it('never reports a vault that is not the project’s own or is gone', () => {
    const base = { workFactory: undefined, fixFactoryId: undefined, fixFactory: undefined, projectId: 'p', github, intake: undefined, source: 'obsidian' as const }
    const ok = autopilotIssues({ ...base, obsidian: { filter: filter(), enabled: true, vaultIds: ['notes'], projectVaultId: 'notes' } })
    expect(ok.some((i) => /vault|Obsidian|filter/i.test(i))).toBe(false)
    expect(autopilotIssues({ ...base, obsidian: { filter: filter(), enabled: true, vaultIds: ['notes'], projectVaultId: 'other' } }).join(' ')).toMatch(/not the vault chosen for this project/)
    expect(autopilotIssues({ ...base, obsidian: { filter: filter(), enabled: true, vaultIds: [], projectVaultId: 'notes' } }).join(' ')).toMatch(/not in Settings/)
    expect(autopilotIssues({ ...base, obsidian: { filter: filter(), enabled: false, vaultIds: ['notes'], projectVaultId: 'notes' } }).join(' ')).toMatch(/switched off/)
  })

  describe('through the service', () => {
    let projects: Map<string, Project>
    let factories: Map<string, Factory>
    let started: { options: { factoryId: string; input: string; origin?: unknown; requestId?: string }; trigger: string }[]
    let store: AutopilotStore

    const make = () =>
      createAutopilotService({
        store,
        projects: { get: async (id) => projects.get(id) ?? null, list: async () => [...projects.values()], save: async (p) => (projects.set(p.id, p), p) },
        getFactory: async (id) => factories.get(id) ?? null,
        githubSettings: async () => github,
        source: {
          listUsers: async () => [],
          describeBoard: async () => ({ title: '', people: [], statuses: [] }),
          listAssigned: async () => [],
          obsidian: {
            vaults: async () => ({ enabled: settings.enabled, ids: settings.vaults.map((v) => v.id) }),
            describe: (id) => describeVault(settings, id),
            listAssigned: (f) => listAssignedNotes(settings, f)
          }
        },
        startRun: async (options, trigger) => {
          started.push({ options, trigger })
          return { runId: `run${started.length}` }
        },
        getRun: async () => ({ id: 'run1', status: 'running' }) as unknown as Run,
        ciWatches: async () => [],
        finishFix: async () => '',
        paused: () => false
      })

    const enabled = (over: Partial<Project> = {}, intake = filter()): Project =>
      projectWith({ obsidianVaultId: 'notes', autopilot: { enabled: true, source: 'obsidian', obsidian: { ...intake, readyValues: [...intake.readyValues] }, factoryId: 'work', intervalMinutes: 30 }, ...over })

    beforeEach(() => {
      store = new AutopilotStore(join(dir, 'autopilot.json'))
      projects = new Map([['proj', enabled()]])
      factories = new Map([['work', readyFactory('work', 'proj', 'work')], ['fix', readyFactory('fix', 'proj', 'fix')]])
      started = []
    })

    it('starts one run for the oldest note whose name has spaces, and never changes the vault', async () => {
      await note('Tasks/Write the release notes.md', header('ready', 'Ada Lovelace'))
      const bytes = await readFile(join(vaultDir, 'Tasks/Write the release notes.md'))
      const service = make()
      const status = await service.checkNow('proj')
      await service.checkNow('proj')
      expect(status.issues).toEqual([])
      expect(started).toHaveLength(1)
      expect(started[0]?.trigger).toBe('autopilot')
      expect(started[0]?.options.input).toBe(AUTOPILOT_TASK_INPUT)
      expect(started[0]?.options.origin).toEqual({ source: 'obsidian', vaultId: 'notes', path: 'Tasks/Write the release notes.md' })
      expect(started[0]?.options.requestId).toMatch(/^[\w.:#/@-]{1,100}$/)
      expect(await readFile(join(vaultDir, 'Tasks/Write the release notes.md'))).toEqual(bytes)
    })

    it('keeps the Notion key as it was and gives every other task its own key', () => {
      const a = { source: 'notion' as const, pageId: '12345678111122223333444444444444' }
      expect(autopilotRequestId('proj', a)).toBe('autopilot:proj:12345678111122223333444444444444')
      const one = autopilotRequestId('proj', { source: 'obsidian', vaultId: 'notes', path: 'Tasks/a b.md' })
      const two = autopilotRequestId('proj', { source: 'obsidian', vaultId: 'notes', path: 'Tasks/a c.md' })
      expect(one).not.toBe(two)
      expect(one).toBe(`autopilot:proj:${createHash('sha256').update('obsidian:notes:Tasks/a b.md').digest('hex').slice(0, 32)}`)
    })

    it('stops when the project’s vault is not the one of the autopilot', async () => {
      await note('Tasks/a.md', header('ready', 'Ada Lovelace'))
      projects.set('proj', enabled({ obsidianVaultId: 'other' }))
      const service = make()
      await expect(service.checkNow('proj')).resolves.toBeDefined()
      expect(started).toHaveLength(0)
      expect((await service.status('proj')).lastError).toMatch(/not the vault chosen for this project/)
    })

    it('refuses to be switched on without an assignee', async () => {
      const service = make()
      const config = projects.get('proj')!.autopilot!
      await expect(service.configure('proj', { ...config, obsidian: { ...filter(), assigneeValue: '' } })).rejects.toThrow(/not valid/)
      const { obsidian: _gone, ...without } = config
      await expect(service.configure('proj', without)).rejects.toThrow(/cannot be switched on yet. Choose the folder/)
    })

    it('lists the vault for the project’s pickers, and asks for a vault first', async () => {
      await note('Tasks/a.md', header('ready', 'Ada Lovelace'))
      const service = make()
      expect((await service.vault('proj')).folders).toEqual(['Tasks'])
      projects.set('proj', enabled({ obsidianVaultId: undefined }))
      await expect(service.vault('proj')).rejects.toThrow(/Choose a vault/)
    })
  })
})
