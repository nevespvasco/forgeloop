import { useCallback, useMemo, useState } from 'react'
import { Disclosure, RunTimeline, type TimelineStep, type StageStatus, type TimelineBadgeTone } from 'aifactory-ui'
import { Callout } from '@/components/Callout'
import type { StepRun, StepRunStatus } from '@shared/domain'
import { explainModelSource } from '@shared/model-strategy'
import { CostLabel } from '@/components/CostLabel'
import { Icon } from '@/components/Icon'
import { KindGlyph } from '@/components/KindGlyph'
import { formatDuration } from '@/lib/format'
import { currentLevels } from '@/lib/levels'
import { describeContext, describeLedger, describeLoopEnd, exitLabel, loopEndBadge, modelLabel, retryLabel, STEP_STATUS_LABEL, stepDurationMs } from '@/lib/runs'
import type { Stage, StageModel } from '@/lib/stages'
import { KIND_META, KIND_TONE } from '@/lib/steps'
import { summarizeGroup, type TimelineNode } from '@/lib/timeline'
import { ContextMap } from './ContextMap'
import { PlanPanel } from './PlanPanel'
import { StepOutput } from './StepOutput'
import { ToolTimeline } from './ToolTimeline'

const STATUS: Record<StepRunStatus, StageStatus> = {
  pending: 'pending',
  running: 'running',
  'awaiting-approval': 'waiting',
  succeeded: 'succeeded',
  failed: 'failed',
  skipped: 'skipped',
  cancelled: 'cancelled'
}
const STATUS_LABELS: Record<StageStatus, string> = {
  pending: STEP_STATUS_LABEL.pending,
  running: STEP_STATUS_LABEL.running,
  waiting: STEP_STATUS_LABEL['awaiting-approval'],
  succeeded: STEP_STATUS_LABEL.succeeded,
  failed: STEP_STATUS_LABEL.failed,
  skipped: STEP_STATUS_LABEL.skipped,
  cancelled: STEP_STATUS_LABEL.cancelled
}
const EXIT_TONE: Record<'success' | 'warning' | 'error', TimelineBadgeTone> = { success: 'success', warning: 'warning', error: 'danger' }

interface Ctx {
  runId: string
  now: number
  onSaveToMemory(step: StepRun): void
  onGoToWaiting(): void
}

/** What the agent had and did on the way to its answer: useful while it works, one press away once the answer is there. */
function StepWork({ step }: { step: StepRun }) {
  const context = step.context ? describeContext(step.context) : undefined
  return (
    <>
      {context ? <p className="muted">Agent context: {context.text}</p> : null}
      <PlanPanel entries={step.plan} />
      <ToolTimeline calls={step.toolCalls} />
      <ContextMap step={step} />
    </>
  )
}

/** What opens under a step's row: what went wrong, the agent's notes, what it wrote, and how it got there. */
function StepBody({ node, ctx }: { node: TimelineNode; ctx: Ctx }) {
  const step = node.stepRun
  const [work, setWork] = useState(false)
  const hasWork = !!step.context || !!step.plan?.length || !!step.toolCalls?.length || !!step.promptParts
  const live = step.status === 'running'
  return (
    <>
      {step.error ? (
        <Callout tone={step.status === 'failed' ? 'danger' : 'warning'} role="note" icon={<Icon name={step.status === 'failed' ? 'errorCircle' : 'ban'} size={16} />} title={step.status === 'failed' ? 'Step failed' : 'Step stopped'}>
          {step.error}
        </Callout>
      ) : null}
      {step.status === 'awaiting-approval' ? (
        // The question itself is in the card above the list, once: two copies would hold two half-written answers.
        <p className="muted">This step waits for your answer. <button type="button" className="link-button" onClick={ctx.onGoToWaiting}>Go to the question</button></p>
      ) : step.kind !== 'loop' ? (
        <>
          {step.agentNotes?.length ? (
            <Callout tone="info" role="status" icon={<Icon name="info" size={16} />}>
              {step.agentNotes.join(' ')}
            </Callout>
          ) : null}
          {step.cliEdits ? <p className="muted">This step may have changed files in the project folder directly. Look at what changed with your Git tools (git status, git diff).</p> : null}
          {live && hasWork ? <StepWork step={step} /> : null}
          <StepOutput step={step} runId={ctx.runId} onSaveToMemory={ctx.onSaveToMemory} />
          {!live && hasWork ? (
            <Disclosure open={work} onOpenChange={setWork} summary="How it got there">
              {work ? <div className="step-work"><StepWork step={step} /></div> : null}
            </Disclosure>
          ) : null}
        </>
      ) : null}
    </>
  )
}

/** A step inside a loop or group has no stage of its own: its expected model is in the parent's list, by title. None when two match. */
function modelOfChild(step: StepRun, parent: Stage | undefined): readonly StageModel[] {
  const found = (parent?.models ?? []).filter((m) => m.expected && m.steps?.includes(step.title))
  return found.length === 1 && found[0] ? [{ label: found[0].short, short: found[0].short, expected: true }] : []
}

/** The models of a row: what ran or, before it starts, what the choices made so far point at. */
function modelsText(models: readonly StageModel[]): { text: string; title: string; expected: boolean } | undefined {
  if (models.length === 0) return undefined
  const expected = models.every((m) => m.expected)
  const first = models[0]
  const text = models.length === 1 && first ? first.label : [...new Set(models.map((m) => m.short))].join(', ')
  const list = models.map((m) => (m.steps?.length ? `${m.steps.join(', ')}: ${m.label}` : m.label)).join('\n')
  return { text, title: expected ? `${list}\nExpected. It is settled when the step starts.` : list, expected }
}

function toStep(node: TimelineNode, ctx: Ctx, group?: string, stage?: Stage, parent?: Stage): TimelineStep {
  const step = node.stepRun
  const isGroup = step.kind === 'parallel'
  const hasContent = step.status !== 'pending' && step.status !== 'skipped'
  const duration = stepDurationMs(step, ctx.now)
  const ran = modelLabel(step)
  const models = modelsText(ran && !stage ? [{ label: ran, short: step.model ?? ran, expected: false }] : (stage?.models ?? modelOfChild(step, parent)))
  // Exit codes, retries and a skip's reason have a place of their own on the row.
  const progress = stage?.detail && (step.kind === 'loop' || step.kind === 'for-each' || isGroup) && step.status !== 'skipped' ? stage.detail : undefined
  const exit = step.kind === 'command' || step.kind === 'device' ? exitLabel(step.exitCode) : undefined
  const retries = step.retries ?? 0
  const end = step.loopEnd ? loopEndBadge(step.loopEnd) : undefined

  const badges: NonNullable<TimelineStep['badges']> = []
  if (retries > 0) badges.push({ id: 'retries', label: retryLabel(retries), tone: 'warning', icon: <Icon name="refresh" size={12} />, title: 'You asked for another try' })
  if (step.loopEnd && end) badges.push({ id: 'loop-end', label: end.text, tone: end.tone, icon: <Icon name={end.tone === 'warning' ? 'alert' : 'check'} size={12} />, title: describeLoopEnd(step.loopEnd).text })
  if (step.cliEdits) badges.push({ id: 'edits', label: 'Edits files', icon: <Icon name="edit" size={12} />, title: 'The model could change files in the project folder directly' })
  if (exit) badges.push({ id: 'exit', label: exit.text, tone: EXIT_TONE[exit.tone], title: step.exitCode === 0 ? 'The command succeeded' : 'The command failed, but this step is allowed to fail' })

  const why = step.modelSource ? `, chosen by the ${explainModelSource(step.modelSource, currentLevels())}` : ''
  const meta = (
    <>
      {progress ? <span>{progress}</span> : null}
      {models && step.status !== 'skipped' ? <span className="run-steps__model" title={`${models.title}${why}`}>{models.text}{models.expected ? ' (expected)' : ''}</span> : null}
      {step.usage ? <span className="run-steps__cost"><CostLabel usage={step.usage} focusable={false} /></span> : null}
      {duration !== undefined && step.status !== 'skipped' ? <span className="font-mono">{formatDuration(duration)}</span> : null}
    </>
  )

  const summary = isGroup ? summarizeGroup(node.children.map((c) => c.stepRun)) : undefined
  const ledger = step.ledger ? describeLedger(step.ledger) : undefined
  const loopEnd = step.loopEnd ? describeLoopEnd(step.loopEnd) : undefined
  const children: TimelineStep[] = isGroup
    ? node.children.map((child) => toStep(child, ctx, undefined, undefined, stage ?? parent))
    : node.iterations.flatMap((it) => it.nodes.map((child) => toStep(child, ctx, `${step.kind === 'for-each' ? 'Item' : 'Round'} ${it.iteration}`, undefined, stage ?? parent)))

  return {
    id: step.path,
    title: step.title,
    status: STATUS[step.status],
    // The check says it to the eye; the row's own name has to say it too.
    ...(step.status === 'succeeded' ? { statusText: <span className="sr-only">{STEP_STATUS_LABEL.succeeded}</span> } : {}),
    kind: (
      <span data-tone={KIND_TONE[step.kind]} className="inline-flex items-center gap-1">
        <KindGlyph kind={step.kind} size={12} live={step.status === 'running'} />
        {KIND_META[step.kind].label}
      </span>
    ),
    badges,
    meta,
    ...(step.status === 'skipped' ? { note: <><strong>Skipped.</strong> {step.skipReason ?? 'This step did not run.'}</> } : {}),
    ...(hasContent && !isGroup ? { body: <StepBody node={node} ctx={ctx} /> } : {}),
    ...(isGroup && summary
      ? {
          summary: (
            <>
              {step.error ? <Callout tone="danger" role="alert" icon={<Icon name="errorCircle" size={16} />} title="A parallel step failed">{step.error}</Callout> : null}
              <p className="muted">{summary.text}</p>
            </>
          ),
          branches: true
        }
      : {}),
    ...(ledger ? { summary: <SliceLedger ledger={ledger} /> } : {}),
    ...(children.length > 0 ? { children } : {}),
    ...(loopEnd
      ? {
          footer: (
            <Callout tone={loopEnd.tone} role="note" icon={<Icon name={loopEnd.tone === 'warning' ? 'alert' : step.loopEnd?.reason === 'stop-text' ? 'checkCircle' : 'loop'} size={14} />}>
              {loopEnd.text}
            </Callout>
          )
        }
      : {}),
    ...(group ? { group } : {})
  }
}

const SLICE_STATE: Record<ReturnType<typeof describeLedger>['rows'][number]['state'], { icon: 'check' | 'alert' | 'loop' | 'circle'; label: string }> = {
  built: { icon: 'check', label: 'built' },
  failing: { icon: 'alert', label: 'built, checks still failing' },
  current: { icon: 'loop', label: 'being built' },
  waiting: { icon: 'circle', label: 'not started' }
}

/** A slice loop's ledger (ADR-0133): how many slices are built, and each one. Titles are model text, rendered as plain text. */
function SliceLedger({ ledger }: { ledger: ReturnType<typeof describeLedger> }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="muted">{ledger.caption}</p>
      <ol className="flex flex-col gap-1 text-sm" aria-label="Slices">
        {ledger.rows.map((row) => (
          <li key={row.title} className="flex items-center gap-2" data-state={row.state}>
            <Icon name={SLICE_STATE[row.state].icon} size={12} aria-hidden />
            <span className="truncate">{row.title}</span>
            <span className="sr-only">: {SLICE_STATE[row.state].label}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}

interface Props extends Omit<Ctx, 'now'> {
  timeline: TimelineNode[]
  /** The same steps as the stage model sees them: progress of a loop or group, and the model a step will use. */
  stages: Stage[]
  now: number
  /** Whether a step starts open: the running, waiting and failed ones and the last that succeeded, unless the user chose. */
  isOpen(step: StepRun): boolean
  /** Called with the step whose row was opened or closed. */
  onToggle(step: StepRun, open: boolean): void
}

function walk(nodes: TimelineNode[], out: StepRun[] = []): StepRun[] {
  for (const node of nodes) {
    out.push(node.stepRun)
    walk(node.children, out)
    for (const it of node.iterations) walk(it.nodes, out)
  }
  return out
}

/** The steps of a run as the kit's timeline: nested loops and parallel groups, a body that opens under each row. */
export function RunSteps({ timeline, stages, isOpen, onToggle, runId, now, onSaveToMemory, onGoToWaiting }: Props) {
  const steps = useMemo(() => {
    const byPath = new Map(stages.map((s) => [s.path, s]))
    return timeline.map((node) => toStep(node, { runId, now, onSaveToMemory, onGoToWaiting }, undefined, byPath.get(node.stepRun.path)))
  }, [timeline, stages, now, runId, onSaveToMemory, onGoToWaiting])
  const all = useMemo(() => walk(timeline), [timeline])
  const openIds = all.filter(isOpen).map((s) => s.path)
  const change = useCallback(
    (next: string[]) => {
      const was = new Set(openIds)
      const will = new Set(next)
      for (const step of all) if (was.has(step.path) !== will.has(step.path)) onToggle(step, will.has(step.path))
    },
    [openIds, all, onToggle]
  )
  return <RunTimeline className="run-steps" steps={steps} openIds={openIds} onOpenIdsChange={change} labels={{ steps: 'Steps', status: STATUS_LABELS }} />
}
