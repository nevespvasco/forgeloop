import { newId } from '@shared/domain-helpers'
import type { AppRunConfig, DeviceStepConfig, Step, StepKind, WebRunConfig } from '@shared/domain'
import type { LintContext } from './templateLint'

const FENCE = '```'

/** Which colour family a step kind belongs to (tokens `--kind-*`, ADR-0050). Related kinds share one: loops and groups, commands and devices. */
export type KindTone = 'plan' | 'generate' | 'review' | 'refine' | 'test' | 'document' | 'custom' | 'structure' | 'machine' | 'pr'
export const KIND_TONE: Record<StepKind, KindTone> = {
  plan: 'plan',
  generate: 'generate',
  review: 'review',
  refine: 'refine',
  test: 'test',
  document: 'document',
  custom: 'custom',
  loop: 'structure',
  parallel: 'structure',
  command: 'machine',
  device: 'machine',
  quality: 'machine',
  'pull-request': 'pr',
  'for-each': 'structure',
  route: 'structure'
}

interface KindMeta {
  label: string
  description: string
  prompt: string
}

export const KIND_META: Record<StepKind, KindMeta> = {
  plan: {
    label: 'Plan',
    description: 'Think through the approach before writing code',
    prompt:
      'Create a concise, step-by-step plan for the task below. Call out risks and open questions.\n\n## Task\n{{input}}\n\n## Project context\n{{files}}\n\n## Notes from memory\n{{memory}}'
  },
  generate: {
    label: 'Generate',
    description: 'Produce code or content, proposing files',
    prompt: `Implement the task following the plan. Return every new or changed file as a fenced code block whose info string includes file=<relative path>, for example ${FENCE}ts file=src/example.ts\n\n## Task\n{{input}}\n\n## Plan\n{{previous}}\n\n## Project context\n{{files}}`
  },
  review: {
    label: 'Review',
    description: 'Critique the previous output',
    prompt:
      'Review the work below for bugs, risks and missing tests. List concrete issues ordered by severity. If nothing needs to change, reply with LGTM.\n\n## Work to review\n{{previous}}'
  },
  refine: {
    label: 'Refine',
    description: 'Apply feedback and return updated files',
    prompt: `Apply the feedback to the previous implementation and return the complete updated files as fenced code blocks with file=<relative path>.\n\n## Feedback\n{{previous}}\n\n## Task\n{{input}}`
  },
  test: {
    label: 'Test',
    description: 'Write or run tests for the change',
    prompt:
      'Write focused tests that cover the behaviour described below. Prefer the existing test framework and conventions in the project.\n\n## Change\n{{previous}}\n\n## Project context\n{{files}}'
  },
  document: {
    label: 'Document',
    description: 'Summarise the change for humans',
    prompt:
      'Write a short changelog entry and any documentation updates needed for the change below.\n\n## Change\n{{previous}}'
  },
  custom: {
    label: 'Custom',
    description: 'Free-form prompt',
    prompt: '{{input}}'
  },
  loop: {
    label: 'Loop',
    description: 'Repeat a group of steps until done',
    prompt: ''
  },
  command: {
    label: 'Command',
    description: 'Run a shell command in the project folder (no model call)',
    prompt: ''
  },
  parallel: {
    label: 'Parallel',
    description: 'Run several steps at the same time',
    prompt: ''
  },
  'pull-request': {
    label: 'Pull request',
    description: 'Commit the changes, push the branch and open a pull request (asks first)',
    // Only used when a model writes the pull request: the first line is the title, the rest the description.
    prompt:
      'Write the pull request for the change below. The first line is the title (under 70 characters, no markdown). Then a blank line and the description: what changed, why, and how it was checked.\n\n## Task\n{{input}}\n\n## Change\n{{previous}}\n\n## Diff\n{{diff}}'
  },
  'for-each': {
    label: 'For each item',
    description: 'Read a list from an earlier step and run the same steps once per item, a few at a time',
    prompt: ''
  },
  route: {
    label: 'Route',
    description: 'Choose the next step by a condition: skip ahead, or go back a limited number of times',
    prompt: ''
  },
  quality: {
    label: 'Code quality',
    description: 'Scan the project with the local code quality server and hand what it found to the next step (asks first)',
    prompt: ''
  },
  device: {
    label: 'Run the app',
    description: 'Run your app on the web, an Android emulator or an iOS simulator, then open it, test it or take a screenshot (asks first)',
    prompt: ''
  }
}

/** Kinds that own child steps. They never nest. */
export const CONTAINER_KINDS: readonly StepKind[] = ['loop', 'parallel', 'for-each']
export const isContainer = (step: Pick<Step, 'kind'>): boolean => step.kind === 'loop' || step.kind === 'parallel'

/** Kinds a leaf step can be switched between in the editor (containers keep their kind). */
export const LEAF_KINDS: readonly StepKind[] = ['plan', 'generate', 'review', 'refine', 'test', 'document', 'custom', 'command', 'device', 'quality', 'pull-request']

export const DEFAULT_COMMAND_TIMEOUT_SEC = 300

export const STEP_KINDS = Object.keys(KIND_META) as StepKind[]

export function createStep(kind: StepKind): Step {
  const meta = KIND_META[kind]
  const base: Step = {
    id: newId('step'),
    title: meta.label,
    kind,
    prompt: meta.prompt,
    system: '',
    gate: 'none',
    remember: false,
    disabled: false
  }
  if (kind === 'loop') {
    return {
      ...base,
      title: 'Review and refine',
      maxIterations: 3,
      stopWhen: 'LGTM',
      steps: [createStep('review'), createStep('refine')]
    }
  }
  if (kind === 'parallel') {
    return {
      ...base,
      title: 'Parallel group',
      steps: [
        { ...createStep('custom'), title: 'Branch A', prompt: '{{previous}}' },
        { ...createStep('custom'), title: 'Branch B', prompt: '{{previous}}' }
      ]
    }
  }
  if (kind === 'for-each') {
    return {
      ...base,
      title: 'For each item',
      forEach: { source: 'previous', maxItems: 10, concurrency: 3, onItemFail: 'continue' },
      steps: [{ ...createStep('custom'), title: 'Work on the item', prompt: 'Work on this item:\n\n{{each}}' }]
    }
  }
  if (kind === 'command') return { ...base, title: 'Run command', command: '' }
  if (kind === 'pull-request') return { ...base, title: 'Open pull request', pullRequest: { writer: 'template', draft: true } }
  if (kind === 'device') return { ...base, title: 'Run the app', app: { web: newWebConfig() } }
  if (kind === 'quality') return { ...base, title: 'Check code quality', prompt: '' }
  if (kind === 'route') return { ...base, title: 'Choose the next step', prompt: '', routes: [] }
  return base
}

/** The web part of a "Run the app" step before anything is filled in: the dev server's command and address are the user's to give. */
export function newWebConfig(): WebRunConfig {
  return { command: '', url: 'http://localhost:3000', readyTimeoutSec: 60, keep: 'until-stopped', open: true, screenshot: false }
}

/** A device step with nothing chosen and no action on: every action is something the user switches on. */
export function newDeviceConfig(platform: DeviceStepConfig['platform'] = 'android'): DeviceStepConfig {
  return { platform, screenshot: false }
}

/**
 * Switches a leaf step to another kind. Switching to `command` starts with an empty command and keeps the
 * prompt out of the way; switching away drops the command-only fields so they cannot linger in the export.
 */
export function changeLeafKind(step: Step, kind: StepKind): Step {
  if (kind === step.kind) return step
  const { command: _command, allowFailure: _allow, timeoutSec: _timeout, pullRequest: _pullRequest, target: _target, device: _device, app: _app, ...rest } = step
  // A tier only means something for a step that calls a model (ADR-0037).
  const { tier: _tier, tierReason: _reason, ...noTier } = rest
  if (kind === 'command') return { ...noTier, kind, command: step.command ?? '' }
  if (kind === 'device') return { ...noTier, kind, ...(step.device && !step.app ? { device: step.device } : { app: step.app ?? { web: newWebConfig() } }) }
  if (kind === 'pull-request') return { ...rest, kind, pullRequest: step.pullRequest ?? { writer: 'template', draft: true } }
  const prompt = (step.kind === 'command' || step.kind === 'device' || step.kind === 'quality') && rest.prompt.trim() === '' ? KIND_META[kind].prompt : rest.prompt
  return { ...rest, kind, prompt }
}

/**
 * What switching `step` to `kind` would throw away, in words a person can read ("its command"). Empty when nothing
 * the user typed is lost: an empty command, or a switch between two model kinds, costs nothing.
 */
export function lostByKindChange(step: Step, kind: StepKind): string[] {
  if (kind === step.kind) return []
  const lost: string[] = []
  if (step.kind === 'command') {
    if (kind !== 'command' && step.command?.trim()) lost.push('its command')
    if (step.allowFailure || (step.timeoutSec !== undefined && step.timeoutSec !== DEFAULT_COMMAND_TIMEOUT_SEC)) lost.push('its "allow failure" and time limit')
  }
  if ((step.device || step.app) && kind !== 'device') lost.push('its run settings')
  if (step.pullRequest && kind !== 'pull-request') lost.push('its pull request settings')
  return lost
}

/**
 * After `before` became `after` through a kind change: a title or prompt the user never touched (still the old kind's
 * default) is replaced by the new kind's, so the change is visible and the step does what its badge says.
 */
export function adoptKindDefaults(before: Step, after: Step): Step {
  if (before.kind === after.kind) return after
  const oldMeta = KIND_META[before.kind]
  const newMeta = KIND_META[after.kind]
  return {
    ...after,
    title: before.title === oldMeta.label ? newMeta.label : after.title,
    prompt: before.prompt === oldMeta.prompt && newMeta.prompt ? newMeta.prompt : after.prompt
  }
}

/** The step without one optional setting (so a switched-off setting leaves no trace in the file). */
export function withoutKey<K extends keyof Step>(step: Step, key: K): Step {
  const { [key]: _removed, ...rest } = step
  return rest as Step
}

/** Deep copy with fresh ids, so a duplicate never collides with the original in `steps.<id>.output`. */
export function duplicateStep(step: Step): Step {
  const copy: Step = { ...step, id: newId('step'), title: `${step.title} (copy)` }
  if (step.steps) copy.steps = step.steps.map(duplicateStep)
  return copy
}

export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  if (from === to || to < 0 || to >= list.length) return [...list]
  const next = [...list]
  const [item] = next.splice(from, 1)
  if (item !== undefined) next.splice(to, 0, item)
  return next
}

/** Reorder inside one list: the top level when `parentId` is null, else the body / children of that loop or group. */
export function moveWithin(steps: readonly Step[], parentId: string | null, from: number, to: number): Step[] {
  if (parentId === null) return moveItem(steps, from, to)
  return steps.map((s) => (s.id === parentId && s.steps ? { ...s, steps: moveItem(s.steps, from, to) } : s))
}

export interface FlatStep {
  step: Step
  /** Id of the enclosing loop, if any. */
  loopId?: string
  /** Id of the enclosing parallel group, if any. */
  groupId?: string
  /** Id of the enclosing for-each step, if any. */
  eachId?: string
}

/** Execution order: a loop or parallel group is followed by its children. */
export function flattenSteps(steps: readonly Step[]): FlatStep[] {
  const out: FlatStep[] = []
  for (const step of steps) {
    out.push({ step })
    for (const child of step.steps ?? []) {
      out.push(step.kind === 'parallel' ? { step: child, groupId: step.id } : step.kind === 'for-each' ? { step: child, eachId: step.id } : { step: child, loopId: step.id })
    }
  }
  return out
}

/** Step kinds that never call a model, so skills mean nothing to them. */
const NON_MODEL_KINDS: readonly StepKind[] = ['loop', 'parallel', 'for-each', 'command', 'device', 'quality', 'pull-request', 'route']

/**
 * True when the user has never decided about skills for this factory: it has a model step, `skills` is unset
 * (`[]` means "decided: none") and no model step picks its own.
 */
export function needsSkillsChoice(factory: { skills?: readonly string[] | undefined; steps: readonly Step[] }): boolean {
  if (factory.skills !== undefined) return false
  const modelSteps = flattenSteps(factory.steps).map((f) => f.step).filter((s) => !NON_MODEL_KINDS.includes(s.kind))
  return modelSteps.length > 0 && modelSteps.every((s) => s.skills === undefined)
}

/** Number of steps that call a model (containers and command steps do not). */
export function countLeafSteps(steps: readonly Step[]): number {
  return steps.reduce(
    (total, step) => total + (isContainer(step) ? countLeafSteps(step.steps ?? []) : step.kind === 'command' || step.kind === 'device' || step.kind === 'route' ? 0 : 1),
    0
  )
}

/** Every step that does something, whatever its kind: a loop or group counts its children, not itself. */
export function countAllSteps(steps: readonly Step[]): number {
  return steps.reduce((total, step) => total + (isContainer(step) ? countAllSteps(step.steps ?? []) : 1), 0)
}

/** Number of command steps (they need a project folder). */
export function countCommandSteps(steps: readonly Step[]): number {
  return flattenSteps(steps).filter((f) => f.step.kind === 'command').length
}

/** Number of device steps. Like commands they run the project's code, so they ask first and need a folder for installs and tests. */
export function countDeviceSteps(steps: readonly Step[]): number {
  return flattenSteps(steps).filter((f) => f.step.kind === 'device').length
}

/** Steps that run before `stepId` whose output it may read. Siblings of a parallel group run at the same time, so they are excluded. */
function precedingSteps(flat: readonly FlatStep[], index: number): FlatStep[] {
  const current = flat[index]
  return flat.slice(0, Math.max(index, 0)).filter((f) => !(current?.groupId !== undefined && f.groupId === current.groupId))
}

export interface ConditionSource {
  /** `previous` or a step id. */
  id: string
  label: string
}

/** Choices for a step's `when.source`: the previous output plus every earlier step that produces output. */
export function conditionSources(steps: readonly Step[], stepId: string): ConditionSource[] {
  const flat = flattenSteps(steps)
  const index = flat.findIndex((f) => f.step.id === stepId)
  return [
    { id: 'previous', label: 'Previous output' },
    ...precedingSteps(flat, index)
      .filter((f) => !isContainer(f.step))
      .map((f) => ({ id: f.step.id, label: `${f.step.title} output` }))
  ]
}

export function lintContextFor(steps: readonly Step[], stepId: string): LintContext {
  const flat = flattenSteps(steps)
  const index = flat.findIndex((f) => f.step.id === stepId)
  const current = flat[index]?.step
  const loopId = flat[index]?.loopId
  return {
    currentId: stepId,
    earlierStepIds: new Set(precedingSteps(flat, index).map((f) => f.step.id)),
    allStepIds: new Set(flat.map((f) => f.step.id)),
    inLoop: loopId !== undefined,
    // A loop with a slice ledger (ADR-0133) sets `{{each}}` for each pass, like a for-each copy.
    inEach: flat[index]?.eachId !== undefined || (loopId !== undefined && flat.some((f) => f.step.id === loopId && f.step.itemsFrom !== undefined)),
    loopBodyIds: loopId === undefined ? undefined : new Set(flat.filter((f) => f.loopId === loopId).map((f) => f.step.id)),
    retryable: current?.gate === 'after'
  }
}

/** True when a step (or any descendant) has this id. */
export function containsStep(step: Step, id: string): boolean {
  return step.id === id || (step.steps ?? []).some((child) => containsStep(child, id))
}

/** Whether any step's prompt or system prompt mentions `{{name}}`. Memory and the work item only reach a model through such a mention. */
export function stepsReadVariable(steps: readonly Step[], name: string): boolean {
  const pattern = new RegExp(`\\{\\{\\s*${name}\\s*\\}\\}`)
  return flattenSteps(steps).some(({ step }) => pattern.test(step.prompt) || pattern.test(step.system ?? ''))
}

/**
 * Where a dragged step ends up. `mids` are the vertical centres of every row in the list (the dragged one included),
 * `y` is the pointer; the result is the index `moveItem(list, from, result)` should use.
 */
export function dropIndex(mids: readonly number[], y: number, from: number): number {
  const slot = mids.filter((m) => m < y).length
  const to = slot > from ? slot - 1 : slot
  return Math.min(Math.max(0, to), Math.max(0, mids.length - 1))
}

/** The list a step sits in (the factory's top level, or a loop's, group's or for-each's body) and the kind of what holds it. */
export function siblingsOf(rootSteps: readonly Step[], stepId: string): { siblings: readonly Step[]; parent?: StepKind } {
  if (rootSteps.some((s) => s.id === stepId)) return { siblings: rootSteps }
  for (const s of rootSteps) if (s.steps?.some((c) => c.id === stepId)) return { siblings: s.steps, parent: s.kind }
  return { siblings: [] }
}

/** Earlier steps whose gate asks a person to choose (ADR-0145): a condition may read the choice made there. */
export function gateChoiceSources(steps: readonly Step[], stepId: string): { id: string; label: string; values: string[] }[] {
  const flat = flattenSteps(steps)
  const index = flat.findIndex((f) => f.step.id === stepId)
  return precedingSteps(flat, index)
    .filter((f) => f.step.gate !== 'none' && (f.step.gateChoices?.length ?? 0) > 0)
    .map((f) => ({ id: f.step.id, label: `Your choice at ${f.step.title}`, values: (f.step.gateChoices ?? []).map((c) => c.value) }))
}

/** A choice's stored value, made from its words: lower case, letters, digits and dashes, unique among `taken`. */
export function choiceValue(label: string, taken: readonly string[]): string {
  const base = label.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'choice'
  let value = base
  for (let n = 2; taken.includes(value); n++) value = `${base}-${n}`
  return value
}
