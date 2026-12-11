import { useMemo } from 'react'
import { StageStrip as KitStageStrip, type Stage as KitStage, type StageStatus } from '@nevespvasco/dark-ui-kit'
import { Icon, type IconName } from '@/components/Icon'
import { formatDuration } from '@/lib/format'
import { STEP_STATUS_LABEL } from '@/lib/runs'
import type { Stage, StageModel } from '@/lib/stages'
import { KIND_META } from '@/lib/steps'
import type { StepRunStatus } from '@shared/domain'

const KIND_ICON: Partial<Record<Stage['kind'], IconName>> = { loop: 'loop', command: 'terminal', parallel: 'fork' }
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

function modelTitle(model: StageModel): string {
  const used = model.steps?.length ? ` (${model.steps.join(', ')})` : ''
  return model.expected ? `${model.label}${used}: expected. The model is settled when the step starts.` : `${model.label}${used}`
}

function statusLine(stage: Stage): string {
  const parts: string[] = []
  // A running step's clock says it is running; the spinner already carries the word.
  if (stage.status !== 'running' || stage.durationMs === undefined) parts.push(STEP_STATUS_LABEL[stage.status])
  if (stage.durationMs !== undefined) parts.push(formatDuration(stage.durationMs))
  return parts.join(' · ')
}

/** Screen-reader name of a card: the chips are inside the button, but its aria-label replaces them. */
function cardLabel(stage: Stage): string {
  const models = stage.models.map((m) => `${m.label}${m.expected ? ' (expected)' : ''}`).join(', ')
  return [`${stage.title}, ${KIND_META[stage.kind].label}: ${statusLine(stage)}`, stage.detail, models ? `Uses ${models}` : undefined, 'Show in the step list.']
    .filter(Boolean)
    .join('. ')
}

function toKit(stage: Stage): KitStage {
  const kindIcon = KIND_ICON[stage.kind]
  return {
    id: stage.path,
    title: stage.title,
    status: STATUS[stage.status],
    statusText: statusLine(stage),
    ...(stage.detail ? { detail: stage.detail } : {}),
    ...(kindIcon ? { icon: <Icon name={kindIcon} size={12} /> } : {}),
    chips: stage.models.map((m) => ({
      id: `${m.expected ? '?' : ''}${m.label}`,
      label: `${m.steps && m.steps.length > 0 ? `${m.steps.join(', ')} ` : ''}${m.short}`,
      title: modelTitle(m),
      muted: m.expected,
      icon: <Icon name="sparkles" size={10} />
    })),
    label: cardLabel(stage)
  }
}

interface Props {
  stages: Stage[]
  /** Opens the step in the timeline below and brings it into view. */
  onSelect(path: string): void
}

/** The run as a row of stage cards, left to right, so where it is and what comes next read at a glance. */
export function StageStrip({ stages, onSelect }: Props) {
  const items = useMemo(() => stages.map(toKit), [stages])
  if (stages.length < 2) return null
  return (
    <KitStageStrip
      aria-label="Run stages"
      className="run__stages"
      stages={items}
      currentId={stages.find((s) => s.current)?.path}
      onStageSelect={(id) => onSelect(id)}
      labels={{ status: STATUS_LABELS }}
    />
  )
}
