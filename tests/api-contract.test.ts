import { describe, expect, it, vi } from 'vitest'
import type { FactoryApi } from '../src/shared/api'
import { FACTORY_FIELD_POLICY } from '../src/shared/factory-portability'
import { SCHEMA_VERSION, WORKFLOW_FORMAT } from '../src/shared/domain'
import { harness } from './service-harness'
import { tempDir } from './helpers'

// The mock uses `window.setTimeout` for latency; the node test environment has no window.
vi.stubGlobal('window', { setTimeout: globalThis.setTimeout.bind(globalThis), clearTimeout: globalThis.clearTimeout.bind(globalThis), location: { search: '?fresh=1' } })
const { createMockApi } = await import('../src/renderer/src/api/mock')

type Api = Pick<FactoryApi, 'factories' | 'projects' | 'spend' | 'skills' | 'planner' | 'autopilot'>

/**
 * The renderer's mock (`npm run dev:ui`) and the real services are two adapters of one `FactoryApi`. The compiler
 * checks their types; this checks that they give the same answers to the same questions (ADR-0015).
 * Add a scenario here when a rule is written in both places.
 */
const adapters: Record<string, () => Promise<Api>> = {
  core: async () => (await harness()).api,
  mock: async () => createMockApi()
}

const untrustedFile = (name: string): string =>
  JSON.stringify({
    format: WORKFLOW_FORMAT,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: 1,
    factory: {
      id: 'fac_foreign',
      name,
      description: '',
      context: { include: [], exclude: [], maxBytes: 4096, includeTree: true, projectPath: '/somebody/elses/folder', disabledDefaults: ['.env', 'node_modules/'] },
      inputHint: '',
      steps: [{ id: 's1', title: 'PR', kind: 'pull-request', prompt: '', system: '', gate: 'none', remember: false, disabled: false, pullRequest: { afterOpen: { follow: true, autoFix: true } } }],
      trustCommands: true,
      commandAccess: { level: 'allowed', allowed: ['rm'], ask: [] },
      unattendedCommandAccess: true,
      forEach: 'on',
      allowUserSkills: true,
      schedule: { enabled: true, kind: 'daily', at: '09:00', input: 'go' },
      workspace: { mode: 'worktree', worktreeRoot: '/somebody/elses/trees' },
      archivedAt: 5,
      projectId: 'someone_elses_project',
      createdAt: 1,
      updatedAt: 1,
      pinned: true
    }
  })

async function projectIn(api: Api): Promise<string> {
  return (await api.projects.createFromFolder(await tempDir('aif-prj-'))).id
}

describe.each(Object.keys(adapters))('FactoryApi contract: %s adapter', (adapter) => {
  const make = adapters[adapter] as () => Promise<Api>

  describe('project autopilot (ADR-0085)', () => {
    it('is off for a new project, and a plain project save can never switch it on', async () => {
      const api = await make()
      const projectId = await projectIn(api)
      expect((await api.autopilot.status(projectId)).config.enabled).toBe(false)
      const project = (await api.projects.get(projectId))!
      const saved = await api.projects.save({ ...project, autopilot: { enabled: true, source: 'notion', intervalMinutes: 30 } })
      expect(saved.autopilot).toBeUndefined()
      expect((await api.autopilot.status(projectId)).config.enabled).toBe(false)
    })

    it('refuses to switch on without a filter and a reviewed factory, saving nothing, and says what is missing', async () => {
      const api = await make()
      const projectId = await projectIn(api)
      await expect(api.autopilot.configure(projectId, { enabled: true, source: 'notion', intervalMinutes: 30 })).rejects.toThrow(/cannot be switched on[\s\S]*Choose whose tasks[\s\S]*Choose the factory/)
      expect((await api.autopilot.status(projectId)).config.enabled).toBe(false)
    })

    it('keeps the settings of a project that is switched off, and refuses an interval under the minimum', async () => {
      const api = await make()
      const projectId = await projectIn(api)
      const status = await api.autopilot.configure(projectId, { enabled: false, source: 'notion', intervalMinutes: 45, notion: { assigneeProperty: 'Owner', assigneeUserId: 'dddddddd111122223333444444444444', statusProperty: 'Status', readyValues: ['Ready'] } })
      expect(status.config).toMatchObject({ enabled: false, intervalMinutes: 45, notion: { assigneeProperty: 'Owner' } })
      await expect(api.autopilot.configure(projectId, { enabled: false, source: 'notion', intervalMinutes: 5 })).rejects.toThrow(/not valid/)
      // A later plain save of the project keeps what was configured.
      const project = (await api.projects.get(projectId))!
      expect((await api.projects.save({ ...project, name: 'Renamed' })).autopilot?.intervalMinutes).toBe(45)
    })
  })

  describe('importing a workflow someone else wrote', () => {
    it('keeps it in the chosen project, untrusted, unscheduled and without anything of the sender’s machine', async () => {
      const api = await make()
      const projectId = await projectIn(api)
      const factory = await api.factories.importFromText(untrustedFile('Foreign'), projectId)
      expect(factory.id).not.toBe('fac_foreign')
      expect(factory.projectId).toBe(projectId)
      expect(factory).toMatchObject({ trustCommands: false, allowUserSkills: false, unattendedCommandAccess: false, pinned: false, forEach: 'inherit' })
      expect(factory.commandAccess).toMatchObject({ level: 'edits', allowed: [] })
      expect(factory.autonomy?.preset ?? 'supervised').toBe('supervised')
      expect(factory.schedule).toMatchObject({ enabled: false, at: '09:00' })
      expect(factory.archivedAt).toBeUndefined()
      expect(factory.workspace?.worktreeRoot).toBeUndefined()
      expect(factory.steps[0]?.pullRequest?.afterOpen?.autoFix).toBe(false)
      expect(factory.context.disabledDefaults ?? []).not.toContain('.env')
    })

    it('never clashes with a name already in the project', async () => {
      const api = await make()
      const projectId = await projectIn(api)
      const a = await api.factories.importFromText(untrustedFile('Same name'), projectId)
      const b = await api.factories.importFromText(untrustedFile('Same name'), projectId)
      expect(b.name).not.toBe(a.name)
    })
  })

  describe('saving', () => {
    it('refuses a factory that belongs to no project', async () => {
      const api = await make()
      const projectId = await projectIn(api)
      const made = await api.factories.importFromText(untrustedFile('Mine'), projectId)
      await expect(api.factories.save({ ...made, projectId: undefined })).rejects.toThrow()
    })

    it('refuses to move a factory to another project', async () => {
      const api = await make()
      const made = await api.factories.importFromText(untrustedFile('Mine'), await projectIn(api))
      await expect(api.factories.save({ ...made, projectId: await projectIn(api) })).rejects.toThrow()
    })
  })

  describe('version history', () => {
    it('keeps the shape before a save that changes steps, not one that only pins, and restores without raising privileges', async () => {
      const api = await make()
      const made = await api.factories.importFromText(untrustedFile('Versioned'), await projectIn(api))
      expect(await api.factories.versions(made.id)).toEqual([])

      const pinned = await api.factories.save({ ...made, pinned: true })
      expect(await api.factories.versions(made.id)).toEqual([])

      const edited = await api.factories.save({ ...pinned, steps: [], description: 'rewritten' })
      const versions = await api.factories.versions(made.id)
      expect(versions).toHaveLength(1)
      expect(versions[0]?.stepCount).toBe(1)

      // The user trusts commands after the version was kept; restoring the old steps must not undo that, nor grant more.
      const trusted = await api.factories.save({ ...edited, trustCommands: true })
      const restored = await api.factories.restoreVersion(made.id, (versions[0] as { id: string }).id)
      expect(restored.steps).toHaveLength(1)
      expect(restored.description).toBe(made.description)
      expect(restored.trustCommands).toBe(trusted.trustCommands)
      expect(restored.pinned).toBe(true)
      expect(restored.projectId).toBe(made.projectId)
    })

    it('refuses a version that does not exist', async () => {
      const api = await make()
      const made = await api.factories.importFromText(untrustedFile('Versioned'), await projectIn(api))
      await expect(api.factories.restoreVersion(made.id, '12345')).rejects.toThrow()
      await expect(api.factories.versions('fac_nope')).rejects.toThrow()
    })
  })

  describe('archiving', () => {
    it('hides a factory with a time and brings it back clean', async () => {
      const api = await make()
      const made = await api.factories.importFromText(untrustedFile('Tidy'), await projectIn(api))
      expect((await api.factories.archive(made.id, true)).archivedAt).toEqual(expect.any(Number))
      expect((await api.factories.archive(made.id, false)).archivedAt).toBeUndefined()
    })
  })

  describe('editing steps with AI', () => {
    const steps = [{ id: 'a', title: 'Plan', kind: 'plan' as const, prompt: 'Plan it' }]
    it('refuses an empty wish and a place that is not in the flow, before any model is asked', async () => {
      const { planner } = await adapters[adapter]!()
      await expect(planner.editSteps({ instruction: '   ', steps, target: { kind: 'insert', after: 0 } })).rejects.toThrow()
      await expect(planner.editSteps({ instruction: 'Add a review', steps, target: { kind: 'insert', after: 5 } })).rejects.toThrow()
      await expect(planner.editSteps({ instruction: 'Rewrite it', steps, target: { kind: 'change', index: 1 } })).rejects.toThrow()
    })
  })

  describe('the optional skill scanner', () => {
    it('is off by default, refuses a deep scan until switched on, and refuses a key that is not one', async () => {
      const { skills } = await adapters[adapter]!()
      expect(await skills.scannerStatus()).toMatchObject({ enabled: false, hasToken: false, ready: false })
      await expect(skills.deepScan({ name: 'anything', source: 'imported' })).rejects.toThrow(/switched off/)
      await expect(skills.setScannerToken('two words')).rejects.toThrow()
      const status = await skills.setScannerToken('key-123')
      expect(status.hasToken).toBe(true)
      expect(JSON.stringify(status)).not.toContain('key-123')
      expect((await skills.clearScannerToken()).hasToken).toBe(false)
    })
  })

  describe('trusting several skills at once', () => {
    it('answers once per item and refuses what it cannot find, trusting nothing it was not given', async () => {
      const { skills } = await adapters[adapter]!()
      const results = await skills.trustMany([
        { ref: { name: 'no-such-skill', source: 'imported' }, sha256: 'a'.repeat(64) },
        { ref: { name: 'also-missing', source: 'imported' }, sha256: 'b'.repeat(64) }
      ])
      expect(results.map((r) => r.ref.name)).toEqual(['no-such-skill', 'also-missing'])
      expect(results.every((r) => r.error && !r.skill)).toBe(true)
    })
  })

  describe('allowance', () => {
    it('lists the providers in use with how each is billed, and its windows in order of tightness', async () => {
      const allowance = await (await make()).spend.allowance()
      const byId = new Map(allowance.map((a) => [a.providerId, a]))
      expect(byId.get('anthropic')?.billing).toBe('metered')
      expect(byId.get('claude-cli')?.billing).toBe('subscription')
      for (const a of allowance) {
        expect(a.tightest).toEqual(a.windows.length ? expect.objectContaining({ status: expect.stringMatching(/ok|warning|blocked/) }) : undefined)
        for (const w of a.windows) expect(['five-hour', 'weekly', 'weekly-model', 'per-minute', 'daily']).toContain(w.kind)
      }
    })
  })
})

describe('the policy table', () => {
  it('names every field the scenarios above rely on', () => {
    for (const key of ['trustCommands', 'allowUserSkills', 'commandAccess', 'unattendedCommandAccess', 'schedule', 'archivedAt', 'projectId', 'pinned'] as const) expect(FACTORY_FIELD_POLICY[key]).toBeDefined()
  })
})
