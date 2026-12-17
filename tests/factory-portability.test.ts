import { describe, expect, it } from 'vitest'
import { FactorySchema, type Factory } from '../src/shared/domain'
import { FACTORY_FIELD_POLICY, toImported, toPortable } from '../src/shared/factory-portability'
import { supervisedPolicy } from '../src/shared/autonomy-helpers'
import { exportFactory, importFactory } from '../src/core/portability'
import { stableFlowJson } from '../src/core/project-flows'

/** Every field of a factory set to a value that is not its default, so a field the policy forgets shows up. */
function fullFactory(): Factory {
  return FactorySchema.parse({
    id: 'fac_original',
    name: 'Everything',
    description: 'd',
    templateId: 'tpl',
    templateVersion: 2,
    providerId: 'p1',
    model: 'm1',
    modelStrategy: 'by-kind',
    modelPreset: 'saved-preset-1',
    tierModels: { strong: { providerId: 'p1', model: 'big' } },
    sessions: 'shared',
    attachScreenshots: true,
    context: { include: ['src'], exclude: ['dist'], maxBytes: 2048, includeTree: false, projectPath: '/home/me/project', disabledDefaults: ['.env', 'node_modules/'] },
    inputHint: 'hint',
    steps: [
      { id: 's1', title: 'PR', kind: 'pull-request', prompt: '', system: '', gate: 'none', remember: false, disabled: false, providerId: 'p1', pullRequest: { afterOpen: { follow: true, autoFix: true } } }
    ],
    scorers: [{ id: 'quality', name: 'Quality', rubric: 'Is it right?', labels: [{ value: 'good', score: 1 }, { value: 'bad', score: 0 }], passingScore: 0.5, sampling: 30 }],
    roles: [{ id: 'reviewer', title: 'Reviewer', system: 'Be strict.', tier: 'level-mine', providerId: 'p1', model: 'big' }],
    budget: { maxTokens: 5000 },
    trustCommands: true,
    commandAccess: { level: 'allowed', allowed: ['pnpm test'], ask: [] },
    unattendedCommandAccess: true,
    forEach: 'on',
    autonomy: { ...supervisedPolicy(), preset: 'autonomous' },
    schedule: { enabled: true, kind: 'daily', at: '09:00', input: 'go' },
    skills: ['review'],
    allowUserSkills: true,
    workspace: { mode: 'worktree', branchPattern: 'x/{run}', worktreeRoot: '/home/me/trees' },
    projectId: 'proj_1',
    task: 'the task',
    archivedAt: 123,
    createdAt: 10,
    updatedAt: 20,
    pinned: true
  })
}

describe('FACTORY_FIELD_POLICY', () => {
  it('classifies exactly the fields a factory has, so a new field cannot slip through unclassified', () => {
    expect(Object.keys(FACTORY_FIELD_POLICY).sort()).toEqual(Object.keys(FactorySchema.shape).sort())
  })

  it('has a fixture that sets every field', () => {
    const factory = fullFactory()
    for (const key of Object.keys(FactorySchema.shape)) expect(factory, key).toHaveProperty(key)
  })
})

describe('toPortable', () => {
  const factory = fullFactory()
  const portable = toPortable(factory)
  const keys = Object.keys(FACTORY_FIELD_POLICY) as (keyof Factory)[]

  it.each(keys.filter((k) => FACTORY_FIELD_POLICY[k] === 'local' && k !== 'pinned'))('drops the machine-local field %s', (key) => {
    expect(portable[key]).toBeUndefined()
  })

  it('writes the unpinned default for pin', () => {
    expect(portable.pinned).toBe(false)
  })

  it.each(keys.filter((k) => FACTORY_FIELD_POLICY[k] !== 'local' && k !== 'context' && k !== 'workspace' && k !== 'steps' && k !== 'modelPreset' && k !== 'tierModels' && k !== 'roles'))('keeps %s', (key) => {
    expect(portable[key]).toEqual(factory[key])
  })

  it('keeps roles but not a level only this machine has (ADR-0146)', () => {
    expect(portable.roles).toEqual([{ id: 'reviewer', title: 'Reviewer', system: 'Be strict.', providerId: 'p1', model: 'big' }])
  })

  it('drops the machine-specific parts of nested fields and keeps the rest', () => {
    expect(portable.context.projectPath).toBeUndefined()
    expect(portable.context.include).toEqual(['src'])
    expect(portable.workspace).toEqual({ mode: 'worktree', branchPattern: 'x/{run}', worktreeRoot: undefined })
  })

  it('keeps only a built-in preset', () => {
    expect(portable.modelPreset).toBeUndefined()
    expect(toPortable({ ...factory, modelPreset: 'balanced' }).modelPreset).toBe('balanced')
  })

  it('does not change what it was given', () => {
    expect(factory).toEqual(fullFactory())
  })

  it('is what exportFactory writes', () => {
    const written = JSON.parse(exportFactory(factory)).factory
    expect(written).toEqual(JSON.parse(JSON.stringify(portable)))
  })
})

describe('toImported', () => {
  const options = { newId: () => 'fac_new', now: 999 }
  const imported = toImported(fullFactory(), options)

  it('assigns a fresh identity and time', () => {
    expect(imported).toMatchObject({ id: 'fac_new', createdAt: 999, updatedAt: 999 })
  })

  it.each(['projectId', 'archivedAt'] as const)('clears the local field %s', (key) => {
    expect(imported[key]).toBeUndefined()
  })

  it('never trusts what the file says about trust', () => {
    expect(imported.trustCommands).toBe(false)
    expect(imported.allowUserSkills).toBe(false)
    expect(imported.unattendedCommandAccess).toBe(false)
    expect(imported.commandAccess).toMatchObject({ level: 'edits', allowed: [] })
    expect(imported.autonomy).toEqual(supervisedPolicy())
    expect(imported.schedule).toMatchObject({ enabled: false, at: '09:00' })
    expect(imported.steps[0]?.pullRequest?.afterOpen?.autoFix).toBe(false)
    expect(imported.context.disabledDefaults).toEqual(['node_modules/'])
    expect(imported.context.projectPath).toBeUndefined()
    expect(imported.workspace?.worktreeRoot).toBeUndefined()
    expect(imported.pinned).toBe(false)
  })

  it('does not let any field the table says is local or reset keep what the file said', () => {
    const original = fullFactory()
    const keys = Object.keys(FACTORY_FIELD_POLICY) as (keyof Factory)[]
    for (const key of keys.filter((k) => FACTORY_FIELD_POLICY[k] !== 'travels')) {
      expect(imported[key], key).not.toEqual(original[key])
    }
  })

  it('keeps an autonomy policy only when the user said to', () => {
    expect(toImported(fullFactory(), { ...options, keepAutonomy: true }).autonomy?.preset).toBe('autonomous')
  })

  it('drops choices that name a provider this machine does not have', () => {
    const out = toImported(fullFactory(), { ...options, knownProviderIds: new Set(['other']) })
    expect(out.providerId).toBeUndefined()
    expect(out.model).toBeUndefined()
    expect(out.steps[0]?.providerId).toBeUndefined()
    expect(out.tierModels).toBeUndefined()
  })

  it('is what importFactory does', () => {
    const viaCore = importFactory(exportFactory(fullFactory()), { knownProviderIds: new Set(['p1']) })
    const direct = toImported(JSON.parse(JSON.stringify(toPortable(fullFactory()))) as Factory, { ...options, knownProviderIds: new Set(['p1']) })
    const stable = (f: Factory) => ({ ...f, id: '', createdAt: 0, updatedAt: 0 })
    expect(stable(viaCore)).toEqual(stable(direct))
  })
})

describe('stableFlowJson (the file that is committed to a project)', () => {
  const written = JSON.parse(stableFlowJson(fullFactory())).factory as Record<string, unknown>

  it.each(['projectId', 'archivedAt', 'allowUserSkills', 'commandAccess', 'unattendedCommandAccess', 'autonomy'])('never carries %s', (key) => {
    expect(written[key]).toBeUndefined()
  })

  it('never carries a folder of this machine', () => {
    expect(JSON.stringify(written)).not.toContain('/home/me')
  })

  it('is the portable copy with the timestamps zeroed, so committing it twice gives no diff', () => {
    expect(written).toEqual(JSON.parse(JSON.stringify({ ...toPortable(fullFactory()), createdAt: 0, updatedAt: 0 })))
  })
})

describe('a flow file written before machine-local fields were left out', () => {
  it('still imports as an untrusted copy without them', () => {
    const modern = JSON.parse(stableFlowJson(fullFactory())) as { factory: Record<string, unknown> }
    const old = { ...modern, factory: { ...modern.factory, projectId: 'old_project', archivedAt: 9, allowUserSkills: true, workspace: { mode: 'worktree', worktreeRoot: '/home/me/trees' } } }
    const imported = importFactory(JSON.stringify(old))
    expect(imported).toMatchObject({ allowUserSkills: false, trustCommands: false })
    expect(imported.projectId).toBeUndefined()
    expect(imported.archivedAt).toBeUndefined()
    expect(imported.workspace?.worktreeRoot).toBeUndefined()
  })

  it('differs from what is written now only by the fields that never belonged in it', () => {
    const modern = JSON.parse(stableFlowJson(fullFactory())).factory as Record<string, unknown>
    expect(Object.keys(modern)).not.toEqual(expect.arrayContaining(['projectId', 'archivedAt', 'allowUserSkills']))
  })
})
