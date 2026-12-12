import { createHash } from 'node:crypto'
import {
  LINEAR_IDENTIFIER,
  WorkItemRefSchema,
  type DoctorCheck,
  type IntegrationKind,
  type IntegrationStatus,
  type IntegrationsSettings,
  type PublishPreview,
  type PublishRequest,
  type PublishResult,
  type PublishTarget,
  type Run,
  type RunEvent,
  type Settings,
  type WorkItem,
  type WorkItemDetail,
  type WorkItemRef,
  type WorkListing,
  type WorkOrigin,
  type WorkSource
} from '@shared/domain'
import type { FactoryApi } from '@shared/api'
import type { NotionBoardInfo, NotionUser, ObsidianVaultInfo } from '@shared/autopilot'
import type { NotionIntakeFilter, ObsidianIntakeFilter } from '@shared/autopilot-helpers'
import { cleanObsidianVaults, normalizeObsidianFolder, obsidianFolderProblem, obsidianVaultsProblem } from '@shared/obsidian-helpers'
import { buildObsidianAppend, buildObsidianNote } from '@shared/obsidian-publish'
import { describeVault, getObsidianItem, listAssignedNotes, listObsidianWork, vaultFor } from './obsidian-work'
import { extractNotionId, workItemKey } from '@shared/work'
import { buildIssueDraft } from '@shared/follow-up-issue'
import { AppError, errorMessage } from '../errors'
import { findExecutable } from '../providers/executable'
import type { SecretStore } from '../store/secrets'
import type { DistributiveOmit } from '../store/stores'
import type { CiApi } from './ci-service'
import { GithubClient, ghHostFor } from './github'
import { buildDescriptionPreview } from './pr-description-publish'
import { createPullRequestService, type PullRequestDeps, type PullRequestService } from './pull-request'
import { NotionClient } from './notion'
import { ObsidianVault } from './obsidian'
import type { ObsidianVault as ObsidianVaultSetting } from '@shared/domain'
import { LinearClient } from './linear'
import { SLACK_TEXT_LIMIT, SlackClient, isSlackWebhookUrl } from './slack'
import { TypesafeClient } from './typesafe'
import { NOTION_MAX_BLOCKS, markdownToNotionBlocks } from './notion-blocks'
import { ApiHttp, validateApiUrl } from './net'

/** Obsidian has no credential: a vault is a folder on this computer (ADR-0109). */
const SECRET_KEY: Record<Exclude<IntegrationKind, 'obsidian'>, string> & { obsidian: undefined } = {
  github: 'integration:github',
  notion: 'integration:notion',
  typesafe: 'integration:typesafe',
  linear: 'integration:linear',
  slack: 'integration:slack',
  obsidian: undefined
}
const LABEL: Record<IntegrationKind, string> = { github: 'GitHub', notion: 'Notion', typesafe: 'TypeSafe', linear: 'Linear', slack: 'Slack', obsidian: 'Obsidian' }
/** What the secret is called to a person: Slack's is a webhook URL, not a token. */
const CREDENTIAL: Record<IntegrationKind, string> = { github: 'token', notion: 'token', typesafe: 'API key', linear: 'API key', slack: 'webhook URL', obsidian: 'vault folder' }
const ALL_KINDS = ['github', 'notion', 'typesafe', 'linear', 'slack', 'obsidian'] as const
const LINEAR_COMMENT_LIMIT = 60_000
const ITEM_CACHE_MS = 2 * 60_000
const GITHUB_COMMENT_LIMIT = 60_000
const FOOTER = (runId: string) => `\n\n---\n_Sent from Forgeloop · run ${runId}_`

export interface IntegrationDeps {
  settings(): Promise<Settings>
  secrets: SecretStore
  getRun(runId: string): Promise<Run | null>
  /** The Obsidian vault of the project a run belongs to, if any: where an Obsidian note goes by default (ADR-0109). */
  projectVaultId?(run: Run): Promise<string | undefined>
  appendEvent(runId: string, event: DistributiveOmit<RunEvent, 'seq' | 'ts' | 'runId'>): Promise<unknown>
  /** Tests inject a fake HTTP layer and a fake `gh`. */
  fetch?: typeof fetch
  /** Tests only: no wait before TypeSafe's single retry. */
  retryDelayMs?: number
  ghPath?: string
  /** Tests only: accept local paths as git remotes when a run opens a pull request. */
  allowLocalRemote?: boolean
  /** A pull request description was written: the head commit it describes (the CI watch stores it to spot drift). */
  /** A pull-request step asked to follow the checks of the pull request it opened (ADR-0039). */
  followChecks?: PullRequestDeps['followChecks']
  onDescriptionPublished?(ref: { repo: string; number: number }, sha: string): Promise<void>
}

/** The calls this service implements; the pull request check calls live in `ci-service.ts`. */
type IntegrationsApi = Omit<FactoryApi['integrations'], keyof CiApi>

export interface IntegrationService {
  api: IntegrationsApi
  /** Fetches an item for a new run. Throws when the integration is off or the item is unreachable. */
  resolveOrigin(ref: WorkItemRef): Promise<{ origin: WorkOrigin; detail: WorkItemDetail }>
  /** The `{{item}}` text for a run's origin (cached for a couple of minutes, so starting a run does not fetch twice). */
  itemText(origin: WorkOrigin): Promise<string>
  /** Setup-checklist rows for the integrations that are switched on. No network. */
  doctorChecks(): Promise<DoctorCheck[]>
  /** Opens pull requests for the engine's pull-request steps (ADR-0033). Never called outside a run. */
  pullRequests: PullRequestService
  /** What project autopilot reads from Notion (ADR-0085). Each call checks that Notion is switched on and has a token. */
  autopilotSource: {
    listUsers(): Promise<NotionUser[]>
    describeBoard(): Promise<NotionBoardInfo>
    listAssigned(filter: NotionIntakeFilter): Promise<WorkItem[]>
    /** The Obsidian source (ADR-0109): local reads only, no network, never a write. */
    obsidian: {
      /** Whether Obsidian is switched on, and the ids of the vaults in Settings. */
      vaults(): Promise<{ enabled: boolean; ids: string[] }>
      describe(vaultId: string): Promise<ObsidianVaultInfo>
      listAssigned(filter: ObsidianIntakeFilter): Promise<WorkItem[]>
    }
  }
  /**
   * Says a short, fixed sentence in the Slack channel the user connected, when Slack is switched on (ADR-0085). Written in code,
   * escaped like every Slack text, never a model's words. False when nothing was sent, whatever the reason.
   */
  notifySlack(text: string): Promise<boolean>
  /** The GitHub HTTP layer for skill import, or undefined when GitHub is off or has no credential. Never contacts the network by itself. */
  githubHttp(): Promise<ApiHttp | undefined>
  /** Hosts whose web links may be imported from: the configured host (`github.com` for api.github.com). */
  githubWebHosts(): Promise<string[]>
  /**
   * The engine's way to ask TypeSafe a yes/no question about an output (ADR-0066). Rejects with an `AppError` when TypeSafe is
   * off, has no key or cannot answer: the engine turns every rejection into a person's decision.
   */
  judge: { noul(input: { question: string; text: string; signal?: AbortSignal }): Promise<number> }
  /**
   * TypeSafe for the planner (ADR-0067): only when it is on, has a key AND the planner switch is on. `available` never throws;
   * the other calls reject with an `AppError` and the planner falls back to the model it already used.
   */
  assist: TypesafeAssist
  /** The same calls for reading failing CI logs, behind `typesafe.ci` (ADR-0068). */
  ciAssist: TypesafeAssist
}

export interface TypesafeAssist {
  available(): Promise<boolean>
  score(input: { state: unknown; question: string; criteria: readonly string[]; signal?: AbortSignal }): Promise<number | undefined>
  noulMany(input: { state: unknown; questions: Record<string, string>; signal?: AbortSignal }): Promise<Record<string, number>>
}

/** Validates what `settings.set` is about to store, and normalises Notion ids. Throws a readable error. */
export function normalizeIntegrationSettings(next: IntegrationsSettings): IntegrationsSettings {
  const github = { ...next.github, apiUrl: validateApiUrl(next.github.apiUrl, 'The GitHub API URL'), owners: [...new Set(next.github.owners.map((o) => o.trim()).filter(Boolean))] }
  for (const owner of github.owners)
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(owner)) throw new AppError(`"${owner}" is not a valid GitHub user or organisation name.`, 'invalid')
  const id = (value: string | undefined, label: string): string | undefined => {
    if (!value?.trim()) return undefined
    const parsed = extractNotionId(value)
    if (!parsed) throw new AppError(`${label} must be a Notion page link or id.`, 'invalid')
    return parsed
  }
  const notion = {
    ...next.notion,
    apiUrl: validateApiUrl(next.notion.apiUrl, 'The Notion API URL'),
    databaseId: id(next.notion.databaseId, 'The board database'),
    parentPageId: id(next.notion.parentPageId, 'The parent page')
  }
  const typesafe = {
    ...next.typesafe,
    apiUrl: validateApiUrl(next.typesafe.apiUrl, 'The TypeSafe API URL'),
    model: next.typesafe.model.trim() || 'jev-latest'
  }
  const teamKeys = [...new Set(next.linear.teamKeys.map((k) => k.trim().toUpperCase()).filter(Boolean))]
  for (const key of teamKeys)
    if (!/^[A-Z][A-Z0-9]{0,9}$/.test(key)) throw new AppError(`"${key}" is not a Linear team key (letters and digits, like ENG).`, 'invalid')
  if (teamKeys.length > 20) throw new AppError('List at most 20 Linear teams.', 'invalid')
  const linear = { ...next.linear, apiUrl: validateApiUrl(next.linear.apiUrl, 'The Linear API URL'), teamKeys }
  // The vault list is checked by one rule that the browser mock applies too (`shared/obsidian-helpers.ts`).
  const vaultProblem = obsidianVaultsProblem(next.obsidian.vaults)
  if (vaultProblem) throw new AppError(vaultProblem, 'invalid')
  return { github, notion, typesafe, linear, slack: { ...next.slack }, obsidian: { enabled: next.obsidian.enabled, vaults: cleanObsidianVaults(next.obsidian.vaults) } }
}
export function createIntegrationService(deps: IntegrationDeps): IntegrationService {
  const integrations = async (): Promise<IntegrationsSettings> => (await deps.settings()).integrations
  const github = new GithubClient({
    settings: async () => (await integrations()).github,
    storedToken: () => deps.secrets.get(SECRET_KEY.github),
    ghPath: deps.ghPath,
    fetch: deps.fetch
  })
  const notion = new NotionClient({
    settings: async () => (await integrations()).notion,
    token: () => deps.secrets.get(SECRET_KEY.notion),
    fetch: deps.fetch
  })

  const linear = new LinearClient({
    settings: async () => (await integrations()).linear,
    token: () => deps.secrets.get(SECRET_KEY.linear),
    fetch: deps.fetch
  })
  const slack = new SlackClient({ webhook: () => deps.secrets.get(SECRET_KEY.slack), fetch: deps.fetch })

  const typesafe = new TypesafeClient({
    settings: async () => (await integrations()).typesafe,
    key: () => deps.secrets.get(SECRET_KEY.typesafe),
    fetch: deps.fetch,
    retryDelayMs: deps.retryDelayMs
  })

  const requireEnabled = async (kind: IntegrationKind): Promise<void> => {
    if (!(await integrations())[kind].enabled) throw new AppError(`${LABEL[kind]} is switched off. Turn it on in Settings → Integrations.`, 'config')
  }

  const ghAvailable = (): boolean => (deps.ghPath ? true : findExecutable('gh') !== null)

  /** Obsidian has no credential, so "configured" means at least one vault folder can be opened. No network, only a look at the folders. */
  const obsidianStatus = async (): Promise<IntegrationStatus> => {
    const settings = (await integrations()).obsidian
    const missing: string[] = []
    for (const vault of settings.vaults) if (!(await ObsidianVault.open(vault).then(() => true, () => false))) missing.push(vault.name)
    const found = settings.vaults.length - missing.length
    const warnings = missing.map((name) => `The folder of "${name}" was not found.`)
    const base = { kind: 'obsidian' as const, hasSecret: false, configured: found > 0, warnings }
    if (!settings.enabled) return { ...base, enabled: false, detail: 'Obsidian is switched off. No vault is read or written.' }
    if (settings.vaults.length === 0) return { ...base, enabled: true, detail: 'No vault is added yet.', fix: 'Add a vault folder in Settings → Integrations.' }
    if (found === 0) return { ...base, enabled: true, detail: 'No vault folder was found.', fix: 'Check the folder still exists, or add the vault again.' }
    return { ...base, enabled: true, detail: `${found} of ${settings.vaults.length} ${settings.vaults.length === 1 ? 'vault' : 'vaults'} found. Press Test connection to count the notes.` }
  }

  /** Opens every vault and counts the notes in its inbox folder (or its top folder). Reads only; the numbers are the proof it works. */
  const testObsidian = async (base: IntegrationStatus): Promise<IntegrationStatus> => {
    const lines: string[] = []
    const warnings: string[] = []
    for (const vault of (await integrations()).obsidian.vaults) {
      try {
        const { notes, truncated } = await (await ObsidianVault.open(vault)).listNotes(vault.inboxFolder ?? '')
        lines.push(`${vault.name}: ${notes.length}${truncated ? '+' : ''} ${notes.length === 1 && !truncated ? 'note' : 'notes'}`)
      } catch (error) {
        warnings.push(`${vault.name}: ${errorMessage(error)}`)
      }
    }
    return { ...base, detail: lines.length > 0 ? `Read ${lines.join('; ')}.` : 'No vault could be read.', warnings }
  }

  const statusOf = async (kind: IntegrationKind): Promise<IntegrationStatus> => {
    if (kind === 'obsidian') return obsidianStatus()
    const settings = (await integrations())[kind]
    const hasSecret = await deps.secrets.has(SECRET_KEY[kind])
    const label = LABEL[kind]
    const usesCli = kind === 'github' && (settings as IntegrationsSettings['github']).auth === 'gh'
    const configured = usesCli ? ghAvailable() : hasSecret
    if (!settings.enabled)
      return { kind, enabled: false, configured, hasSecret, detail: `${label} is switched off. Nothing is sent to ${label}.`, warnings: [] }
    if (!configured) {
      return {
        kind,
        enabled: true,
        configured,
        hasSecret,
        detail: usesCli ? 'The GitHub CLI (gh) was not found.' : `No ${label} ${CREDENTIAL[kind]} is saved yet.`,
        warnings: [],
        fix: usesCli ? 'Install gh and run `gh auth login`, or switch to a personal access token.' : `Paste a ${label} ${CREDENTIAL[kind]} in Settings → Integrations and press Test connection.`
      }
    }
    return {
      kind,
      enabled: true,
      configured,
      hasSecret,
      detail: usesCli ? 'Using the GitHub CLI login. Press Test connection to verify it.' : `${kind === 'typesafe' || kind === 'linear' ? 'An API key' : kind === 'slack' ? 'A webhook URL' : 'A token'} is saved. Press Test connection to verify it.`,
      warnings: []
    }
  }

  /* --------------------------------- items --------------------------------- */

  const cache = new Map<string, { at: number; detail: WorkItemDetail }>()

  const fetchItem = async (rawRef: WorkItemRef): Promise<WorkItemDetail> => {
    const parsed = WorkItemRefSchema.safeParse(rawRef)
    if (!parsed.success) throw new AppError('That is not a valid GitHub, Notion, Linear or Obsidian item.', 'invalid')
    const ref = parsed.data
    await requireEnabled(ref.source)
    const detail =
      ref.source === 'github'
        ? await github.getItem(ref)
        : ref.source === 'linear'
          ? await linear.getItem(ref)
          : ref.source === 'obsidian'
            ? await getObsidianItem((await integrations()).obsidian, ref)
            : await notion.getItem(ref)
    cache.set(workItemKey(ref), { at: Date.now(), detail })
    return detail
  }

  const originOf = (detail: WorkItemDetail): WorkOrigin => ({
    ref: detail.item.ref,
    title: detail.item.title,
    url: detail.item.url,
    ...(detail.pr?.headSha ? { headSha: detail.pr.headSha } : {})
  })

  /* -------------------------------- publishing ------------------------------ */

  const lastSucceeded = (run: Run): { path: string; output: string } | undefined => {
    for (const step of [...run.stepRuns].reverse()) if (step.status === 'succeeded' && step.output.trim()) return { path: step.path, output: step.output }
    return undefined
  }

  const buildPreview = async (request: PublishRequest): Promise<{ preview: PublishPreview; path: string; run: Run; describedAtSha?: string; appendBase?: { vault: ObsidianVaultSetting; path: string; sha: string } }> => {
    const run = await deps.getRun(request.runId)
    if (!run) throw new AppError('Run not found.', 'not-found')

    // A follow-up becomes an issue from the stored run alone: it needs no finished output, and the caller's path means nothing (ADR-0084).
    if (request.target.kind === 'github-issue') {
      const issue = request.target
      await requireEnabled('github')
      const built = buildIssueDraft(run, issue, FOOTER(run.id))
      if (!built.ok) throw new AppError(built.message, built.code)
      const draft = built.draft
      const target: PublishTarget = { kind: 'github-issue', repo: issue.repo, followUpId: issue.followUpId }
      const body = draft.body.length > GITHUB_COMMENT_LIMIT ? `${draft.body.slice(0, GITHUB_COMMENT_LIMIT - 200)}\n\n… (cut to fit a GitHub issue)${FOOTER(run.id)}` : draft.body
      const digest = createHash('sha256').update(JSON.stringify([target, draft.title, body])).digest('hex').slice(0, 32)
      return { preview: { target, destination: `${issue.repo} · new issue`, title: draft.title, body, bytes: Buffer.byteLength(body), truncated: body !== draft.body, digest }, path: draft.path, run }
    }
    const chosen = request.path ? run.stepRuns.find((s) => s.path === request.path && s.status === 'succeeded') : lastSucceeded(run)
    if (!chosen || !chosen.output.trim()) throw new AppError('This run has no finished output to send yet.', 'invalid')
    const path = chosen.path

    let body = chosen.output.trim() + FOOTER(run.id)
    let truncated = false
    let destination: string
    let title: string | undefined
    let target: PublishTarget
    let describedAtSha: string | undefined
    let digestExtra: string | undefined
    let appendBase: { vault: ObsidianVaultSetting; path: string; sha: string } | undefined

    const t = request.target
    if (t.kind === 'github-comment') {
      const ref = WorkItemRefSchema.safeParse({ source: 'github', repo: t.repo, number: t.number, kind: 'issue' })
      if (!ref.success) throw new AppError('That is not a valid GitHub issue or pull request.', 'invalid')
      await requireEnabled('github')
      target = { kind: 'github-comment', repo: t.repo, number: t.number }
      destination = `${t.repo}#${t.number}`
      if (body.length > GITHUB_COMMENT_LIMIT) {
        body = `${chosen.output.trim().slice(0, GITHUB_COMMENT_LIMIT - 200)}\n\n… (cut to fit a GitHub comment)${FOOTER(run.id)}`
        truncated = true
      }
    } else if (t.kind === 'github-pr-description') {
      await requireEnabled('github')
      const draft = await buildDescriptionPreview({ github, run, output: chosen.output, target: t })
      ;({ target, destination, title, body, truncated, describedAtSha } = draft)
    } else if (t.kind === 'linear-comment') {
      if (!LINEAR_IDENTIFIER.test(t.issue)) throw new AppError('That is not a valid Linear issue.', 'invalid')
      await requireEnabled('linear')
      target = { kind: 'linear-comment', issue: t.issue }
      destination = `Linear · ${t.issue}`
      if (body.length > LINEAR_COMMENT_LIMIT) {
        body = `${chosen.output.trim().slice(0, LINEAR_COMMENT_LIMIT - 200)}\n\n… (cut to fit a Linear comment)${FOOTER(run.id)}`
        truncated = true
      }
    } else if (t.kind === 'obsidian-note') {
      await requireEnabled('obsidian')
      const settings = (await integrations()).obsidian
      const vaultId = t.vaultId ?? (await deps.projectVaultId?.(run)) ?? (settings.vaults.length === 1 ? settings.vaults[0]?.id : undefined)
      const vault = settings.vaults.find((v) => v.id === vaultId)
      if (!vault) throw new AppError(vaultId ? 'That Obsidian vault is not in Settings → Integrations.' : 'Choose an Obsidian vault: this project has none, and Settings has several.', vaultId ? 'invalid' : 'config')
      const folder = normalizeObsidianFolder(t.folder ?? vault.publishFolder ?? '')
      const problem = obsidianFolderProblem(folder)
      if (problem) throw new AppError(problem, 'invalid')
      const draft = buildObsidianNote({
        factoryName: run.factoryName,
        subject: run.origin?.title ?? run.input,
        runId: run.id,
        output: chosen.output,
        startedAt: run.startedAt,
        ...(run.origin?.url ? { sourceUrl: run.origin.url } : {})
      })
      target = { kind: 'obsidian-note', vaultId: vault.id, folder }
      title = draft.fileName
      body = draft.text
      truncated = draft.truncated
      destination = `Obsidian · ${vault.name} / ${folder === '' ? '' : `${folder}/`}${draft.fileName}.md`
    } else if (t.kind === 'obsidian-append') {
      await requireEnabled('obsidian')
      const ref = run.origin?.ref
      if (ref?.source !== 'obsidian') throw new AppError('This run did not start from an Obsidian note, so there is no note to add to.', 'invalid')
      const vault = vaultFor((await integrations()).obsidian, ref.vaultId)
      const note = await (await ObsidianVault.open(vault)).readNote(ref.path)
      const draft = buildObsidianAppend({ factoryName: run.factoryName, runId: run.id, output: chosen.output, startedAt: run.startedAt })
      target = { kind: 'obsidian-append' }
      body = draft.text
      truncated = draft.truncated
      destination = `Obsidian · ${vault.name} / ${note.path} (end of the note)`
      digestExtra = note.sha256
      appendBase = { vault, path: note.path, sha: note.sha256 }
    } else if (t.kind === 'slack-message') {
      await requireEnabled('slack')
      target = { kind: 'slack-message' }
      destination = 'Slack · the channel of the saved webhook'
      const footer = `\n\n_Sent from Forgeloop · run ${run.id}_`
      const text = chosen.output.trim()
      truncated = text.length > SLACK_TEXT_LIMIT
      body = `${truncated ? `${text.slice(0, SLACK_TEXT_LIMIT)}\n\n… (cut to fit a Slack message)` : text}${footer}`
    } else {
      await requireEnabled('notion')
      if (t.kind === 'notion-page') {
        const settings = (await integrations()).notion
        const parent = t.parentPageId ? extractNotionId(t.parentPageId) : settings.parentPageId
        if (!parent) throw new AppError('Choose the Notion page to save under: set a parent page in Settings → Integrations.', 'config')
        target = { kind: 'notion-page', parentPageId: parent }
        title = `${run.factoryName} · ${(run.origin?.title ?? run.input).split('\n')[0]?.slice(0, 120) ?? ''}`.trim()
        destination = `Notion · new page "${title}"`
      } else {
        const pageId = extractNotionId(t.pageId)
        if (!pageId) throw new AppError('That is not a valid Notion page.', 'invalid')
        target = { kind: 'notion-append', pageId }
        destination = 'Notion · end of an existing page'
      }
      if (markdownToNotionBlocks(body, Number.MAX_SAFE_INTEGER).blocks.length > NOTION_MAX_BLOCKS) {
        truncated = true
        body = `${chosen.output.trim().split('\n').slice(0, 2000).join('\n')}\n\n… (cut to fit a Notion page)${FOOTER(run.id)}`
      }
    }

    const digest = createHash('sha256').update(JSON.stringify(digestExtra === undefined ? [target, title ?? null, body] : [target, title ?? null, body, digestExtra])).digest('hex').slice(0, 32)
    return {
      preview: { target, destination, ...(title ? { title } : {}), body, bytes: Buffer.byteLength(body), truncated, digest },
      path,
      run,
      ...(describedAtSha ? { describedAtSha } : {}),
      ...(appendBase ? { appendBase } : {})
    }
  }

  const inFlight = new Set<string>()

  /* ---------------------------------- api ---------------------------------- */

  const api: IntegrationsApi = {
    status: async () => Promise.all(ALL_KINDS.map(statusOf)),

    async setSecret(kind, secret) {
      if (kind === 'obsidian') throw new AppError('Obsidian has no token. Add a vault folder instead.', 'invalid')
      const value = secret.trim()
      if (!value) throw new AppError(`The ${CREDENTIAL[kind]} is empty.`, 'invalid')
      if (kind === 'slack' && !isSlackWebhookUrl(value))
        throw new AppError('That is not a Slack incoming-webhook URL. It looks like https://hooks.slack.com/services/T…/B…/…', 'invalid')
      if (value.length > 600 || /\s/.test(value)) throw new AppError('That does not look like a token (it contains spaces or is far too long).', 'invalid')
      await deps.secrets.set(SECRET_KEY[kind], value)
      return statusOf(kind)
    },

    async clearSecret(kind) {
      if (kind === 'obsidian') return statusOf(kind)
      await deps.secrets.delete(SECRET_KEY[kind])
      return statusOf(kind)
    },

    async test(kind) {
      const base = await statusOf(kind)
      if (!base.enabled) return { ...base, fix: `Switch ${LABEL[kind]} on first.` }
      if (!base.configured) return base
      if (kind === 'obsidian') return testObsidian(base)
      try {
        const who =
          kind === 'github' ? await github.whoami() : kind === 'notion' ? await notion.whoami() : kind === 'linear' ? await linear.whoami() : kind === 'slack' ? await slack.whoami() : await typesafe.whoami()
        return { ...base, account: who.account, detail: `Connected as ${who.account}.`, warnings: who.warnings }
      } catch (error) {
        const code = error instanceof AppError ? error.code : 'unknown'
        return {
          ...base,
          detail: errorMessage(error),
          fix: code === 'auth' ? `Create a new ${CREDENTIAL[kind]} and save it here.` : code === 'network' || code === 'timeout' ? 'Check the API URL and your connection.' : undefined
        }
      }
    },

    async listWork(options) {
      const settings = await integrations()
      const sources: WorkSource[] = (options?.sources ?? ['github', 'notion', 'linear', 'obsidian']).filter((s) => settings[s].enabled)
      const items: WorkItem[] = []
      const errors: WorkListing['errors'] = []
      await Promise.all(
        sources.map(async (source) => {
          try {
            if (source === 'obsidian') {
              const listed = await listObsidianWork(settings.obsidian)
              items.push(...listed.items)
              for (const message of listed.errors) errors.push({ source, message })
            } else items.push(...(source === 'github' ? await github.listWork() : source === 'linear' ? await linear.listWork() : await notion.listBoard()))
          } catch (error) {
            errors.push({ source, message: errorMessage(error) })
          }
        })
      )
      return { items: items.sort((a, b) => b.updatedAt - a.updatedAt), errors, fetchedAt: Date.now() }
    },

    getItem: (ref) => fetchItem(ref),

    async previewPublish(request) {
      return (await buildPreview(request)).preview
    },

    async publish(request, digest) {
      const { preview, path, describedAtSha, appendBase } = await buildPreview(request)
      if (preview.digest !== digest) throw new AppError('The output changed since you previewed it. Open the preview again before sending.', 'invalid')
      const lock = `${request.runId}:${digest}`
      if (inFlight.has(lock)) throw new AppError('This is already being sent.', 'invalid')
      inFlight.add(lock)
      try {
        const t = preview.target
        let destination = preview.destination
        let url: string | undefined
        if (t.kind === 'github-comment') url = await github.postComment(t.repo, t.number, preview.body)
        else if (t.kind === 'github-pr-description') {
          url = await github.setPrBody({ repo: t.repo, number: t.number }, preview.body)
          if (describedAtSha) await deps.onDescriptionPublished?.({ repo: t.repo, number: t.number }, describedAtSha).catch(() => undefined)
        }
        else if (t.kind === 'github-issue') url = await github.createIssue(t.repo, { title: preview.title ?? '', body: preview.body })
        else if (t.kind === 'linear-comment') url = await linear.postComment(t.issue, preview.body)
        else if (t.kind === 'slack-message') await slack.post(preview.body)
        else if (t.kind === 'obsidian-append' && appendBase) {
          const written = await (await ObsidianVault.open(appendBase.vault)).appendToNote(appendBase.path, preview.body, appendBase.sha)
          destination = `Obsidian · ${appendBase.vault.name} / ${written.path}`
        } else if (t.kind === 'obsidian-note') {
          const vault = (await integrations()).obsidian.vaults.find((v) => v.id === t.vaultId)
          if (!vault) throw new AppError('That Obsidian vault is not in Settings → Integrations.', 'invalid')
          const written = await (await ObsidianVault.open(vault)).createNote(t.folder ?? '', preview.title ?? 'Forgeloop', preview.body)
          destination = `Obsidian · ${vault.name} / ${written.path}`
        }
        else if (t.kind === 'notion-page') url = await notion.createPage(t.parentPageId as string, preview.title ?? 'Forgeloop', preview.body)
        else if (t.kind === 'notion-append') url = await notion.appendToPage(t.pageId, preview.body)
        else throw new AppError('That cannot be sent.', 'invalid')
        await deps.appendEvent(request.runId, { type: 'integration.published', destination, ...(url ? { url } : {}), bytes: preview.bytes, path })
        return { destination, bytes: preview.bytes, ...(url ? { url } : {}) } satisfies PublishResult
      } finally {
        inFlight.delete(lock)
      }
    }
  }

  const pullRequests = createPullRequestService({
    github,
    requireEnabled: async () => {
      await requireEnabled('github')
      if (!(await statusOf('github')).configured) throw new AppError('GitHub has no credential yet. Add a token in Settings → Integrations.', 'config')
    },
    ...(deps.followChecks ? { followChecks: deps.followChecks } : {}),
    ...(deps.allowLocalRemote ? { allowLocalRemote: true } : {})
  })

  const assistFor = (flag: 'planner' | 'ci') => {
    const ready = async (): Promise<boolean> => {
      const settings = (await integrations()).typesafe
      return settings.enabled && settings[flag] && (await deps.secrets.has(SECRET_KEY.typesafe))
    }
    return {
      available: ready,
      async score(input: { state: unknown; question: string; criteria: readonly string[]; signal?: AbortSignal }) {
        if (!(await ready())) throw new AppError(`TypeSafe is not available for the ${flag === 'ci' ? 'CI checks' : 'planner'}.`, 'config')
        return typesafe.score(input)
      },
      async noulMany(input: { state: unknown; questions: Record<string, string>; signal?: AbortSignal }) {
        if (!(await ready())) throw new AppError(`TypeSafe is not available for the ${flag === 'ci' ? 'CI checks' : 'planner'}.`, 'config')
        return typesafe.noulMany(input)
      }
    }
  }

  return {
    api,
    pullRequests,

    autopilotSource: {
      async listUsers() {
        await requireEnabled('notion')
        return notion.listUsers()
      },
      async describeBoard() {
        await requireEnabled('notion')
        return notion.describeBoard()
      },
      async listAssigned(filter) {
        await requireEnabled('notion')
        return notion.listAssigned(filter)
      },
      obsidian: {
        async vaults() {
          const { enabled, vaults } = (await integrations()).obsidian
          return { enabled, ids: vaults.map((v) => v.id) }
        },
        async describe(vaultId) {
          await requireEnabled('obsidian')
          return describeVault((await integrations()).obsidian, vaultId)
        },
        async listAssigned(filter) {
          await requireEnabled('obsidian')
          return listAssignedNotes((await integrations()).obsidian, filter)
        }
      }
    },

    async notifySlack(text) {
      try {
        const status = await statusOf('slack')
        if (!status.enabled || !status.configured) return false
        await slack.post(text.slice(0, SLACK_TEXT_LIMIT))
        return true
      } catch {
        return false
      }
    },

    async resolveOrigin(ref) {
      const detail = await fetchItem(ref)
      return { origin: originOf(detail), detail }
    },

    async itemText(origin) {
      const key = workItemKey(origin.ref)
      const hit = cache.get(key)
      if (hit && Date.now() - hit.at < ITEM_CACHE_MS) return hit.detail.text
      return (await fetchItem(origin.ref)).text
    },

    async githubHttp() {
      const status = await statusOf('github')
      return status.enabled && status.configured ? github.apiHttp() : undefined
    },

    async githubWebHosts() {
      return [ghHostFor((await integrations()).github.apiUrl).toLowerCase()]
    },

    judge: {
      async noul(input) {
        await requireEnabled('typesafe')
        if (!(await deps.secrets.has(SECRET_KEY.typesafe)))
          throw new AppError('No TypeSafe API key is saved. Add one in Settings → Integrations.', 'config')
        return typesafe.noul(input)
      }
    },

    assist: assistFor('planner'),
    ciAssist: assistFor('ci'),

    async doctorChecks() {
      const checks: DoctorCheck[] = []
      for (const kind of ALL_KINDS) {
        const s = await statusOf(kind)
        if (!s.enabled) continue
        const label = LABEL[kind]
        checks.push({
          // The Setup tab keys its "Open integrations" button on these ids.
          id: kind,
          label,
          status: s.configured ? 'ok' : 'warn',
          detail: s.configured ? s.detail : s.detail,
          ...(s.fix ? { fix: s.fix } : {})
        })
      }
      return checks
    }
  }
}
