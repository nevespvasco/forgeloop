import { useEffect, useRef } from 'react'
import { Badge, StatusIcon } from '@/components/Badge'
import { Icon, type IconName } from '@/components/Icon'
import { formatDuration } from '@/lib/format'
import { STEP_STATUS_LABEL } from '@/lib/runs'
import type { Stage, StageModel } from '@/lib/stages'
import { KIND_META, KIND_TONE } from '@/lib/steps'

const KIND_ICON: Partial<Record<Stage['kind'], IconName>> = { loop: 'loop', command: 'terminal', parallel: 'fork' }
/** Chips per card before the rest fold into `+N`. */
const MAX_MODELS = 2

function modelTitle(model: StageModel): string {
  const used = model.steps?.length ? ` (${model.steps.join(', ')})` : ''
  return model.expected ? `${model.label}${used}: expected. The model is settled when the step starts.` : `${model.label}${used}`
}

function ModelChip({ model }: { model: StageModel }) {
  return (
    <span className={`stage__model${model.expected ? ' stage__model--expected' : ''}`} title={modelTitle(model)}>
      <Badge tone="neutral" icon="sparkles">
        {model.steps && model.steps.length > 0 ? <span className="stage__model-role truncate">{model.steps.join(', ')}</span> : null}
        <span className="truncate mono">{model.short}</span>
      </Badge>
    </span>
  )
}

/** Screen-reader name of a card: the chips are inside the button, but its aria-label replaces them. */
function cardLabel(stage: Stage): string {
  const models = stage.models.map((m) => `${m.label}${m.expected ? ' (expected)' : ''}`).join(', ')
  return [
    `${stage.title}, ${KIND_META[stage.kind].label}: ${statusLine(stage)}`,
    stage.detail,
    models ? `Uses ${models}` : undefined,
    'Show in the step list.'
  ].filter(Boolean).join('. ')
}

function statusLine(stage: Stage): string {
  const parts: string[] = []
  // A running step's clock says it is running; the spinner already carries the word.
  if (stage.status !== 'running' || stage.durationMs === undefined) parts.push(STEP_STATUS_LABEL[stage.status])
  if (stage.durationMs !== undefined) parts.push(formatDuration(stage.durationMs))
  return parts.join(' · ')
}

interface Props {
  stages: Stage[]
  /** Opens the step in the timeline below and brings it into view. */
  onSelect(path: string): void
}

/** The run as a row of stage cards, left to right, so where it is and what comes next read at a glance. */
export function StageStrip({ stages, onSelect }: Props) {
  const list = useRef<HTMLOListElement>(null)
  const current = stages.find((s) => s.current)?.path

  // Keep the step the run is on in view as the run moves along (without stealing the page scroll).
  useEffect(() => {
    if (!current || !list.current) return
    const card = [...list.current.querySelectorAll<HTMLElement>('[data-stage-path]')].find((el) => el.dataset.stagePath === current)
    if (!card) return
    const box = list.current
    const left = card.offsetLeft - box.offsetLeft
    if (left < box.scrollLeft || left + card.offsetWidth > box.scrollLeft + box.clientWidth) box.scrollTo({ left: Math.max(0, left - 16), behavior: 'smooth' })
  }, [current])

  if (stages.length < 2) return null
  return (
    <nav className="stages" aria-label="Run stages">
      <ol className="stages__list" ref={list}>
        {stages.map((stage, index) => {
          const shown = stage.models.slice(0, MAX_MODELS)
          const hidden = stage.models.slice(MAX_MODELS)
          const kindIcon = KIND_ICON[stage.kind]
          return (
            <li key={stage.path} className={`stage stage--${stage.status}${stage.current ? ' is-current' : ''}`} data-stage-path={stage.path} data-tone={KIND_TONE[stage.kind]}>
              {index > 0 ? <span className="stage__link" aria-hidden="true" /> : null}
              <button
                type="button"
                className="stage__card"
                aria-current={stage.current ? 'step' : undefined}
                aria-label={cardLabel(stage)}
                onClick={() => onSelect(stage.path)}
              >
                <span className="stage__head">
                  <StatusIcon status={stage.status} />
                  <span className="stage__title truncate mono" title={stage.title}>{stage.title}</span>
                  {kindIcon ? <Icon name={kindIcon} size={12} className="stage__kind" /> : <span className="stage__kind stage__kind--dot" aria-hidden="true" />}
                </span>
                <span className="stage__status">
                  {statusLine(stage)}
                  {stage.detail ? <span className="stage__detail truncate" title={stage.detail}> · {stage.detail}</span> : null}
                </span>
                {shown.length > 0 ? (
                  <span className="stage__models">
                    {shown.map((m) => <ModelChip key={`${m.expected ? '?' : ''}${m.label}`} model={m} />)}
                    {hidden.length > 0 ? (
                      <span className="stage__model stage__model--more" title={hidden.map(modelTitle).join('\n')}>
                        <Badge tone="neutral">+{hidden.length}</Badge>
                      </span>
                    ) : null}
                  </span>
                ) : null}
              </button>
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
