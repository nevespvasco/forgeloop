import { useCallback, useMemo } from 'react'
import { Meter, RunTimeline, type TimelineStep, type StageStatus, type TimelineBadgeTone } from '@nevespvasco/dark-ui-kit'
import { Callout } from '@/components/Callout'
import type { StepRun, StepRunStatus } from '@shared/domain'
import { explainModelSource } from '@shared/model-strategy'
import { CostLabel } from '@/components/CostLabel'
import { Icon } from '@/components/Icon'
import { KindGlyph } from '@/components/KindGlyph'
import { formatDuration, formatUsage } from '@/lib/format'
import { currentLevels } from '@/lib/levels'
import { inferGate, type ApprovalGate } from '@/lib/runReducer'
import { describeContext, describeLedger, describeLoopEnd, exitLabel, loopEndBadge, retryLabel, STEP_STATUS_LABEL, stepDurationMs } from '@/lib/runs'
import { KIND_META, KIND_TONE } from '@/lib/steps'
import { summarizeGroup, type TimelineNode } from '@/lib/timeline'
import { ContextMap } from './ContextMap'
import { GatePanel } from './GatePanel'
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
  projectPath?: string
  gates: Record<string, ApprovalGate>
  now: number
  onSaveToMemory(step: StepRun): void
  defaultModel?: string
}

/** What opens under a step's row: the failure, the approval, the agent's notes, its plan and tool calls, and the output. */
function StepBody({ node, ctx }: { node: TimelineNode; ctx: Ctx }) {
  const step = node.stepRun
  const gate = ctx.gates[step.path] ?? (step.status === 'awaiting-approval' ? inferGate(step) : undefined)
  return (
    <>
      {step.error ? (
        <Callout tone={step.status === 'failed' ? 'danger' : 'warning'} role="alert" icon={<Icon name={step.status === 'failed' ? 'errorCircle' : 'ban'} size={16} />} title={step.status === 'failed' ? 'Step failed' : 'Step stopped'}>
          {step.error}
        </Callout>
      ) : null}
      {step.status === 'awaiting-approval' ? (
        <GatePanel runId={ctx.runId} step={step} gate={gate} {...(ctx.projectPath ? { projectPath: ctx.projectPath } : {})} />
      ) : step.kind !== 'loop' ? (
        <>
          {step.agentNotes?.length ? (
            <Callout tone="info" role="status" icon={<Icon name="info" size={16} />}>
              {step.agentNotes.join(' ')}
            </Callout>
          ) : null}
          {step.context ? (() => {
            const c = describeContext(step.context)
            return <Meter value={c.value} max={c.max} label={`Agent context: ${c.text}`} valueText={c.text} />
          })() : null}
          <ContextMap step={step} />
          <PlanPanel entries={step.plan} />
          <ToolTimeline calls={step.toolCalls} />
          <StepOutput step={step} runId={ctx.runId} onSaveToMemory={ctx.onSaveToMemory} />
        </>
      ) : null}
    </>
  )
}

function toStep(node: TimelineNode, ctx: Ctx, branch: boolean, group?: string): TimelineStep {
  const step = node.stepRun
  const isGroup = step.kind === 'parallel'
  const hasContent = step.status !== 'pending' && step.status !== 'skipped'
  const duration = stepDurationMs(step, ctx.now)
  const model = [step.providerName ?? step.providerId, step.model].filter(Boolean).join(' · ')
  const exit = step.kind === 'command' || step.kind === 'device' ? exitLabel(step.exitCode) : undefined
  const retries = step.retries ?? 0
  const end = step.loopEnd ? loopEndBadge(step.loopEnd) : undefined

  const badges: NonNullable<TimelineStep['badges']> = []
  if (retries > 0) badges.push({ id: 'retries', label: retryLabel(retries), tone: 'warning', icon: <Icon name="refresh" size={12} />, title: `You rejected the output and asked for another attempt (${retryLabel(retries)})` })
  if (step.loopEnd && end) badges.push({ id: 'loop-end', label: end.text, tone: end.tone, icon: <Icon name={step.loopEnd.reason === 'limit' ? 'alert' : 'check'} size={12} />, title: describeLoopEnd(step.loopEnd).text })
  if (step.cliEdits) badges.push({ id: 'edits', label: 'Edits files', icon: <Icon name="edit" size={12} />, title: 'The command-line model was allowed to edit files in the project folder directly. Look at what changed with your Git tools (git status, git diff).' })
  if (exit) badges.push({ id: 'exit', label: exit.text, tone: EXIT_TONE[exit.tone], title: step.exitCode === 0 ? 'The command succeeded' : 'The command failed, but this step is allowed to fail' })

  const showModel = model !== '' && model !== ctx.defaultModel && !branch && step.status !== 'skipped'
  const meta = (
    <>
      {showModel ? <span className="truncate" title={step.modelSource ? `${model}, chosen by the ${explainModelSource(step.modelSource, currentLevels())}` : model}>{model}</span> : null}
      {step.usage ? <span>{formatUsage(step.usage)}</span> : null}
      {step.usage ? <CostLabel usage={step.usage} focusable={false} /> : null}
      {duration !== undefined && step.status !== 'skipped' ? <span className="font-mono">{formatDuration(duration)}</span> : null}
    </>
  )

  const summary = isGroup ? summarizeGroup(node.children.map((c) => c.stepRun)) : undefined
  const ledger = step.ledger ? describeLedger(step.ledger) : undefined
  const loopEnd = step.loopEnd ? describeLoopEnd(step.loopEnd) : undefined
  const children: TimelineStep[] = isGroup
    ? node.children.map((child) => toStep(child, ctx, true))
    : node.iterations.flatMap((it) => it.nodes.map((child) => toStep(child, ctx, false, `${step.kind === 'for-each' ? 'Item' : 'Iteration'} ${it.iteration}`)))

  return {
    id: step.path,
    title: step.title,
    status: STATUS[step.status],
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
              <Meter
                value={summary.total - (summary.counts.pending ?? 0) - (summary.counts.running ?? 0) - (summary.counts['awaiting-approval'] ?? 0)}
                max={Math.max(1, summary.total)}
                label="Parallel steps finished"
                caption={summary.text}
              />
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
            <Callout tone={loopEnd.tone} role="note" icon={<Icon name={step.loopEnd?.reason === 'limit' ? 'alert' : step.loopEnd?.reason === 'stop-text' ? 'checkCircle' : 'loop'} size={14} />}>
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
      <Meter value={ledger.built} max={Math.max(1, ledger.total)} label="Slices built" caption={ledger.caption} />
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
export function RunSteps({ timeline, isOpen, onToggle, runId, projectPath, gates, now, onSaveToMemory, defaultModel }: Props) {
  const ctx: Ctx = { runId, gates, now, onSaveToMemory, ...(projectPath ? { projectPath } : {}), ...(defaultModel ? { defaultModel } : {}) }
  const steps = useMemo(() => timeline.map((node) => toStep(node, ctx, false)), [timeline, gates, now, runId, projectPath, defaultModel, onSaveToMemory]) // eslint-disable-line react-hooks/exhaustive-deps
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
