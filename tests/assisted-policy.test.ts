import { describe, expect, it } from 'vitest'
import { writeFile, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { AUTONOMY_PRESETS, assistedPolicy, autonomousPolicy, guardedPolicy, supervisedPolicy } from '../src/shared/autonomy-helpers'
import { harness } from './service-harness'
import { testProject } from './helpers'

describe('assistedPolicy (ADR-0109)', () => {
  it('puts every automatic approval back to asking', () => {
    const wild = { ...autonomousPolicy(), gates: { steps: 'skip' as const, checks: ['npm test'], pullRequest: 'off' as const, push: 'auto' as const }, unattended: { whenNobody: 'wait' as const } }
    const p = assistedPolicy(wild)
    expect(p.gates).toEqual({ steps: 'as-configured', checks: [], pullRequest: 'always', push: 'ask' })
    expect(p.permissions).toMatchObject({ unmatched: 'ask', network: 'ask' })
    expect(p.files.writes).toBe('overlay-gate')
    expect(p.unattended.whenNobody).toBe('deny')
    expect(p.preset).not.toBe('autonomous')
  })

  it('leaves supervised and guarded as they are and is idempotent', () => {
    expect(assistedPolicy(supervisedPolicy())).toEqual(supervisedPolicy())
    expect(assistedPolicy(guardedPolicy())).toEqual(guardedPolicy())
    const once = assistedPolicy(autonomousPolicy())
    expect(assistedPolicy(once)).toEqual(once)
  })

  it('keeps the presets the autonomous edition builds on', () => {
    expect(AUTONOMY_PRESETS.autonomous().gates.steps).toBe('auto-when-checks-pass')
  })
})

describe('assisted services', () => {
  it('stores a clamped default and factory policy, and the edition mode leaves them alone', async () => {
    const assisted = await harness({ autonomy: 'assisted' })
    expect((await assisted.api.settings.set({ autonomy: autonomousPolicy() })).autonomy?.gates.pullRequest).toBe('always')
    const open = await harness()
    expect((await open.api.settings.set({ autonomy: autonomousPolicy() })).autonomy?.gates.pullRequest).toBe('auto-when-checks-pass')
  })

  it('forgets autopilot.json and the project field on start', async () => {
    const h = await harness({ autonomy: 'assisted' })
    const projectId = await testProject(h.api)
    await writeFile(join(h.dataDir, 'autopilot.json'), '{}')
    const file = join(h.dataDir, 'projects', `${projectId}.json`)
    const raw = JSON.parse(await readFile(file, 'utf8'))
    await writeFile(file, JSON.stringify({ ...raw, autopilot: { enabled: true, source: 'notion', intervalMinutes: 30 } }))
    await h.api.init()
    expect(await stat(join(h.dataDir, 'autopilot.json')).then(() => true, () => false)).toBe(false)
    expect(JSON.parse(await readFile(file, 'utf8')).autopilot).toBeUndefined()
  })
})
