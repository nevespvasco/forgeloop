import { chmod, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { StepSchema, EFFORT_LEVELS, ProviderConfigSchema, type ProviderConfig, type Step } from '../src/shared/domain'
import { CliProvider, effortArgs } from '../src/core/providers/cli'
import type { Chunk, GenerateRequest } from '../src/core/providers/types'
import { createRun, executeRun } from '../src/core/engine/engine'
import { buildFixFactory, buildTaskFactory } from '../src/core/editions/autopilot/factory-builder'
import { effortForRole, modelForRole, tierForRole } from '../src/editions/autopilot/shared/subagents'
import { defaultProjectConfig } from '../src/editions/autopilot/shared/types'
import { factory, host, step } from './engine-helpers'
import { tempDir } from './helpers'

const claude = (over: Partial<ProviderConfig> = {}): ProviderConfig =>
  ProviderConfigSchema.parse({ id: 'claude-cli', name: 'Claude CLI', kind: 'cli', command: 'claude', args: ['-p', '-'], promptVia: 'stdin', ...over })

describe('the effort flag of the Claude CLI (ADR-0135)', () => {
  it('asks for the step’s effort before a trailing dash, and nothing when the step has none', () => {
    expect(effortArgs(claude(), ['-p', '-'], 'low')).toEqual(['-p', '--effort', 'low', '-'])
    expect(effortArgs(claude(), ['-p'], 'high')).toEqual(['-p', '--effort', 'high'])
    expect(effortArgs(claude(), ['-p', '-'], undefined)).toEqual(['-p', '-'])
  })
  it('never overrides an effort the person put in the provider’s own arguments', () => {
    expect(effortArgs(claude(), ['-p', '--effort', 'max', '-'], 'low')).toEqual(['-p', '--effort', 'max', '-'])
    expect(effortArgs(claude(), ['-p', '--effort=max'], 'low')).toEqual(['-p', '--effort=max'])
  })
  it('leaves other command-line models alone, and refuses a level the CLI does not know', () => {
    const codex = ProviderConfigSchema.parse({ id: 'codex-cli', name: 'Codex', kind: 'cli', command: 'codex', args: ['exec', '-'] })
    expect(effortArgs(codex, ['exec', '-'], 'low')).toEqual(['exec', '-'])
    expect(effortArgs(claude(), ['-p'], 'turbo' as never)).toEqual(['-p'])
    expect(StepSchema.safeParse({ id: 's', title: 's', kind: 'generate', prompt: 'x', effort: 'turbo' }).success).toBe(false)
    expect(StepSchema.safeParse({ id: 's', title: 's', kind: 'generate', prompt: 'x', effort: 'low' }).success).toBe(true)
    expect(EFFORT_LEVELS).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
  })

  it('reaches the installed CLI as an argument, also when a session cannot be continued and starts again', async () => {
    const dir = await tempDir('aif-cli-effort-')
    const log = join(dir, 'log.txt')
    const command = join(dir, 'claude')
    await writeFile(
      command,
      `#!/bin/sh
cat > /dev/null
echo "ARGS $*" >> ${log}
case "$*" in *"--resume 99999999-9999-4999-8999-999999999999"*) echo "No conversation found" >&2; exit 1;; esac
echo '{"type":"result","result":"done","usage":{"input_tokens":1,"output_tokens":1}}'
`
    )
    await chmod(command, 0o755)
    const provider = new CliProvider(claude({ command }))
    const chunks: Chunk[] = []
    for await (const c of provider.generate({ prompt: 'x', effort: 'low', session: { key: 'k', resume: '99999999-9999-4999-8999-999999999999' }, signal: new AbortController().signal })) chunks.push(c)
    expect(chunks.find((c) => c.type === 'text')).toEqual({ type: 'text', text: 'done' })
    const calls = (await readFile(log, 'utf8')).trim().split('\n')
    expect(calls).toHaveLength(2)
    for (const line of calls) expect(line).toContain('--effort low')
  })
})

describe('the engine passes a step’s effort to the Claude CLI only', () => {
  const recorder = () => {
    const requests: GenerateRequest[] = []
    const provider = {
      id: 'p', name: 'P',
      async *generate(req: GenerateRequest): AsyncGenerator<Chunk> {
        requests.push(req)
        yield { type: 'text', text: 'ok' }
      }
    }
    return { provider, requests }
  }
  const steps = (): Step[] => [step({ id: 'read', prompt: 'r', kind: 'plan', effort: 'low' }), step({ id: 'build', prompt: 'b', kind: 'generate' })]

  it('asks for it and records it on the step, and asks for nothing on a step without one', async () => {
    const { provider, requests } = recorder()
    const { h } = host(provider, { resolveProvider: async () => ({ provider, providerId: 'cli', providerName: 'CLI', continuesSessions: true }) })
    const run = await executeRun({ run: createRun(factory(steps()), 'task', { trigger: 'manual' }), host: h, signal: new AbortController().signal })
    expect(requests.map((r) => r.effort)).toEqual(['low', undefined])
    expect(run.stepRuns.map((s) => s.effort)).toEqual(['low', undefined])
  })
  it('neither asks nor records one on a provider that is not the Claude CLI', async () => {
    const { provider, requests } = recorder()
    const { h } = host(provider, { resolveProvider: async () => ({ provider, providerId: 'api', providerName: 'API' }) })
    const run = await executeRun({ run: createRun(factory(steps()), 'task', { trigger: 'manual' }), host: h, signal: new AbortController().signal })
    expect(requests.map((r) => r.effort)).toEqual([undefined, undefined])
    expect(run.stepRuns.map((s) => s.effort)).toEqual([undefined, undefined])
  })
})

describe('Autopilot gives each role an effort along with its model (ADR-0135)', () => {
  it('thinks little to read and check, more to build, and most on security and architecture', () => {
    expect(effortForRole('explore')).toBe('low')
    expect(effortForRole('read')).toBe('low')
    expect(effortForRole('simple-review')).toBe('low')
    expect(effortForRole('implement')).toBe('medium')
    expect(effortForRole('slice-plan')).toBe('medium')
    expect(effortForRole('fix')).toBe('medium')
    expect(effortForRole('coverage-review')).toBe('medium')
    expect(effortForRole('security-review')).toBe('high')
    expect(modelForRole('implement')).toEqual({ tier: tierForRole('implement'), effort: 'medium' })
  })

  const input = (size: 'S' | 'M' | 'L' | 'XL') => ({
    projectId: 'p1', worktreeRoot: '/tmp/wt', projectPath: '/tmp/p', config: { ...defaultProjectConfig(), integrationBranch: 'develop', modelChecks: true },
    commands: { install: ['npm', 'ci'], test: ['npm', 'test'], source: 'package.json' }, task: { id: 'ENG-1', title: 'T' }, size, budgetAllows: true
  })
  const modelSteps = (list: Step[]): Step[] => list.flatMap((s) => [...(s.prompt && !['command', 'loop', 'parallel', 'pull-request', 'device', 'for-each'].includes(s.kind) ? [s] : []), ...modelSteps(s.steps ?? [])])

  it('puts an effort on every model step of a task, a sliced one included', () => {
    for (const size of ['M', 'XL'] as const) {
      const steps = modelSteps(buildTaskFactory(input(size)).steps)
      expect(steps.length).toBeGreaterThan(3)
      for (const s of steps) expect(s.effort, `${size} ${s.id}`).toBeDefined()
    }
    const xl = modelSteps(buildTaskFactory(input('XL')).steps)
    const byId = (id: string) => xl.find((s) => s.id === id)?.effort
    expect(byId('classify')).toBe('low')
    expect(byId('slices')).toBe('medium')
    expect(byId('slice')).toBe('medium')
    expect(byId('security')).toBe('high')
    expect(xl.filter((s) => s.id.startsWith('explore_')).every((s) => s.effort === 'low')).toBe(true)
  })
  it('gives the fix run the effort of building', () => {
    const fix = modelSteps(buildFixFactory(input('M')).steps).find((s) => s.id === 'fix')
    expect(fix?.effort).toBe('medium')
  })
  it('reviews a fix run’s code on the tier the task’s size asks for, not the builder’s', () => {
    const review = (size: 'S' | 'M' | 'L' | 'XL') => modelSteps(buildFixFactory(input(size)).steps).find((s) => s.id === 'review')
    for (const size of ['S', 'M', 'L'] as const) expect(review(size)).toMatchObject({ tier: tierForRole('code-review'), effort: 'medium', maxTurns: 40 })
    expect(review('XL')).toMatchObject({ tier: tierForRole('implement') })
  })
})
