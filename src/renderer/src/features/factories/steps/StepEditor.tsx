import type { ReactNode } from 'react'
import type { Step, StepKind } from '@shared/domain'
import { Callout } from '@/components/Callout'
import { Field, Select } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { KindGlyph } from '@/components/KindGlyph'
import { adoptKindDefaults, changeLeafKind, KIND_META, KIND_TONE, lostByKindChange } from '@/lib/steps'
import { confirm } from '@/state/confirm'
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
import { moveOnAlt, StepFlags } from './StepRow'
import { useStepsEnv } from './stepsEnv'
import './steps.css'

interface Props {
  step: Step
  rootSteps: Step[]
  projectPath?: string
  /** The kind of the step this one sits in: it decides which types it can be. */
  nested?: NestedIn
  /** Another step is shown. The editor stays in the page, so a suggestion nobody accepted yet or half a number is still there on the way back. */
  hidden: boolean
  onChange(step: Step): void
  onMove(direction: -1 | 1): void
}

/** The type of a step that has something to write or run. A container keeps its type, and so does a route, which has no text to carry over. */
const keepsKind = (kind: StepKind): boolean => kind === 'loop' || kind === 'parallel' || kind === 'for-each' || kind === 'route'

/** The pane of one step: its name, then the few fields that matter, then its other settings in named groups that say what is set inside. */
export function StepEditor({ step, rootSteps, projectPath, nested, hidden, onChange, onMove }: Props) {
  const issues = useStepIssues(step, rootSteps, projectPath)
  const model = useStepsEnv().models.get(step.id)
  const misplaced = misplacedKind(step.kind, nested)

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

  const bodyProps: BodyProps = { step, rootSteps, projectPath, issues, onChange }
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
    <div className="step-pane" hidden={hidden} data-tone={KIND_TONE[step.kind]} onKeyDown={moveOnAlt(onMove)}>
      <div className="pane__head">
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
        <StepFlags step={step} problems={issues.count + (misplaced ? 1 : 0)} />
      </div>
      <div className="pane__scroll">
        <div className="pane__body step-pane__body">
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
          {model ? <p className="quiet-line">Uses <span className="mono">{model}</span></p> : null}
          {body}
        </div>
      </div>
    </div>
  )
}
