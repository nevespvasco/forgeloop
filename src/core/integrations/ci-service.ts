import { PrRefSchema, prKey, type PrRef, type PrStatus } from '@shared/ci'
import type { FactoryApi, StartRunOptions } from '@shared/api'
import type { GithubSettings, Run, RunEvent, RunTrigger, Settings } from '@shared/domain'
import { AppError } from '../errors'
import { gitPush } from '../git'
import { decide, describeRequest } from '../policy/decide'
import type { SecretStore } from '../store/secrets'
import type { DistributiveOmit } from '../store/stores'
import type { FailureClassification } from './ci-classify'
import { createCiFix } from './ci-fix'
import { CiWatchStore } from './ci-store'
import { CiWatcher, type CiWatcherDeps } from './ci-watch'
import { GithubClient } from './github'

const GITHUB_SECRET = 'integration:github'

export interface CiServiceDeps {
  settings(): Promise<Settings>
  secrets: SecretStore
  watchFile: string
  getRun(runId: string): Promise<Run | null>
  appendEvent(runId: string, event: DistributiveOmit<RunEvent, 'seq' | 'ts' | 'runId'>): Promise<unknown>
  startRun(options: StartRunOptions, trigger: RunTrigger): Promise<{ runId: string }>
  /** Reads a failure report with TypeSafe when the user switched that on (ADR-0068). */
  classify?(report: string): Promise<FailureClassification | undefined>
  /** Same seams as the rest of the integration: a fake HTTP layer, a fake `gh`, and where logs may come from. */
  fetch?: typeof fetch
  ghPath?: string
  logHostAllowed?: (target: URL, api: URL) => boolean
  /** Tests accept local paths as git remotes. Production passes nothing. */
  allowLocalRemote?: boolean
  /** The kill switch (ADR-0052): while it is on, no push is allowed by the policy. */
  paused?(): boolean
  /** Tests drive the poller on fake time. */
  timing?: Pick<CiWatcherDeps, 'now' | 'setInterval' | 'clearInterval' | 'activeMs' | 'idleMs'>
}

type IntegrationsApi = FactoryApi['integrations']
export type CiApi = Pick<IntegrationsApi, 'getPrStatus' | 'ciWatches' | 'watchPr' | 'updateWatch' | 'unwatchPr' | 'refreshWatch' | 'fixNow' | 'pushFix'>

export interface CiService {
  api: CiApi
  start(): void
  stop(): void
  /** The watcher itself, for tests that drive passes by hand. */
  watcher: CiWatcher
  /**
   * Pushes the fix an autopilot run made to the pull request branch, without a person confirming it (ADR-0085). Only a run with the
   * `autopilot` trigger, only when the policy that run froze allows a push by itself, and only the same push as `pushFix`:
   * the branch and repository come from GitHub, never forced. Every other run keeps the confirmation of ADR-0021.
   */
  pushAutopilotFix(runId: string): Promise<{ remote: string; branch: string; repo: string; sha: string }>
  /** A pull request description was written for `sha`: remember it so drift can be told later. */
  onDescriptionPublished(ref: PrRef, sha: string): Promise<void>
}

export function createCiService(deps: CiServiceDeps): CiService {
  const store = new CiWatchStore(deps.watchFile)
  const github = new GithubClient({
    settings: async () => (await deps.settings()).integrations.github,
    storedToken: () => deps.secrets.get(GITHUB_SECRET),
    ghPath: deps.ghPath,
    fetch: deps.fetch,
    logHostAllowed: deps.logHostAllowed
  })

  const githubSettings = async (): Promise<GithubSettings> => (await deps.settings()).integrations.github

  /** Watching needs the integration AND the feature switched on; nothing is contacted otherwise. */
  const watchingOn = async (): Promise<boolean> => {
    const g = await githubSettings()
    return g.enabled && (g.ci?.watch ?? false)
  }
  const requireWatching = async (): Promise<void> => {
    const g = await githubSettings()
    if (!g.enabled) throw new AppError('GitHub is switched off. Turn it on in Settings → Integrations.', 'config')
    if (!g.ci?.watch) throw new AppError('Following pull request checks is switched off. Turn it on in Settings → Integrations → GitHub.', 'config')
  }

  /** Built per use, so the token that is current right now is the one masked out of logs. */
  const fixFor = (secrets: string[]) =>
    createCiFix({
      autoFixEnabled: async () => {
        const g = await githubSettings()
        return g.enabled && (g.ci?.autoFix ?? false)
      },
      defaultFactoryId: async () => (await githubSettings()).ci?.factoryId,
      fetchLogs: (status) => github.failureLogs(status),
      secrets: () => secrets,
      classify: deps.classify,
      startRun: ({ factoryId, input, origin, requestId }) =>
        deps.startRun({ factoryId, input, origin: { source: 'github', repo: origin.repo, number: origin.number, kind: 'pr' }, requestId }, 'ci')
    })
  const currentSecrets = async (): Promise<string[]> => {
    const token = await deps.secrets.get(GITHUB_SECRET)
    return token ? [token] : []
  }

  const watcher = new CiWatcher({
    enabled: watchingOn,
    list: () => store.list(),
    create: (w) => store.create(w),
    update: (ref, patch) => store.update(ref, patch),
    remove: (ref) => store.remove(ref),
    fetchStatus: (ref, previous) => github.getPrStatus(ref, previous),
    onRed: async (watch, status) => fixFor(await currentSecrets()).onRed(watch, status),
    ...deps.timing
  })

  const parseRef = (raw: PrRef): PrRef => {
    const parsed = PrRefSchema.safeParse(raw)
    if (!parsed.success) throw new AppError('That is not a valid pull request.', 'invalid')
    return parsed.data
  }

  const api: CiApi = {
    async getPrStatus(rawRef) {
      const ref = parseRef(rawRef)
      const g = await githubSettings()
      if (!g.enabled) throw new AppError('GitHub is switched off. Turn it on in Settings → Integrations.', 'config')
      const result = await github.getPrStatus(ref)
      if (result.notModified) throw new AppError('Unexpected answer from GitHub.', 'unknown')
      return result.status
    },

    ciWatches: () => watcher.list(),

    async watchPr(rawRef, options) {
      await requireWatching()
      const ref = parseRef(rawRef)
      const factoryId = options?.factoryId?.slice(0, 100)
      return watcher.add(ref, {
        autoFix: options?.autoFix ?? false,
        ...(options?.maxAttempts ? { maxAttempts: options.maxAttempts } : {}),
        ...(factoryId ? { factoryId } : {})
      })
    },

    async updateWatch(rawRef, patch) {
      const ref = parseRef(rawRef)
      return watcher.update(ref, {
        ...(patch.autoFix !== undefined ? { autoFix: patch.autoFix } : {}),
        ...(patch.maxAttempts !== undefined ? { maxAttempts: patch.maxAttempts } : {}),
        ...(patch.factoryId !== undefined ? { factoryId: patch.factoryId.slice(0, 100) || undefined } : {})
      })
    },

    async unwatchPr(rawRef) {
      await watcher.unwatch(parseRef(rawRef))
    },

    async refreshWatch(rawRef) {
      await requireWatching()
      return watcher.refresh(parseRef(rawRef))
    },

    async fixNow(rawRef) {
      await requireWatching()
      const ref = parseRef(rawRef)
      const watch = (await store.list()).find((w) => prKey(w.ref) === prKey(ref))
      if (!watch) throw new AppError('Follow the pull request first.', 'not-found')
      const result = await github.getPrStatus(ref)
      if (result.notModified) throw new AppError('Unexpected answer from GitHub.', 'unknown')
      const status: PrStatus = result.status
      const outcome = await fixFor(await currentSecrets()).handle(watch, status, true)
      if (outcome) await store.update(ref, outcome)
      const after = (await store.get(ref)) ?? watch
      if (outcome && 'lastFixRunId' in outcome && outcome.lastFixRunId) return { runId: outcome.lastFixRunId }
      if (status.state === 'open' && status.ci !== 'failure') return { skipped: 'The checks are not failing.' }
      return { skipped: after.lastSkip ?? 'Nothing to fix: this commit was already handled, or checks are still running.' }
    },

    pushFix: (runId) => pushRun(runId),
  }

  async function pushRun(runId: string): Promise<{ remote: string; branch: string; repo: string; sha: string }> {
    const run = await deps.getRun(runId)
    if (!run) throw new AppError('Run not found.', 'not-found')
    const origin = run.origin?.ref
    if (origin?.source !== 'github' || origin.kind !== 'pr') throw new AppError('Only a run that was started from a pull request can push to it.', 'invalid')
    const projectPath = run.factory.context.projectPath
    if (!projectPath) throw new AppError('This run has no project folder to push from.', 'config')
    const g = await githubSettings()
    if (!g.enabled) throw new AppError('GitHub is switched off. Turn it on in Settings → Integrations.', 'config')

    const result = await github.getPrStatus({ repo: origin.repo, number: origin.number })
    if (result.notModified) throw new AppError('Unexpected answer from GitHub.', 'unknown')
    const status = result.status
    if (status.state !== 'open') throw new AppError('This pull request is closed or merged.', 'invalid')
    // The branch and repository come from GitHub, never from the UI: the renderer only says which run.
    const pushed = await gitPush({ projectPath, branch: status.headRef, repo: status.headRepo, ...(deps.allowLocalRemote ? { allowLocalRemote: true } : {}) })
    await deps.appendEvent(runId, { type: 'git.pushed', remote: pushed.remote, branch: pushed.branch, repo: status.headRepo, sha: pushed.sha })
    return { remote: pushed.remote, branch: pushed.branch, repo: status.headRepo, sha: pushed.sha }
  }

  return {
    api,
    async pushAutopilotFix(runId) {
      const run = await deps.getRun(runId)
      if (!run) throw new AppError('Run not found.', 'not-found')
      if (run.trigger !== 'autopilot') throw new AppError('Only an autopilot run may push without asking.', 'invalid')
      const request = { kind: 'push' } as const
      const decision = run.autonomy ? decide(request, { policy: run.autonomy, attended: false, allowEdits: true, paused: deps.paused?.() === true }) : undefined
      await deps.appendEvent(runId, {
        type: 'policy.decision',
        path: '',
        request: describeRequest(request),
        verdict: decision?.verdict === 'allow' || decision?.verdict === 'deny' ? decision.verdict : 'ask',
        ruleId: decision?.ruleId ?? 'no-policy'
      })
      if (decision?.verdict !== 'allow') throw new AppError('The autonomy policy does not let this fix be pushed without asking.', 'invalid')
      return pushRun(runId)
    },
    watcher,
    start: () => watcher.start(),
    stop: () => watcher.stop(),
    async onDescriptionPublished(rawRef, sha) {
      const ref = parseRef(rawRef)
      const watch = (await store.list()).find((w) => prKey(w.ref) === prKey(ref))
      if (watch && /^[0-9a-f]{40,64}$/.test(sha)) await store.update(ref, { describedAtSha: sha })
    }
  }
}

