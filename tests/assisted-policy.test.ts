import { describe, expect, it } from 'vitest'
import { writeFile, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { AUTONOMY_PRESETS, assistedPolicy, autonomousPolicy, guardedPolicy, supervisedPolicy } from '../src/shared/autonomy-helpers'
import type { AutonomyPolicy } from '../src/shared/domain'
import { harness } from './service-harness'
import { testProject } from './helpers'

describe('assistedPolicy (ADR-0110)', () => {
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

  it('fills a partial policy from the bridge before clamping it, for a factory and for the default', async () => {
    const h = await harness({ autonomy: 'assisted' })
    const projectId = await testProject(h.api)
    const base = await h.api.factories.createFromTemplate('pr-description', undefined, projectId)
    // Only what the UI chose: no permissions, files, terminals, budget or unattended sections.
    const partial = { preset: 'autonomous', gates: { steps: 'auto-when-checks-pass', checks: ['npm test'], pullRequest: 'auto-when-checks-pass', push: 'ask' } } as unknown as AutonomyPolicy
    const saved = await h.api.factories.save({ ...base, autonomy: partial })
    expect(saved.autonomy?.gates).toEqual({ steps: 'as-configured', checks: [], pullRequest: 'always', push: 'ask' })
    expect(saved.autonomy?.files.writes).toBe('direct')
    expect((await h.api.settings.set({ autonomy: partial })).autonomy?.gates.steps).toBe('as-configured')
  })

  it('still refuses a policy that does not parse', async () => {
    const h = await harness({ autonomy: 'assisted' })
    const projectId = await testProject(h.api)
    const base = await h.api.factories.createFromTemplate('pr-description', undefined, projectId)
    const broken = { gates: { steps: 'whenever' } } as unknown as AutonomyPolicy
    await expect(h.api.factories.save({ ...base, autonomy: broken })).rejects.toThrow()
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

describe('a run in the assisted app (ADR-0110)', () => {
  it('freezes a clamped policy even when an autonomous one was stored before', async () => {
    const { createServer } = await import('node:http')
    const server = createServer((req, res) => {
      req.on('data', () => undefined)
      req.on('end', () => {
        res.writeHead(200)
        res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\ndata: [DONE]\n\n`)
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    try {
      const { StepSchema } = await import('../src/shared/domain')
      const h = await harness({ autonomy: 'assisted' })
      const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`
      await h.api.providers.save({ ...(await h.api.providers.list()).find((p) => p.id === 'ollama')!, baseUrl: url, enabled: true, defaultModel: 'local' })
      const projectId = await testProject(h.api)
      const base = await h.api.factories.createFromTemplate('pr-description', undefined, projectId)
      const saved = await h.api.factories.save({ ...base, providerId: 'ollama', steps: [StepSchema.parse({ id: 'a', title: 'a', kind: 'custom', prompt: 'a' })] })
      // An older version stored an autonomous policy on the factory file: write it behind the service's back.
      const file = join(h.dataDir, 'factories', `${saved.id}.json`)
      const raw = JSON.parse(await readFile(file, 'utf8'))
      await writeFile(file, JSON.stringify({ ...raw, autonomy: autonomousPolicy() }))
      const { runId } = await h.api.runs.start({ factoryId: saved.id, input: 'task' })
      await h.finished(runId)
      const run = await h.api.runs.get(runId)
      expect(run?.autonomy?.gates).toMatchObject({ steps: 'as-configured', pullRequest: 'always', push: 'ask' })
    } finally {
      server.closeAllConnections()
      server.close()
    }
  })
})
