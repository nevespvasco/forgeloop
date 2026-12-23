import { useContext, useRef, useState, type ReactNode } from 'react'
import { PresetTiersContext } from '@/features/models/PresetTiers'
import type { Step, StepKind } from '@shared/domain'
import { EmptyState } from '@/components/EmptyState'
import { Menu, type MenuItem } from '@/components/Menu'
import { Icon } from '@/components/Icon'
import { KIND_ICON } from '@/lib/kindIcons'
import { useFlipList } from '@/lib/flip'
import { containsStep, createStep, dropIndex, duplicateStep, KIND_META, KIND_TONE, moveItem } from '@/lib/steps'
import { toast } from '@/state/toasts'
import { useStepSelection } from './selection'
import { StepRow } from './StepRow'
import { neighbourOf } from './stepTree'
import { addableKinds, isNestedIn, type NestedIn } from './stepKinds'
import { FOR_EACH_OFF_HINT, useForEach } from '../forEachContext'

/** The "Add step" menu: three groups (ask a model / run something here / control the order), shared with the diagram. */
export function addStepItems(onPick: (kind: StepKind) => void, nested?: NestedIn, forEachOn = false): MenuItem[] {
  return addableKinds(nested).map((kind) => ({
    id: kind,
    label: KIND_META[kind].label,
    // "For each item" is off by default (ADR-0072): it stays in the menu, greyed, saying where to turn it on.
    description: kind === 'for-each' && !forEachOn ? FOR_EACH_OFF_HINT : KIND_META[kind].description,
    disabled: kind === 'for-each' && !forEachOn,
    icon: KIND_ICON[kind],
    tone: KIND_TONE[kind],
    separated: kind === 'command' || kind === 'route',
    onSelect: () => onPick(kind)
  }))
}

const EMPTY_BODY: Record<NestedIn, string> = {
  loop: 'Nothing to repeat yet. Add the first step.',
  parallel: 'Nothing here yet. Add the steps to run side by side.',
  'for-each': 'Nothing runs per item yet. Add a step that uses “This item” ({{each}}).'
}

const ADD_LABEL: Record<NestedIn, string> = { loop: 'Add step to loop', parallel: 'Add step to group', 'for-each': 'Add step for each item' }

interface ListProps {
  steps: Step[]
  onChange(steps: Step[]): void
  /** The whole factory's steps, so references can be linted across loops. */
  rootSteps: Step[]
  /** Set for the body of a loop, the children of a parallel group or the body of a for-each step (none nests). */
  nested?: NestedIn
  /** The factory's project folder; command steps need one. */
  projectPath?: string
  /** Shown beside "Add step" (the AI help of the top level). */
  footer?: ReactNode
}

/** The steps in order, the ones inside a loop, a group or a for-each under what holds them. Picking one shows it in the pane beside the list. */
export function StepList({ steps, onChange, rootSteps, nested, projectPath, footer }: ListProps) {
  const { selected, select } = useStepSelection()
  // The step added or duplicated last rises into place; the others do not move.
  const [entering, setEntering] = useState<string | undefined>(undefined)
  // Undo runs later, so it reads the list and the change handler as they are then, not as they were when the step was removed.
  const latest = useRef({ steps, onChange })
  latest.current = { steps, onChange }

  const withPreset = useContext(PresetTiersContext)
  const add = (kind: StepKind): void => {
    const step = withPreset(createStep(kind))
    setEntering(step.id)
    onChange([...steps, step])
    select(step.id, true)
  }

  const move = (from: number, to: number): void => {
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null
    onChange(moveItem(steps, from, to))
    // Reordering moves DOM nodes, which drops focus; put it back.
    requestAnimationFrame(() => {
      if (focused?.isConnected && document.activeElement !== focused) focused.focus()
    })
  }

  const forEach = useForEach()
  const addItems = addStepItems(add, nested, forEach.enabled)

  // Dragging a step by its grip: the row it would land on shows a line; letting go moves it, and the rows slide into place.
  const listRef = useRef<HTMLOListElement>(null)
  // Only the outer list slides its rows: an inner list moves with the row that holds it.
  useFlipList(listRef, steps.map((s) => s.id).join('|'))
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null)
  const dragRef = useRef<{ from: number; to: number } | null>(null)
  const rowMids = (): number[] =>
    [...(listRef.current?.children ?? [])].map((el) => {
      const r = (el as HTMLElement).getBoundingClientRect()
      return r.top + Math.min(r.height, 44) / 2
    })
  const setDragState = (next: { from: number; to: number } | null): void => {
    dragRef.current = next
    setDrag(next)
  }

  return (
    <div className={`step-list${nested ? ' step-list--nested' : ''}`}>
      {steps.length === 0 ? (
        nested ? (
          <p className="step-list__empty">{EMPTY_BODY[nested]}</p>
        ) : (
          <EmptyState compact icon="list" title="No steps yet" description="Steps run from top to bottom, and each one can read the answers before it." />
        )
      ) : (
        <ol ref={listRef} className="step-list__items">
          {steps.map((step, index) => (
            <li
              key={step.id}
              data-flip-key={nested ? undefined : step.id}
              className={`${entering === step.id ? 'is-entering ' : ''}${drag ? `${drag.from === index ? 'is-dragging ' : ''}${drag.to === index && drag.to !== drag.from ? (drag.to > drag.from ? 'is-drop-after' : 'is-drop-before') : ''}` : ''}`}
            >
              <StepRow
                step={step}
                index={index}
                nested={nested}
                grip={
                  steps.length > 1 ? (
                    <button
                      type="button"
                      className="step-card__grip"
                      aria-label={`Drag ${step.title} to reorder. Its menu has Move up and Move down too.`}
                      onPointerDown={(e) => {
                        e.preventDefault()
                        e.currentTarget.setPointerCapture(e.pointerId)
                        setDragState({ from: index, to: index })
                      }}
                      onPointerMove={(e) => {
                        const current = dragRef.current
                        if (current) setDragState({ from: current.from, to: dropIndex(rowMids(), e.clientY, current.from) })
                      }}
                      onPointerUp={() => {
                        const current = dragRef.current
                        setDragState(null)
                        if (current && current.from !== current.to) move(current.from, current.to)
                      }}
                      onPointerCancel={() => setDragState(null)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') setDragState(null)
                      }}
                    >
                      <Icon name="grip" size={14} />
                    </button>
                  ) : null
                }
                count={steps.length}
                rootSteps={rootSteps}
                projectPath={projectPath}
                selected={selected === step.id}
                onSelect={() => select(step.id)}
                onChange={(next) => onChange(steps.map((s) => (s.id === step.id ? next : s)))}
                onRemove={() => {
                  if (selected !== undefined && containsStep(step, selected)) select(neighbourOf(rootSteps, step.id))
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
                  setEntering(copy.id)
                  onChange(next)
                  select(copy.id, true)
                }}
                onMove={(direction) => move(index, index + direction)}
              />
              {isNestedIn(step.kind) ? (
                <StepList nested={step.kind} steps={step.steps ?? []} rootSteps={rootSteps} projectPath={projectPath} onChange={(inner) => onChange(steps.map((s) => (s.id === step.id ? { ...s, steps: inner } : s)))} />
              ) : null}
            </li>
          ))}
        </ol>
      )}
      <div className="step-list__add">
        <Menu label={nested ? ADD_LABEL[nested] : 'Add step'} icon="plus" size="sm" variant={nested ? 'ghost' : 'secondary'} items={addItems} />
        {footer}
      </div>
    </div>
  )
}
