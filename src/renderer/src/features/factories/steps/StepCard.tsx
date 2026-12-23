import { useContext, useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { Collapse } from 'aifactory-ui'
import type { Step, StepKind } from '@shared/domain'
import { appRunOf, describeAppRun } from '@shared/domain-helpers'
import { Badge } from '@/components/Badge'
import { IconButton } from '@/components/Button'
import { Callout } from '@/components/Callout'
import { Card } from '@/components/Card'
import { Field, Select } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { KindGlyph } from '@/components/KindGlyph'
import { Menu, type MenuItem } from '@/components/Menu'
import { pluralize } from '@/lib/format'
import { KIND_ICON } from '@/lib/kindIcons'
import { adoptKindDefaults, changeLeafKind, KIND_META, KIND_TONE, lostByKindChange, siblingsOf } from '@/lib/steps'
import { routeHeadline } from '@/lib/stepSummary'
import { confirm } from '@/state/confirm'
import { StepAiContext } from '../stepAi'
import type { BodyProps } from './bodies'
import { CommandStepBody } from './CommandStepBody'
import { ForEachBody, LoopBody, ParallelBody } from './ContainerBodies'
import { DeviceStepBody } from './DeviceStepBody'
import { ModelStepBody } from './ModelStepBody'
import { PullRequestStepBody } from './PullRequestStepBody'
import { QualityStepBody } from './QualityStepBody'
import { RouteStepBody } from './RouteStepBody'
import { useStepIssues } from './stepIssues'
import { misplacedKind, switchableKinds, type NestedIn } from './stepKinds'
import { asksFirst, listFacts, stepLine } from './stepText'
import { useStepsEnv } from './stepsEnv'
import './steps.css'

export { KIND_ICON }

interface Props {
  step: Step
  index: number
  count: number
  rootSteps: Step[]
  projectPath?: string
  /** The kind of the step this one sits in: it decides which types it can be. */
  nested?: NestedIn
  /** The handle that drags the step. */
  grip?: ReactNode
  expanded: boolean
  onToggle(): void
  onChange(step: Step): void
  onRemove(): void
  onDuplicate(): void
  onMove(direction: -1 | 1): void
  renderNested: BodyProps['renderNested']
}

const describeDevice = (step: Step): string => {
  const app = appRunOf(step)
  return app ? describeAppRun(app).join(' → ') : 'Nothing chosen to run'
}

/** The type of a step that has something to write or run. A container keeps its type, and so does a route, which has no text to carry over. */
const keepsKind = (kind: StepKind): boolean => kind === 'loop' || kind === 'parallel' || kind === 'for-each' || kind === 'route'

/**
 * One step. Closed, the whole row opens it: what it is called, what it does, its model, and only what someone changed. Open: the few
 * fields that matter, then its other settings in named groups that say what is set inside.
 */
export function StepCard({ step, index, count, rootSteps, projectPath, nested, grip, expanded, onToggle, onChange, onRemove, onDuplicate, onMove, renderNested }: Props) {
  const issues = useStepIssues(step, rootSteps, projectPath)
  const env = useStepsEnv()
  const bodyId = `step-body-${step.id}`
  const misplaced = misplacedKind(step.kind, nested)
  const problems = issues.count + (misplaced ? 1 : 0)
  const model = env.models.get(step.id)

  // Opening swaps the row for a header, so the button that was pressed is gone: its counterpart takes the focus.
  const toggleRef = useRef<HTMLButtonElement>(null)
  const pressed = useRef(false)
  const toggle = (): void => {
    pressed.current = true
    onToggle()
  }
  useEffect(() => {
    if (!pressed.current) return
    pressed.current = false
    toggleRef.current?.focus({ preventScroll: true })
  }, [expanded])

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
    event.preventDefault()
    event.stopPropagation()
    onMove(event.key === 'ArrowUp' ? -1 : 1)
  }

  const changeKind = (kind: StepKind): void => {
    const lost = lostByKindChange(step, kind)
    const apply = (): void => onChange(adoptKindDefaults(step, changeLeafKind(step, kind)))
    if (lost.length === 0) return apply()
    void confirm({
      title: `Change this step to ${KIND_META[kind].label}?`,
      message: `This removes ${lost.join(' and ')}. Changing back does not bring them back.`,
      confirmLabel: 'Change type',
      danger: true
    }).then((ok) => ok && apply())
  }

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

  const bodyProps: BodyProps = { step, rootSteps, projectPath, issues, onChange, renderNested }
  let body: ReactNode
  if (step.kind === 'loop') body = <LoopBody {...bodyProps} />
  else if (step.kind === 'parallel') body = <ParallelBody {...bodyProps} />
  else if (step.kind === 'for-each') body = <ForEachBody {...bodyProps} />
  else if (step.kind === 'command') body = <CommandStepBody {...bodyProps} />
  else if (step.kind === 'device') body = <DeviceStepBody {...bodyProps} />
  else if (step.kind === 'quality') body = <QualityStepBody {...bodyProps} />
  else if (step.kind === 'pull-request') body = <PullRequestStepBody {...bodyProps} />
  else if (step.kind === 'route') body = <RouteStepBody {...bodyProps} />
  else body = <ModelStepBody {...bodyProps} />

  const flags = (
    <span className="step-card__flags">
      {problems > 0 ? <Badge tone="warning" icon="alert">{pluralize(problems, 'thing')} to fix</Badge> : null}
      {step.disabled ? <Badge>Skipped</Badge> : null}
      {!step.disabled && asksFirst(step, env.trusted) ? <Badge icon="shield">Asks first</Badge> : null}
      {!step.disabled && step.gate !== 'none' && !(asksFirst(step, env.trusted) && step.gate === 'before') ? <Badge icon="pause">{step.gateWhen ? 'May stop for you' : 'Stops for you'}</Badge> : null}
    </span>
  )
  const mark = (
    <>
      <span className="step-card__index" aria-hidden="true">{index + 1}</span>
      <span className="step-card__glyph" aria-hidden="true"><KindGlyph kind={step.kind} size={15} /></span>
    </>
  )
  const facts = listFacts(step)
  const line = step.kind === 'route' ? routeHeadline(step, (id) => siblingsOf(rootSteps, step.id).siblings.find((s) => s.id === id)?.title ?? id) : stepLine(step, describeDevice)

  return (
    <Card as="article" className={`step-card${step.disabled ? ' step-card--disabled' : ''}${expanded ? ' step-card--open' : ''}`} data-step-id={step.id} data-kind={step.kind} data-tone={KIND_TONE[step.kind]} onKeyDown={onKeyDown} aria-label={`Step ${index + 1}: ${step.title}`}>
      <div className="step-card__header">
        {grip}
        {expanded ? (
          <>
            {mark}
            <input
              className="step-card__title"
              data-step-title
              aria-label="Step name"
              value={step.title}
              onChange={(e) => onChange({ ...step, title: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Escape') (e.target as HTMLInputElement).blur()
              }}
            />
            {flags}
            <IconButton ref={toggleRef} size="sm" icon="chevronUp" label={`Close step ${index + 1}`} aria-expanded aria-controls={bodyId} onClick={toggle} />
          </>
        ) : (
          <button ref={toggleRef} type="button" className="step-card__row" aria-expanded={false} aria-controls={bodyId} aria-label={`Edit step ${index + 1}: ${step.title}`} onClick={toggle}>
            {mark}
            <span className="step-card__text">
              <span className="step-card__name">{step.title}</span>
              <span className={`step-card__line truncate${step.kind === 'command' ? ' mono' : ''}`}>{line}</span>
              {model || facts.length > 0 ? (
                <span className="step-card__facts">
                  {model ? <span className="mono">{model}</span> : null}
                  {facts.map((fact) => <span key={fact}>{fact}</span>)}
                </span>
              ) : null}
            </span>
            {flags}
            <Icon name="chevronDown" size={14} className="step-card__chevron" />
          </button>
        )}
        <Menu label={`Actions for step ${index + 1}`} iconOnly size="sm" align="end" items={actions} />
      </div>

      <Collapse open={expanded} id={bodyId}>
        <div className="step-card__body">
          {misplaced ? <Callout tone="warning" role="alert" icon={<Icon name="alert" size={16} />}>{misplaced}</Callout> : null}
          {keepsKind(step.kind) ? (
            <p className="quiet-line">{KIND_META[step.kind].label}: {KIND_META[step.kind].description.charAt(0).toLowerCase() + KIND_META[step.kind].description.slice(1)}.</p>
          ) : (
            <Field label="Type">
              {(id) => (
                <Select id={id} value={step.kind} onChange={(e) => changeKind(e.target.value as StepKind)}>
                  {switchableKinds(step.kind, nested).map((k) => <option key={k} value={k}>{KIND_META[k].label}: {KIND_META[k].description}</option>)}
                </Select>
              )}
            </Field>
          )}
          {body}
        </div>
      </Collapse>
    </Card>
  )
}
