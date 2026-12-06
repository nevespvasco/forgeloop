import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { PresetTiersContext } from '@/features/models/PresetTiers'
import type { Step, StepKind } from '@shared/domain'
import { Menu, type MenuItem } from '@/components/Menu'
import { containsStep, createStep, duplicateStep, isContainer, KIND_META, KIND_TONE, LEAF_KINDS, moveItem } from '@/lib/steps'
import { toast } from '@/state/toasts'
import { StepCard, KIND_ICON } from './steps/StepCard'

/** Set by the designer (e.g. from the Flow view) to open and focus one step wherever it is nested. */
export interface StepFocus {
  id: string
  nonce: number
}
export const StepFocusContext = createContext<StepFocus | null>(null)

/** The order of the "Add step" menu: model steps, then commands, then the two containers. */
const ADD_ORDER: StepKind[] = [...LEAF_KINDS.filter((k) => k !== 'command' && k !== 'device' && k !== 'pull-request'), 'command', 'device', 'pull-request', 'loop', 'parallel']

/** The "Add step" menu: three groups (ask a model / run something here / structure steps), shared with the Flow view. */
export function addStepItems(onPick: (kind: StepKind) => void, nested?: 'loop' | 'parallel'): MenuItem[] {
  return ADD_ORDER.filter((k) => !(nested && isContainer({ kind: k }))).map((kind) => ({
    id: kind,
    label: KIND_META[kind].label,
    description: KIND_META[kind].description,
    icon: KIND_ICON[kind],
    tone: KIND_TONE[kind],
    separated: kind === 'command' || kind === 'loop',
    onSelect: () => onPick(kind)
  }))
}

interface ListProps {
  steps: Step[]
  onChange(steps: Step[]): void
  /** The whole factory's steps, so references can be linted across loops. */
  rootSteps: Step[]
  /** Set for the body of a loop or the children of a parallel group (neither nests). */
  nested?: 'loop' | 'parallel'
  /** The factory's project folder; command steps need one. */
  projectPath?: string
}

export function StepList({ steps, onChange, rootSteps, nested, projectPath }: ListProps) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const justAdded = useRef<string | undefined>(undefined)
  const focus = useContext(StepFocusContext)
  // Undo runs later, so it reads the list and the change handler as they are then, not as they were when the step was removed.
  const latest = useRef({ steps, onChange })
  latest.current = { steps, onChange }

  const toggle = (id: string, open?: boolean): void =>
    setExpanded((current) => {
      const next = new Set(current)
      if (open ?? !next.has(id)) next.add(id)
      else next.delete(id)
      return next
    })

  useEffect(() => {
    const id = justAdded.current
    if (!id) return
    justAdded.current = undefined
    document.querySelector<HTMLElement>(`[data-step-id="${id}"] [data-step-title]`)?.focus()
  }, [steps])

  // Asked to show a step: open every card on the way down and focus the target once it is rendered.
  useEffect(() => {
    if (!focus) return
    const owner = steps.find((s) => containsStep(s, focus.id))
    if (!owner) return
    toggle(owner.id, true)
    if (owner.id !== focus.id) return
    const frame = requestAnimationFrame(() => {
      const card = [...document.querySelectorAll<HTMLElement>('[data-step-id]')].find((el) => el.dataset.stepId === focus.id)
      card?.scrollIntoView({ block: 'center' })
      card?.querySelector<HTMLElement>('[data-step-title]')?.focus()
    })
    return () => cancelAnimationFrame(frame)
    // Only a new request (nonce) should move focus, not later edits to the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.nonce])

  const withPreset = useContext(PresetTiersContext)
  const add = (kind: StepKind): void => {
    const step = withPreset(createStep(kind))
    justAdded.current = step.id
    toggle(step.id, true)
    onChange([...steps, step])
  }

  const move = (from: number, to: number): void => {
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null
    onChange(moveItem(steps, from, to))
    // Reordering moves DOM nodes, which drops focus; put it back.
    requestAnimationFrame(() => {
      if (focused?.isConnected && document.activeElement !== focused) focused.focus()
    })
  }

  const addItems = addStepItems(add, nested)

  return (
    <div className={`step-list${nested ? ' step-list--nested' : ''}`}>
      {steps.length === 0 ? (
        <p className="step-list__empty">
          {nested === 'loop'
            ? 'The loop body is empty. Add a step to repeat.'
            : nested === 'parallel'
              ? 'The group is empty. Add steps to run side by side.'
              : 'No steps yet. Add one to get started.'}
        </p>
      ) : (
        <ol className="step-list__items">
          {steps.map((step, index) => (
            <li key={step.id}>
              <StepCard
                step={step}
                index={index}
                count={steps.length}
                rootSteps={rootSteps}
                projectPath={projectPath}
                expanded={expanded.has(step.id)}
                onToggle={() => toggle(step.id)}
                onChange={(next) => onChange(steps.map((s) => (s.id === step.id ? next : s)))}
                onRemove={() => {
                  onChange(steps.filter((s) => s.id !== step.id))
                  const inside = step.steps?.length ? ` and its ${step.steps.length} inner steps` : ''
                  toast.undoable('Step removed', `${step.title}${inside}`, () => {
                    const { steps: current, onChange: change } = latest.current
                    if (current.some((s) => s.id === step.id)) return
                    const next = [...current]
                    next.splice(Math.min(index, next.length), 0, step)
                    change(next)
                  })
                }}
                onDuplicate={() => {
                  const copy = duplicateStep(step)
                  const next = [...steps]
                  next.splice(index + 1, 0, copy)
                  justAdded.current = copy.id
                  toggle(copy.id, true)
                  onChange(next)
                }}
                onMove={(direction) => move(index, index + direction)}
                renderNested={(inner, change) => (
                  <StepList nested={step.kind === 'loop' ? 'loop' : 'parallel'} steps={inner} rootSteps={rootSteps} projectPath={projectPath} onChange={change} />
                )}
              />
            </li>
          ))}
        </ol>
      )}
      <div className="step-list__footer">
        <Menu label={nested === 'loop' ? 'Add step to loop' : nested === 'parallel' ? 'Add step to group' : 'Add step'} icon="plus" size="sm" items={addItems} />
      </div>
    </div>
  )
}
