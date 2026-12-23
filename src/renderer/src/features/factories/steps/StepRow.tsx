import { useContext, type KeyboardEvent, type ReactNode } from 'react'
import type { Step } from '@shared/domain'
import { appRunOf, describeAppRun } from '@shared/domain-helpers'
import { Icon } from '@/components/Icon'
import { KindGlyph } from '@/components/KindGlyph'
import { Menu, type MenuItem } from '@/components/Menu'
import { pluralize } from '@/lib/format'
import { KIND_TONE, siblingsOf } from '@/lib/steps'
import { routeHeadline } from '@/lib/stepSummary'
import { StepAiContext } from '../stepAi'
import { useStepIssues } from './stepIssues'
import { misplacedKind, type NestedIn } from './stepKinds'
import { asksFirst, listFacts, stepLine } from './stepText'
import { useStepsEnv } from './stepsEnv'
import './steps.css'

const describeDevice = (step: Step): string => {
  const app = appRunOf(step)
  return app ? describeAppRun(app).join(' → ') : 'Nothing chosen to run'
}

/** What a person should know about a step before opening it: what is wrong, and where a run stops. */
export function StepFlags({ step, problems, id }: { step: Step; problems: number; id?: string }) {
  const { trusted } = useStepsEnv()
  const asks = asksFirst(step, trusted)
  return (
    <span className="step-flags" id={id}>
      {problems > 0 ? <span className="step-flags__issue"><Icon name="alert" size={12} /> {pluralize(problems, 'thing')} to fix</span> : null}
      {step.disabled ? <span>Skipped</span> : null}
      {!step.disabled && asks ? <span><Icon name="shield" size={12} /> Asks first</span> : null}
      {!step.disabled && step.gate !== 'none' && !(asks && step.gate === 'before') ? <span><Icon name="pause" size={12} /> {step.gateWhen ? 'May stop for you' : 'Stops for you'}</span> : null}
    </span>
  )
}

/** Alt with an arrow key moves a step, from its row and from its editor. */
export const moveOnAlt = (onMove: (direction: -1 | 1) => void) => (event: KeyboardEvent): void => {
  if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
  event.preventDefault()
  event.stopPropagation()
  onMove(event.key === 'ArrowUp' ? -1 : 1)
}

interface Props {
  step: Step
  index: number
  count: number
  rootSteps: Step[]
  projectPath?: string
  nested?: NestedIn
  /** The handle that drags the step. */
  grip?: ReactNode
  selected: boolean
  onSelect(): void
  onChange(step: Step): void
  onRemove(): void
  onDuplicate(): void
  onMove(direction: -1 | 1): void
}

/** One step in the list: what it is called, what it does and only what someone changed. The whole row shows it in the pane beside it. */
export function StepRow({ step, index, count, rootSteps, projectPath, nested, grip, selected, onSelect, onChange, onRemove, onDuplicate, onMove }: Props) {
  const issues = useStepIssues(step, rootSteps, projectPath)
  const model = useStepsEnv().models.get(step.id)
  const flagsId = `step-flags-${step.id}`

  // AI help aimed at this step's place in the flow: only for top-level steps, which is where an edit can be placed.
  const openAi = useContext(StepAiContext)
  const rootIndex = rootSteps.findIndex((s) => s.id === step.id)
  const aiItems: MenuItem[] =
    openAi && rootIndex !== -1
      ? [
          { id: 'ai-change', label: 'Change this step with AI…', icon: 'sparkles', separated: true, onSelect: () => openAi({ kind: 'change', index: rootIndex }) },
          { id: 'ai-insert', label: 'Add a step after this with AI…', icon: 'sparkles', onSelect: () => openAi({ kind: 'insert', after: rootIndex }) }
        ]
      : []

  const actions: MenuItem[] = [
    { id: 'up', label: 'Move up', icon: 'arrowUp', shortcut: 'alt+ArrowUp', disabled: index === 0, onSelect: () => onMove(-1) },
    { id: 'down', label: 'Move down', icon: 'arrowDown', shortcut: 'alt+ArrowDown', disabled: index === count - 1, onSelect: () => onMove(1) },
    ...aiItems,
    { id: 'copy', label: 'Duplicate', icon: 'copy', separated: true, onSelect: onDuplicate },
    { id: 'skip', label: step.disabled ? 'Run this step again' : 'Skip this step', description: step.disabled ? undefined : 'Keeps it here but does not run it', icon: step.disabled ? 'play' : 'skip', onSelect: () => onChange({ ...step, disabled: !step.disabled }) },
    { id: 'remove', label: 'Remove', icon: 'trash', danger: true, separated: true, onSelect: onRemove }
  ]

  const headline = step.kind === 'route' ? routeHeadline(step, (id) => siblingsOf(rootSteps, step.id).siblings.find((s) => s.id === id)?.title ?? id) : stepLine(step, describeDevice)

  return (
    <div className={`row step-card${step.disabled ? ' step-card--disabled' : ''}${selected ? ' is-selected' : ''}`} data-step-id={step.id} data-kind={step.kind} data-tone={KIND_TONE[step.kind]} onKeyDown={moveOnAlt(onMove)}>
      {grip}
      <button type="button" className="row__main" data-nav-item aria-current={selected ? 'true' : undefined} aria-label={`Edit step ${index + 1}: ${step.title}`} aria-describedby={flagsId} onClick={onSelect}>
        <span className="step-card__index" aria-hidden="true">{index + 1}</span>
        <span className="step-card__glyph" aria-hidden="true"><KindGlyph kind={step.kind} size={15} /></span>
        <span className="row__text">
          <span className="row__title">{step.title}</span>
          <span className="row__sub">
            {listFacts(step).map((fact) => <span key={fact}>{fact} · </span>)}
            <span className={step.kind === 'command' ? 'mono' : undefined}>{headline}</span>
          </span>
        </span>
        <span className="row__end">
          <StepFlags step={step} problems={issues.count + (misplacedKind(step.kind, nested) ? 1 : 0)} id={flagsId} />
          {model ? <span className="step-card__model truncate">{model}</span> : null}
        </span>
      </button>
      <span className="row__actions"><Menu label={`Actions for step ${index + 1}`} iconOnly size="sm" align="end" items={actions} /></span>
    </div>
  )
}
