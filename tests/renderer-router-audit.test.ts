import { describe, expect, it } from 'vitest'
import type { RunEvent, StepRun } from '@shared/domain'
import { describeEvent, eventTone } from '../src/renderer/src/features/history/auditDetails'
import { parseHash, routePath, type Route } from '../src/renderer/src/lib/router'

describe('router', () => {
  const roundTrip = (route: Route): Route => parseHash(`#${routePath(route)}`)

  it('round-trips every route shape, including the new ones', () => {
    const routes: Route[] = [
      { page: 'home' },
      { page: 'factories' },
      { page: 'factory', id: 'f1', tab: 'settings' },
      { page: 'factory', id: 'f1', tab: 'settings', part: 'schedule' },
      { page: 'factory', id: 'f1', tab: 'task', runId: 'r1' },
      { page: 'needs-you' },
      { page: 'history' },
      { page: 'history', board: true },
      { page: 'history', runId: 'r1' },
      { page: 'history', runId: 'r1', step: 'input' },
      { page: 'history', runId: 'r1', step: 'loop#2/review' },
      { page: 'history', runId: 'r1', step: 'group/child id' },
      { page: 'settings' },
      { page: 'settings', section: 'runs' },
      { page: 'settings', section: 'models' },
      { page: 'templates' },
      { page: 'templates', id: 'tpl_1' },
      { page: 'projects' },
      { page: 'projects', id: 'prj_1' },
      { page: 'projects', id: 'prj_1', tab: 'files' },
      { page: 'projects', id: 'prj_1', tab: 'git' },
      { page: 'memory' }
    ]
    for (const route of routes) expect(roundTrip(route)).toEqual(route)
  })

  it('opens on Home for an empty or unknown hash, and keeps Factories at its own path', () => {
    expect(parseHash('')).toEqual({ page: 'home' })
    expect(parseHash('#/')).toEqual({ page: 'home' })
    expect(parseHash('#/nowhere')).toEqual({ page: 'home' })
    expect(parseHash('#/factories')).toEqual({ page: 'factories' })
  })

  it('sends addresses that moved to where their screen went (ADR-0177)', () => {
    expect(parseHash('#/work/decisions')).toEqual({ page: 'needs-you' })
    expect(parseHash('#/work/followups')).toEqual({ page: 'needs-you' })
    expect(parseHash('#/work/board')).toEqual({ page: 'history', board: true })
    expect(parseHash('#/work/inbox')).toEqual({ page: 'work' })
    expect(parseHash('#/settings/context')).toEqual({ page: 'settings', section: 'runs' })
    expect(parseHash('#/settings/new-factories')).toEqual({ page: 'settings', section: 'runs' })
    expect(parseHash('#/settings/setup')).toEqual({ page: 'settings', section: 'general' })
    expect(parseHash('#/settings/about')).toEqual({ page: 'settings', section: 'general' })
    expect(parseHash('#/projects/p1/overview')).toEqual({ page: 'projects', id: 'p1' })
    expect(parseHash('#/projects/p1/workspace')).toEqual({ page: 'projects', id: 'p1', tab: 'settings' })
  })

  it('does not treat words every object has as an address, and survives a broken escape', () => {
    expect(parseHash('#/settings/constructor')).toEqual({ page: 'settings' })
    expect(parseHash('#/factory/f1/toString')).toEqual({ page: 'factory', id: 'f1', tab: 'task' })
    expect(parseHash('#/history/%E0%A4%A')).toEqual({ page: 'history', runId: '%E0%A4%A' })
  })

  it('ignores unknown tabs and settings sections', () => {
    expect(parseHash('#/factory/f1/nope')).toEqual({ page: 'factory', id: 'f1', tab: 'task' })
    expect(parseHash('#/projects/p1/nope')).toEqual({ page: 'projects', id: 'p1' })
    expect(parseHash('#/settings/nope')).toEqual({ page: 'settings' })
    expect(parseHash('#/history/r1/')).toEqual({ page: 'history', runId: 'r1' })
  })
})

describe('audit trail descriptions', () => {
  const ev = (body: object): RunEvent => ({ seq: 1, ts: 1, runId: 'r', ...body }) as RunEvent
  const step = (extra: Partial<StepRun> = {}): StepRun => ({ path: 'a', stepId: 'a', title: 'Implement', kind: 'generate', status: 'succeeded', output: '', ...extra })

  it('shows the reviewer feedback on a retry and marks it as a warning', () => {
    const retry = ev({ type: 'approval.resolved', path: 'a', action: 'reject', edited: false, reason: 'Handle IPv6', retry: true })
    expect(describeEvent(retry)).toBe('rejected, retry requested · a · feedback: “Handle IPv6”')
    expect(eventTone(retry)).toBe('warning')
  })

  it('keeps plain rejections and approvals as they were', () => {
    const reject = ev({ type: 'approval.resolved', path: 'a', action: 'reject', edited: false, reason: 'no' })
    expect(describeEvent(reject)).toBe('reject · a · feedback: “no”')
    expect(eventTone(reject)).toBe('error')
    const approve = ev({ type: 'approval.resolved', path: 'a', action: 'approve', edited: true })
    expect(describeEvent(approve)).toBe('approve (output edited) · a')
    expect(eventTone(approve)).toBe('success')
  })

  it('describes commits, command gates, exit codes and costs', () => {
    expect(describeEvent(ev({ type: 'git.committed', sha: 'abc1234', files: ['a', 'b'], message: 'Add it' }))).toBe('abc1234 · 2 files · Add it')
    expect(eventTone(ev({ type: 'git.committed', sha: 'x', files: [], message: '' }))).toBe('success')
    expect(describeEvent(ev({ type: 'approval.requested', path: 'c', gate: 'before', step: step({ kind: 'command', title: 'Run tests', command: 'npm test' }) }))).toBe('before gate · Run tests · $ npm test')
    expect(describeEvent(ev({ type: 'step.finished', step: step({ kind: 'command', exitCode: 1, usage: undefined }) }))).toContain('exit 1')
    expect(describeEvent(ev({ type: 'step.finished', step: step({ exitCode: null }) }))).toContain('killed')
    expect(describeEvent(ev({ type: 'run.finished', status: 'succeeded', usage: { inputTokens: 1000, outputTokens: 500, costUsd: 0.1234 } }))).toBe('succeeded · 1.0k in · 500 out · $0.123 (estimate)')
    expect(describeEvent(ev({ type: 'run.finished', status: 'succeeded', usage: { inputTokens: 1, outputTokens: 1 } }))).toBe('succeeded · 1 in · 1 out')
  })
})
