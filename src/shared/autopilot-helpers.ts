/**
 * Zod-free parts of the project autopilot (ADR-0085): constants and the rules the renderer, the core and the mock all
 * apply. Browser-safe. The schemas that use these live in `domain.ts` and `autopilot.ts`.
 */
import type { Factory, GithubSettings, Step } from './domain'
import { obsidianFolderProblem } from './obsidian-helpers'

/** Intake never polls faster than this: a database query every few minutes is not worth the traffic. */
export const AUTOPILOT_MIN_INTERVAL_MINUTES = 15
export const AUTOPILOT_DEFAULT_INTERVAL_MINUTES = 30
export const AUTOPILOT_MAX_INTERVAL_MINUTES = 24 * 60
/** "Ready" statuses a project may list. A handful is plenty, and the value goes into the request body. */
export const AUTOPILOT_MAX_READY_VALUES = 10
/** Notion ids (users, pages): 32 hex digits, with or without dashes. A plain character class, so it cannot backtrack. */
export const NOTION_ID_PATTERN = /^[0-9a-fA-F-]{32,36}$/

/** Where a task stands. `running` and `waiting-checks` hold the project's one slot; the others are final until a person retries. */
export const AUTOPILOT_STATES = ['running', 'not-good-enough', 'waiting-checks', 'green', 'failed', 'gave-up'] as const
export type AutopilotState = (typeof AUTOPILOT_STATES)[number]

/** A run that fails because the verification categories did not all pass starts its error with this, so the task can say why. */
export const VERIFICATION_ERROR_PREFIX = 'Verification did not pass'

/** The fixed sentence every autopilot run gets as its task. The task itself arrives as `{{item}}`, third-party text. */
export const AUTOPILOT_TASK_INPUT = 'Implement the task described in the work item. Keep to what it asks.'

/** The id of the factory a work factory names for fixing failing checks, from its first following pull-request step. */
export function fixFactoryIdOf(factory: Factory): string | undefined {
  const found: string[] = []
  eachStep(factory.steps, (step) => {
    const after = step.kind === 'pull-request' ? step.pullRequest?.afterOpen : undefined
    if (after?.follow && after.autoFix && after.fixFactoryId?.trim()) found.push(after.fixFactoryId.trim())
  })
  return found[0]
}

export const AUTOPILOT_ACTIVE_STATES: readonly AutopilotState[] = ['running', 'waiting-checks']

export function isActiveAutopilotState(state: AutopilotState): boolean {
  return AUTOPILOT_ACTIVE_STATES.includes(state)
}

/** What picks "my tasks" in a Notion database. Every part is needed: there is no "everything recently edited" fallback. */
export interface NotionIntakeFilter {
  /** A people property of the database. */
  assigneeProperty: string
  /** The Notion user the tasks are assigned to (chosen by the person, never inferred from the token). */
  assigneeUserId: string
  /** A status or select property. */
  statusProperty: string
  /** The values of that property that mean "ready to be worked on". */
  readyValues: readonly string[]
}

/** The same Notion id in one form, so ids from the settings, the API and a page can be compared. */
export function normalizeNotionId(id: string): string {
  return id.replace(/-/g, '').toLowerCase()
}

/**
 * Why a filter cannot be used, in words for the person, or `undefined` when it is complete. Autopilot refuses to turn on,
 * and the query refuses to run, with anything less (ADR-0085).
 */
export function notionFilterProblem(filter: Partial<NotionIntakeFilter> | undefined): string | undefined {
  if (!filter) return 'Choose whose tasks to work on and which status means "ready".'
  if (!filter.assigneeProperty?.trim()) return 'Choose the people property that holds the assignee.'
  if (!filter.assigneeUserId || !NOTION_ID_PATTERN.test(filter.assigneeUserId)) return 'Choose your Notion user: Forgeloop cannot tell which tasks are yours from the token.'
  if (!filter.statusProperty?.trim()) return 'Choose the status property.'
  const ready = (filter.readyValues ?? []).filter((v) => v.trim())
  if (ready.length === 0) return 'Choose at least one status that means "ready".'
  if (ready.length > AUTOPILOT_MAX_READY_VALUES) return `Choose at most ${AUTOPILOT_MAX_READY_VALUES} ready statuses.`
  return undefined
}

/** What picks "my tasks" in a vault folder. Every part is needed, the assignee included (ADR-0102). */
export interface ObsidianIntakeFilter {
  vaultId: string
  folder: string
  statusField: string
  readyValues: readonly string[]
  assigneeField: string
  assigneeValue: string
}

/** Why an Obsidian filter cannot be used, in words for the person, or `undefined` when it is complete. */
export function obsidianFilterProblem(filter: Partial<ObsidianIntakeFilter> | undefined): string | undefined {
  if (!filter) return 'Choose the folder of the tasks, which status means "ready" and whose tasks to work on.'
  if (!filter.vaultId) return 'Choose a vault for this project first.'
  if (!filter.folder?.trim()) return 'Choose the folder of the task notes.'
  const folder = obsidianFolderProblem(filter.folder)
  if (folder) return folder
  if (!filter.statusField?.trim()) return 'Choose the status field.'
  const ready = (filter.readyValues ?? []).filter((v) => v.trim())
  if (ready.length === 0) return 'Choose at least one status that means "ready".'
  if (ready.length > AUTOPILOT_MAX_READY_VALUES) return `Choose at most ${AUTOPILOT_MAX_READY_VALUES} ready statuses.`
  if (!filter.assigneeField?.trim()) return 'Choose the field that holds the assignee.'
  if (!filter.assigneeValue?.trim()) return 'Say whose tasks to work on: Forgeloop cannot tell which notes are yours.'
  return undefined
}

/** A name from a note's header as it is compared: `[[Ada Lovelace|Ada]]` and `Ada Lovelace` are the same person, in any case. */
export function normalizeAssignee(text: string): string {
  const inner = text.trim().replace(/^\[{1,2}/, '').replace(/\]{1,2}$/, '')
  return (inner.split('|')[0] ?? '').normalize('NFC').trim().toLowerCase()
}

const eachStep = (steps: readonly Step[], visit: (step: Step) => void): void => {
  for (const step of steps) {
    visit(step)
    if (step.steps) eachStep(step.steps, visit)
  }
}

/**
 * Why a factory cannot do unattended work (ADR-0085), one sentence each, or an empty list. Autopilot refuses to switch on
 * while any remains, because each one would make a run stall with nobody there, or leave a gate nobody can open.
 * `role` says what the factory is for: `work` ends in a pull request, `fix` repairs failing checks and pushes the fix.
 */
export function autopilotFactoryIssues(factory: Factory, role: 'work' | 'fix'): string[] {
  const issues: string[] = []
  const steps: Step[] = []
  eachStep(factory.steps, (step) => steps.push(step))
  const name = `"${factory.name}"`

  if (role === 'work') {
    const prSteps = steps.filter((s) => s.kind === 'pull-request')
    if (prSteps.length === 0) issues.push(`${name} has no pull-request step, so its work would never reach a pull request.`)
    else if (!prSteps.some((s) => s.pullRequest?.afterOpen?.follow === true && s.pullRequest.afterOpen.autoFix === true))
      issues.push(`${name}: turn on "follow the checks" and "fix failing checks" on its pull-request step.`)
    else if (!prSteps.some((s) => s.pullRequest?.afterOpen?.fixFactoryId?.trim()))
      issues.push(`${name}: choose the factory that fixes failing checks on its pull-request step.`)
    if (factory.workspace?.mode !== 'worktree') issues.push(`${name} must work in its own worktree, so a run never touches your checkout.`)
  }

  for (const step of steps)
    if (step.askQuestions && step.whenNobodyAnswers === 'wait') issues.push(`${name}: the step "${step.title}" waits for a person to answer its questions, which nobody can do here.`)

  const policy = factory.autonomy
  if (!policy) {
    issues.push(`${name} has no autonomy policy: its gates would wait for a person. Use the autonomous preset.`)
    return issues
  }
  const { gates } = policy
  if (gates.steps === 'as-configured') issues.push(`${name}: step gates must be approved by the policy, not left to a person.`)
  if (role === 'work' && gates.pullRequest === 'always') issues.push(`${name}: the pull-request approval must be given by the policy once the checks pass.`)
  if (role === 'fix' && gates.push !== 'auto') issues.push(`${name}: pushing a fix must be allowed by the policy (push: automatic).`)
  const needsChecks = gates.steps === 'auto-when-checks-pass' || (role === 'work' && gates.pullRequest === 'auto-when-checks-pass')
  if (needsChecks && gates.checks.length === 0) issues.push(`${name}: add the commands that must pass (the policy's checks), or nothing will ever be approved.`)
  if (policy.unattended.whenNobody === 'wait') issues.push(`${name}: a question nobody can answer must be refused, not waited for.`)
  if (factory.unattendedCommandAccess !== true) issues.push(`${name}: turn on command access for unattended runs, or the run cannot edit the project.`)
  return issues
}

/** Where the switches autopilot depends on live in Settings, named as the screen names them. */
const CHECKS_SETTINGS = 'Settings → Integrations → GitHub → Pull request checks'

/**
 * Why the app-wide GitHub settings cannot carry autopilot's pull requests to green (ADR-0085), or an empty list. A pull
 * request is followed only with GitHub and "Follow pull request checks" on, and a failing one is fixed only with "Allow
 * fixing failing checks" on too; with any of them off, autopilot would open pull requests and leave them where they stand.
 */
export function autopilotSettingsIssues(github: Pick<GithubSettings, 'enabled' | 'ci'> | undefined): string[] {
  if (!github?.enabled)
    return [`GitHub is switched off, so the pull requests autopilot opens would never be followed. Turn it on in Settings → Integrations → GitHub, then turn on "Follow pull request checks" and "Allow fixing failing checks" in ${CHECKS_SETTINGS}.`]
  if (!github.ci?.watch)
    return [`Following pull request checks is off for the whole app, so autopilot's pull requests would never be followed or fixed. Turn on "Follow pull request checks" and "Allow fixing failing checks" in ${CHECKS_SETTINGS}.`]
  if (!github.ci.autoFix) return [`Fixing failing checks is off for the whole app, so a failing pull request would wait for a person. Turn on "Allow fixing failing checks" in ${CHECKS_SETTINGS}.`]
  return []
}

/** Why an Obsidian source cannot run, one sentence each: a complete filter, Obsidian on, and the vault being the project's own and still listed. */
export function obsidianIntakeIssues(input: { filter: Partial<ObsidianIntakeFilter> | undefined; enabled: boolean; vaultIds: readonly string[]; projectVaultId: string | undefined } | undefined): string[] {
  const issues: string[] = []
  if (!input?.enabled) issues.push('Obsidian is switched off. Turn it on in Settings → Integrations → Obsidian.')
  const problem = obsidianFilterProblem(input?.filter)
  if (problem) issues.push(problem)
  const vaultId = input?.filter?.vaultId
  if (vaultId && !input?.vaultIds.includes(vaultId)) issues.push('The vault of this autopilot is not in Settings → Integrations → Obsidian any more.')
  else if (vaultId && input?.projectVaultId !== vaultId) issues.push('The vault of this autopilot is not the vault chosen for this project. Choose it again in the project settings.')
  return issues
}

/** Everything that stops a project's autopilot from being switched on, in words for the person. */
export function autopilotIssues(input: {
  /** Where the tasks come from. Default Notion, as before Obsidian existed. */
  source?: 'notion' | 'obsidian'
  intake: Partial<NotionIntakeFilter> | undefined
  /** `source: 'obsidian'`: the filter, the app's vault settings and the project's own vault. */
  obsidian?: {
    filter: Partial<ObsidianIntakeFilter> | undefined
    enabled: boolean
    vaultIds: readonly string[]
    projectVaultId: string | undefined
  }
  workFactory: Factory | undefined
  /** The id the work factory's pull-request step names for fixing failing checks, and the factory that id is. */
  fixFactoryId: string | undefined
  fixFactory: Factory | undefined
  projectId: string
  /** The app-wide GitHub settings: following and fixing a pull request's checks is switched on there, not per project. */
  github: Pick<GithubSettings, 'enabled' | 'ci'> | undefined
}): string[] {
  const issues: string[] = []
  if (input.source === 'obsidian') issues.push(...obsidianIntakeIssues(input.obsidian))
  else {
    const filter = notionFilterProblem(input.intake)
    if (filter) issues.push(filter)
  }
  const { workFactory, fixFactory, projectId } = input
  if (!workFactory) issues.push('Choose the factory that does the work.')
  else if (workFactory.projectId !== projectId) issues.push(`"${workFactory.name}" belongs to another project.`)
  else issues.push(...autopilotFactoryIssues(workFactory, 'work'))
  if (workFactory && input.fixFactoryId && !fixFactory) issues.push('The factory that fixes failing checks was not found.')
  else if (fixFactory && fixFactory.projectId !== projectId) issues.push(`"${fixFactory.name}" belongs to another project.`)
  else if (fixFactory) issues.push(...autopilotFactoryIssues(fixFactory, 'fix'))
  issues.push(...autopilotSettingsIssues(input.github))
  return issues
}
