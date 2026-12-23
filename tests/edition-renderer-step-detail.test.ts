import { describe, expect, it } from 'vitest'
import type { Run, RunEvent, StepRun } from '@shared/domain'
import type { TaskRow } from '@autopilot/shared/types'
import { mockWorld } from '../src/editions/autopilot/renderer/src/mock-data'
import { automaticChoice, cardFacts, cardOf, choiceOf, linesOf, logOf, markedCard, outcomeOf, settingsOf, stepsOfCard, toolCallsOf, toolState, toolSummary, usageOf, verdictOf } from '../src/editions/autopilot/renderer/src/lib/step-detail'
import { orchestrationOf } from '../src/editions/autopilot/renderer/src/lib/work'

const step = (path: string, more: Partial<StepRun> = {}): StepRun => ({ path, stepId: path.split('/').pop() as string, title: path, kind: 'review', status: 'succeeded', output: 'ok', ...(/#(\d+)/.exec(path) ? { iteration: Number(/#(\d+)/.exec(path)?.[1]) } : {}), ...more }) as StepRun
const reviewers = ['review', 'security', 'ui', 'data', 'api']
/** The shape of a real run: steps without a card around the plan, reviewers in a group and more of them than fit under the stage. */
const factory = {
  steps: [
    { id: 'base-checks', title: 'Measure the base', kind: 'command' },
    { id: 'classify', title: 'Choose the checks', kind: 'plan' },
    { id: 'explore', title: 'Read', kind: 'parallel', steps: [{ id: 'explore_1', title: 'Reader 1', kind: 'plan' }] },
    { id: 'plan', title: 'Plan the change', kind: 'plan' },
    { id: 'implement', title: 'Implement', kind: 'generate' },
    { id: 'verify', title: 'Verify', kind: 'loop', steps: [{ id: 'fixes', title: 'Fix', kind: 'refine' }, { id: 'baseline', title: 'Checks', kind: 'command', verifies: 'baseline' }, { id: 'reviewers', title: 'Reviewers', kind: 'parallel', steps: reviewers.map((id) => ({ id, title: id, kind: 'review', verifies: id })) }] },
    { id: 'pr', title: 'Open the pull request', kind: 'pull-request' }
  ]
}
const round = (n: number): StepRun[] => [step(`verify#${n}/fixes`, { kind: 'refine' }), step(`verify#${n}/baseline`, { kind: 'command', command: 'npm test', exitCode: 0 }), step(`verify#${n}/reviewers`, { kind: 'parallel' }), ...reviewers.map((r) => step(`verify#${n}/reviewers/${r}`))]
const stepRuns = [step('base-checks', { kind: 'command' }), step('classify', { kind: 'plan' }), step('explore', { kind: 'parallel' }), step('explore/explore_1', { kind: 'plan' }), step('plan', { kind: 'plan' }), step('implement', { kind: 'generate' }), step('verify', { kind: 'loop' }), ...round(1), ...round(2), step('pr', { kind: 'pull-request' })]
const run = { id: 'r1', startedAt: 1000, finishedAt: 9000, status: 'succeeded', input: 'Do it', usage: { inputTokens: 10, outputTokens: 5 }, stepRuns, factory } as unknown as Run
const task = { projectId: 'p1', taskId: 'WEB-1', title: 'A task', phase: 'waiting-review', updatedAt: 1, runId: 'r1', pullRequest: { repo: 'a/b', number: 7 }, reason: 'It needs an approval.' } as TaskRow
const cards = orchestrationOf({ run: run as never, task }, 9000).nodes
const paths = (card: string): string[] => stepsOfCard(card, cards, stepRuns).map((s) => s.path)
const event = (body: Record<string, unknown>): RunEvent => ({ seq: 1, ts: 5000, runId: 'r1', ...body }) as unknown as RunEvent

describe('the steps behind a card', () => {
  it('leaves no recorded step out of reach, and each is found on the card it is said to be on', () => {
    expect(paths('task')).toEqual(stepRuns.map((s) => s.path))
    for (const s of stepRuns) {
      const card = cardOf(s.path, cards)
      const shown = card === 'task' ? 'classify' : card
      expect(paths(shown), s.path).toContain(s.path)
    }
  })
  it('gives a check all its rounds, inside a group too, and opens the round the card shows', () => {
    expect(paths('verify#2/baseline')).toEqual(['verify#1/baseline', 'verify#2/baseline'])
    expect(paths('verify#2/reviewers/review')).toEqual(['verify#1/reviewers/review', 'verify#2/reviewers/review'])
    expect(choiceOf('verify#2/baseline', cards, stepRuns)).toEqual({ card: 'verify#2/baseline', path: 'verify#2/baseline' })
    // A line of the timeline is one round of the step.
    expect(choiceOf('verify#1/baseline', cards, stepRuns)).toEqual({ card: 'verify#2/baseline', path: 'verify#1/baseline' })
  })
  it('opens the reviewers that did not fit on the drawing', () => {
    expect(cards.some((c) => c.id === 'verify/more')).toBe(true)
    expect(paths('verify/more')).toEqual(expect.arrayContaining(['verify#1/reviewers/api', 'verify#2/reviewers/api', 'verify#2/reviewers/data']))
    expect(paths('verify/more')).not.toContain('verify#2/baseline')
    expect(choiceOf('verify#1/reviewers/api', cards, stepRuns)).toEqual({ card: 'verify/more', path: 'verify#1/reviewers/api' })
  })
  it('puts the steps that have no card with the plan, and never lets a card of GitHub claim a step', () => {
    expect(paths('classify')).toEqual(['base-checks', 'classify', 'explore', 'plan'])
    for (const id of ['ci', 'merge', 'approval', 'writeback']) expect(paths(id)).toEqual([])
    expect(choiceOf('merge', cards, stepRuns)).toEqual({ card: 'merge' })
    expect(choiceOf('gone', cards, stepRuns)).toEqual({ card: 'task' })
  })
  it('marks the card the open step is drawn on, also when it was picked from the list of its stage', () => {
    expect(markedCard({ card: 'verify', path: 'verify#1/baseline' }, cards)).toBe('verify#2/baseline')
    expect(markedCard({ card: 'verify' }, cards)).toBe('verify')
    expect(markedCard({ card: 'classify', path: 'base-checks' }, cards)).toBe('classify')
    // A step of the fix run is not a step of this drawing, whatever its path.
    expect(markedCard({ card: 'fixes', path: 'implement' }, cards)).toBe('fixes')
  })
  it('opens by itself on what runs, else on what failed, else on the task', () => {
    expect(automaticChoice(cards, stepRuns)).toEqual({ card: 'task' })
    const running = [...stepRuns.slice(0, 5), step('implement', { kind: 'generate', status: 'running', startedAt: 2000 })]
    const now = orchestrationOf({ run: { ...run, status: 'running', stepRuns: running } as never, task: { ...task, phase: 'working' } }, 9000).nodes
    expect(automaticChoice(now, running)).toEqual({ card: 'implement', path: 'implement' })
  })
  it('works for every task of the preview', () => {
    const world = mockWorld(1_800_000_000_000)
    for (const row of world.tasks) {
      const r = row.runId ? world.runs.get(row.runId) : undefined
      if (!r) continue
      const nodes = orchestrationOf({ run: r as never, task: row }, 1_800_000_000_000).nodes
      const reached = new Set(nodes.filter((n) => n.id !== 'task').flatMap((n) => stepsOfCard(n.id, nodes, r.stepRuns).map((s) => s.path)))
      expect(r.stepRuns.filter((s) => !reached.has(s.path)).map((s) => s.path), row.taskId).toEqual([])
    }
  })
})

describe('what is said about a step', () => {
  const verdicts = event({ type: 'verification.round', path: 'verify', round: 2, results: [{ category: 'review', verdict: 'fail', findings: ['The tab is lost.'] }, { category: 'baseline', verdict: 'fail', findings: ['x'] }] })
  it('says a review that found something did not pass, only in the round it did', () => {
    const second = stepRuns.find((s) => s.path === 'verify#2/reviewers/review') as StepRun
    const first = stepRuns.find((s) => s.path === 'verify#1/reviewers/review') as StepRun
    expect(verdictOf(second, run as never, [verdicts])).toMatchObject({ passed: false, findings: ['The tab is lost.'] })
    expect(outcomeOf(second, verdictOf(second, run as never, [verdicts]))).toEqual({ status: 'failed', label: 'Did not pass' })
    expect(verdictOf(first, run as never, [verdicts])).toBeUndefined()
    expect(linesOf([first, second], run as never, [verdicts], 0).map((l) => [l.title, l.outcome.label])).toEqual([['Round 1', 'Done'], ['Round 2', 'Did not pass']])
  })
  it('judges a command by its own exit code, not by another command of the same check', () => {
    expect(outcomeOf(step('verify#2/baseline', { kind: 'command', exitCode: 1 })).label).toBe('Did not pass')
    expect(verdictOf(step('verify#2/baseline', { kind: 'command', exitCode: 0 }), run as never, [verdicts])).toBeUndefined()
  })
  it('joins the calls of the step with those only the log kept, and never calls a finished step busy', () => {
    const s = step('implement', { toolCalls: [{ id: 'a', title: 'npm test', kind: 'execute', status: 'in_progress' }] })
    const calls = toolCallsOf(s, [event({ type: 'step.tool', path: 'implement', call: { id: 'a', title: 'npm test', kind: 'execute', status: 'completed' } }), event({ type: 'step.tool', path: 'implement', call: { id: 'b', title: 'a.ts', kind: 'read', status: 'in_progress' } }), event({ type: 'step.tool', path: 'other', call: { id: 'c', title: 'x' } })])
    expect(calls.map((c) => [c.id, c.status])).toEqual([['a', 'completed'], ['b', 'in_progress']])
    expect(toolState(calls[1]!, { status: 'succeeded' }).label).toBe('Result not kept')
    expect(toolState(calls[1]!, { status: 'running' }).label).toBe('Running')
    expect(toolSummary(calls)).toBe('1 command, 1 read')
  })
  it('leaves out what was not reported instead of showing a zero', () => {
    expect(usageOf(step('implement', { startedAt: 1000, finishedAt: 61_000, usage: { inputTokens: 2000, outputTokens: 10 } }), 0).map(([l]) => l)).toEqual(['Started', 'Ended', 'Took', 'Tokens read', 'Tokens written'])
    expect(settingsOf(step('verify#1/baseline', { kind: 'command', exitCode: null }))).toEqual([['Exit code', 'None: it was stopped']])
  })
  it('keeps the log of a step apart from the log of the run', () => {
    const events = [
      event({ type: 'workspace.created', mode: 'worktree', path: '/w', branch: 'agent/web-1' }),
      event({ type: 'step.started', step: step('implement') }),
      event({ type: 'policy.decision', path: 'implement', request: 'command', verdict: 'deny', ruleId: 'not-listed', program: 'curl' }),
      event({ type: 'step.delta', path: 'implement', text: 'x' }),
      verdicts
    ]
    expect(logOf(events, 'implement').map((l) => l.text)).toEqual(['Started', 'Asked to command: refused'])
    expect(logOf(events).map((l) => l.text)).toEqual(['Made the worktree agent/web-1', 'Round 2: Code review, Project checks did not pass'])
  })
  it('says what a card that is no step stands on', () => {
    expect(cardFacts('merge', task, run, 'develop')).toEqual(expect.arrayContaining([['Pull request', '#7 in a/b'], ['Into', 'develop'], ['Merged', 'Not yet'], ['Why it stands here', 'It needs an approval.']]))
    expect(cardFacts('task', task, run, 'develop')).toEqual(expect.arrayContaining([['Run', 'r1'], ['Task', 'WEB-1']]))
    // A stage of the run is not something on GitHub: its steps are what it has to show.
    expect(cardFacts('verify', task, run, 'develop')).toEqual([])
  })
})
