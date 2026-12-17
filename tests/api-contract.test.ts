import { describe, expect, it, vi } from 'vitest'
import type { FactoryApi } from '../src/shared/api'
import { FACTORY_FIELD_POLICY } from '../src/shared/factory-portability'
import { FactorySchema, SCHEMA_VERSION, WORKFLOW_FORMAT, newId, type Run } from '../src/shared/domain'
import { inertBlock } from '../src/shared/follow-ups'
import { GH_TOKEN, connect, fakeGithub, fakeModel, harness } from './service-harness'
import { tempDir, testProject } from './helpers'

// The mock uses `window.setTimeout` for latency; the node test environment has no window.
vi.stubGlobal('window', { setTimeout: globalThis.setTimeout.bind(globalThis), clearTimeout: globalThis.clearTimeout.bind(globalThis), location: { search: '?fresh=1' } })
const { createMockApi } = await import('../src/renderer/src/api/mock')

type Api = Pick<FactoryApi, 'factories' | 'projects' | 'spend' | 'skills' | 'planner' | 'settings' | 'app' | 'templates'>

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

  describe('following a template’s versions (ADR-0149)', () => {
    it('offers a newer version, applies it only when asked and for the version seen, and keeps the factory’s own switches', async () => {
      const api = await make()
      const projectId = await projectIn(api)
      const shipped = (await api.templates.list()).find((t) => !t.custom && t.steps.length > 0)
      if (!shipped) throw new Error('no shipped template')
      const made = await api.factories.createFromTemplate(shipped.id, 'Mine', projectId)
      expect(made.templateVersion).toBe(1)
      expect(await api.factories.templateUpdate(made.id)).toBeNull()
      const mine = await api.factories.save({ ...made, trustCommands: true, budget: { maxTokens: 1234 } })

      const extra = { ...mine.steps[0]!, id: 'new-check', title: 'New check', prompt: 'Check it again.' }
      const edited = await api.templates.saveFromShape({ ...mine, steps: [...mine.steps, extra] }, { mode: 'update', id: shipped.id })
      expect(edited.version).toBe(2)

      const update = await api.factories.templateUpdate(mine.id)
      expect(update).toMatchObject({ from: 1, to: 2, added: ['New check'], removed: [] })
      await expect(api.factories.applyTemplateUpdate(mine.id, 3)).rejects.toThrow(/changed again/)
      const updated = await api.factories.applyTemplateUpdate(mine.id, 2)
      expect(updated.steps.map((s) => s.title)).toContain('New check')
      expect(updated).toMatchObject({ templateVersion: 2, trustCommands: true, budget: { maxTokens: 1234 }, projectId })
      expect(await api.factories.templateUpdate(mine.id)).toBeNull()
      await expect(api.factories.applyTemplateUpdate(mine.id, 2)).rejects.toThrow(/already has that version/)
    })

    it('keeps a factory’s roles in a template it is saved as, and in factories made from it (ADR-0146)', async () => {
      const api = await make()
      const projectId = await projectIn(api)
      const shipped = (await api.templates.list()).find((t) => !t.custom && t.steps.length > 0)
      if (!shipped) throw new Error('no shipped template')
      const made = await api.factories.createFromTemplate(shipped.id, 'With roles', projectId)
      const first = made.steps[0]!
      const withRole = await api.factories.save({ ...made, roles: [{ id: 'reviewer', title: 'Reviewer', system: 'Be strict.' }], steps: [{ ...first, roleId: 'reviewer' }, ...made.steps.slice(1)] })
      const template = await api.templates.saveFromFactory(withRole.id, { name: 'Roles kept' })
      expect(template.roles).toEqual([{ id: 'reviewer', title: 'Reviewer', system: 'Be strict.' }])
      const again = await api.factories.createFromTemplate(template.id, 'From roles', projectId)
      expect(again.roles?.[0]).toMatchObject({ id: 'reviewer', system: 'Be strict.' })
      expect(again.steps[0]?.roleId).toBe('reviewer')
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

  describe('the other app (ADR-0111)', () => {
    it('names it and says whether it is installed, and takes nothing from the window', async () => {
      const api = await make()
      const other = await api.app.sibling()
      expect(other).toEqual({ name: expect.stringContaining('Forgeloop'), installed: expect.any(Boolean) })
      expect(api.app.sibling.length).toBe(0)
      expect(api.app.openSibling.length).toBe(0)
      expect(api.app.openSiblingDownload.length).toBe(0)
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

  describe('Obsidian vaults (ADR-0109)', () => {
    const setVaults = async (api: Api, vaults: Array<{ id: string; name: string; path: string; publishFolder?: string; inboxFolder?: string; readyValues?: string[] }>) => {
      const base = (await api.settings.get()).integrations
      return api.settings.set({ integrations: { ...base, obsidian: { enabled: true, vaults } } })
    }

    it('refuses the same vault lists and stores the same tidy one', async () => {
      const api = await make()
      await expect(setVaults(api, [{ id: 'a', name: 'A', path: 'relative/notes' }])).rejects.toThrow(/full path/)
      await expect(setVaults(api, [{ id: 'a', name: 'A', path: '/x' }, { id: 'a', name: 'B', path: '/y' }])).rejects.toThrow(/id "a"/)
      await expect(setVaults(api, [{ id: 'a', name: 'A', path: '/x' }, { id: 'b', name: 'B', path: '/x/' }])).rejects.toThrow(/added twice/)
      await expect(setVaults(api, [{ id: 'a', name: 'A', path: '/x', inboxFolder: '../up' }])).rejects.toThrow(/inbox folder of "A"/i)
      await expect(setVaults(api, [{ id: 'a', name: 'A', path: '/x', publishFolder: '.obsidian' }])).rejects.toThrow(/Hidden folders/)
      const saved = await setVaults(api, [{ id: 'a', name: ' A ', path: '/x/', publishFolder: 'Notes/', readyValues: [' ready ', 'Ready', ''] }])
      expect(saved.integrations.obsidian).toEqual({ enabled: true, vaults: [{ id: 'a', name: 'A', path: '/x', publishFolder: 'Notes', readyValues: ['ready'] }] })
    })

    it('lets a project pick only a listed vault, and keeps one that was removed later', async () => {
      const api = await make()
      await setVaults(api, [{ id: 'notes', name: 'Notes', path: '/x' }])
      const projectId = await projectIn(api)
      const project = (await api.projects.get(projectId))!
      await expect(api.projects.save({ ...project, obsidianVaultId: 'nope' })).rejects.toThrow(/not in Settings/)
      expect((await api.projects.save({ ...project, obsidianVaultId: 'notes' })).obsidianVaultId).toBe('notes')
      await setVaults(api, [])
      expect((await api.projects.save({ ...(await api.projects.get(projectId))!, name: 'Renamed' })).obsidianVaultId).toBe('notes')
    })
  })
})

describe('opening the other app from the services (ADR-0111)', () => {
  const fake = (installed: boolean, openError?: Error) => {
    const calls = { open: 0, download: 0 }
    return {
      calls,
      launcher: {
        name: 'Forgeloop Autopilot',
        locate: async () => installed,
        open: async () => {
          calls.open++
          if (openError) throw openError
        },
        openDownload: async () => void calls.download++
      }
    }
  }

  it('reports it as missing when the host knows no other app', async () => {
    const h = await harness()
    expect((await h.api.app.sibling()).installed).toBe(false)
    await expect(h.api.app.openSibling()).rejects.toThrow(/not installed/)
    await expect(h.api.app.openSiblingDownload()).rejects.toThrow()
  })

  it('opens it when it is installed, and never starts anything when it is not', async () => {
    const h = await harness()
    const present = fake(true)
    h.host.sibling = present.launcher
    expect(await h.api.app.sibling()).toEqual({ name: 'Forgeloop Autopilot', installed: true })
    await h.api.app.openSibling()
    expect(present.calls.open).toBe(1)
    const absent = fake(false)
    h.host.sibling = absent.launcher
    expect((await h.api.app.sibling()).installed).toBe(false)
    await expect(h.api.app.openSibling()).rejects.toThrow(/not installed/)
    expect(absent.calls.open).toBe(0)
    await h.api.app.openSiblingDownload()
    expect(absent.calls.download).toBe(1)
  })

  it('turns a launcher failure into a retryable message that names the app', async () => {
    const h = await harness()
    h.host.sibling = fake(true, new Error('spawn EACCES')).launcher
    await expect(h.api.app.openSibling()).rejects.toMatchObject({ message: expect.stringContaining('Forgeloop Autopilot could not be started'), retryable: true })
  })

  it('treats a lookup that throws as not installed', async () => {
    const h = await harness()
    h.host.sibling = { ...fake(true).launcher, locate: async () => Promise.reject(new Error('boom')) }
    expect((await h.api.app.sibling()).installed).toBe(false)
  })
})

describe('the policy table', () => {
  it('names every field the scenarios above rely on', () => {
    for (const key of ['trustCommands', 'allowUserSkills', 'commandAccess', 'unattendedCommandAccess', 'schedule', 'archivedAt', 'projectId', 'pinned'] as const) expect(FACTORY_FIELD_POLICY[key]).toBeDefined()
  })
})


/* ------------------------- follow-ups the model proposes (ADR-0084) ------------------------- */

const FOLLOW_UP_ANSWER = `Done.\n\`\`\`followups\n${JSON.stringify([
  { title: 'Cover the limiter edge case', detail: 'See #12, ask @maintainers', reason: 'A separate change' },
  { title: 'Rename the helper', detail: '' }
])}\n\`\`\``

type FollowUpApi = Pick<FactoryApi, 'runs' | 'integrations' | 'factories' | 'projects' | 'failures' | 'memory'>

interface FollowUpSide {
  api: FollowUpApi
  /** Resolves once the run has ended. */
  finish(runId: string): Promise<unknown>
}

const followUpAdapters: Record<string, () => Promise<FollowUpSide>> = {
  core: async () => {
    const gh = await fakeGithub()
    const model = await fakeModel(() => FOLLOW_UP_ANSWER)
    const h = await harness()
    await connect(h, { github: gh.url })
    const ollama = (await h.api.providers.list()).find((p) => p.id === 'ollama')!
    await h.api.providers.save({ ...ollama, baseUrl: model.url, enabled: true, defaultModel: 'local' })
    return { api: h.api, finish: (id) => h.finished(id) }
  },
  mock: async () => {
    const api = createMockApi()
    const base = (await api.settings.get()).integrations
    await api.settings.set({ integrations: { ...base, github: { ...base.github, enabled: true } } })
    await api.integrations.setSecret('github', GH_TOKEN)
    const ended = new Set<string>()
    const waiting = new Map<string, () => void>()
    api.onRunEvent((e) => {
      if (e.type !== 'run.finished') return
      ended.add(e.runId)
      waiting.get(e.runId)?.()
    })
    return { api, finish: (id) => (ended.has(id) ? Promise.resolve() : new Promise<void>((resolve) => waiting.set(id, resolve))) }
  }
}

describe.each(Object.keys(followUpAdapters))('follow-ups: %s adapter', (adapter) => {
  async function finishedRun() {
    const { api, finish } = await (followUpAdapters[adapter] as () => Promise<FollowUpSide>)()
    const projectId = await testProject(api)
    const save = (name: string, project: string) =>
      api.factories.save(
        FactorySchema.parse({
          id: newId('fac'), name, projectId: project, providerId: 'ollama', createdAt: 1, updatedAt: 1,
          steps: [{ id: 'work', title: 'Work', kind: 'custom', prompt: 'do {{input}}', system: '', gate: 'none', remember: false, disabled: false, reportFollowUps: true }]
        })
      )
    const factory = await save('Worker', projectId)
    const elsewhere = await save('Elsewhere', await testProject(api, await tempDir('aif-other-')))
    const { runId } = await api.runs.start({ factoryId: factory.id, input: 'limit the API' })
    await finish(runId)
    const source = (await api.runs.get(runId)) as Run
    return { api, finish, factory, elsewhere, runId, source }
  }
  const openCount = async (api: FollowUpApi, runId: string) => (await api.runs.list({ openFollowUps: true })).find((r) => r.id === runId)?.openFollowUps

  it('records them on the step, keeps the block out of the output and counts the open ones', async () => {
    const { api, runId, source } = await finishedRun()
    const items = source.stepRuns[0]?.followUps
    expect(items?.map((f) => f.id)).toEqual(['fu1', 'fu2'])
    expect(items?.every((f) => f.title.length > 0 && f.dismissedAt === undefined && f.startedRunId === undefined)).toBe(true)
    expect(source.stepRuns[0]?.output).not.toContain('followups')
    expect(await openCount(api, runId)).toBe(2)
    expect(((await api.runs.events(runId)).filter((e) => e.type === 'step.follow-ups'))).toHaveLength(1)
  })

  it('starts a run from one, once, and only from a factory of the same project', async () => {
    const { api, finish, factory, elsewhere, runId } = await finishedRun()
    await expect(api.runs.start({ factoryId: elsewhere.id, input: 'x', followUpOf: { runId, followUpId: 'fu1' } })).rejects.toThrow(/another project/i)
    await expect(api.runs.start({ factoryId: factory.id, input: 'x', followUpOf: { runId, followUpId: 'fu9' } })).rejects.toThrow(/follow-up/i)
    const { runId: next } = await api.runs.start({ factoryId: factory.id, input: 'Cover the limiter edge case', followUpOf: { runId, followUpId: 'fu1' } })
    await finish(next)
    expect((await api.runs.get(next))?.followUpOf).toEqual({ runId, followUpId: 'fu1' })
    expect((await api.runs.get(runId))?.stepRuns[0]?.followUps?.find((f) => f.id === 'fu1')?.startedRunId).toBe(next)
    expect(await openCount(api, runId)).toBe(1)
    expect((await api.runs.events(runId)).filter((e) => e.type === 'follow-up.started')).toMatchObject([{ followUpId: 'fu1', startedRunId: next }])
    await expect(api.runs.start({ factoryId: factory.id, input: 'again', followUpOf: { runId, followUpId: 'fu1' } })).rejects.toThrow(/already/i)
    await expect(api.runs.dismissFollowUp(runId, 'fu1')).rejects.toThrow(/already/i)
  })

  it('dismisses one: it leaves the open list, stays on the run and cannot start a run', async () => {
    const { api, factory, runId } = await finishedRun()
    await api.runs.dismissFollowUp(runId, 'fu2')
    await api.runs.dismissFollowUp(runId, 'fu2')
    expect(await openCount(api, runId)).toBe(1)
    expect((await api.runs.get(runId))?.stepRuns[0]?.followUps?.find((f) => f.id === 'fu2')?.dismissedAt).toBeTypeOf('number')
    expect((await api.runs.events(runId)).filter((e) => e.type === 'follow-up.dismissed')).toHaveLength(1)
    await expect(api.runs.start({ factoryId: factory.id, input: 'x', followUpOf: { runId, followUpId: 'fu2' } })).rejects.toThrow(/dismissed/i)
    await expect(api.runs.dismissFollowUp(runId, 'fu9')).rejects.toThrow(/follow-up/i)
    await api.runs.dismissFollowUp(runId, 'fu1')
    expect(await openCount(api, runId)).toBeUndefined()
  })

  it('previews an issue made from the stored run, with the model’s words kept inert', async () => {
    const { api, runId, source } = await finishedRun()
    const first = source.stepRuns[0]!.followUps![0]!
    const target = { kind: 'github-issue', repo: 'acme/api', followUpId: 'fu1' } as const
    const preview = await api.integrations.previewPublish({ runId, target })
    expect(preview).toMatchObject({ destination: 'acme/api · new issue', title: first.title })
    if (first.detail) expect(preview.body).toContain(inertBlock(first.detail))
    expect(preview.body).toContain(`run ${runId}`)
    await expect(api.integrations.previewPublish({ runId, target: { ...target, repo: '../x' } })).rejects.toThrow(/not a valid GitHub/)
    await expect(api.integrations.previewPublish({ runId, target: { ...target, followUpId: 'fu9' } })).rejects.toThrow(/follow-up/i)
    await api.runs.dismissFollowUp(runId, 'fu2')
    await expect(api.integrations.previewPublish({ runId, target: { ...target, followUpId: 'fu2' } })).rejects.toThrow(/dismissed/i)
  })
})

describe.each(Object.keys(followUpAdapters))('failure ledger: %s adapter', (adapter) => {
  async function failedRuns(times: number) {
    const { api, finish } = await (followUpAdapters[adapter] as () => Promise<FollowUpSide>)()
    const projectId = await testProject(api)
    const factory = await api.factories.save(
      FactorySchema.parse({
        id: newId('fac'), name: 'Idle', projectId, providerId: 'ollama', createdAt: 1, updatedAt: 1,
        steps: [{ id: 'work', title: 'Work', kind: 'custom', prompt: 'do {{input}}', system: '', gate: 'none', remember: false, disabled: true }]
      })
    )
    for (let i = 0; i < times; i++) {
      const { runId } = await api.runs.start({ factoryId: factory.id, input: `try ${i}` })
      await finish(runId)
    }
    return { api, factory, projectId }
  }

  it('keeps a failed run with the engine’s own message, scrubbed, and nothing for a person to approve', async () => {
    const { api, factory } = await failedRuns(1)
    const rows = await api.failures.list({ factoryId: factory.id })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ kind: 'step-failed', factoryId: factory.id, message: expect.stringContaining('no enabled steps') })
    expect(await api.failures.patterns()).toEqual([])
  })

  it('proposes a note only after the same failure repeated, and saves one project note on a press', async () => {
    const { api, projectId } = await failedRuns(3)
    const [pattern] = await api.failures.patterns({ projectId })
    expect(pattern?.runs).toHaveLength(3)
    expect(await api.memory.list(`project:${projectId}`)).toHaveLength(0)
    const entry = await api.failures.proposeNote(pattern!.signature, projectId)
    expect(entry.scope).toBe(`project:${projectId}`)
    expect(await api.memory.list(`project:${projectId}`)).toHaveLength(1)
    expect(await api.failures.patterns({ projectId })).toEqual([])
  })

  it('lets a person close a failure', async () => {
    const { api } = await failedRuns(1)
    const [row] = await api.failures.list()
    const closed = await api.failures.resolve(row!.id, 'Enabled a step')
    expect(closed.resolution).toMatchObject({ by: 'person', note: 'Enabled a step' })
    await expect(api.failures.resolve('fail_missing', '')).rejects.toThrow()
  })
})
