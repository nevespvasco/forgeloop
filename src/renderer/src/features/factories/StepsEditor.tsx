import { createContext, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { Condition, Gate, Step, StepKind } from '@shared/domain'
import { Badge, type Tone } from '@/components/Badge'
import { Button, IconButton } from '@/components/Button'
import { Field, NumberField, Segmented, Select, Switch } from '@/components/Fields'
import { describeDeviceStep, describeTarget, deviceConfigIssues, MODEL_TIERS, type ModelTier } from '@shared/domain-helpers'
import { isModelStepKind, RECOMMENDED_TIERS } from '@shared/model-strategy'
import { Icon, type IconName } from '@/components/Icon'
import { Menu, type MenuItem } from '@/components/Menu'
import { ProviderModelPicker } from '@/components/ProviderModelPicker'
import { CONDITION_OPS, describeCondition, validateCondition } from '@/lib/condition'
import { excerpt } from '@/lib/format'
import {
  adoptKindDefaults,
  changeLeafKind,
  conditionSources,
  containsStep,
  createStep,
  DEFAULT_COMMAND_TIMEOUT_SEC,
  duplicateStep,
  isContainer,
  KIND_META,
  LEAF_KINDS,
  lintContextFor,
  lostByKindChange,
  moveItem
} from '@/lib/steps'
import { lintTemplate } from '@/lib/templateLint'
import { tierOptionLabel } from '@/lib/modelStrategy'
import { navigate } from '@/lib/router'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'
import { SkillPicker } from '@/features/skills/SkillPicker'
import { useSkillScope } from '@/features/skills/SkillScope'
import { CommandTarget } from './CommandTarget'
import { DeviceFields } from './DeviceFields'
import { VariablesBar } from './VariablesBar'
import { InfoTip } from '@/components/InfoTip'

/** Set by the designer (e.g. from the Flow view) to open and focus one step wherever it is nested. */
export interface StepFocus {
  id: string
  nonce: number
}
export const StepFocusContext = createContext<StepFocus | null>(null)

const KIND_TONE: Record<StepKind, Tone> = {
  plan: 'info',
  generate: 'accent',
  review: 'warning',
  refine: 'accent',
  test: 'success',
  document: 'neutral',
  custom: 'neutral',
  loop: 'info',
  command: 'accent',
  parallel: 'info',
  'pull-request': 'success',
  device: 'accent'
}

const KIND_ICON: Partial<Record<StepKind, IconName>> = { loop: 'loop', command: 'terminal', parallel: 'fork', 'pull-request': 'branch', device: 'phone' }

/** The order of the "Add step" menu: model steps, then commands, then the two containers. */
const ADD_ORDER: StepKind[] = [...LEAF_KINDS.filter((k) => k !== 'command' && k !== 'device' && k !== 'pull-request'), 'command', 'device', 'pull-request', 'loop', 'parallel']

const GATE_OPTIONS: { value: Gate; label: string }[] = [
  { value: 'none', label: "Don't pause" },
  { value: 'before', label: 'Check prompt first' },
  { value: 'after', label: 'Check output after' }
]

const GATE_HINT: Record<Gate, string> = {
  none: 'Runs without stopping.',
  before: 'Pauses before the model is called, so you can read the exact prompt and approve it or stop the run.',
  after: 'Pauses after the model answers, so you can read and edit the output before it goes to the next step.'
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

  const add = (kind: StepKind): void => {
    const step = createStep(kind)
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

  // Three groups, divided by a line: ask a model, run something on this computer, structure other steps.
  const addItems: MenuItem[] = ADD_ORDER.filter((k) => !(nested && isContainer({ kind: k }))).map((kind) => ({
    id: kind,
    label: KIND_META[kind].label,
    description: KIND_META[kind].description,
    icon: KIND_ICON[kind] ?? ('plus' as const),
    separated: kind === 'command' || kind === 'loop',
    onSelect: () => add(kind)
  }))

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

interface CardProps {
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
}

function StepCard({ step, index, count, rootSteps, projectPath, expanded, onToggle, onChange, onRemove, onDuplicate, onMove }: CardProps) {
  const isLoop = step.kind === 'loop'
  const isGroup = step.kind === 'parallel'
  const isContainerStep = isLoop || isGroup
  const isCommand = step.kind === 'command'
  const isPr = step.kind === 'pull-request'
  const isDevice = step.kind === 'device'
  const modelWriter = isPr && step.pullRequest?.writer === 'model'
  const skillScope = useSkillScope()
  const promptRef = useRef<HTMLTextAreaElement>(null)
  const systemRef = useRef<HTMLTextAreaElement>(null)
  const [target, setTarget] = useState<'prompt' | 'system'>('prompt')
  const [systemOpen, setSystemOpen] = useState(step.system.trim() !== '')
  const providers = useCatalog((s) => s.providers.data)
  const bodyId = `step-body-${step.id}`

  const ctx = useMemo(() => lintContextFor(rootSteps, step.id), [rootSteps, step.id])
  const templated = !isContainerStep && !isCommand && !isDevice && (!isPr || modelWriter)
  const promptIssues = useMemo(() => (templated ? lintTemplate(step.prompt, ctx) : []), [templated, step.prompt, ctx])
  const systemIssues = useMemo(() => (templated && step.system ? lintTemplate(step.system, { ...ctx, field: 'system' }) : []), [templated, step.system, ctx])
  const conditionIssue = useMemo(() => conditionProblem(step, rootSteps), [step, rootSteps])
  const commandIssue = isCommand && (step.command ?? '').trim() === '' ? 'Enter the command to run.' : undefined
  const deviceIssueCount = useMemo(() => (isDevice && step.device ? Object.keys(deviceConfigIssues(step.device)).length + (step.device.target ? 0 : 1) : 0), [isDevice, step.device])
  const prTemplates = isPr && !modelWriter
  const titleIssues = useMemo(() => (prTemplates && step.pullRequest?.title ? lintTemplate(step.pullRequest.title, ctx) : []), [prTemplates, step.pullRequest?.title, ctx])
  const bodyIssues = useMemo(() => (prTemplates && step.pullRequest?.body ? lintTemplate(step.pullRequest.body, ctx) : []), [prTemplates, step.pullRequest?.body, ctx])
  const issueCount =
    promptIssues.length + systemIssues.length + titleIssues.length + bodyIssues.length + (conditionIssue ? 1 : 0) + (commandIssue ? 1 : 0) + deviceIssueCount + ((isCommand || isPr) && !projectPath ? 1 : 0)

  const insert = (token: string): void => {
    const field = target === 'system' ? 'system' : 'prompt'
    const el = field === 'system' ? systemRef.current : promptRef.current
    const value = step[field]
    const start = el?.selectionStart ?? value.length
    const end = el?.selectionEnd ?? start
    onChange({ ...step, [field]: value.slice(0, start) + token + value.slice(end) })
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(start + token.length, start + token.length)
    })
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
    event.preventDefault()
    onMove(event.key === 'ArrowUp' ? -1 : 1)
  }

  const providerName = step.providerId ? (providers.find((p) => p.id === step.providerId)?.name ?? step.providerId) : undefined

  return (
    <article
      className={`step-card${step.disabled ? ' step-card--disabled' : ''}${isLoop ? ' step-card--loop' : ''}${isGroup ? ' step-card--parallel' : ''}${isCommand ? ' step-card--command' : ''}`}
      data-step-id={step.id}
      onKeyDown={onKeyDown}
      aria-label={`Step ${index + 1}: ${step.title}`}
    >
      <div className="step-card__header">
        <span className="step-card__index" aria-hidden="true">{index + 1}</span>
        <button
          type="button"
          className="step-card__toggle"
          aria-expanded={expanded}
          aria-controls={bodyId}
          aria-label={expanded ? 'Collapse step' : 'Expand step'}
          onClick={onToggle}
        >
          <Icon name={expanded ? 'chevronDown' : 'chevronRight'} />
        </button>
        <Badge tone={KIND_TONE[step.kind]} icon={KIND_ICON[step.kind]}>{KIND_META[step.kind].label}</Badge>
        <input
          className="step-card__title"
          data-step-title
          aria-label="Step title"
          value={step.title}
          onChange={(e) => onChange({ ...step, title: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Escape') (e.target as HTMLInputElement).blur()
          }}
        />
        <div className="step-card__badges">
          {issueCount > 0 ? <Badge tone="warning" icon="alert" title="Template warnings">{issueCount}</Badge> : null}
          {step.when ? <Badge tone="info" icon="diamond" title={describeCondition(step.when, (id) => rootStepTitle(rootSteps, id))}>Conditional</Badge> : null}
          {isPr ? <Badge tone="warning" icon="pause" title="A pull request is always shown to you before anything is written">Asks first</Badge> : null}
          {isDevice && step.gate === 'none' ? <Badge tone="warning" icon="pause" title="It installs and runs your project’s code, so it asks before it runs unless this factory trusts commands">Asks first</Badge> : null}
          {!isPr && step.gate !== 'none' ? <Badge tone="warning" icon="pause">Gate {step.gate}</Badge> : null}
          {isCommand && step.allowFailure ? <Badge title="A non-zero exit code does not fail the run">Allows failure</Badge> : null}
          {step.tier && !isContainerStep && !isCommand && !isDevice ? <Badge title={step.tierReason ?? 'Difficulty tier: picks the model through the tier mapping'}>{tierOptionLabel(step.tier)}</Badge> : null}
          {isLoop && step.escalateAfter !== undefined && step.escalateAfter < (step.maxIterations ?? 3) ? (
            <Badge icon="arrowUp" title={`From pass ${step.escalateAfter + 1}, the steps in this loop use the Most capable tier`}>Escalates</Badge>
          ) : null}
          {providerName ? <Badge icon="sparkles">{providerName}{step.model ? ` · ${step.model}` : ''}</Badge> : null}
          {step.remember ? <Badge icon="bookmark">Remember</Badge> : null}
          {step.disabled ? <Badge>Disabled</Badge> : null}
        </div>
        <div className="step-card__actions">
          <IconButton icon="arrowUp" label="Move up" shortcut="alt+ArrowUp" size="sm" disabled={index === 0} onClick={() => onMove(-1)} />
          <IconButton icon="arrowDown" label="Move down" shortcut="alt+ArrowDown" size="sm" disabled={index === count - 1} onClick={() => onMove(1)} />
          <IconButton icon="copy" label="Duplicate step" size="sm" onClick={onDuplicate} />
          <IconButton icon="trash" label="Remove step" size="sm" onClick={onRemove} />
        </div>
      </div>

      {!expanded ? (
        <p className="step-card__preview mono truncate">
          {isCommand
            ? `$ ${excerpt(step.command ?? '', 120) || '(no command)'}${step.target ? ` · on ${describeTarget(step.target)}` : ''}`
            : isDevice
              ? (step.device ? describeDeviceStep(step.device).join(' → ') : 'No device chosen')
            : isPr
              ? `${step.pullRequest?.writer === 'model' ? 'A model writes the title and description' : excerpt(step.pullRequest?.title ?? '', 100) || 'Title from the item or the factory name'} · ${step.pullRequest?.draft === false ? 'ready for review' : 'draft'}`
            : isLoop
              ? `Repeats ${(step.steps ?? []).length} step${(step.steps ?? []).length === 1 ? '' : 's'}, up to ${step.maxIterations ?? 3} times`
              : isGroup
                ? `${(step.steps ?? []).length} step${(step.steps ?? []).length === 1 ? '' : 's'} in parallel`
                : excerpt(step.prompt, 140) || 'Empty prompt'}
        </p>
      ) : null}

      {expanded ? (
        <div className="step-card__body" id={bodyId}>
          {isLoop ? (
            <>
              <div className="form-row">
                <Field label="Max iterations" hint="1 to 10 passes over the body.">
                  {(id) => (
                    <NumberField
                      id={id}
                      min={1}
                      max={10}
                      value={step.maxIterations ?? 3}
                      onCommit={(maxIterations) => {
                        // An escalation point at or past the last pass would never fire: drop it rather than keep a dead setting.
                        const keep = step.escalateAfter !== undefined && step.escalateAfter < maxIterations
                        const { escalateAfter: _old, ...rest } = step
                        onChange({ ...rest, maxIterations, ...(keep ? { escalateAfter: step.escalateAfter } : {}) })
                      }}
                    />
                  )}
                </Field>
                <Field
                  label="Escalate later passes"
                  hint="When the first passes do not settle it, the remaining ones use the Most capable tier (Settings → Models, or this factory's model per tier)."
                >
                  {(id) => (
                    <Select
                      id={id}
                      value={step.escalateAfter === undefined ? '' : String(step.escalateAfter)}
                      disabled={(step.maxIterations ?? 3) < 2}
                      onChange={(e) => {
                        const { escalateAfter: _old, ...rest } = step
                        onChange(e.target.value ? { ...rest, escalateAfter: Number(e.target.value) } : rest)
                      }}
                    >
                      <option value="">Never</option>
                      {Array.from({ length: Math.max(0, (step.maxIterations ?? 3) - 1) }, (_, i) => i + 1).map((after) => (
                        <option key={after} value={after}>From pass {after + 1}</option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field label="Stop when output contains" hint="Checked after each pass, in the output of any step in the loop, ignoring upper and lower case. Pick a distinctive word. Leave empty to always run every pass.">
                  {(id) => (
                    <input
                      id={id}
                      className="input"
                      value={step.stopWhen ?? ''}
                      placeholder="e.g. LGTM"
                      onChange={(e) => onChange({ ...step, stopWhen: e.target.value || undefined })}
                    />
                  )}
                </Field>
              </div>
              <div>
                <h4 className="step-card__section">Loop body</h4>
                <StepList
                  nested="loop"
                  steps={step.steps ?? []}
                  rootSteps={rootSteps}
                  projectPath={projectPath}
                  onChange={(steps) => onChange({ ...step, steps })}
                />
              </div>
            </>
          ) : isGroup ? (
            <div>
              <h4 className="step-card__section">Steps that run at the same time</h4>
              <p className="field__hint step-card__note">
                Children start together and cannot read each other&apos;s output.{' '}
                <InfoTip topic="parallel groups" text="The group finishes when all of them have, and passes their combined output on as the previous output." />
              </p>
              <StepList
                nested="parallel"
                steps={step.steps ?? []}
                rootSteps={rootSteps}
                projectPath={projectPath}
                onChange={(steps) => onChange({ ...step, steps })}
              />
            </div>
          ) : (
            <>
              <Field label="Kind">
                {(id) => (
                  <Select
                    id={id}
                    value={step.kind}
                    onChange={(e) => {
                      const kind = e.target.value as StepKind
                      const lost = lostByKindChange(step, kind)
                      const apply = (): void => onChange(adoptKindDefaults(step, changeLeafKind(step, kind)))
                      if (lost.length === 0) return apply()
                      void confirm({
                        title: `Change this step to ${KIND_META[kind].label}?`,
                        message: `This removes ${lost.join(' and ')}. Changing back does not bring them back.`,
                        confirmLabel: 'Change kind',
                        danger: true
                      }).then((ok) => ok && apply())
                    }}
                  >
                    {LEAF_KINDS.map((k) => (
                      <option key={k} value={k}>{KIND_META[k].label} — {KIND_META[k].description}</option>
                    ))}
                  </Select>
                )}
              </Field>
              {isCommand ? (
                <CommandFields step={step} projectPath={projectPath} issue={commandIssue} onChange={onChange} />
              ) : isDevice ? (
                <DeviceFields step={step} projectPath={projectPath} gateOptions={GATE_OPTIONS} gateHint={GATE_HINT} onChange={onChange} />
              ) : isPr ? (
                <PullRequestFields step={step} projectPath={projectPath} titleIssues={titleIssues} bodyIssues={bodyIssues} onChange={onChange} />
              ) : null}
              {!isCommand && !isDevice && (!isPr || modelWriter) ? (
              <>
              <Field label="Prompt">
                {(id) => (
                  <>
                    <textarea
                      id={id}
                      ref={promptRef}
                      className="input input--mono step-card__textarea"
                      rows={Math.min(14, Math.max(5, step.prompt.split('\n').length + 1))}
                      spellCheck={false}
                      value={step.prompt}
                      onFocus={() => setTarget('prompt')}
                      onChange={(e) => onChange({ ...step, prompt: e.target.value })}
                    />
                    <LintList issues={promptIssues} />
                  </>
                )}
              </Field>
              {systemOpen ? (
                <Field label="System prompt">
                  {(id) => (
                    <>
                      <textarea
                        id={id}
                        ref={systemRef}
                        className="input input--mono"
                        rows={3}
                        spellCheck={false}
                        value={step.system}
                        placeholder="Optional instructions that frame the whole step"
                        onFocus={() => setTarget('system')}
                        onChange={(e) => onChange({ ...step, system: e.target.value })}
                      />
                      <LintList issues={systemIssues} />
                    </>
                  )}
                </Field>
              ) : (
                <div>
                  <Button size="sm" variant="ghost" icon="plus" onClick={() => setSystemOpen(true)}>Add system prompt</Button>
                </div>
              )}
              <VariablesBar steps={rootSteps} stepId={step.id} inLoop={ctx.inLoop} field={target} retryable={step.gate === 'after'} onInsert={insert} />
              <div className="form-row">
                <Field
                  label="Difficulty"
                  hint={step.tierReason ?? 'Picks the model through the tier mapping (Design tab → Model strategy, or Settings → Models).'}
                >
                  {(id) => (
                    <Select
                      id={id}
                      value={step.tier ?? ''}
                      onChange={(e) => {
                        const { tier: _tier, tierReason: _reason, ...rest } = step
                        onChange(e.target.value ? { ...rest, tier: e.target.value as ModelTier } : rest)
                      }}
                    >
                      <option value="">
                        Auto{isModelStepKind(step.kind) && RECOMMENDED_TIERS[step.kind] ? ` (${tierOptionLabel(RECOMMENDED_TIERS[step.kind] as ModelTier).toLowerCase()}, from the kind)` : ' (kind mapping)'}
                      </option>
                      {MODEL_TIERS.map((tier) => (
                        <option key={tier} value={tier}>{tierOptionLabel(tier)}</option>
                      ))}
                    </Select>
                  )}
                </Field>
                <div className="field">
                  <span className="field__label">Provider override</span>
                  <ProviderModelPicker
                    compact
                    inheritLabel="Model strategy"
                    value={{ providerId: step.providerId, model: step.model }}
                    onChange={(choice) => onChange({ ...step, providerId: choice.providerId, model: choice.model })}
                  />
                </div>
                {isPr ? null : (
                  <div className="field">
                    <span className="field__label">Approval gate</span>
                    <Segmented label="Approval gate" value={step.gate} options={GATE_OPTIONS} onChange={(gate) => onChange({ ...step, gate })} />
                    <p className="field__hint">{GATE_HINT[step.gate]}</p>
                  </div>
                )}
              </div>
              <SkillPicker
                value={step.skills}
                inheritFrom={skillScope.factorySkills}
                kind={step.kind}
                projectPath={skillScope.projectPath}
                allowUserSkills={skillScope.allowUserSkills}
                onChange={(skills) => onChange(withSkills(step, skills))}
              />
              </>
              ) : null}
              {isCommand ? (
                <div className="field">
                  <span className="field__label">Approval gate</span>
                  <Segmented label="Approval gate" value={step.gate} options={GATE_OPTIONS} onChange={(gate) => onChange({ ...step, gate })} />
                  <p className="field__hint">
                    {step.gate === 'none'
                      ? 'The command still asks for approval before it runs, unless this factory trusts commands (Design tab → Safety and budget).'
                      : GATE_HINT[step.gate]}
                  </p>
                </div>
              ) : null}
              <div className="form-row form-row--switches">
                <Switch
                  checked={step.remember}
                  onChange={(remember) => onChange({ ...step, remember })}
                  label="Remember output"
                  description="Save a truncated copy to this factory's memory when the step succeeds."
                />
                <Switch
                  checked={step.disabled}
                  onChange={(disabled) => onChange({ ...step, disabled })}
                  label="Skip this step"
                  description="Keeps the step but does not run it."
                />
              </div>
            </>
          )}
          {isContainerStep ? (
            <Switch checked={step.disabled} onChange={(disabled) => onChange({ ...step, disabled })} label={isLoop ? 'Skip this loop' : 'Skip this group'} />
          ) : null}
          <ConditionEditor step={step} rootSteps={rootSteps} onChange={(when) => onChange(when ? { ...step, when } : withoutWhen(step))} />
        </div>
      ) : null}
    </article>
  )
}

function LintList({ issues }: { issues: ReturnType<typeof lintTemplate> }) {
  if (issues.length === 0) return null
  return (
    <ul className="lint" aria-label="Template warnings">
      {issues.map((issue) => (
        <li key={`${issue.start}-${issue.token}`} className="lint__item">
          <Icon name="alert" size={13} />
          <span>
            <code className="lint__token">{issue.token}</code> line {issue.line}: {issue.message}
          </span>
        </li>
      ))}
    </ul>
  )
}

function withSkills(step: Step, skills: string[] | undefined): Step {
  const { skills: _old, ...rest } = step
  return skills === undefined ? rest : { ...rest, skills }
}

function withoutWhen(step: Step): Step {
  const { when: _when, ...rest } = step
  return rest
}

function rootStepTitle(rootSteps: readonly Step[], id: string): string {
  const found = rootSteps.flatMap((s) => [s, ...(s.steps ?? [])]).find((s) => s.id === id)
  return found ? `${found.title} output` : id
}

/** The problem with a step's `when`, if any (shown on the card and in the editor). */
function conditionProblem(step: Step, rootSteps: Step[]): string | undefined {
  if (!step.when) return undefined
  const sources = conditionSources(rootSteps, step.id)
  if (!sources.some((s) => s.id === step.when?.source)) return 'The step this condition reads does not run before this step.'
  return validateCondition(step.when)
}

const DEFAULT_CONDITION: Condition = { source: 'previous', op: 'contains', value: '' }

function ConditionEditor({ step, rootSteps, onChange }: { step: Step; rootSteps: Step[]; onChange(when: Condition | undefined): void }) {
  const sources = useMemo(() => conditionSources(rootSteps, step.id), [rootSteps, step.id])
  const when = step.when
  const valueError = when ? validateCondition(when) : undefined
  const sourceError = when && !sources.some((s) => s.id === when.source) ? 'The step this condition reads does not run before this step.' : undefined
  return (
    <fieldset className="condition">
      <legend className="sr-only">Condition</legend>
      <Switch
        checked={when !== undefined}
        onChange={(on) => onChange(on ? DEFAULT_CONDITION : undefined)}
        label="Run only when…"
        description="A false condition skips the step; it does not fail the run."
      />
      {when ? (
        <>
          <div className="condition__row">
            <Field label="Look at" error={sourceError}>
              {(id) => (
                <Select id={id} value={when.source} onChange={(e) => onChange({ ...when, source: e.target.value })}>
                  {sourceError ? <option value={when.source}>{when.source} (unavailable)</option> : null}
                  {sources.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                </Select>
              )}
            </Field>
            <Field label="Condition">
              {(id) => (
                <Select id={id} value={when.op} onChange={(e) => onChange({ ...when, op: e.target.value as Condition['op'] })}>
                  {CONDITION_OPS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </Select>
              )}
            </Field>
            <Field label={when.op === 'matches' ? 'Regular expression' : 'Text'} error={valueError} hint={when.op === 'matches' ? 'Case-insensitive, e.g. ^(ok|LGTM)' : 'Case-insensitive.'} className="condition__value">
              {(id) => (
                <input
                  id={id}
                  className={`input${when.op === 'matches' ? ' input--mono' : ''}`}
                  value={when.value}
                  spellCheck={false}
                  aria-invalid={valueError ? true : undefined}
                  placeholder={when.op === 'matches' ? 'LGTM|approved' : 'e.g. LGTM'}
                  onChange={(e) => onChange({ ...when, value: e.target.value })}
                />
              )}
            </Field>
          </div>
        </>
      ) : null}
    </fieldset>
  )
}

const PR_WRITERS: { value: 'template' | 'model'; label: string }[] = [
  { value: 'template', label: 'Templates' },
  { value: 'model', label: 'A model (with skills)' }
]

/** "After opening" (ADR-0039): follow the new pull request's checks and say which factory proposes a fix when they fail. */
function AfterOpenFields({ pr, set }: { pr: NonNullable<Step['pullRequest']>; set(patch: Partial<NonNullable<Step['pullRequest']>>): void }) {
  const github = useCatalog((s) => s.settings.data?.integrations.github)
  const factories = useCatalog((s) => s.factories.data)
  const after = pr.afterOpen ?? { follow: false, autoFix: false }
  const setAfter = (patch: Partial<typeof after>): void => set({ afterOpen: { ...after, ...patch } })
  const watchOff = !(github?.ci?.watch ?? false)
  const autoFixOff = !(github?.ci?.autoFix ?? false)
  return (
    <fieldset className="field-group">
      <legend className="field-group__legend">After opening</legend>
      <Switch checked={after.follow} onChange={(follow) => setAfter({ follow })} label="Follow its checks" description="Watches the pull request's checks while the app is open." />
      <Switch
        checked={after.follow && after.autoFix}
        disabled={!after.follow}
        onChange={(autoFix) => setAfter({ autoFix })}
        label="Propose a fix when checks fail"
        description="Starts a fix run that stops at its approval step. Nothing is applied or pushed without you."
      />
      <Field label="Fix with" hint="The factory that proposes the fix. Default: this factory.">
        {(id) => (
          <Select id={id} value={after.fixFactoryId ?? ''} disabled={!after.follow || !after.autoFix} onChange={(e) => setAfter({ fixFactoryId: e.target.value || undefined })}>
            <option value="">This factory</option>
            {factories.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </Select>
        )}
      </Field>
      {after.follow && (watchOff || (after.autoFix && autoFixOff)) ? (
        <p className="field__hint" role="status">
          {watchOff ? 'Following checks is off for the whole app, so nothing will be followed.' : 'Automatic fixing is off for the whole app, so checks are followed but no fix starts.'}{' '}
          <button type="button" className="link-button" onClick={() => navigate({ page: 'settings', section: 'integrations' })}>Settings → Integrations</button>
        </p>
      ) : null}
    </fieldset>
  )
}

function PullRequestFields({ step, projectPath, titleIssues, bodyIssues, onChange }: { step: Step; projectPath?: string; titleIssues: ReturnType<typeof lintTemplate>; bodyIssues: ReturnType<typeof lintTemplate>; onChange(step: Step): void }) {
  const pr = step.pullRequest ?? { writer: 'template' as const, draft: true }
  const set = (patch: Partial<NonNullable<Step['pullRequest']>>): void => onChange({ ...step, pullRequest: { ...pr, ...patch } })
  const text = (value: string): string | undefined => (value.trim() === '' ? undefined : value)
  const model = pr.writer === 'model'
  return (
    <>
      {!projectPath ? (
        <div className="callout callout--warning" role="alert">
          <Icon name="alert" size={16} />
          <div className="callout__body">
            <div className="callout__title">This step needs a project folder</div>
            It commits and pushes from the project folder. Choose one on the Context tab, otherwise this step cannot run.
          </div>
        </div>
      ) : null}
      <div className="callout callout--info">
        <Icon name="branch" size={16} />
        <div className="callout__body">
          <div className="callout__title">It always asks before anything is written</div>
          You see the repository, the branch, the files, the title and the description first. Nothing is committed, pushed or opened until you approve, even when this factory trusts commands.
        </div>
      </div>
      <Field label="Who writes the title and description">
        {() => <Segmented label="Who writes the title and description" value={pr.writer} options={PR_WRITERS} onChange={(writer) => set({ writer })} />}
      </Field>
      {model ? (
        <p className="field__hint">
          The prompt below writes it: the first line of the answer is the title and the rest is the description. A skill added below can bring its own template or way of writing it.
        </p>
      ) : (
        <>
          <Field label="Title" hint="Default: the title of the item this run started from, otherwise the factory name. Variables like {{previous}} work here.">
            {(id) => (
              <>
                <input id={id} className="input" value={pr.title ?? ''} placeholder="e.g. Fix: {{input}}" onChange={(e) => set({ title: text(e.target.value) })} />
                <LintList issues={titleIssues} />
              </>
            )}
          </Field>
          <Field label="Description" hint="Default: the previous step's output.">
            {(id) => (
              <>
                <textarea id={id} className="input input--mono step-card__textarea" rows={5} spellCheck={false} value={pr.body ?? ''} placeholder="{{previous}}" onChange={(e) => set({ body: text(e.target.value) })} />
                <LintList issues={bodyIssues} />
              </>
            )}
          </Field>
        </>
      )}
      <div className="form-row">
        <Field label="Merge into" hint="Default: the branch the run started from, otherwise the repository's default branch.">
          {(id) => <input id={id} className="input" value={pr.base ?? ''} placeholder="main" spellCheck={false} onChange={(e) => set({ base: text(e.target.value) })} />}
        </Field>
        <Field label="Push this branch instead" hint="An existing local branch, pushed as it is: nothing is committed. Leave empty to commit the run's changes.">
          {(id) => <input id={id} className="input" value={pr.branch ?? ''} placeholder="(commit the run's changes)" spellCheck={false} onChange={(e) => set({ branch: text(e.target.value) })} />}
        </Field>
      </div>
      <Switch checked={pr.draft} onChange={(draft) => set({ draft })} label="Open as a draft" description="A draft cannot be merged until someone marks it ready for review." />
      <AfterOpenFields pr={pr} set={set} />
    </>
  )
}

function CommandFields({ step, projectPath, issue, onChange }: { step: Step; projectPath?: string; issue?: string; onChange(step: Step): void }) {
  return (
    <>
      {!projectPath ? (
        <div className="callout callout--warning" role="alert">
          <Icon name="alert" size={16} />
          <div className="callout__body">
            <div className="callout__title">This step needs a project folder</div>
            Commands run in the project folder. Choose one on the Context tab, otherwise this step cannot run.
          </div>
        </div>
      ) : null}
      <Field
        label="Command"
        error={issue}
        hint={`Run with sh -c in ${projectPath ?? 'the project folder'}. It is not templated.`}
        info="{{…}} is not replaced, so model output can never end up in a shell command."
      >
        {(id) => (
          <textarea
            id={id}
            className="input input--mono step-card__command"
            rows={Math.min(8, Math.max(3, (step.command ?? '').split('\n').length + 1))}
            spellCheck={false}
            value={step.command ?? ''}
            placeholder="npm test"
            aria-invalid={issue ? true : undefined}
            onChange={(e) => onChange({ ...step, command: e.target.value })}
          />
        )}
      </Field>
      <CommandTarget step={step} onChange={onChange} />
      <div className="form-row">
        <Field label="Timeout (seconds)" hint={`The process group is killed after this long. Default ${DEFAULT_COMMAND_TIMEOUT_SEC}.`}>
          {(id) => (
            <NumberField
              id={id}
              min={1}
              max={3600}
              value={step.timeoutSec ?? DEFAULT_COMMAND_TIMEOUT_SEC}
              onCommit={(timeoutSec) => onChange({ ...step, timeoutSec: timeoutSec === DEFAULT_COMMAND_TIMEOUT_SEC ? undefined : timeoutSec })}
            />
          )}
        </Field>
        <div className="field">
          <Switch
            checked={step.allowFailure ?? false}
            onChange={(allowFailure) => onChange({ ...step, allowFailure: allowFailure || undefined })}
            label="Allow non-zero exit (test loops)"
            description="A failing exit code is recorded in the output instead of failing the run, so a later step can react to it."
          />
        </div>
      </div>
    </>
  )
}
