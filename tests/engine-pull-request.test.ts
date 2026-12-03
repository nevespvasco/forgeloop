import { describe, expect, it } from 'vitest'
import type { ApprovalDecision } from '../src/shared/api'
import type { PullRequestOutcome, PullRequestPlan, Run, WorkOrigin } from '../src/shared/domain'
import { AppError } from '../src/core/errors'
import { createRun, executeRun, type EngineEvent, type EngineHost } from '../src/core/engine/engine'
import { factory, host, run, scripted, step } from './engine-helpers'

const go = (r: Run, h: EngineHost, signal = new AbortController().signal) => executeRun({ run: r, host: h, signal, retryDelayMs: 1 })

const prStep = (config: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  step({ id: 'pr', kind: 'pull-request', prompt: '', pullRequest: { writer: 'template', draft: true, ...config }, ...extra } as Parameters<typeof step>[0])

const PLAN = (title: string, body: string): PullRequestPlan => ({
  repo: 'acme/api', head: 'bot/x', base: 'main', title, body: `${body}\n\n_footer_`, draft: true, files: [{ path: 'a.ts', code: '??' }], commit: true, createBranch: false, digest: 'd'
})
const OUTCOME: PullRequestOutcome = {
  commit: { sha: 'abc1234', files: ['a.ts'], message: 'T' },
  push: { remote: 'origin', branch: 'bot/x', repo: 'acme/api', sha: 'f'.repeat(40) },
  result: { number: 7, url: 'https://github.com/acme/api/pull/7', existing: false }
}

/** A host whose pull requests are recorded, in the order things were asked and done. */
function setup(options: { decision?: ApprovalDecision; prepare?: () => Promise<PullRequestPlan>; open?: () => Promise<PullRequestOutcome> } = {}) {
  const log: string[] = []
  const prepared: { title: string; body: string }[] = []
  const events: EngineEvent[] = []
  const { h } = host(scripted((req) => (req.prompt.includes('PR') ? 'Model title\n\nModel body' : 'ok')), {
    emit: (e) => {
      events.push(e)
      if (e.type === 'approval.requested') log.push('approval.requested')
    },
    requestApproval: async () => options.decision ?? { action: 'approve' },
    pullRequests: {
      prepare: async ({ title, body }) => {
        log.push('prepare')
        prepared.push({ title, body })
        return options.prepare ? options.prepare() : PLAN(title, body)
      },
      open: async () => {
        log.push('open')
        return options.open ? options.open() : OUTCOME
      }
    }
  })
  return { h, log, prepared, events }
}

describe('pull-request steps in the engine', () => {
  it('prepares, always asks, opens, and records each part in order', async () => {
    const t = setup()
    const r = run(factory([step({ id: 'make', prompt: 'make' }), prStep({ title: 'Fix {{input}}', body: 'Done: {{previous}}' })], { trustCommands: true }), 'the cart')
    await go(r, t.h)
    expect(r.status).toBe('succeeded')
    expect(t.log).toEqual(['prepare', 'approval.requested', 'open'])
    expect(t.prepared).toEqual([{ title: 'Fix the cart', body: 'Done: ok' }])

    const asked = t.events.find((e) => e.type === 'approval.requested')
    expect(asked).toMatchObject({ gate: 'after', path: 'pr' })
    expect(asked && 'step' in asked && asked.step.pullRequest?.plan.title).toBe('Fix the cart')
    expect(t.events.filter((e) => ['git.committed', 'git.pushed', 'pr.opened'].includes(e.type)).map((e) => e.type)).toEqual(['git.committed', 'git.pushed', 'pr.opened'])
    expect(t.events.find((e) => e.type === 'pr.opened')).toMatchObject({ repo: 'acme/api', number: 7, head: 'bot/x', base: 'main', draft: true, existing: false, path: 'pr' })

    const pr = r.stepRuns.find((s) => s.stepId === 'pr')!
    expect(pr).toMatchObject({ status: 'succeeded', output: 'https://github.com/acme/api/pull/7', pullRequest: { result: { number: 7 } } })
  })

  it('asks even when the step says no gate, and ignores text sent back with the approval', async () => {
    const t = setup({ decision: { action: 'approve', editedOutput: 'EVIL TITLE\n\nEVIL' } })
    const r = run(factory([prStep({}, { gate: 'none' })], { trustCommands: true }))
    await go(r, t.h)
    expect(t.log).toContain('approval.requested')
    const pr = r.stepRuns[0]!
    expect(pr.output).toBe('https://github.com/acme/api/pull/7')
    expect(JSON.stringify(t.events)).not.toContain('EVIL TITLE\\n\\nEVIL"')
    expect(pr.pullRequest?.plan.title).not.toContain('EVIL')
  })

  it('writes nothing when it is rejected', async () => {
    const t = setup({ decision: { action: 'reject', reason: 'no' } })
    const r = run(factory([prStep()]))
    await go(r, t.h)
    expect(r.status).toBe('cancelled')
    expect(t.log).toEqual(['prepare', 'approval.requested'])
    expect(t.events.some((e) => e.type === 'pr.opened' || e.type === 'git.pushed')).toBe(false)
  })

  it('has a model write it: the first line is the title, and the skills and prompt are the model step\'s own', async () => {
    const t = setup()
    const r = run(factory([prStep({ writer: 'model' }, { prompt: 'Write the PR for {{input}}' })]), 'the cart')
    await go(r, t.h)
    expect(t.prepared).toEqual([{ title: 'Model title', body: 'Model body' }])
    expect(r.stepRuns[0]).toMatchObject({ providerId: 'fake', status: 'succeeded' })
    expect(r.stepRuns[0]!.usage?.inputTokens).toBe(10)
  })

  it('uses the item\'s title, then the factory name, and the previous output as the default text', async () => {
    const origin: WorkOrigin = { ref: { source: 'github', repo: 'acme/api', number: 3, kind: 'issue' }, title: 'Cart crashes', url: 'https://github.com/acme/api/issues/3' }
    const withItem = setup()
    await go(run(factory([step({ id: 'a', prompt: 'a' }), prStep()]), 'x'), withItem.h)
    expect(withItem.prepared[0]).toEqual({ title: 'Test', body: 'ok' }) // the factory's name, no item
    const fromItem = setup()
    const r = createRun(factory([step({ id: 'a', prompt: 'a' }), prStep()]), 'x', { origin })
    await go(r, fromItem.h)
    expect(fromItem.prepared[0]).toEqual({ title: 'Cart crashes', body: 'ok' })
  })

  it('fails with the reason when it cannot be prepared or opened, and says what it could not do', async () => {
    const cannotPrepare = setup({ prepare: async () => Promise.reject(new AppError('Nothing to open a pull request for.', 'invalid')) })
    const a = run(factory([prStep()]))
    await go(a, cannotPrepare.h)
    expect(a).toMatchObject({ status: 'failed', error: 'Nothing to open a pull request for.' })
    expect(cannotPrepare.log).toEqual(['prepare']) // never asked, never written

    const cannotOpen = setup({ open: async () => Promise.reject(new AppError('The project changed after the pull request was approved.', 'invalid')) })
    const b = run(factory([prStep()]))
    await go(b, cannotOpen.h)
    expect(b).toMatchObject({ status: 'failed', error: 'The project changed after the pull request was approved.' })
    expect(cannotOpen.events.some((e) => e.type === 'pr.opened' || e.type === 'git.pushed')).toBe(false)
    expect(b.stepRuns[0]!.pullRequest?.result).toBeUndefined()
  })

  it('fails clearly when the host cannot open pull requests, before it asks anything', async () => {
    const { h, events } = host(scripted(() => 'x'))
    const r = run(factory([prStep()]))
    await go(r, h)
    expect(r).toMatchObject({ status: 'failed', error: 'This build cannot open pull requests.' })
    expect(events.some((e) => e.type === 'approval.requested')).toBe(false)
  })

  it('stops, writing nothing, when the run is cancelled while the plan waits for approval', async () => {
    const controller = new AbortController()
    const t = setup()
    const waiting: EngineHost = {
      ...t.h,
      requestApproval: (_path, _gate, signal) =>
        new Promise<ApprovalDecision>((_resolve, reject) => {
          controller.abort()
          signal?.addEventListener('abort', () => reject(new AppError('Cancelled', 'cancelled')))
          reject(new AppError('Cancelled', 'cancelled'))
        })
    }
    const r = run(factory([prStep()]))
    await go(r, waiting, controller.signal)
    expect(r.status).toBe('cancelled')
    expect(t.log).toEqual(['prepare', 'approval.requested']) // shown, never opened
  })
})
