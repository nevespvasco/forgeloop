import type { FactoryApi } from '@shared/api'
import type { RunEvent, UpdateStatus } from '@shared/domain'
import type { UnsavedKind } from '@shared/unsaved'
import type { EditionProjectConfig, TaskRow, TaskSize } from './types'
import type { UsageHistory } from './usage'

/**
 * The only API the Autopilot edition's window sees (ADR-0093): a few of the shared services (providers, integrations, settings,
 * updates, usage) and the edition's own `work` and `setup`. Types only, so the renderer never loads Zod.
 */

export interface EvaluationView {
  at: number
  /** What is left of the tightest allowance window, 0..1; null when no provider reports one. */
  remaining: number | null
  resetAt?: number
  fits: number
  of: number
  started: { projectId: string; taskId: string }[]
  deferred: { projectId: string; taskId: string; reason: 'does-not-fit' | 'no-slot' | 'too-big' | 'dependency' }[]
  notes: string[]
}

export interface ProjectCard {
  id: string
  name: string
  path: string
  enabled: boolean
  source: 'notion' | 'linear' | 'obsidian'
  /** The setup is complete: autonomy may run. */
  ready: boolean
}

export interface WorkBoard {
  projects: ProjectCard[]
  tasks: TaskRow[]
  evaluation?: EvaluationView
  paused: boolean
}

export interface ChecklistItem {
  id: string
  label: string
  ok: boolean
  /** What to do when it is not ok. */
  hint?: string
}

/** What the environment files say, as names only. No value ever reaches this type. */
export interface EnvView {
  files: string[]
  present: string[]
  required: string[]
  missing: string[]
  suspectedProd: string[]
  /** Names that have a value of their own for the worktree, kept in the secret store. */
  overrides: string[]
}

export interface DetectedCommands {
  source: string
  install?: string
  lint?: string
  typecheck?: string
  format?: string
  test?: string
  build?: string
  /** The project's other test scripts a task may run (ADR-0151), as the command lines. */
  extraTests?: string[]
  /** The listed script the verification hands the end-to-end specs a change touches to (ADR-0156), as the command line it runs. */
  changedSpecs?: string
}

export interface PromotionChoice {
  signal: EditionProjectConfig['promotion']
  /** In words, for the person to confirm. */
  label: string
  suggested: boolean
}

/** Where a task's app stands (ADR-0134). `unavailable` says why it cannot run (no command set, no worktree yet, the worktree is gone). */
export interface TaskAppView {
  state: 'unavailable' | 'stopped' | 'starting' | 'ready' | 'failed'
  /** Why it cannot run, or what went wrong, in words to show. */
  detail?: string
  command?: string
  url?: string
  /** The end of what the server printed. */
  output?: string
}

export interface AutopilotApi {
  app: Pick<FactoryApi['app'], 'info' | 'doctor' | 'resetAll' | 'sibling' | 'openSibling' | 'openSiblingDownload'>
  providers: FactoryApi['providers']
  integrations: Pick<FactoryApi['integrations'], 'status' | 'setSecret' | 'clearSecret' | 'test'>
  settings: FactoryApi['settings']
  /** The local code quality server, set up with one press (ADR-0137). */
  quality: Pick<FactoryApi['quality'], 'status' | 'setup' | 'stop'>
  updates: FactoryApi['updates']
  spend: Pick<FactoryApi['spend'], 'today' | 'allowance'>
  /** Pause or resume all autonomy at once. */
  autonomy: FactoryApi['autonomy']
  project: Pick<FactoryApi['project'], 'pickDirectory'>
  runs: Pick<FactoryApi['runs'], 'get' | 'events'>
  /** The failure ledger (ADR-0118), read only: the same failure in several tasks' runs (ADR-0124). */
  failures: Pick<FactoryApi['failures'], 'patterns'>

  work: {
    board(): Promise<WorkBoard>
    /** Looks at every project's ready tasks now and starts what fits. */
    evaluateNow(): Promise<EvaluationView>
    stopTask(projectId: string, taskId: string): Promise<void>
    /**
     * Writes to a task. While it works, the next model step reads the message once, as data; on a stopped task the message goes with
     * the resume: to the run that goes on, to the new run when the task starts again, or to the next fix run of its pull request. When nothing
     * would read it (a pull request with nothing to fix), it is refused with the reason and the task stays as it was.
     * Never changes what the task is and never skips a check.
     */
    steerTask(projectId: string, taskId: string, message: string): Promise<void>
    /** Sets the size the work is planned for (S to XL). It is read when the task starts from the beginning: a run already under way keeps the plan it was made with. */
    setTaskSize(projectId: string, taskId: string, size: TaskSize): Promise<void>
    resumeTask(projectId: string, taskId: string): Promise<void>
    /** For a task that waits for the base to be put right: it starts again now, with the checks that fail on the base taken as known and not run (ADR-0150). */
    acceptInherited(projectId: string, taskId: string): Promise<void>
    /** Pause or resume one project's autonomy. */
    setProjectEnabled(projectId: string, enabled: boolean): Promise<void>
    /** Spend and tokens per day over the last days: all, task runs and fixes, per project and the costliest tasks. No network. */
    usage(): Promise<UsageHistory>
  }

  /**
   * A task's app, run from the task's worktree on a press, to see what has been done so far (ADR-0134). The command and the address are
   * the project's (`EditionProjectConfig.app`); the folder is the worktree of the task's run. Nothing the window sends is a path, a
   * command or an address.
   */
  taskApp: {
    status(projectId: string, taskId: string): Promise<TaskAppView>
    /** Starts the dev server in the task's worktree and resolves once it answers, or fails. */
    start(projectId: string, taskId: string): Promise<TaskAppView>
    stop(projectId: string, taskId: string): Promise<TaskAppView>
    /** Opens the address of the task's running app in the browser. */
    open(projectId: string, taskId: string): Promise<void>
  }

  setup: {
    /** Adds a project from a folder. It starts switched off. */
    addProject(path: string): Promise<ProjectCard>
    removeProject(projectId: string): Promise<void>
    get(projectId: string): Promise<EditionProjectConfig>
    /** Saves the setup. Rejects with every thing that is wrong when it is switched on. */
    save(projectId: string, config: EditionProjectConfig): Promise<ProjectCard>
    checklist(projectId: string): Promise<ChecklistItem[]>
    env(projectId: string): Promise<EnvView>
    setEnvOverride(projectId: string, key: string, value: string): Promise<EnvView>
    clearEnvOverride(projectId: string, key: string): Promise<EnvView>
    commands(projectId: string): Promise<DetectedCommands>
    /** The command and address that would start the project's web app, judged by its files. Only a suggestion: nothing runs. */
    suggestApp(projectId: string): Promise<{ command: string; url: string } | null>
    branches(projectId: string): Promise<string[]>
    /** Makes the integration branch from the default one. Only ever on a press. */
    createIntegrationBranch(projectId: string, name: string): Promise<string[]>
    promotionChoices(projectId: string): Promise<PromotionChoice[]>
    /** Names the source can use: states, or the people of a Notion board. */
    sourceStates(projectId: string): Promise<string[]>
  }

  onRunEvent(listener: (event: RunEvent) => void): () => void
  onUpdateStatus(listener: (status: UpdateStatus) => void): () => void
  /** The board changed: ask for it again. */
  onWorkChanged(listener: () => void): () => void
  /** One way: what the page holds that is not saved, so the main process can ask before the app closes (ADR-0179). */
  setUnsaved(kinds: readonly UnsavedKind[]): void
}
