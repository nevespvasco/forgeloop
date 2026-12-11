import type { StepRun } from '@shared/domain'
import { explainModelSource } from '@shared/model-strategy'
import { Badge, StatusIcon, type Tone } from '@/components/Badge'
import { CostLabel } from '@/components/CostLabel'
import { Collapse } from '@/components/Collapse'
import { Icon, type IconName } from '@/components/Icon'
import { MetaRow } from '@/components/MetaRow'
import { Meter } from '@/components/Meter'
import { Duration } from '@/components/RelativeTime'
import { SectionHeading } from '@/components/SectionHeading'
import { KindBadge, StatusLabel } from '@/components/StatusLabel'
import { formatUsage } from '@/lib/format'
import { currentLevels } from '@/lib/levels'
import { inferGate, type ApprovalGate } from '@/lib/runReducer'
import { describeLoopEnd, exitLabel, loopEndBadge, retryLabel, STEP_STATUS_LABEL, stepDurationMs } from '@/lib/runs'
import { KIND_META, KIND_TONE } from '@/lib/steps'
import { summarizeGroup, type TimelineNode } from '@/lib/timeline'
import { ContextMap } from './ContextMap'
import { GatePanel } from './GatePanel'
import { StepOutput } from './StepOutput'
import { PlanPanel } from './PlanPanel'
import { ToolTimeline } from './ToolTimeline'

interface Props {
  runId: string
  /** Working directory shown on command approvals. */
  projectPath?: string
  node: TimelineNode
  gates: Record<string, ApprovalGate>
  now: number
  isOpen(step: StepRun): boolean
  onToggle(step: StepRun): void
  onSaveToMemory(step: StepRun): void
  /** A child shown side by side inside a parallel group. */
  branch?: boolean
  /** The run's only `Provider · model`; rows that match it do not repeat it. */
  defaultModel?: string
}

/** Succeeded is the expected outcome: the green check says it, so the row does not spell it out as well. */
const QUIET_STATUSES: ReadonlySet<StepRun['status']> = new Set(['succeeded'])

const STATUS_TONE: Record<StepRun['status'], Tone> = {
  pending: 'neutral',
  running: 'info',
  'awaiting-approval': 'accent',
  succeeded: 'success',
  failed: 'error',
  skipped: 'neutral',
  cancelled: 'neutral'
}

const loopEndIcon = (reason: string): IconName => (reason === 'limit' ? 'alert' : reason === 'stop-text' ? 'checkCircle' : 'loop')

export function StepItem({ runId, projectPath, node, gates, now, isOpen, onToggle, onSaveToMemory, branch, defaultModel }: Props) {
  const { stepRun: step } = node
  const isLoop = step.kind === 'loop'
  const isGroup = step.kind === 'parallel'
  const open = isOpen(step)
  const duration = stepDurationMs(step, now)
  const gate = gates[step.path] ?? (step.status === 'awaiting-approval' ? inferGate(step) : undefined)
  const panelId = `step-panel-${step.path}`
  const model = [step.providerName ?? step.providerId, step.model].filter(Boolean).join(' · ')
  const hasContent = step.status !== 'pending' && step.status !== 'skipped'
  const exit = step.kind === 'command' || step.kind === 'device' ? exitLabel(step.exitCode) : undefined
  const retries = step.retries ?? 0
  const summary = isGroup ? summarizeGroup(node.children.map((c) => c.stepRun)) : undefined
  const finishedChildren = summary ? summary.total - (summary.counts.pending ?? 0) - (summary.counts.running ?? 0) - (summary.counts['awaiting-approval'] ?? 0) : 0

  return (
    <li className={`timeline__item timeline__item--${step.status}${branch ? ' timeline__item--branch' : ''}`} data-step-path={step.path}>
      <div className="timeline__rail" aria-hidden="true" />
      <div className="timeline__marker"><StatusIcon status={step.status} /></div>
      <div className="timeline__card">
        <button
          type="button"
          className="timeline__header"
          aria-expanded={hasContent && !isGroup ? open : undefined}
          aria-controls={hasContent && !isGroup ? panelId : undefined}
          disabled={!hasContent || isGroup}
          onClick={() => onToggle(step)}
        >
          <span className="timeline__title">{step.title}</span>
          <span className="timeline__kind" data-tone={KIND_TONE[step.kind]}>
            <KindBadge kind={step.kind} label={KIND_META[step.kind].label} live={step.status === 'running'} />
          </span>
          {retries > 0 ? (
            <Badge tone="warning" icon="refresh" title={`You rejected the output and asked for another attempt (${retryLabel(retries)})`}>{retryLabel(retries)}</Badge>
          ) : null}
          {step.loopEnd && loopEndBadge(step.loopEnd) ? (
            <Badge tone={loopEndBadge(step.loopEnd)?.tone} icon={step.loopEnd.reason === 'limit' ? 'alert' : 'check'} title={describeLoopEnd(step.loopEnd).text}>{loopEndBadge(step.loopEnd)?.text}</Badge>
          ) : null}
          {step.cliEdits ? (
            <Badge tone="neutral" icon="edit" title="The command-line model was allowed to edit files in the project folder directly. Look at what changed with your Git tools (git status, git diff).">Edits files</Badge>
          ) : null}
          {exit ? (
            <span className={`exit-chip exit-chip--${exit.tone}`} title={step.exitCode === 0 ? 'The command succeeded' : 'The command failed, but this step is allowed to fail'}>{exit.text}</span>
          ) : null}
          {QUIET_STATUSES.has(step.status) ? null : (
            <StatusLabel tone={STATUS_TONE[step.status]}>{STEP_STATUS_LABEL[step.status]}</StatusLabel>
          )}
          <span className="timeline__tail">
            <MetaRow
              className="timeline__meta"
              items={[
                model && model !== defaultModel && !branch && step.status !== 'skipped' ? (
                  <span key="model" className="timeline__model truncate" title={step.modelSource ? `${model}, chosen by the ${explainModelSource(step.modelSource, currentLevels())}` : model}>{model}</span>
                ) : null,
                step.usage ? <span key="usage" className="timeline__usage">{formatUsage(step.usage)}</span> : null,
                step.usage ? <CostLabel key="cost" usage={step.usage} focusable={false} /> : null,
                duration !== undefined && step.status !== 'skipped' ? <Duration key="duration" ms={duration} className="timeline__duration" /> : null
              ]}
            />
            {hasContent && !isGroup ? <Icon name="chevronRight" size={14} className="chevron-turn" /> : null}
          </span>
        </button>

        {step.status === 'skipped' ? (
          <p className="timeline__skip">
            <Icon name="skip" size={13} />
            <span><strong>Skipped.</strong> {step.skipReason ?? 'This step did not run.'}</span>
          </p>
        ) : null}

        {hasContent && !isGroup ? (
          <Collapse open={open} id={panelId}>
          <div className="timeline__body">
            {step.error ? (
              <div className={`callout ${step.status === 'failed' ? 'callout--error' : 'callout--warning'}`} role="alert">
                <Icon name={step.status === 'failed' ? 'errorCircle' : 'ban'} size={16} />
                <div className="callout__body">
                  <div className="callout__title">{step.status === 'failed' ? 'Step failed' : 'Step stopped'}</div>
                  {step.error}
                </div>
              </div>
            ) : null}
            {step.status === 'awaiting-approval' ? (
              <GatePanel runId={runId} step={step} gate={gate} projectPath={projectPath} />
            ) : !isLoop ? (
              <>
                {step.agentNotes?.length ? (
                  <div className="callout callout--info" role="status">
                    <Icon name="info" size={16} />
                    <div className="callout__body">{step.agentNotes.join(' ')}</div>
                  </div>
                ) : null}
                {step.context && step.context.size > 0 ? (
                  <Meter
                    size="sm"
                    label="Agent context"
                    ratio={step.context.used / step.context.size}
                    valueText={`${Math.round((step.context.used / step.context.size) * 100)}% used`}
                  />
                ) : null}
                <ContextMap step={step} />
                <PlanPanel entries={step.plan} />
                <ToolTimeline calls={step.toolCalls} />
                <StepOutput step={step} runId={runId} onSaveToMemory={onSaveToMemory} />
              </>
            ) : null}
          </div>
          </Collapse>
        ) : null}

        {isGroup && summary ? (
          <div className="timeline__group">
            <div className="timeline__group-summary" role="status">
              <span className="timeline__group-count">{summary.text}</span>
              <Meter
                className="timeline__group-progress"
                size="sm"
                level="neutral"
                label="Parallel steps finished"
                ratio={finishedChildren / Math.max(1, summary.total)}
                valueText={`${finishedChildren} of ${summary.total} finished`}
              />
            </div>
            {step.error ? (
              <div className="callout callout--error" role="alert">
                <Icon name="errorCircle" size={16} />
                <div className="callout__body"><div className="callout__title">A parallel step failed</div>{step.error}</div>
              </div>
            ) : null}
            <ul className="timeline timeline--branches" aria-label={`${step.title}: parallel steps`}>
              {node.children.map((child) => (
                <StepItem
                  key={child.stepRun.path}
                  branch
                  runId={runId}
                  projectPath={projectPath}
                  node={child}
                  gates={gates}
                  now={now}
                  isOpen={isOpen}
                  onToggle={onToggle}
                  onSaveToMemory={onSaveToMemory}
                  defaultModel={defaultModel}
                />
              ))}
            </ul>
          </div>
        ) : null}

        {node.iterations.length > 0 ? (
          <div className="timeline__loop">
            {node.iterations.map((group) => (
              <section key={group.iteration} className="timeline__iteration" aria-label={`${step.kind === 'for-each' ? 'Item' : 'Iteration'} ${group.iteration}`}>
                <SectionHeading as="h4" size="sub">{`${step.kind === 'for-each' ? 'Item' : 'Iteration'} ${group.iteration}`}</SectionHeading>
                <ol className="timeline">
                  {group.nodes.map((child) => (
                    <StepItem
                      key={child.stepRun.path}
                      runId={runId}
                      projectPath={projectPath}
                      node={child}
                      gates={gates}
                      now={now}
                      isOpen={isOpen}
                      onToggle={onToggle}
                      onSaveToMemory={onSaveToMemory}
                      defaultModel={defaultModel}
                    />
                  ))}
                </ol>
              </section>
            ))}
            {node.stepRun.loopEnd ? (
              <div className="timeline__loop-result" role="note">
                <StatusLabel tone={describeLoopEnd(node.stepRun.loopEnd).tone} icon={loopEndIcon(node.stepRun.loopEnd.reason)}>
                  {describeLoopEnd(node.stepRun.loopEnd).text}
                </StatusLabel>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </li>
  )
}
