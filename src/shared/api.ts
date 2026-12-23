/**
 * The typed contract between the renderer and the main process.
 *
 * The preload script exposes an implementation of `FactoryApi` as `window.factory`.
 * Every method is an async request/response over IPC, except the push channels (`onRunEvent` …) and `setUnsaved`, which is one way.
 * Failures reject with an `Error` whose message is safe to show to the user.
 */
import type {
  FailureRecord,
  ScoreRecord,
  AppInfo,
  AppRunConfig,
  AppRunStatus,
  Artifact,
  ContextConfig,
  ContextPreview,
  CustomTemplatePatch,
  DeviceInfo,
  DoctorCheck,
  Factory,
  FileContent,
  GitBranches,
  GitPullResult,
  GitStatus,
  ModelStrategy,
  ModelTier,
  StepKind,
  FactoryTemplate,
  CiWatchView,
  IntegrationKind,
  IntegrationStatus,
  MemoryEntry,
  Project,
  ProviderConfig,
  ModelListResult,
  ProviderTestResult,
  ProviderView,
  PrRef,
  PrStatus,
  PublishPreview,
  PublishRequest,
  PublishResult,
  Run,
  RunEvent,
  RunSearchHit,
  RunSummary,
  ScheduleInfo,
  SiblingApp,
  Settings,
  Step,
  TreeNode,
  TreeScope,
  TreeSearchResult,
  UpdateStatus,
  WorkItemDetail,
  WorkItemRef,
  WorkListing,
  WorkSource
} from './domain'
import type { QuestionAnswer } from './questions'
import type { UnsavedKind } from './unsaved'
import type { FailurePattern } from './failures-helpers'
import type { FactoryVersion } from './factory-versions'
import type { TemplateUpdate } from './template-updates'
import type { ProviderAllowance, SpendForecast, SpendReport } from './spend'
import type {
  SkillImportResult,
  SkillListing,
  SkillPreview,
  SkillQuery,
  SkillRef,
  SkillDeepScan,
  SkillScannerStatus,
  SkillSummary,
  SkillTrustResult
} from './skills'
import type { QualityReport, QualityStatus } from './quality'

export type ApprovalDecision =
  /** `always`: the policy may remember this answer for the rest of the run when it allows that (ADR-0052). Ignored otherwise. */
  | { action: 'approve'; editedOutput?: string; always?: boolean; /** At a gate with choices (ADR-0145): the value picked, one of those offered. */ choice?: string }
  /**
   * `retry` (after-gates only): instead of stopping the run, re-run the step with the reviewer's
   * `reason` as `{{feedback}}` and the rejected output as `{{rejected}}` (max 5 retries per step).
   */
  | { action: 'reject'; reason?: string; retry?: boolean }
  /** Only for a gate that asked questions (ADR-0061): one answer per question. The answers' text comes from the stored questions. */
  | { action: 'answer'; answers: QuestionAnswer[] }

export interface StartRunOptions {
  factoryId: string
  input: string
  /** Override provider/model for the whole run (steps with explicit overrides still win). */
  providerId?: string
  model?: string
  /** The GitHub / Notion item the run is about. Core fetches it: the renderer's copy of its text is never trusted. */
  origin?: WorkItemRef
  /** Idempotency key (`[\w.:-]`, max 100). A second start with the same key returns the run the first one created. */
  requestId?: string
  /** The follow-up of another run this run starts from (ADR-0084). Checked against that stored run; it must still be open. */
  followUpOf?: { runId: string; followUpId: string }
}

/** One `.factory/flows/*.flow.json` file found in a project folder. */
export interface ProjectFlow {
  /** Path relative to the project root. */
  file: string
  /** Present when the file is a valid workflow. */
  name?: string
  /** Present when it is not: says what is wrong and where. */
  error?: string
}

export interface RunListFilter {
  factoryId?: string
  status?: Run['status']
  query?: string
  limit?: number
  /** Runs of factories that belonged to this project when they started. */
  projectId?: string
  /** Archived runs: `hide` (default), `only`, or `include` (ADR-0044). */
  archived?: 'hide' | 'only' | 'include'
  /** Only runs with follow-ups nobody has acted on yet (ADR-0084). */
  openFollowUps?: boolean
}

/** What to do with a deleted factory's or project's runs: delete them too, or keep them in History, archived. */
export interface DeleteOptions {
  runs: 'delete' | 'archive'
}

/** The outcome of a bulk run action. Runs that are still active are skipped, never touched. */
export interface BulkRunResult {
  done: number
  skipped: number
}

export interface BreakdownRequest {
  goal: string
  providerId?: string
  model?: string
  projectPath?: string
}

/** What to do to a passage of a prompt the user selected. */
export type PromptRefineAction = 'tighten' | 'acceptance' | 'checklist' | 'explain'

/** A passage of the user's own prompt, sent as data. `explain` answers about the variables in it and never rewrites it. */
export interface RefinePromptRequest {
  text: string
  action: PromptRefineAction
  providerId?: string
  model?: string
}

/** A task to set a factory up for (ADR-0043). The task is the user's own text. */
export interface ProposeSetupRequest {
  task: string
  providerId?: string
  model?: string
  projectPath?: string
}

/** What the planner is told about a step already in the flow: enough to judge where something fits, never more. */
export interface StepDigest {
  /** Stays in the app: the model sees positions only, and a condition it writes on an earlier step is mapped back to this id. */
  id: string
  title: string
  kind: StepKind
  prompt: string
}

/** Where an AI-written step goes: new steps after position `after` (null: first), or one step replaced. Positions are among the top-level steps. */
export type StepEditTarget = { kind: 'insert'; after: number | null } | { kind: 'change'; index: number }

/** Add or change a step of a flow that already exists, without redrafting it. */
export interface EditStepsRequest {
  /** What the user wants, in their own words. Sent as data. */
  instruction: string
  /** The top-level steps as they are now, in order, so the model can fit in. */
  steps: StepDigest[]
  target: StepEditTarget
  /** The factory's task as background, when the user allows it. */
  task?: string
  providerId?: string
  model?: string
  projectPath?: string
}

/** One to three new steps for an insert, exactly one replacement for a change. Un-saved, with fresh ids. */
export interface StepEditProposal {
  steps: Step[]
}

/** What a model suggests for a task. Suggestions only: nothing is saved, and nothing is applied without the user's choice. */
export interface SetupProposal {
  /** Only when the model gave a usable one; the UI offers it only while the factory still has no name of its own. */
  name?: string
  description?: string
  modelStrategy: ModelStrategy
  /** Un-saved steps with fresh ids; model steps may carry a suggested tier. */
  steps: Step[]
  /** Names of skills that exist and fit the task. Never skill content. */
  skills: string[]
}

/** Steps to rate for difficulty (ADR-0037). Raw text only: prompts are sent as written, never rendered. */
export interface TierSuggestionRequest {
  steps: { id: string; title: string; kind: StepKind; prompt: string }[]
  /** What the factory is for, to judge the steps against. */
  description?: string
  providerId?: string
  model?: string
}

/** A suggested tier for one of the steps that was asked about. */
export interface TierSuggestion {
  id: string
  tier: ModelTier
  why: string
}

export interface FactoryApi {
  app: {
    info(): Promise<AppInfo>
    /** Setup checklist: providers, CLIs on PATH, git, secret storage. */
    doctor(): Promise<DoctorCheck[]>
    /**
     * Erase everything Forgeloop stored (factories, runs, projects, memory, providers and their keys, settings, skills)
     * and restart the app on an empty data folder (ADR-0062). Refused while a run is active. Project folders are never touched.
     */
    resetAll(): Promise<void>
    /** The other Forgeloop app (Autopilot from Forgeloop, Forgeloop from Autopilot) and whether it is installed here (ADR-0111). */
    sibling(): Promise<SiblingApp>
    /** Start the other app, or bring it to the front when it is already running. Takes no argument: the app decides what is launched. */
    openSibling(): Promise<void>
    /** Open the other app's fixed download page in the browser. */
    openSiblingDownload(): Promise<void>
  }

  devices: {
    /** Browsers, Android emulators and iOS simulators Forgeloop could run a command step on, with why one is unavailable. */
    list(): Promise<DeviceInfo[]>
  }

  appRun: {
    /** Where each project's app stands: what is starting, running, stopped or failed. Changes also arrive through `onAppRunStatus`. */
    status(): Promise<AppRunStatus[]>
    /** What a project would run, judged by its files (a dev script, a Gradle wrapper, an Xcode project). Only a suggestion; nothing runs. */
    suggest(projectId: string): Promise<AppRunConfig>
    /** Starts what the project's saved "Run app" settings say, on every platform they have on, until `stop`. Resolves when each has settled. */
    start(projectId: string): Promise<AppRunStatus[]>
    /** Stops everything the project has running or starting, including a server a step left up. */
    stop(projectId: string): Promise<void>
    /** Opens the address of the project's running web app in the browser. The address comes from the running server, never from the caller. */
    open(projectId: string): Promise<void>
    /** What the running app printed (the tail). */
    output(projectId: string): Promise<string>
  }

  factories: {
    list(): Promise<Factory[]>
    get(id: string): Promise<Factory | null>
    /** Creates or updates; returns the stored factory (timestamps refreshed). */
    save(factory: Factory): Promise<Factory>
    /** Deletes the factory and its memory. Its runs are kept in History, archived, unless `runs: 'delete'` (ADR-0044). */
    delete(id: string, options?: DeleteOptions): Promise<void>
    /** Earlier saved versions of the factory, newest first: the shape it had before each save that changed its steps, models or budget. */
    versions(id: string): Promise<FactoryVersion[]>
    /** Puts that version's steps, models and budget back. Trust, schedule, autonomy, command access and the project stay as they are now. */
    restoreVersion(id: string, versionId: string): Promise<Factory>
    /** Archives or restores a factory. An archived one is hidden, not scheduled and cannot start a run. */
    archive(id: string, archived: boolean): Promise<Factory>
    /** A copy; with `projectId` the copy goes into that other project, otherwise it stays in its own (ADR-0046). */
    duplicate(id: string, projectId?: string): Promise<Factory>
    /** The new factory belongs to that saved project and uses its folder and settings (ADR-0046). */
    createFromTemplate(templateId: string, name: string | undefined, projectId: string): Promise<Factory>
    /** What a newer version of the factory's template would change (ADR-0149), or null when it is up to date or has no template. */
    templateUpdate(id: string): Promise<TemplateUpdate | null>
    /**
     * Takes the template's current steps and model choices, on a press (ADR-0149). `version` is the one the person saw: a template
     * that moved on since is refused. Trust, command access, policy, budget, schedule, project, workspace, files, roles and scorers stay.
     */
    applyTemplateUpdate(id: string, version: number): Promise<Factory>
    /** Opens a native save dialog and writes the export. Returns the path, or null if cancelled. */
    exportToFile(id: string): Promise<string | null>
    /** Opens a native open dialog. Returns the factory imported into `projectId`, or null if cancelled. */
    importFromFile(projectId: string): Promise<Factory | null>
    /** Imports from pasted JSON text into `projectId`. */
    importFromText(json: string, projectId: string): Promise<Factory>
    exportToText(id: string): Promise<string>
    /** Writes the factory as `.factory/flows/<name>.flow.json` in its own project folder, so it can be committed with the code. */
    exportToProject(id: string): Promise<{ file: string; created: boolean }>
    /** Commands worth allowing for this factory's project (its package scripts and test runner, plus read-only tools). Empty without a project folder. */
    suggestCommands(id: string): Promise<string[]>
    /** Lists the workflow files committed in a project folder, each validated. */
    listProjectFlows(projectPath: string): Promise<ProjectFlow[]>
    /** Imports one of those files into the project for that folder (created when there is none). Like every import it starts untrusted with its schedule off. */
    importFromProject(projectPath: string, file: string): Promise<Factory>
  }

  /** Saved projects: a folder with the settings that belong to it. Factories inherit them live (ADR-0043). */
  projects: {
    list(): Promise<Project[]>
    get(id: string): Promise<Project | null>
    /** Creates or updates; returns the stored project (timestamps refreshed). Factories using it see the change. */
    save(project: Project): Promise<Project>
    /** Deletes the project and every factory in it. Their runs are deleted, or kept in History archived (ADR-0044). */
    delete(id: string, options?: DeleteOptions): Promise<void>
    /** Archives or restores the project together with its factories. */
    archive(id: string, archived: boolean): Promise<Project>
    /** A new project for a folder, named after it (or `name`), or the one that already has that folder. */
    createFromFolder(path: string, name?: string): Promise<Project>
    /** The factories that belong to a project. */
    factoriesUsing(id: string): Promise<Factory[]>
  }

  templates: {
    /** Shipped templates first, then the user's own (`custom: true`), newest first. */
    list(): Promise<FactoryTemplate[]>
    /** Saves a factory's reusable shape as a template of your own. Project folder, trust, schedule, budget and pin are left out. */
    saveFromFactory(factoryId: string, details?: CustomTemplatePatch): Promise<FactoryTemplate>
    /** Renames or recategorises one of your templates. Shipped templates cannot be changed. */
    update(id: string, patch: CustomTemplatePatch): Promise<FactoryTemplate>
    /** Deletes one of your templates. Factories already created from it are untouched. */
    delete(id: string): Promise<void>
    /**
     * Saves an edited template shape (a factory-shaped draft: steps, model choices, context settings, skills). `update`
     * overwrites one of your templates, or, for a shipped one, makes your copy that replaces it in the gallery; `copy`
     * makes a new template. The project folder, task, trust, schedule and budget are never kept (ADR-0045).
     */
    saveFromShape(shape: Factory, target: { mode: 'update'; id: string } | { mode: 'copy' }, details?: CustomTemplatePatch): Promise<FactoryTemplate>
    /** Deletes your edited copy of a shipped template, so the shipped one shows again. */
    restoreShipped(shippedId: string): Promise<void>
  }

  /** The "pause autonomy" kill switch (ADR-0052): while on, no policy decides anything by itself. Lives for this app session. */
  autonomy: {
    paused(): Promise<boolean>
    setPaused(paused: boolean): Promise<void>
  }

  providers: {
    list(): Promise<ProviderView[]>
    save(provider: ProviderConfig): Promise<ProviderView>
    delete(id: string): Promise<void>
    setSecret(id: string, secret: string): Promise<ProviderView>
    clearSecret(id: string): Promise<ProviderView>
    /** Sends a tiny prompt (API) or `--version`-style probe + tiny prompt (CLI). */
    test(id: string, model?: string): Promise<ProviderTestResult>
    /** Asks the provider's own endpoint which models it offers (ADR-0040). Never throws for an unreachable endpoint: see `source`. */
    listModels(id: string): Promise<ModelListResult>
  }

  runs: {
    start(options: StartRunOptions): Promise<{ runId: string }>
    cancel(runId: string): Promise<void>
    /** Resolve a pending human gate. `path` is `StepRun.path`. */
    resolveApproval(runId: string, path: string, decision: ApprovalDecision): Promise<void>
    list(filter?: RunListFilter): Promise<RunSummary[]>
    get(runId: string): Promise<Run | null>
    /** Full audit trail (without streaming deltas). */
    events(runId: string): Promise<RunEvent[]>
    delete(runId: string): Promise<void>
    /** Archives or restores runs; they stay in History. Active runs are skipped. */
    archive(runIds: string[], archived: boolean): Promise<BulkRunResult>
    /** Deletes runs. Active runs are skipped. */
    deleteMany(runIds: string[]): Promise<BulkRunResult>
    /** Runs currently in flight (running or awaiting approval) — used to restore UI state. */
    active(): Promise<RunSummary[]>
    /** Copies the run (input, factory snapshot) into a new run. */
    rerun(runId: string): Promise<{ runId: string }>
    /**
     * Runs the same task with the factory as it is now and another model preset, in a new worktree at the commit the run started
     * from (ADR-0148). Refused when the run recorded no commit; when the folder had uncommitted changes it needs `acceptDirty`.
     * A normal run: same approvals, same limits.
     */
    compare(runId: string, options: { preset: string; acceptDirty?: boolean }): Promise<{ runId: string }>
    /** Marks a follow-up of a finished run as dismissed (ADR-0084). It stays on the run and in its audit trail. */
    dismissFollowUp(runId: string, followUpId: string): Promise<void>
    /** Starts a new run that reuses the finished steps of a failed/cancelled run and continues from the first unfinished one. */
    resume(runId: string): Promise<{ runId: string }>
    /** Full-text search over inputs, prompts and outputs of finished runs. */
    search(query: string, limit?: number): Promise<RunSearchHit[]>
    exportToFile(runId: string): Promise<string | null>
    /** A screenshot a device step saved with the run, as a `data:image/png` URL; null when it is gone. `name` comes from `StepRun.screenshots`. */
    screenshot(runId: string, name: string): Promise<string | null>
    /** Code blocks the model proposed for a file, extracted from a step's output. */
    artifacts(runId: string, path: string): Promise<Artifact[]>
    /** Writes one artifact into the project. Refuses paths that escape the project. */
    applyArtifact(runId: string, artifact: Artifact): Promise<{ file: string; created: boolean }>
  }

  planner: {
    /** Ask a model to break a goal into steps. Returns un-saved steps with fresh ids. */
    breakdown(request: BreakdownRequest): Promise<Step[]>
    /** Ask a model how hard each step is. Suggestions only: nothing is saved (ADR-0037). */
    suggestTiers(request: TierSuggestionRequest): Promise<TierSuggestion[]>
    /** Ask a model for a name, model strategy, steps and skills that suit a task. Suggestions only (ADR-0043). */
    proposeSetup(request: ProposeSetupRequest): Promise<SetupProposal>
    /** Ask a model for steps to add at a place in an existing flow, or for one step rewritten. It sees the current steps; nothing is saved or applied (ADR-0078). */
    editSteps(request: EditStepsRequest): Promise<StepEditProposal>
    /** Ask a model to tighten a passage of a prompt, add acceptance criteria or a checklist, or explain its variables. Returns text to accept or discard: nothing is applied or rendered. */
    refinePrompt(request: RefinePromptRequest): Promise<{ text: string }>
  }

  /** Rubric scores of finished runs (ADR-0147). Read-only: nothing starts from a score. Machine-local. */
  scores: {
    list(filter?: { projectId?: string; factoryId?: string; runId?: string; limit?: number }): Promise<ScoreRecord[]>
  }

  /** The failure ledger (ADR-0118): what went wrong in finished runs, grouped by signature. Machine-local, no model calls. */
  failures: {
    list(filter?: { projectId?: string; factoryId?: string }): Promise<FailureRecord[]>
    /** Failures that repeated enough (same signature, several runs, still open) to be worth a project note. */
    patterns(filter?: { projectId?: string }): Promise<FailurePattern[]>
    /**
     * Asks a cheap model why a failure happened and keeps a diagnosis on it (ADR-0119). At most three per run, once per failure.
     * Only an answer: nothing starts from it.
     */
    diagnose(id: string): Promise<FailureRecord>
    /**
     * A person's press on the diagnosis: resumes the run with the failing step told what to change (the instructions may be edited
     * first). One fix per failure, and only for a step a model writes.
     */
    applyFix(id: string, instructions?: string): Promise<{ runId: string }>
    /** A person closes a failure and says how it was settled. */
    resolve(id: string, note: string): Promise<FailureRecord>
    /** Saves a project note for a repeating failure (fixed wording, no model text). Only on a person's press. */
    proposeNote(signature: string, projectId: string): Promise<MemoryEntry>
  }

  memory: {
    list(scope?: string): Promise<MemoryEntry[]>
    save(entry: Omit<MemoryEntry, 'id' | 'createdAt'> & { id?: string }): Promise<MemoryEntry>
    delete(id: string): Promise<void>
  }

  project: {
    pickDirectory(): Promise<string | null>
    /**
     * Lists the folder to `depth`. `scope` is the factory's own ignore rules (`exclude`, `disabledDefaults`); entries the
     * context would skip are listed too, marked with `ignoredBy`.
     */
    tree(projectPath: string, depth?: number, scope?: TreeScope): Promise<TreeNode>
    /** Finds files and folders by name, path or glob across the whole project, under the same ignore rules as the context. */
    search(projectPath: string, query: string, scope?: TreeScope): Promise<TreeSearchResult>
    /** Renders the `{{files}}` block exactly as the engine would, for the context inspector. */
    previewContext(projectPath: string, context: ContextConfig): Promise<ContextPreview>
    openInFileManager(path: string): Promise<void>
    /** Reads one file inside the project (confined to the root, size-capped). Used for diffs. */
    readFile(projectPath: string, file: string): Promise<FileContent>
  }

  git: {
    status(projectPath: string): Promise<GitStatus>
    /** Unified diff of the working tree (optionally one file). Empty string when clean. */
    diff(projectPath: string, file?: string): Promise<string>
    /** Creates and checks out a new branch from HEAD. */
    createBranch(projectPath: string, name: string): Promise<GitStatus>
    /** Stages exactly `files` and commits them. Records `git.committed` on the run when `runId` is given. */
    commit(options: { projectPath: string; message: string; files: string[]; runId?: string }): Promise<{ sha: string }>
    /** The project's remotes and remote-tracking branches. Local refs only: no network. */
    branches(projectPath: string): Promise<GitBranches>
    /** Fetches one of the project's remotes so newly pushed branches appear (a network call; the user asks for it). Returns the refreshed list. */
    fetch(projectPath: string, remote: string): Promise<GitBranches>
    /**
     * Fetches `remote` and fast-forwards the checked-out branch to `<remote>/<branch>` (ADR-0032). Refused with tracked local
     * changes, on a detached HEAD, while a run uses the folder, and when the branches have diverged.
     */
    pull(options: { projectPath: string; remote: string; branch: string }): Promise<GitPullResult>
  }

  scheduler: {
    list(): Promise<ScheduleInfo[]>
  }

  /** Daily limits (ADR-0028). Reads local run history only: no network. */
  spend: {
    /** Today's usage (local midnight until now), all providers together and per provider, with their daily limits. */
    today(): Promise<SpendReport>
    /**
     * What one more run of this factory is likely to use, from its recent runs, and which daily limits that would
     * reach or pass. Pass the same provider / model override the run would start with.
     */
    forecast(options: { factoryId: string; providerId?: string; model?: string }): Promise<SpendForecast>
    /**
     * How much of each provider's allowance is used and when it resets (ADR-0069): the windows the provider last reported
     * (the Claude CLI's 5-hour and weekly limits) and the daily limit counted here. No network: it changes when a run talks to the provider.
     */
    allowance(): Promise<ProviderAllowance[]>
  }

  /**
   * GitHub, Notion, Linear and Slack. Everything here is opt-in (settings) and only talks to the hosts the user configured.
   * Tokens go in through `setSecret` and never come back out.
   */
  integrations: {
    /** Cheap, no network: which integrations are enabled and have a credential. */
    status(): Promise<IntegrationStatus[]>
    setSecret(kind: IntegrationKind, secret: string): Promise<IntegrationStatus>
    clearSecret(kind: IntegrationKind): Promise<IntegrationStatus>
    /** Calls the service once to verify the credential; fills `account` and any warnings. */
    test(kind: IntegrationKind): Promise<IntegrationStatus>
    /** "My work": assigned issues, review requests, authored pull requests, the Notion board. A failing source is reported, not thrown. */
    listWork(options?: { sources?: WorkSource[] }): Promise<WorkListing>
    /** One item with its description, comments and (pull requests) diff, plus the exact `{{item}}` text. */
    getItem(ref: WorkItemRef): Promise<WorkItemDetail>
    /** What would be sent for this run output, byte for byte. Sends nothing. */
    previewPublish(request: PublishRequest): Promise<PublishPreview>
    /** Sends it. `digest` must be the one from the preview the user confirmed; the body is re-derived from the stored run, never taken from the UI. */
    publish(request: PublishRequest, digest: string): Promise<PublishResult>

    /* Pull request checks (CI). Polling happens only while the app is open and only for pull requests the user follows (ADR-0022). */

    /** The pull request's head commit and checks, fetched now. Reads only. */
    getPrStatus(ref: PrRef): Promise<PrStatus>
    /** The pull requests being followed, with their last known status. Answers from memory: no network. */
    ciWatches(): Promise<CiWatchView[]>
    /** Follow a pull request (needs "Follow pull request checks" in Settings). Auto-fix stays off unless asked for. */
    watchPr(ref: PrRef, options?: { autoFix?: boolean; maxAttempts?: number; factoryId?: string }): Promise<CiWatchView>
    updateWatch(ref: PrRef, patch: { autoFix?: boolean; maxAttempts?: number; factoryId?: string }): Promise<CiWatchView>
    unwatchPr(ref: PrRef): Promise<void>
    /** Look at it now instead of at the next scheduled poll. */
    refreshWatch(ref: PrRef): Promise<CiWatchView>
    /** Start the fix run for the current failing commit, once. Honours the attempt limit and the daily budget. */
    fixNow(ref: PrRef): Promise<{ runId: string } | { skipped: string }>
    /**
     * Push the branch of the run's pull request after the user confirmed. Never forces. The branch and repository come
     * from GitHub, and the project folder from the run's factory; the renderer supplies only the run id.
     */
    pushFix(runId: string): Promise<{ remote: string; branch: string; repo: string; sha: string }>
  }

  /** Skills are untrusted instructions: they are listed, previewed and trusted by content hash; never executed. */
  skills: {
    /** Project skills (when `projectPath` is given), the user's own (only when allowed) and imported ones. */
    list(query?: SkillQuery): Promise<SkillListing>
    /** The exact content that would be inlined, for review before trusting. */
    preview(ref: SkillRef, query?: SkillQuery): Promise<SkillPreview>
    /** Trusts the content with this hash. Fails when the skill changed since it was previewed. */
    trust(ref: SkillRef, sha256: string, query?: SkillQuery): Promise<SkillSummary>
    untrust(ref: SkillRef, query?: SkillQuery): Promise<SkillSummary>
    /**
     * Trusts several skills at once, each by the hash the user reviewed (a skill that changed since is refused on its own;
     * the others still go through). One result per item, in order. Never trusts anything the caller did not name.
     */
    trustMany(items: { ref: SkillRef; sha256: string }[], query?: SkillQuery): Promise<SkillTrustResult[]>
    /** Whether the optional skill scanner (Settings → Skills) is switched on and has what it needs. No process is started. */
    scannerStatus(): Promise<SkillScannerStatus>
    /** Saves the scanner's cloud-analyzer key in the keychain. Write-only: it is never returned. */
    setScannerToken(token: string): Promise<SkillScannerStatus>
    clearScannerToken(): Promise<SkillScannerStatus>
    /**
     * Runs the installed skill scanner on a copy of this skill's text, only when the user asks. Needs the scanner switched on;
     * with its cloud analyzer on, the text leaves this computer (ADR-0077). Hints only: it never changes trust.
     */
    deepScan(ref: SkillRef, query?: SkillQuery): Promise<SkillDeepScan>
    /**
     * Fetches a skill folder from a GitHub URL, pinned to a commit, and keeps it in memory for review. Saves nothing.
     * When the link holds several skills it returns them to pick from (`kind: 'choose'`) and downloads none.
     */
    previewImport(url: string): Promise<SkillImportResult>
    /** Saves what `previewImport` showed (untrusted, even when an earlier import of the same name was trusted). */
    commitImport(token: string): Promise<SkillSummary>
    removeImported(name: string): Promise<void>
  }

  /**
   * A code quality server on this machine, set up with one press (ADR-0137). Nothing runs until a press: `setup` is the only call
   * that starts Docker, and downloading the image needs `pull: true` after the window has said how big it is.
   */
  quality: {
    status(): Promise<QualityStatus>
    setup(options: { pull: boolean }): Promise<QualityStatus>
    stop(): Promise<QualityStatus>
    /** Scans a project's folder and reads what the server found. Refuses when the server is not ready; it never starts it. */
    analyse(projectId: string): Promise<QualityReport>
  }
  settings: {
    get(): Promise<Settings>
    set(patch: Partial<Settings>): Promise<Settings>
  }

  /** The app's own updates (ADR-0038). */
  updates: {
    status(): Promise<UpdateStatus>
    /** Look for a new release now, whatever the automatic-check setting says. Starts the download when one is found. */
    check(): Promise<UpdateStatus>
    /** Quit and install a downloaded update. Refused while runs are in progress; does nothing when the person keeps unsaved edits. */
    install(): Promise<void>
  }

  /** Subscribe to push events for all runs. Returns an unsubscribe function. */
  onRunEvent(listener: (event: RunEvent) => void): () => void
  /** Native menu commands (e.g. "File → New Factory"). Returns an unsubscribe function. */
  onMenuCommand(listener: (command: MenuCommand) => void): () => void
  /** Push channel: the update status whenever it changes. */
  onUpdateStatus(listener: (status: UpdateStatus) => void): () => void
  /** Push channel: a project's app changed state (starting, ready, stopped, failed). */
  onAppRunStatus(listener: (status: AppRunStatus) => void): () => void
  /** One way: what the page holds that is not saved, so the app can ask before it closes or quits (ADR-0179). An empty list means nothing. */
  setUnsaved(kinds: readonly UnsavedKind[]): void
}

export type MenuCommand =
  | 'new-factory'
  | 'import-factory'
  | 'open-settings'
  | 'open-palette'

declare global {
  interface Window {
    factory: FactoryApi
  }
}

/** IPC channel names, shared by preload and main so they cannot drift. */
export const IPC = {
  invoke: 'factory:invoke',
  runEvent: 'factory:run-event',
  menu: 'factory:menu',
  update: 'factory:update',
  appRun: 'factory:app-run',
  unsaved: 'factory:unsaved'
} as const
