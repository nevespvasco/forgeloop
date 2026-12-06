import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { RunEvent } from '../src/shared/domain'
import { createAppServices, type AppServices, type Host } from '../src/core/app-services'
import { exportFactory, importFactory } from '../src/core/portability'
import { buildMemoryBlock } from '../src/core/memory'
import { extractJsonArray, proposalToSteps } from '../src/core/planner'
import { TEMPLATES } from '../src/core/templates'
import { FactorySchema } from '../src/shared/domain'
import { tempDir, testProject } from './helpers'

const servers: Server[] = []
afterEach(() => servers.splice(0).forEach((s) => s.close()))

/** A fake OpenAI-compatible server that echoes a canned answer and records prompts. */
async function fakeModel(answer: (prompt: string, n: number) => string) {
  const prompts: string[] = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const payload = JSON.parse(body) as { messages: { role: string; content: string }[] }
      const prompt = payload.messages.at(-1)?.content ?? ''
      prompts.push(prompt)
      res.writeHead(200)
      const text = answer(prompt, prompts.length)
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`)
    })
  })
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, prompts }
}

async function setup() {
  const dataDir = await tempDir('aif-data-')
  const events: RunEvent[] = []
  const files = new Map<string, string>()
  const host: Host = {
    dataDir,
    cipher: { backend: async () => 'os-keychain', encrypt: async (s) => Buffer.from(`enc:${s}`), decrypt: async (b) => b.toString().replace(/^enc:/, '') },
    appVersion: '0.0.0-test',
    platform: 'linux',
    chooseSavePath: async (name) => `/virtual/${name}`,
    chooseOpenFile: async () => '/virtual/import.json',
    chooseDirectory: async () => null,
    revealInFileManager: async () => undefined,
    writeTextFile: async (p, t) => void files.set(p, t),
    readTextFile: async (p) => files.get(p) ?? '',
    publish: (e) => void events.push(e)
  }
  const api: AppServices = createAppServices(host)
  await api.init()
  const finished = (runId: string) =>
    new Promise<RunEvent>((resolve) => {
      const poll = setInterval(() => {
        const done = events.find((e) => e.runId === runId && e.type === 'run.finished')
        if (done) (clearInterval(poll), resolve(done))
      }, 5)
    })
  return { api, events, files, dataDir, host, finished }
}

describe('app services (end to end, no Electron)', () => {
  it('runs a template-based factory against a local model with a project, apply artifact, history and audit trail', async () => {
    const { api, events, finished, dataDir } = await setup()
    const project = await tempDir('aif-proj-')
    await mkdir(join(project, 'src'))
    await writeFile(join(project, 'src/a.ts'), 'export const a = 1\n')

    const model = await fakeModel((prompt) => (prompt.includes('Write a pull request') ? 'PR text' : '```ts file=src/new.ts\nexport const n = 2\n```'))
    await api.providers.save({ ...(await api.providers.list()).find((p) => p.id === 'ollama')!, baseUrl: model.url, enabled: true, defaultModel: 'local' })

    const projectId = await testProject(api, project)
    await api.projects.save({ ...(await api.projects.get(projectId))!, context: { include: ['src'], exclude: [], maxBytes: 60_000, includeTree: true } })
    const created = await api.factories.createFromTemplate('pr-description', undefined, projectId)
    const factory = await api.factories.save({
      ...created,
      providerId: 'ollama',
      steps: [
        { ...created.steps[0]!, id: 'gen', prompt: 'Generate for {{input}}\n{{files}}' },
        { ...created.steps[0]!, id: 'pr', prompt: 'Write a pull request for {{steps.gen.output}}', remember: true }
      ]
    })
    const { runId } = await api.runs.start({ factoryId: factory.id, input: 'add n' })
    const end = await finished(runId)
    expect(end).toMatchObject({ type: 'run.finished', status: 'succeeded' })

    // The prompt contained the project's files.
    expect(model.prompts[0]).toContain('### File: src/a.ts')

    const run = await api.runs.get(runId)
    expect(run?.stepRuns.map((s) => s.output)).toEqual(['```ts file=src/new.ts\nexport const n = 2\n```', 'PR text'])
    expect(run?.usage.outputTokens).toBeGreaterThan(0)

    // Artifact flow: list, then apply, then verify the file and the audit entry.
    const artifacts = await api.runs.artifacts(runId, 'gen')
    expect(artifacts).toMatchObject([{ file: 'src/new.ts', exists: false }])
    await api.runs.applyArtifact(runId, { ...artifacts[0]!, content: 'TAMPERED' }) // UI-supplied content must be ignored
    expect(await readFile(join(project, 'src/new.ts'), 'utf8')).toBe('export const n = 2\n')
    await expect(api.runs.applyArtifact(runId, { ...artifacts[0]!, file: 'src/other.ts' })).rejects.toThrow(/not proposed/)

    // Audit trail: gap-free sequence, no streaming deltas persisted.
    const audit = await api.runs.events(runId)
    expect(audit.map((e) => e.seq)).toEqual(audit.map((_, i) => i + 1))
    expect(audit.some((e) => e.type === 'step.delta')).toBe(false)
    expect(audit.map((e) => e.type)).toContain('artifact.applied')
    expect(events.filter((e) => e.type === 'step.delta').length).toBeGreaterThan(0)

    // History and memory.
    expect(await api.runs.list({ query: 'add n' })).toHaveLength(1)
    expect(await api.runs.list({ status: 'failed' })).toHaveLength(0)
    expect((await api.memory.list(factory.id))[0]?.text).toBe('PR text')

    // Secrets and project paths do not leak into exports.
    const text = await api.factories.exportToText(factory.id)
    expect(text).not.toContain(project)
    expect(text).not.toContain(dataDir)
  })

  it('pauses on a gate until resolved, and cancel stops a waiting run', async () => {
    const { api, events, finished } = await setup()
    const model = await fakeModel(() => 'out')
    await api.providers.save({ ...(await api.providers.list()).find((p) => p.id === 'ollama')!, baseUrl: model.url, enabled: true, defaultModel: 'local' })
    const f = await api.factories.createFromTemplate('pr-description', undefined, await testProject(api))
    const saved = await api.factories.save({ ...f, providerId: 'ollama', steps: [{ ...f.steps[0]!, gate: 'after' }] })

    const first = await api.runs.start({ factoryId: saved.id, input: 'x' })
    await waitFor(() => events.some((e) => e.type === 'approval.requested' && e.runId === first.runId))
    expect((await api.runs.active())[0]?.status).toBe('awaiting-approval')
    await api.runs.resolveApproval(first.runId, 'write', { action: 'approve', editedOutput: 'EDITED' })
    expect(await finished(first.runId)).toMatchObject({ status: 'succeeded' })
    expect((await api.runs.get(first.runId))?.stepRuns[0]?.output).toBe('EDITED')
    await expect(api.runs.resolveApproval(first.runId, 'write', { action: 'approve' })).rejects.toThrow(/Nothing is waiting/)

    const second = await api.runs.start({ factoryId: saved.id, input: 'y' })
    await waitFor(() => events.some((e) => e.type === 'approval.requested' && e.runId === second.runId))
    await api.runs.cancel(second.runId)
    expect(await finished(second.runId)).toMatchObject({ status: 'cancelled' })
  })

  it('stores API keys separately from config and never returns them', async () => {
    const { api, dataDir } = await setup()
    const view = await api.providers.setSecret('anthropic', '  sk-ant-secret  ')
    expect(view.hasSecret).toBe(true)
    expect(JSON.stringify(await api.providers.list())).not.toContain('sk-ant-secret')
    const stored = await readFile(join(dataDir, 'secrets.json'), 'utf8')
    expect(stored).not.toContain('sk-ant-secret') // encrypted at rest
    expect((await api.providers.clearSecret('anthropic')).hasSecret).toBe(false)
    await expect(api.providers.setSecret('nope', 'x')).rejects.toThrow(/not found/)
  })

  it('fails runs with actionable errors when no provider is usable', async () => {
    const { api, finished } = await setup()
    // This machine may have a real `claude` binary; make the test hermetic.
    const cli = (await api.providers.list()).find((p) => p.id === 'claude-cli')!
    await api.providers.save({ ...cli, enabled: false })
    const f = await api.factories.createFromTemplate('pr-description', undefined, await testProject(api))
    const { runId } = await api.runs.start({ factoryId: f.id, input: 'x' })
    const end = await finished(runId)
    expect(end).toMatchObject({ status: 'failed' })
    expect((await api.runs.get(runId))?.error).toMatch(/No AI provider is ready/)
  })

  it('marks runs interrupted by a crash as failed on the next start', async () => {
    const { api, host } = await setup()
    const f = await api.factories.createFromTemplate('pr-description', undefined, await testProject(api))
    const stuck = {
      id: 'run_stuck', factoryId: f.id, factoryName: f.name, input: 'x', status: 'running' as const, startedAt: 1,
      stepRuns: [{ path: 'a', stepId: 'a', title: 'a', kind: 'custom' as const, status: 'running' as const, output: '' }],
      usage: { inputTokens: 0, outputTokens: 0 }, factory: f
    }
    await writeFile(await ensureRunFile(host.dataDir, 'run_stuck'), JSON.stringify(stuck))
    const restarted = createAppServices(host)
    await restarted.init()
    const run = await restarted.runs.get('run_stuck')
    expect(run?.status).toBe('failed')
    expect(run?.stepRuns[0]?.status).toBe('failed')
    expect((await restarted.runs.events('run_stuck')).at(-1)?.type).toBe('run.finished')
  })

  it('manages factories, templates and settings', async () => {
    const { api } = await setup()
    expect((await api.templates.list()).length).toBe(TEMPLATES.length)
    const f = await api.factories.createFromTemplate('feature', 'My feature', await testProject(api))
    expect(f.name).toBe('My feature')
    const copy = await api.factories.duplicate(f.id)
    expect(copy.id).not.toBe(f.id)
    expect((await api.factories.list()).map((x) => x.name).sort()).toEqual(['My feature', 'My feature (copy)'])
    await api.memory.save({ scope: f.id, text: 'note', title: '', pinned: false })
    await api.factories.delete(f.id)
    expect(await api.factories.get(f.id)).toBeNull()
    expect(await api.memory.list(f.id)).toEqual([])
    expect((await api.settings.set({ theme: 'light' })).theme).toBe('light')
    await expect(api.providers.delete('anthropic')).rejects.toThrow(/Built-in/)
  })

  it('keeps factory names unique within a project, ignoring case', async () => {
    const { api } = await setup()
    const project = await testProject(api)
    const a = await api.factories.createFromTemplate('feature', 'Release notes', project)
    // The app's own creations never fail: a clash gets a suffix.
    expect((await api.factories.createFromTemplate('feature', 'release NOTES', project)).name).toBe('release NOTES (copy)')
    expect((await api.factories.duplicate(a.id)).name).toBe('Release notes (copy 2)')
    // A name the user types is refused when it is taken, and allowed when it is their own.
    const b = await api.factories.createFromTemplate('debug', 'Bug triage', project)
    await expect(api.factories.save({ ...b, name: '  release notes ' })).rejects.toThrow(/already exists in this project/)
    expect((await api.factories.save({ ...a, name: 'Release notes', description: 'new' })).description).toBe('new')
    expect((await api.factories.save({ ...b, name: 'Triage' })).name).toBe('Triage')
    await expect(api.factories.save({ ...b, name: '   ' })).rejects.toThrow(/needs a name/)
  })

  it('imports and exports through files', async () => {
    const { api, files } = await setup()
    const f = await api.factories.createFromTemplate('debug', undefined, await testProject(api))
    expect(await api.factories.exportToFile(f.id)).toMatch(/\.factory\.json$/)
    files.set('/virtual/import.json', [...files.values()][0]!)
    const imported = await api.factories.importFromFile(await testProject(api))
    expect(imported?.id).not.toBe(f.id)
    expect(imported?.steps).toHaveLength(f.steps.length)
    await expect(api.factories.importFromText('{"nope":true}', await testProject(api))).rejects.toThrow(/not a Forgeloop workflow/)
    await expect(api.factories.importFromText('not json', await testProject(api))).rejects.toThrow(/valid JSON/)
  })
})

describe('portability', () => {
  it('strips project paths, re-keys ids and clears unknown providers', () => {
    const f = FactorySchema.parse({
      id: 'old', name: 'N', createdAt: 1, updatedAt: 1, providerId: 'gone', model: 'm', pinned: true,
      context: { projectPath: '/home/me/secret-proj' },
      steps: [{ id: 's', title: 's', kind: 'custom', prompt: 'p', providerId: 'gone', model: 'x' }]
    })
    const text = exportFactory(f)
    expect(text).not.toContain('secret-proj')
    const back = importFactory(text, { knownProviderIds: new Set(['anthropic']) })
    expect(back.id).not.toBe('old')
    expect(back.providerId).toBeUndefined()
    expect(back.steps[0]?.providerId).toBeUndefined()
    expect(back.pinned).toBe(false)
  })

  it('writes the current format tag and refuses any other', () => {
    const f = FactorySchema.parse({
      id: 'a', name: 'Legacy', createdAt: 1, updatedAt: 1, trustCommands: true,
      schedule: { enabled: true, mode: 'interval', everyMinutes: 30 },
      steps: [{ id: 's', title: 's', kind: 'command', command: 'echo hi' }]
    })
    const env = JSON.parse(exportFactory(f))
    expect(env.format).toBe('forgeloop.workflow')

    expect(() => importFactory(JSON.stringify({ ...env, format: 'ai-factory.workflow' }))).toThrow(/not a Forgeloop workflow/)
    expect(() => importFactory(JSON.stringify({ ...env, format: 'someone-else.workflow' }))).toThrow(/not a Forgeloop workflow/)
  })

  it('rejects workflows from a newer schema', () => {
    const f = FactorySchema.parse({ id: 'a', name: 'N', createdAt: 1, updatedAt: 1 })
    const env = JSON.parse(exportFactory(f))
    env.schemaVersion = 99
    expect(() => importFactory(JSON.stringify(env))).toThrow(/newer version/)
  })

  it('every shipped template is a valid factory', () => {
    for (const t of TEMPLATES) {
      const parsed = FactorySchema.safeParse({ id: 'x', name: t.name, createdAt: 1, updatedAt: 1, steps: t.steps, context: t.context })
      expect(parsed.success, t.id).toBe(true)
    }
  })
})

describe('memory block', () => {
  const entry = (id: string, scope: string, text: string, createdAt: number, pinned = false) => ({ id, scope, title: '', text, pinned, createdAt })
  it('includes global + own scope, pinned first, within budget', () => {
    const entries = [entry('1', 'global', 'old', 1), entry('2', 'f1', 'new', 3), entry('3', 'other', 'hidden', 4), entry('4', 'global', 'pinned', 0, true)]
    expect(buildMemoryBlock(entries, 'f1', 1000)).toBe('- pinned\n- new\n- old')
    expect(buildMemoryBlock(entries, 'f1', 0)).toBe('')
    expect(buildMemoryBlock(entries, 'f1', 12)).toBe('- pinned')
  })
})

describe('planner parsing', () => {
  it('extracts arrays from fenced or chatty output', () => {
    expect(extractJsonArray('Sure!\n```json\n[{"a":1}]\n```')).toEqual([{ a: 1 }])
    expect(extractJsonArray('Here you go: [{"a":[1,2]}] hope it helps')).toEqual([{ a: [1, 2] }])
    expect(() => extractJsonArray('no json here')).toThrow(/did not return/)
  })

  it('turns proposals into valid steps with unique ids', () => {
    const steps = proposalToSteps([{ title: 'Plan it', prompt: 'p {{input}}', kind: 'plan', gate: 'after' }, { title: 'Plan it', prompt: 'q' }])
    expect(steps[0]).toMatchObject({ kind: 'plan', gate: 'after' })
    expect(steps[1]).toMatchObject({ kind: 'custom', gate: 'none' })
    expect(new Set(steps.map((s) => s.id)).size).toBe(2)
    expect(() => proposalToSteps([{ title: '' }])).toThrow(/unexpected shape/)
  })
})

async function waitFor(cond: () => boolean, ms = 3000): Promise<void> {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('waitFor timed out')
    await new Promise((r) => setTimeout(r, 5))
  }
}

async function ensureRunFile(dataDir: string, id: string): Promise<string> {
  const dir = join(dataDir, 'runs', id)
  await mkdir(dir, { recursive: true })
  return join(dir, 'run.json')
}
