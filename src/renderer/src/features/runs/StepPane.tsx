import { useState, type ReactNode } from 'react'
import { Disclosure } from 'aifactory-ui'
import type { StepRun } from '@shared/domain'
import { explainModelSource } from '@shared/model-strategy'
import { StatusPill } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Callout } from '@/components/Callout'
import { CostLabel } from '@/components/CostLabel'
import { Icon } from '@/components/Icon'
import { formatDateTime, formatDuration, formatUsage } from '@/lib/format'
import { currentLevels } from '@/lib/levels'
import { describeContext, describeLedger, describeLoopEnd, exitLabel, modelLabel, retryLabel, STEP_STATUS_LABEL, stepDurationMs } from '@/lib/runs'
import { KIND_META } from '@/lib/steps'
import { summarizeGroup, type TimelineNode } from '@/lib/timeline'
import { ContextMap } from './ContextMap'
import { PlanPanel } from './PlanPanel'
import { StepOutput } from './StepOutput'
import { ToolTimeline } from './ToolTimeline'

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

const SLICE_STATE: Record<ReturnType<typeof describeLedger>['rows'][number]['state'], { icon: 'check' | 'alert' | 'loop' | 'circle'; label: string }> = {
  built: { icon: 'check', label: 'built' },
  failing: { icon: 'alert', label: 'built, checks still failing' },
  current: { icon: 'loop', label: 'being built' },
  waiting: { icon: 'circle', label: 'not started' }
}

/** A slice loop's ledger (ADR-0133): how many slices are built, and each one. Titles are model text, rendered as plain text. */
function SliceLedger({ ledger }: { ledger: ReturnType<typeof describeLedger> }) {
  return (
    <section className="pane-section">
      <h3>{ledger.caption}</h3>
      <ol className="run-step__slices" aria-label="Slices">
        {ledger.rows.map((row) => (
          <li key={row.title} data-state={row.state}>
            <Icon name={SLICE_STATE[row.state].icon} size={14} aria-hidden />
            <span>{row.title}</span>
            <span className="muted">{SLICE_STATE[row.state].label}</span>
          </li>
        ))}
      </ol>
    </section>
  )
}

function Facts({ step, now, expectedModel }: { step: StepRun; now: number; expectedModel: string | undefined }) {
  const ran = modelLabel(step)
  const took = stepDurationMs(step, now)
  const exit = step.kind === 'command' || step.kind === 'device' ? exitLabel(step.exitCode) : undefined
  const fact = (label: string, value: ReactNode): ReactNode => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
  return (
    <dl className="run-step__facts">
      {fact('Kind', KIND_META[step.kind].label)}
      {ran ? fact('Model', step.modelSource ? <>{ran} <span className="muted">chosen by the {explainModelSource(step.modelSource, currentLevels())}</span></> : ran) : expectedModel ? fact('Model', <>{expectedModel} <span className="muted">settled when the step starts</span></>) : null}
      {step.startedAt !== undefined ? fact('Started', formatDateTime(step.startedAt)) : null}
      {took !== undefined && step.status !== 'skipped' ? fact('Took', formatDuration(took)) : null}
      {step.usage ? fact('Tokens', formatUsage(step.usage)) : null}
      {step.usage?.costUsd !== undefined ? fact('Cost', <CostLabel usage={step.usage} />) : null}
      {exit ? fact('Ended with', <>{exit.text}{step.exitCode === 0 ? '' : <span className="muted"> this step is allowed to fail</span>}</>) : null}
      {step.retries ? fact('Tries', retryLabel(step.retries)) : null}
    </dl>
  )
}

interface Props {
  node: TimelineNode
  runId: string
  now: number
  expectedModel: string | undefined
  /** Set when another step is running and this one was picked: goes back to following the run. */
  onFollow?: (() => void) | undefined
  onSaveToMemory(step: StepRun): void
  onGoToWaiting(): void
}

/** The step chosen in the list: its facts, what went wrong, what it wrote, and how it got there. */
export function StepPane({ node, runId, now, expectedModel, onFollow, onSaveToMemory, onGoToWaiting }: Props) {
  const step = node.stepRun
  const [work, setWork] = useState(false)
  const holds = step.kind === 'loop' || step.kind === 'parallel'
  const hasWork = !!step.context || !!step.plan?.length || !!step.toolCalls?.length || !!step.promptParts
  const live = step.status === 'running'
  const started = step.status !== 'pending' && step.status !== 'skipped'
  const ledger = step.ledger ? describeLedger(step.ledger) : undefined
  const loopEnd = step.loopEnd ? describeLoopEnd(step.loopEnd) : undefined
  const attention = live || step.status === 'failed' || step.status === 'awaiting-approval'
  return (
    <div className="run-step">
      <div className="pane__head">
        <h2 className="pane__title">{step.title}</h2>
        {attention ? <StatusPill status={step.status} /> : <span className="run-state">{STEP_STATUS_LABEL[step.status]}</span>}
        {onFollow ? <Button size="sm" variant="ghost" onClick={onFollow}>Show the running step</Button> : null}
      </div>
      <div className="pane__scroll">
        <div className="run-step__body">
          <Facts step={step} now={now} expectedModel={expectedModel} />
          {step.error ? (
            <Callout tone={step.status === 'failed' ? 'danger' : 'warning'} role="note" icon={<Icon name={step.status === 'failed' ? 'errorCircle' : 'ban'} size={16} />} title={step.status === 'failed' ? (step.kind === 'parallel' ? 'A parallel step failed' : 'Step failed') : 'Step stopped'}>
              {step.error}
            </Callout>
          ) : null}
          {loopEnd ? (
            <Callout tone={loopEnd.tone} role="note" icon={<Icon name={loopEnd.tone === 'warning' ? 'alert' : step.loopEnd?.reason === 'stop-text' ? 'checkCircle' : 'loop'} size={14} />}>
              {loopEnd.text}
            </Callout>
          ) : null}
          {step.status === 'skipped' ? <p><strong>Skipped.</strong> {step.skipReason ?? 'This step did not run.'}</p> : null}
          {step.status === 'pending' ? <p className="muted">This step has not started. What it writes appears here.</p> : null}
          {step.kind === 'parallel' ? <p className="muted">{summarizeGroup(node.children.map((c) => c.stepRun)).text}</p> : null}
          {holds && started ? <p className="muted">What the steps inside wrote is in their own rows.</p> : null}
          {ledger ? <SliceLedger ledger={ledger} /> : null}
          {step.status === 'awaiting-approval' ? (
            // The question itself is above the list, once: two copies would hold two half-written answers.
            <p className="muted">This step waits for your answer. <button type="button" className="link-button" onClick={onGoToWaiting}>Go to the question</button></p>
          ) : started && !holds ? (
            <>
              {step.agentNotes?.length ? (
                <Callout tone="info" role="status" icon={<Icon name="info" size={16} />}>
                  {step.agentNotes.join(' ')}
                </Callout>
              ) : null}
              {step.cliEdits ? <p className="muted">This step may have changed files in the project folder directly. Look at what changed with your Git tools (git status, git diff).</p> : null}
              {live && hasWork ? <StepWork step={step} /> : null}
              <StepOutput step={step} runId={runId} onSaveToMemory={onSaveToMemory} />
              {!live && hasWork ? (
                <Disclosure open={work} onOpenChange={setWork} summary="How it got there">
                  {work ? <div className="step-work"><StepWork step={step} /></div> : null}
                </Disclosure>
              ) : null}
            </>
          ) : null}
        </div>
      </div>
    </div>
  )
}
