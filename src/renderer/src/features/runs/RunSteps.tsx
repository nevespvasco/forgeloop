import { useMemo } from 'react'
import type { StepRun } from '@shared/domain'
import { StatusIcon } from '@/components/Badge'
import { CostLabel } from '@/components/CostLabel'
import { KindGlyph } from '@/components/KindGlyph'
import { formatDuration } from '@/lib/format'
import { describeLedger, exitLabel, loopEndBadge, modelLabel, retryLabel, STEP_STATUS_LABEL, stepDurationMs } from '@/lib/runs'
import type { Stage, StageModel } from '@/lib/stages'
import { KIND_META, KIND_TONE } from '@/lib/steps'
import type { TimelineNode } from '@/lib/timeline'
import { stepLines, type StepLine } from './runView'

/** The models of a row: what ran or, before it starts, what the choices made so far point at. */
function modelsText(models: readonly StageModel[]): string | undefined {
  const first = models[0]
  if (!first) return undefined
  const text = models.length === 1 ? first.label : [...new Set(models.map((m) => m.short))].join(', ')
  return models.every((m) => m.expected) ? `${text} (expected)` : text
}

/** What a step ran on. A step inside a loop or group has no stage of its own: its expected model is in the top one's list, by title. None when two match. */
export function modelOfLine({ node, depth }: Pick<StepLine, 'node' | 'depth'>, stage: Stage | undefined): string | undefined {
  const step = node.stepRun
  const ran = modelLabel(step)
  if (depth === 0) return modelsText(stage?.models ?? (ran ? [{ label: ran, short: ran, expected: false }] : []))
  if (ran) return ran
  const found = (stage?.models ?? []).filter((m) => m.expected && m.steps?.includes(step.title))
  return found.length === 1 && found[0] ? `${found[0].short} (expected)` : undefined
}

/** What a row says after its kind: progress, how it ended, what was unusual. Only what needs the eye has a colour. */
function notes(step: StepRun, stage: Stage | undefined): { id: string; text: string; tone?: 'warning' | 'error' }[] {
  const holds = step.kind === 'loop' || step.kind === 'for-each' || step.kind === 'parallel'
  const exit = step.kind === 'command' || step.kind === 'device' ? exitLabel(step.exitCode) : undefined
  const end = step.loopEnd ? loopEndBadge(step.loopEnd) : undefined
  return [
    ...(step.status === 'skipped' ? [{ id: 'skip', text: step.skipReason ?? 'This step did not run.' }] : []),
    ...(holds && stage?.detail && step.status !== 'skipped' ? [{ id: 'progress', text: stage.detail }] : []),
    ...(step.ledger ? [{ id: 'slices', text: describeLedger(step.ledger).caption }] : []),
    ...(end ? [{ id: 'end', text: end.text, ...(end.tone === 'warning' ? { tone: 'warning' as const } : {}) }] : []),
    ...(exit ? [{ id: 'exit', text: exit.text, ...(exit.tone === 'success' ? {} : { tone: exit.tone }) }] : []),
    ...(step.retries ? [{ id: 'retries', text: retryLabel(step.retries) }] : []),
    ...(step.cliEdits ? [{ id: 'edits', text: 'Edits files' }] : [])
  ]
}

function StepRow({ line, stage, now, selected, onSelect }: { line: StepLine; stage: Stage | undefined; now: number; selected: boolean; onSelect(path: string): void }) {
  const step = line.node.stepRun
  const own = line.depth === 0 ? stage : undefined
  // Once the steps inside have rows, each says its own model.
  const inside = line.node.children.length > 0 || line.node.iterations.length > 0
  const model = step.status === 'skipped' || inside ? undefined : modelOfLine(line, stage)
  const took = step.status === 'skipped' ? undefined : stepDurationMs(step, now)
  return (
    <li data-step-id={step.path} data-status={step.status} style={{ paddingLeft: `calc(${line.depth} * var(--space-5))` }}>
      <div className={`row${selected ? ' is-selected' : ''}`}>
        <button type="button" className="row__main" data-nav-item aria-current={selected ? 'true' : undefined} onClick={() => onSelect(step.path)}>
          <span className="row__icon" aria-hidden="true"><StatusIcon status={step.status} /></span>
          <span className="run-steps__title">{step.title}</span>
          <span className={`run-steps__state${step.status === 'succeeded' ? ' sr-only' : ''}`}>{STEP_STATUS_LABEL[step.status]}</span>
          <span className="run-steps__kind" data-tone={KIND_TONE[step.kind]}><KindGlyph kind={step.kind} size={12} live={step.status === 'running'} /> {KIND_META[step.kind].label}</span>
          <span className="run-steps__notes">{notes(step, own).map((n) => <span key={n.id} data-note={n.tone}>{n.text}</span>)}</span>
          {model ? <span className="run-steps__model">{model}</span> : null}
          <span className="run-steps__cost">{step.usage ? <CostLabel usage={step.usage} focusable={false} /> : null}</span>
          <span className="run-steps__time">{took === undefined ? null : formatDuration(took)}</span>
        </button>
      </div>
    </li>
  )
}

interface Props {
  timeline: TimelineNode[]
  /** The same steps as the stage model sees them: progress of a loop or group, and the model a step will use. */
  stages: readonly Stage[]
  now: number
  /** The step shown beside the list. */
  selected: string | undefined
  onSelect(path: string): void
}

/** The steps of a run as flat rows: state, name, model, cost and time. What is inside a loop or a group is indented under it. */
export function RunSteps({ timeline, stages, now, selected, onSelect }: Props) {
  const lines = useMemo(() => stepLines(timeline), [timeline])
  const byPath = useMemo(() => new Map(stages.map((s) => [s.path, s])), [stages])
  return (
    <ol className="rows run-steps" aria-label="Steps">
      {lines.flatMap((line) => [
        ...(line.heading ? [<li key={`${line.node.stepRun.path}:heading`} className="run-steps__heading" style={{ paddingLeft: `calc(${line.depth} * var(--space-5) + var(--space-3))` }}>{line.heading}</li>] : []),
        <StepRow key={line.node.stepRun.path} line={line} stage={byPath.get(line.topPath)} now={now} selected={line.node.stepRun.path === selected} onSelect={onSelect} />
      ])}
    </ol>
  )
}
