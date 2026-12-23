import { describe, expect, it } from 'vitest'
import type { Factory, Run, RunEvent, Step, StepRun } from '@shared/domain'
import { budgetProgress, cleanBudget, parseOptionalPositive } from '../src/renderer/src/lib/budget'
import { describeCondition, validateCondition } from '../src/renderer/src/lib/condition'
import { COST_TOOLTIP, formatCost, formatFromNow, totalTokens } from '../src/renderer/src/lib/format'
import { defaultCommitMessage, describeChange, pendingCommitFiles } from '../src/renderer/src/lib/git'
import { highlightSegments, isSearchQuery } from '../src/renderer/src/lib/highlight'
import { parsePriceRows, rowsFromPricing } from '../src/renderer/src/lib/pricing'
import { canResume, isBudgetExceeded, modelLabelsUsed, triggerBadge } from '../src/renderer/src/lib/runs'
import { describeSchedule, formatMinutes, nextRunTime, validateSchedule } from '../src/renderer/src/lib/schedule'
import { resolveSidebarCollapsed, parseSidebarPreference } from '../src/renderer/src/lib/sidebar'
import { prefKey, readPref } from '../src/renderer/src/lib/storageKeys'
import {
  changeLeafKind,
  conditionSources,
  containsStep,
  countCommandSteps,
  countLeafSteps,
  createStep,
  flattenSteps,
  lintContextFor
} from '../src/renderer/src/lib/steps'
import { BASE_VARIABLES, lintTemplate } from '../src/renderer/src/lib/templateLint'
import { BUILTIN_VARIABLES } from '@shared/template'
import { buildTimeline, flattenTimeline, groupStatus, summarizeGroup } from '../src/renderer/src/lib/timeline'

const base = { prompt: '', system: '', gate: 'none', remember: false, disabled: false } as const
const step = (id: string, extra: Partial<Step> = {}): Step => ({ ...base, id, title: id, kind: 'custom', ...extra })

describe('cost formatting', () => {
  it('formats cost and hides it when undefined', () => {
    expect(formatCost({ costUsd: 0.1234 })).toBe('$0.123')
    expect(formatCost({ costUsd: 0.001 })).toBe('<$0.01')
    expect(formatCost({ costUsd: 0 })).toBe('$0')
    expect(formatCost({})).toBeUndefined()
    expect(formatCost(undefined)).toBeUndefined()
    expect(COST_TOOLTIP).toBe('Estimate; steps without pricing are not included')
    expect(totalTokens({ inputTokens: 3, outputTokens: 4 })).toBe(7)
  })
})

describe('a time still to come', () => {
  const now = 1_000_000_000
  const min = 60_000
  // "Next look at the board" and "next run" are in the future: they must count down, never read "just now".
  it('says how long until it, from minutes to days', () => {
    expect(formatFromNow(now + 30 * min, now)).toBe('in 30 min')
    expect(formatFromNow(now + 20_000, now)).toBe('in under a minute')
    expect(formatFromNow(now + 60 * min, now)).toBe('in 1 h')
    expect(formatFromNow(now + 90 * min, now)).toBe('in 1 h 30 min')
    expect(formatFromNow(now + 3 * 24 * 60 * min, now)).toBe('in 3 d')
  })

  it('says it is due when the moment has passed', () => {
    expect(formatFromNow(now - 5 * min, now)).toBe('in under a minute')
  })
})

describe('budget', () => {
  it('parses optional positive numbers', () => {
    expect(parseOptionalPositive('', { label: 'Max' })).toEqual({ ok: true, value: undefined })
    expect(parseOptionalPositive(' 0.5 ', { label: 'Max' })).toEqual({ ok: true, value: 0.5 })
    expect(parseOptionalPositive('1e3', { label: 'Max', integer: true })).toEqual({ ok: true, value: 1000 })
    expect(parseOptionalPositive('0', { label: 'Max' })).toMatchObject({ ok: false })
    expect(parseOptionalPositive('-1', { label: 'Max' })).toMatchObject({ ok: false })
    expect(parseOptionalPositive('abc', { label: 'Max' })).toMatchObject({ ok: false })
    expect(parseOptionalPositive('1.5', { label: 'Max tokens', integer: true })).toEqual({ ok: false, error: 'Max tokens must be a whole number.' })
  })

  it('drops an empty budget', () => {
    expect(cleanBudget(undefined, undefined)).toBeUndefined()
    expect(cleanBudget(2, undefined)).toEqual({ maxCostUsd: 2 })
    expect(cleanBudget(undefined, 5000)).toEqual({ maxTokens: 5000 })
  })

  it('reports progress, warn and over levels, and untracked cost', () => {
    expect(budgetProgress(undefined, { inputTokens: 1, outputTokens: 1 })).toBeUndefined()
    expect(budgetProgress({}, { inputTokens: 1, outputTokens: 1 })).toBeUndefined()
    const ok = budgetProgress({ maxCostUsd: 1, maxTokens: 1000 }, { inputTokens: 100, outputTokens: 100, costUsd: 0.1 })!
    expect(ok).toMatchObject({ level: 'ok', tokenRatio: 0.2, costRatio: 0.1, costUntracked: false })
    expect(budgetProgress({ maxTokens: 1000 }, { inputTokens: 500, outputTokens: 350 })!.level).toBe('warn')
    expect(budgetProgress({ maxTokens: 1000 }, { inputTokens: 900, outputTokens: 200 })!.level).toBe('over')
    expect(budgetProgress({ maxCostUsd: 1 }, { inputTokens: 5, outputTokens: 5 })!.costUntracked).toBe(true)
    // Before anything ran, the meter simply starts at zero.
    expect(budgetProgress({ maxCostUsd: 1 }, { inputTokens: 0, outputTokens: 0 })).toMatchObject({ costUntracked: false, costRatio: 0, level: 'ok' })
  })

  it('recognises a budget failure', () => {
    expect(isBudgetExceeded({ status: 'failed', error: 'Budget exceeded: cost $0.51 > $0.50' })).toBe(true)
    expect(isBudgetExceeded({ status: 'failed', error: 'Provider returned 500' })).toBe(false)
    expect(isBudgetExceeded({ status: 'cancelled', error: 'budget exceeded' })).toBe(false)
  })
})

describe('pricing rows', () => {
  it('round-trips and puts the fallback last', () => {
    const rows = rowsFromPricing({ '*': { inputPerMTok: 1, outputPerMTok: 2 }, m1: { inputPerMTok: 3, outputPerMTok: 15 } })
    expect(rows.map((r) => r.model)).toEqual(['m1', '*'])
    expect(parsePriceRows(rows)).toMatchObject({ valid: true, pricing: { m1: { inputPerMTok: 3, outputPerMTok: 15 }, '*': { inputPerMTok: 1, outputPerMTok: 2 } } })
  })

  it('ignores blank rows and returns undefined pricing when nothing is set', () => {
    expect(parsePriceRows([{ model: '', input: '', output: '' }])).toEqual({ pricing: undefined, errors: {}, valid: true })
  })

  it('validates models, duplicates and non-negative numbers', () => {
    const result = parsePriceRows([
      { model: 'a', input: '-1', output: '2' },
      { model: '', input: '1', output: '1' },
      { model: 'a', input: '1', output: 'x' },
      { model: 'ok', input: '0', output: '0' }
    ])
    expect(result.valid).toBe(false)
    expect(result.errors[0]?.input).toMatch(/negative/)
    expect(result.errors[1]?.model).toMatch(/model id/)
    expect(result.errors[2]?.output).toMatch(/number/)
    expect(result.errors[2]?.model).toMatch(/twice/)
    expect(result.errors[3]).toBeUndefined()
    expect(result.pricing).toEqual({ ok: { inputPerMTok: 0, outputPerMTok: 0 } })
  })

  it('requires both prices', () => {
    expect(parsePriceRows([{ model: 'a', input: '', output: '1' }]).errors[0]?.input).toMatch(/required/)
  })
})

describe('conditions', () => {
  it('validates regular expressions and empty values', () => {
    expect(validateCondition({ op: 'contains', value: 'x' })).toBeUndefined()
    expect(validateCondition({ op: 'contains', value: '  ' })).toMatch(/Enter/)
    expect(validateCondition({ op: 'matches', value: '^ok$' })).toBeUndefined()
    expect(validateCondition({ op: 'matches', value: '(' })).toMatch(/Invalid regular expression/)
    // `(` is a perfectly good plain-text search for contains.
    expect(validateCondition({ op: 'contains', value: '(' })).toBeUndefined()
    // The editor now refuses what the engine would refuse at run time.
    expect(validateCondition({ op: 'matches', value: '(a+)+' })).toMatch(/nested repetition/)
  })

  it('validates a judged condition by its question and limits, not its text', () => {
    expect(validateCondition({ op: 'judged', value: '', question: 'Is it done?' })).toBeUndefined()
    expect(validateCondition({ op: 'judged', value: 'ignored' })).toMatch(/Write the question/)
    expect(validateCondition({ op: 'judged', value: '', question: 'q', yesAbove: 0.2, noBelow: 0.6 })).toMatch(/cannot be above/)
  })

  it('describes a condition', () => {
    expect(describeCondition({ source: 'previous', op: 'contains', value: 'LGTM' })).toBe('Previous output contains “LGTM”')
    expect(describeCondition({ source: 'a', op: 'matches', value: '^x' }, () => 'Plan')).toBe('Plan matches a pattern (regex) /^x/')
    expect(describeCondition({ source: 'a', op: 'not-contains', value: 'x' })).toBe('a does not contain “x”')
    expect(describeCondition({ source: 'previous', op: 'judged', value: '', question: ' Did it pass? ' })).toBe('Previous output: AI says yes to “Did it pass?”')
  })

  it('lists previous output plus earlier outputs, excluding containers and parallel siblings', () => {
    const steps = [
      step('a'),
      step('loop', { kind: 'loop', steps: [step('l1'), step('l2')] }),
      step('par', { kind: 'parallel', steps: [step('p1'), step('p2')] }),
      step('z')
    ]
    const ids = (id: string): string[] => conditionSources(steps, id).map((s) => s.id)
    expect(ids('a')).toEqual(['previous'])
    expect(ids('l2')).toEqual(['previous', 'a', 'l1'])
    expect(ids('p2')).toEqual(['previous', 'a', 'l1', 'l2'])
    expect(ids('z')).toEqual(['previous', 'a', 'l1', 'l2', 'p1', 'p2'])
  })
})

describe('schedule', () => {
  it('validates like ScheduleSchema', () => {
    expect(validateSchedule({ kind: 'interval', everyMinutes: 5 })).toEqual({})
    expect(validateSchedule({ kind: 'interval', everyMinutes: 10_080 })).toEqual({})
    expect(validateSchedule({ kind: 'interval', everyMinutes: 4 }).everyMinutes).toBeDefined()
    expect(validateSchedule({ kind: 'interval', everyMinutes: 10_081 }).everyMinutes).toBeDefined()
    expect(validateSchedule({ kind: 'interval', everyMinutes: 7.5 }).everyMinutes).toBeDefined()
    expect(validateSchedule({ kind: 'interval' }).everyMinutes).toBeDefined()
    expect(validateSchedule({ kind: 'daily', at: '09:30' })).toEqual({})
    expect(validateSchedule({ kind: 'daily', at: '24:00' }).at).toBeDefined()
    expect(validateSchedule({ kind: 'daily', at: '9:30' }).at).toBeDefined()
    expect(validateSchedule({ kind: 'daily' }).at).toBeDefined()
  })

  it('formats and describes', () => {
    expect(formatMinutes(45)).toBe('45 min')
    expect(formatMinutes(90)).toBe('1 h 30 min')
    expect(formatMinutes(120)).toBe('2 h')
    expect(formatMinutes(1440)).toBe('1 d')
    expect(describeSchedule({ kind: 'interval', everyMinutes: 30 })).toBe('Every 30 min')
    expect(describeSchedule({ kind: 'daily', at: '09:00' })).toBe('Daily at 09:00')
  })

  it('computes the next run', () => {
    const now = new Date(2026, 0, 10, 10, 0, 0).getTime()
    expect(nextRunTime({ kind: 'interval', everyMinutes: 30 }, now)).toBe(now + 30 * 60_000)
    expect(nextRunTime({ kind: 'interval', everyMinutes: 30 }, now, now - 10 * 60_000)).toBe(now + 20 * 60_000)
    expect(nextRunTime({ kind: 'interval', everyMinutes: 30 }, now, now - 3_600_000)).toBe(now + 30 * 60_000)
    expect(new Date(nextRunTime({ kind: 'daily', at: '09:00' }, now) as number).getDate()).toBe(11)
    expect(new Date(nextRunTime({ kind: 'daily', at: '18:15' }, now) as number).getDate()).toBe(10)
    expect(nextRunTime({ kind: 'daily', at: 'nope' }, now)).toBeUndefined()
  })
})

describe('highlightSegments', () => {
  it('marks every word case-insensitively, longest first', () => {
    expect(highlightSegments('Rate limiting for the API', 'rate api')).toEqual([
      { text: 'Rate', match: true },
      { text: ' limiting for the ', match: false },
      { text: 'API', match: true }
    ])
  })

  it('escapes regex characters and handles empty queries', () => {
    expect(highlightSegments('a (b) c', '(b)')).toEqual([
      { text: 'a ', match: false },
      { text: '(b)', match: true },
      { text: ' c', match: false }
    ])
    expect(highlightSegments('abc', '')).toEqual([{ text: 'abc', match: false }])
    expect(highlightSegments('abc', 'zzz')).toEqual([{ text: 'abc', match: false }])
  })

  it('starts searching at two characters', () => {
    expect(isSearchQuery('a')).toBe(false)
    expect(isSearchQuery(' a ')).toBe(false)
    expect(isSearchQuery('ab')).toBe(true)
  })
})

describe('sidebar', () => {
  it('lets an explicit choice win over the width default', () => {
    expect(resolveSidebarCollapsed(undefined, true)).toBe(true)
    expect(resolveSidebarCollapsed(undefined, false)).toBe(false)
    expect(resolveSidebarCollapsed('expanded', true)).toBe(false)
    expect(resolveSidebarCollapsed('collapsed', false)).toBe(true)
  })

  it('reads only an explicit choice from storage', () => {
    expect(parseSidebarPreference('expanded')).toBe('expanded')
    expect(parseSidebarPreference('collapsed')).toBe('collapsed')
    expect(parseSidebarPreference(null)).toBeUndefined()
    expect(parseSidebarPreference('junk')).toBeUndefined()
  })
})

describe('git helpers', () => {
  const ev = (e: object): RunEvent => ({ seq: 1, ts: 1, runId: 'r', ...e }) as RunEvent

  it('prefills the commit message from the first line of the task', () => {
    expect(defaultCommitMessage('\n  Add rate limiting\nmore detail')).toBe('Add rate limiting')
    expect(defaultCommitMessage('')).toBe('Apply Forgeloop changes')
    expect(defaultCommitMessage('x'.repeat(100))).toHaveLength(72)
  })

  it('tracks applied files that are still uncommitted', () => {
    const events = [
      ev({ type: 'artifact.applied', file: 'a.ts', bytes: 1 }),
      ev({ type: 'artifact.applied', file: 'b.ts', bytes: 1 }),
      ev({ type: 'git.committed', sha: 'abc', files: ['a.ts'], message: 'm' }),
      ev({ type: 'artifact.applied', file: 'a.ts', bytes: 2 })
    ]
    expect(pendingCommitFiles(events)).toEqual(['b.ts', 'a.ts'])
    expect(pendingCommitFiles([])).toEqual([])
  })

  it('labels porcelain codes', () => {
    expect(describeChange('??').label).toBe('Untracked')
    expect(describeChange(' M').label).toBe('Modified')
    expect(describeChange('A ').label).toBe('Added')
    expect(describeChange(' D').label).toBe('Deleted')
    expect(describeChange('UU').tone).toBe('error')
  })
})

describe('steps', () => {
  it('creates command and parallel steps', () => {
    const cmd = createStep('command')
    expect(cmd).toMatchObject({ kind: 'command', command: '', title: 'Run command' })
    const par = createStep('parallel')
    expect(par.steps).toHaveLength(2)
    expect(new Set([par.id, ...(par.steps ?? []).map((s) => s.id)]).size).toBe(3)
  })

  it('switches a leaf between model kinds and command, dropping command fields', () => {
    const cmd = { ...createStep('command'), command: 'npm test', allowFailure: true, timeoutSec: 60 }
    const back = changeLeafKind(cmd, 'review')
    expect(back.kind).toBe('review')
    expect(back).not.toHaveProperty('command')
    expect(back).not.toHaveProperty('allowFailure')
    expect(back).not.toHaveProperty('timeoutSec')
    expect(back.prompt).toContain('Review')
    expect(changeLeafKind(createStep('plan'), 'command')).toMatchObject({ kind: 'command', command: '' })
  })

  it('flattens parallel children with their group and counts only model calls', () => {
    const steps = [step('a'), step('p', { kind: 'parallel', steps: [step('x'), step('c', { kind: 'command' })] }), step('l', { kind: 'loop', steps: [step('y')] })]
    expect(flattenSteps(steps).map((f) => [f.step.id, f.loopId, f.groupId])).toEqual([
      ['a', undefined, undefined],
      ['p', undefined, undefined],
      ['x', undefined, 'p'],
      ['c', undefined, 'p'],
      ['l', undefined, undefined],
      ['y', 'l', undefined]
    ])
    expect(countLeafSteps(steps)).toBe(3)
    expect(countCommandSteps(steps)).toBe(1)
    expect(containsStep(steps[1] as Step, 'c')).toBe(true)
    expect(containsStep(steps[0] as Step, 'c')).toBe(false)
  })

  it('does not let parallel siblings read each other', () => {
    const steps = [step('a'), step('p', { kind: 'parallel', steps: [step('x'), step('y')] }), step('z')]
    expect([...lintContextFor(steps, 'y').earlierStepIds]).toEqual(['a', 'p'])
    expect(lintContextFor(steps, 'z').earlierStepIds.has('y')).toBe(true)
  })
})

describe('lint of retry and diff variables', () => {
  it('offers every built-in template variable in the editor chips', () => {
    expect(BASE_VARIABLES.map((v) => v.name).sort()).toEqual([...BUILTIN_VARIABLES].sort())
  })

  const ctx = (extra = {}) => ({ currentId: 'b', earlierStepIds: new Set<string>(), allStepIds: new Set(['b']), inLoop: false, ...extra })

  it('accepts {{diff}} everywhere', () => {
    expect(lintTemplate('{{diff}}', ctx())).toEqual([])
    expect(lintTemplate('{{diff}}', ctx({ field: 'system' }))).toEqual([])
  })

  it('accepts feedback and rejected in the prompt of an after-gate step', () => {
    expect(lintTemplate('{{feedback}} {{rejected}}', ctx({ retryable: true }))).toEqual([])
    expect(lintTemplate('{{feedback}}', ctx())).toEqual([])
  })

  it('warns when the step cannot be retried or the field is the system prompt', () => {
    const [noGate] = lintTemplate('x {{feedback}}', ctx({ retryable: false }))
    expect(noGate?.message).toMatch(/Reject & retry/)
    const [system] = lintTemplate('{{rejected}}', ctx({ field: 'system', retryable: true }))
    expect(system?.message).toMatch(/only set in the step prompt/)
  })

  it('derives retryable from the gate', () => {
    expect(lintContextFor([step('a', { gate: 'after' })], 'a').retryable).toBe(true)
    expect(lintContextFor([step('a')], 'a').retryable).toBe(false)
  })
})

describe('run helpers', () => {
  const stepRun = (extra: Partial<StepRun>): StepRun => ({ path: 'x', stepId: 'x', title: 'x', kind: 'custom', status: 'succeeded', output: '', ...extra })
  const factory: Factory = { id: 'f', name: 'F', description: '', context: { include: [], exclude: [], maxBytes: 60_000, includeTree: true }, inputHint: '', steps: [], createdAt: 0, updatedAt: 0, pinned: false }
  const run = (extra: Partial<Run>): Run => ({ id: 'r', factoryId: 'f', factoryName: 'F', input: '', status: 'succeeded', startedAt: 0, stepRuns: [], usage: { inputTokens: 0, outputTokens: 0 }, factory, ...extra })

  it('lists distinct provider/model labels in first-use order', () => {
    const r = run({
      stepRuns: [
        stepRun({ providerName: 'Anthropic', model: 'sonnet' }),
        stepRun({ providerId: 'cli' }),
        stepRun({ providerName: 'Anthropic', model: 'sonnet' }),
        stepRun({})
      ]
    })
    expect(modelLabelsUsed(r)).toEqual(['Anthropic · sonnet', 'cli'])
  })

  it('badges only non-manual triggers and offers resume on stopped runs', () => {
    expect(triggerBadge('manual')).toBeUndefined()
    expect(triggerBadge(undefined)).toBeUndefined()
    expect(triggerBadge('resume')?.label).toBe('Resumed')
    expect(triggerBadge('schedule')?.icon).toBe('clock')
    expect(canResume({ status: 'failed' })).toBe(true)
    expect(canResume({ status: 'cancelled' })).toBe(true)
    expect(canResume({ status: 'succeeded' })).toBe(false)
    expect(canResume({ status: 'running' })).toBe(false)
  })

  it('builds parallel children under their group regardless of path style', () => {
    const f: Factory = { ...factory, steps: [step('a'), step('p', { kind: 'parallel', steps: [step('x'), step('y'), step('w')] })] }
    const r = run({
      status: 'running',
      factory: f,
      stepRuns: [
        stepRun({ path: 'a', stepId: 'a' }),
        stepRun({ path: 'p', stepId: 'p', kind: 'parallel', status: 'running' }),
        stepRun({ path: 'p/x', stepId: 'x', status: 'succeeded' }),
        stepRun({ path: 'y', stepId: 'y', status: 'running' })
      ]
    })
    const timeline = buildTimeline(r)
    expect(timeline.map((n) => n.stepRun.path)).toEqual(['a', 'p'])
    const group = timeline[1]!
    expect(group.children.map((c) => [c.stepRun.stepId, c.stepRun.status])).toEqual([
      ['x', 'succeeded'],
      ['y', 'running'],
      ['w', 'pending']
    ])
    expect(flattenTimeline(timeline).map((s) => s.stepId)).toEqual(['a', 'p', 'x', 'y', 'w'])
  })

  it('follows the order a route took when it sent the run back (ADR-0144)', () => {
    const f: Factory = { ...factory, steps: [step('spec'), step('again', { kind: 'route', routes: [{ to: 'spec' }] }), step('build')] }
    const r = run({
      status: 'running',
      factory: f,
      stepRuns: [
        stepRun({ path: 'spec', stepId: 'spec' }),
        stepRun({ path: 'again', stepId: 'again', kind: 'route' }),
        stepRun({ path: 'spec@2', stepId: 'spec', status: 'running' })
      ]
    })
    expect(buildTimeline(r).map((n) => `${n.stepRun.path}:${n.stepRun.status}`)).toEqual(['spec:succeeded', 'again:succeeded', 'spec@2:running', 'build:pending'])
  })

  it('derives a group status when the engine has not reported the group', () => {
    const f: Factory = { ...factory, steps: [step('p', { kind: 'parallel', steps: [step('x'), step('y')] })] }
    const r = run({ factory: f, stepRuns: [stepRun({ path: 'p/x', stepId: 'x', status: 'failed' })] })
    expect(buildTimeline(r)[0]!.stepRun.status).toBe('failed')
  })

  it('summarises groups', () => {
    expect(groupStatus([])).toBe('pending')
    expect(groupStatus([{ status: 'succeeded' }, { status: 'skipped' }])).toBe('succeeded')
    expect(groupStatus([{ status: 'succeeded' }, { status: 'pending' }])).toBe('running')
    expect(groupStatus([{ status: 'running' }, { status: 'failed' }])).toBe('failed')
    expect(summarizeGroup([{ status: 'succeeded' }, { status: 'running' }, { status: 'pending' }, { status: 'failed' }]).text).toBe('2 of 4 finished · 1 running · 1 failed')
  })
})

describe('preference keys', () => {
  const storage = (entries: Record<string, string>) => ({ getItem: (key: string) => entries[key] ?? null })

  it('writes and reads under the app prefix', () => {
    expect(prefKey('theme')).toBe('forgeloop.theme')
    expect(readPref(storage({ 'forgeloop.theme': 'dark' }), 'theme')).toBe('dark')
    expect(readPref(storage({ 'ai-factory.theme': 'light' }), 'theme')).toBeNull()
  })
})
