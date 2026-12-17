import { QualityStepBody } from './QualityStepBody'
import { useContext, useMemo, type KeyboardEvent, type ReactNode } from 'react'
import type { Step, StepKind } from '@shared/domain'
import { appRunOf, describeAppRun } from '@shared/domain-helpers'
import { Badge } from '@/components/Badge'
import { Card } from '@/components/Card'
import { KindGlyph } from '@/components/KindGlyph'
import { KIND_ICON } from '@/lib/kindIcons'
import { Icon, type IconName } from '@/components/Icon'
import { Menu, type MenuItem } from '@/components/Menu'
import { Select } from '@/components/Fields'
import { adoptKindDefaults, changeLeafKind, KIND_META, KIND_TONE, LEAF_KINDS, lostByKindChange, siblingsOf } from '@/lib/steps'
import { routeHeadline, stepFacts, stepHeadline } from '@/lib/stepSummary'
import { StepAiContext } from '../stepAi'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import type { BodyProps } from './bodies'
import { ForEachBody, LoopBody, ParallelBody } from './ContainerBodies'
import { CommandStepBody } from './CommandStepBody'
import { DeviceStepBody } from './DeviceStepBody'
import { ModelStepBody } from './ModelStepBody'
import { PullRequestStepBody } from './PullRequestStepBody'
import { RouteStepBody } from './RouteStepBody'
import { useStepIssues } from './stepIssues'
import './steps.css'
import { Collapse } from '@nevespvasco/dark-ui-kit'

export { KIND_ICON }

interface Props {
  step: Step
  index: number
  count: number
  rootSteps: Step[]
  projectPath?: string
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

/**
 * One step. Closed: a headline and a few facts. Open: the one main thing the step is about, then its other settings as lines
 * that say what they are set to. The header carries only what needs attention.
 */
export function StepCard({ step, index, count, rootSteps, projectPath, expanded, onToggle, onChange, onRemove, onDuplicate, onMove, renderNested }: Props) {
  const issues = useStepIssues(step, rootSteps, projectPath)
  const providers = useCatalog((s) => s.providers.data)
  const bodyId = `step-body-${step.id}`
  const providerName = step.providerId ? providers.find((p) => p.id === step.providerId)?.name : undefined
  // Kinds whose type cannot be switched in place: containers, and a route, which has no prompt to carry over.
  const container = step.kind === 'loop' || step.kind === 'parallel' || step.kind === 'for-each' || step.kind === 'route'
  const facts = useMemo(() => stepFacts(step, providerName), [step, providerName])

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
    event.preventDefault()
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
          { id: 'ai-insert', label: 'Add a step after this with AI…', icon: 'sparkles', separated: true, onSelect: () => openAi({ kind: 'insert', after: rootIndex }) },
          { id: 'ai-change', label: 'Change this step with AI…', icon: 'sparkles', onSelect: () => openAi({ kind: 'change', index: rootIndex }) }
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

  return (
    <Card as="article" className={`step-card${step.disabled ? ' step-card--disabled' : ''}${expanded ? ' step-card--open' : ''}`} data-step-id={step.id} data-kind={step.kind} data-tone={KIND_TONE[step.kind]} onKeyDown={onKeyDown} aria-label={`Step ${index + 1}: ${step.title}`}>
      <div className="step-card__header">
        <button type="button" className="step-card__toggle" aria-expanded={expanded} aria-controls={bodyId} aria-label={expanded ? `Collapse step ${index + 1}` : `Expand step ${index + 1}`} onClick={onToggle}>
          <span className="step-card__index" aria-hidden="true">{index + 1}</span>
          <Icon name="chevronRight" size={14} className="chevron-turn" />
        </button>
        <span className="step-card__glyph" aria-hidden="true"><KindGlyph kind={step.kind} size={15} /></span>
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
        <div className="step-card__flags">
          {issues.count > 0 ? <Badge tone="warning" icon="alert" title="Things to fix in this step">{issues.count}</Badge> : null}
          {step.disabled ? <Badge title="Kept, but not run">Skipped</Badge> : null}
          {(step.kind === 'pull-request' || step.kind === 'device' || step.kind === 'quality') && !step.disabled ? <Badge icon="pause" title="It asks before it runs">Asks first</Badge> : null}
        </div>
        <Menu label={`Actions for step ${index + 1}`} iconOnly size="sm" align="end" items={actions} />
      </div>

      <Collapse open={!expanded}>
        <div className="step-card__summary">
          <p className={`step-card__headline${step.kind === 'command' ? ' mono' : ''} truncate`}>{step.kind === 'route' ? routeHeadline(step, (id) => siblingsOf(rootSteps, step.id).siblings.find((s) => s.id === id)?.title ?? id) : stepHeadline(step, describeDevice)}</p>
          {facts.length > 0 ? <p className="step-card__facts">{facts.join(' · ')}</p> : null}
        </div>
      </Collapse>
      <Collapse open={expanded} id={bodyId}>
        <div className="step-card__body">
          {!container ? (
            <label className="step-type">
              <span className="step-type__label">Type</span>
              <Select aria-label="Step type" className="step-type__select" value={step.kind} onChange={(e) => changeKind(e.target.value as StepKind)}>
                {LEAF_KINDS.map((k) => <option key={k} value={k}>{KIND_META[k].label} — {KIND_META[k].description}</option>)}
              </Select>
            </label>
          ) : (
            <p className="step-type step-type--fixed">{KIND_META[step.kind].label} · {KIND_META[step.kind].description}</p>
          )}
          {body}
        </div>
      </Collapse>
    </Card>
  )
}
