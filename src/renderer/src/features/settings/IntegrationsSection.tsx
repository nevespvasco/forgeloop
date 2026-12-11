import { useEffect, useState } from 'react'
import type { GithubSettings, IntegrationStatus, LinearSettings, NotionSettings, SlackSettings, TypesafeSettings } from '@shared/domain'
import { extractNotionId } from '@shared/work'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Field, Segmented, Switch } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { InfoTip } from '@/components/InfoTip'
import { Modal } from '@/components/Modal'
import { SearchInput } from '@/components/SearchInput'
import { SectionHeading } from '@/components/SectionHeading'
import { SkeletonBlock } from '@/components/Skeleton'
import { Tabs, tabPanelProps, type TabItem } from '@/components/Tabs'
import {
  INTEGRATIONS,
  cardState,
  filterIntegrations,
  groupIntegrations,
  githubPermissions,
  githubTokenUrl,
  type IntegrationCardState,
  type IntegrationEntry,
  type IntegrationFilter
} from '@/lib/integrations'
import { apiUrlProblem, parseOwners } from '@/lib/work'
import { useCatalog } from '@/state/catalog'
import { useIntegrations } from '@/state/integrations'
import { saveSettings } from '@/state/theme'
import { CommitField, Connection, TokenField } from './integrationFields'

const STATE_BADGE: Record<IntegrationCardState, { tone: 'success' | 'warning' | 'neutral'; label: string }> = {
  connected: { tone: 'success', label: 'Connected' },
  'needs-token': { tone: 'warning', label: 'Setup needed' },
  off: { tone: 'neutral', label: 'Off' },
  planned: { tone: 'neutral', label: 'Planned' }
}

interface GithubPanelProps {
  github: GithubSettings
  status: IntegrationStatus | undefined
  setGithub(patch: Partial<GithubSettings>): Promise<void>
}

type GithubTab = 'connection' | 'checks' | 'permissions'

function GithubPanel({ github, status, setGithub }: GithubPanelProps) {
  const ci = { watch: github.ci?.watch ?? false, autoFix: github.ci?.autoFix ?? false, factoryId: github.ci?.factoryId }
  const needsToken = github.auth === 'token' && !status?.hasSecret
  const [tab, setTab] = useState<GithubTab>(github.enabled && needsToken ? 'permissions' : 'connection')
  const tabs: readonly TabItem<GithubTab>[] = [
    { id: 'connection', label: 'Connection' },
    { id: 'checks', label: 'Pull request checks' },
    { id: 'permissions', label: 'Token permissions' }
  ]
  return (
    <div className="stack">
      <Switch checked={github.enabled} onChange={(enabled) => void setGithub({ enabled })} label="Use GitHub" description="Assigned issues, review requests and pull requests: start factories from them and post results back." />
      {github.enabled ? (
        <>
          <Tabs<GithubTab> label="GitHub settings" idPrefix="github" tabs={tabs} value={tab} onChange={setTab} />
          <div className="stack" {...tabPanelProps('github', tab)}>
            {tab === 'connection' ? (
              <>
                <Field label="API address" hint="https://api.github.com, or your GitHub Enterprise Server API." info="For GitHub Enterprise Server use https://your-host/api/v3. Only https is accepted (http only for localhost).">
                  {(id) => <CommitField id={id} mono value={github.apiUrl} validate={apiUrlProblem} onCommit={(apiUrl) => void setGithub({ apiUrl: trimTrailingSlashes(apiUrl.trim()) })} />}
                </Field>
                <div className="field">
                  <div className="field__head">
                    <span className="field__label">Sign in with</span>
                    <InfoTip
                      topic="signing in to GitHub"
                      text={github.auth === 'gh' ? 'Asks the gh command for its token each time; nothing is stored here. A company SSO login you already did in gh keeps working.' : 'Uses a personal access token you paste below.'}
                    />
                  </div>
                  <Segmented<GithubSettings['auth']>
                    label="How Forgeloop signs in to GitHub"
                    value={github.auth}
                    options={[{ value: 'token', label: 'A token' }, { value: 'gh', label: 'GitHub CLI login' }]}
                    onChange={(auth) => void setGithub({ auth })}
                  />
                </div>
                {github.auth === 'token' ? <TokenField kind="github" status={status} /> : null}
                <Field label="Only these owners" hint="Optional, comma-separated. Empty shows everything you can see.">
                  {(id) => <CommitField id={id} value={github.owners.join(', ')} placeholder="acme, platform-team" onCommit={(text) => void setGithub({ owners: parseOwners(text) })} />}
                </Field>
                <Connection kind="github" status={status} />
              </>
            ) : null}

            {tab === 'checks' ? (
              <>
                <Switch
                  checked={ci.watch}
                  onChange={(watch) => void setGithub({ ci: { ...ci, watch, autoFix: watch ? ci.autoFix : false } })}
                  label="Follow pull request checks"
                  description="Looks at GitHub about once a minute, only for pull requests you follow."
                  info="Only while the app is open: nothing runs in the background when it is closed."
                />
                {ci.watch ? (
                  <Switch
                    checked={ci.autoFix}
                    onChange={(autoFix) => void setGithub({ ci: { ...ci, autoFix } })}
                    label="Allow fixing failing checks"
                    description="A followed pull request with failing checks can start a run that proposes a fix."
                    info="One run per failing commit, with its failure logs as untrusted input. The run only proposes a change: you approve, apply, commit and push it. It stops after a few attempts per pull request, counts against your daily budget, and each pull request must also opt in. Choose which factory fixes them on the factory's pull request step."
                  />
                ) : null}
              </>
            ) : null}

            {tab === 'permissions' ? <GithubPermissions followingChecks={ci.watch} /> : null}
          </div>
        </>
      ) : (
        <p className="faint">Switch it on to set it up.</p>
      )}
    </div>
  )
}

function GithubPermissions({ followingChecks }: { followingChecks: boolean }) {
  const rows = githubPermissions(followingChecks)
  return (
    <>
      <SectionHeading
        topic="the token permissions"
        tip="Classic tokens can reach every repository you can, so you will see a warning if you use one. If your company requires SSO, authorise the token for your organisation after creating it, or use the GitHub CLI login option on the Connection tab."
        aside={<a className="btn btn--secondary btn--sm" href={githubTokenUrl(followingChecks)} target="_blank" rel="noreferrer noopener">Create a token on GitHub ↗</a>}
      >
        Create a fine-grained token
      </SectionHeading>
      <p className="muted">Limit it to the repositories you work in, then give it only these permissions.</p>
      <table className="permissions">
        <caption className="sr-only">Token permissions Forgeloop needs</caption>
        <thead>
          <tr>
            <th scope="col">Permission</th>
            <th scope="col">Access</th>
            <th scope="col">Used for</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.name}>
              <th scope="row">{row.name}</th>
              <td>{row.access}</td>
              <td className="muted">{row.why}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="callout callout--warning" role="note">
        <Icon name="alert" size={16} />
        <div className="callout__body">Do not give it Contents, Administration or Workflows. Pushing a fix uses your own git login, never this token.</div>
      </div>
    </>
  )
}

interface NotionPanelProps {
  notion: NotionSettings
  status: IntegrationStatus | undefined
  setNotion(patch: Partial<NotionSettings>): Promise<void>
}

type NotionTab = 'connection' | 'where' | 'setup'

function NotionPanel({ notion, status, setNotion }: NotionPanelProps) {
  const [tab, setTab] = useState<NotionTab>('connection')
  const tabs: readonly TabItem<NotionTab>[] = [
    { id: 'connection', label: 'Connection' },
    { id: 'where', label: 'Pages' },
    { id: 'setup', label: 'Setup' }
  ]
  const idProblem = (text: string): string | undefined => (text.trim() === '' || extractNotionId(text) ? undefined : 'Paste a Notion link, or the 32-character id from it.')
  return (
    <div className="stack">
      <Switch checked={notion.enabled} onChange={(enabled) => void setNotion({ enabled })} label="Use Notion" description="A Notion task board in the inbox; read pages as input and save results as pages." />
      {notion.enabled ? (
        <>
          <Tabs<NotionTab> label="Notion settings" idPrefix="notion" tabs={tabs} value={tab} onChange={setTab} />
          <div className="stack" {...tabPanelProps('notion', tab)}>
            {tab === 'connection' ? (
              <>
                <Field label="API address" hint="Leave the default unless you run a compatible service." info="Only https is accepted (http only for localhost).">
                  {(id) => <CommitField id={id} mono value={notion.apiUrl} validate={apiUrlProblem} onCommit={(apiUrl) => void setNotion({ apiUrl: apiUrl.trim().replace(/\/+$/, '') })} />}
                </Field>
                <TokenField kind="notion" status={status} />
                <Connection kind="notion" status={status} />
              </>
            ) : null}
            {tab === 'where' ? (
              <>
                <Field label="Task board database" hint="Optional. Paste the link to a database; its pages are listed in the inbox.">
                  {(id) => (
                    <CommitField
                      id={id}
                      mono
                      value={notion.databaseId ?? ''}
                      placeholder="https://www.notion.so/…"
                      validate={idProblem}
                      onCommit={(text) => void setNotion({ databaseId: text.trim() === '' ? undefined : (extractNotionId(text) ?? undefined) })}
                    />
                  )}
                </Field>
                <Field label="Save results under this page" hint="Optional. “Save as a new Notion page” creates pages here. Paste the page link.">
                  {(id) => (
                    <CommitField
                      id={id}
                      mono
                      value={notion.parentPageId ?? ''}
                      placeholder="https://www.notion.so/…"
                      validate={idProblem}
                      onCommit={(text) => void setNotion({ parentPageId: text.trim() === '' ? undefined : (extractNotionId(text) ?? undefined) })}
                    />
                  )}
                </Field>
              </>
            ) : null}
            {tab === 'setup' ? (
              <>
                <SectionHeading topic="connecting Notion" tip="Notion only shows an integration the pages that were shared with it. It does not need the user information capability.">How to connect Notion</SectionHeading>
                <ol className="integration-steps">
                  <li>Create an <strong>internal integration</strong> in your Notion workspace and copy its token.</li>
                  <li>Give it the <strong>read content</strong>, <strong>update content</strong> and <strong>insert content</strong> capabilities.</li>
                  <li>Open the database and the parent page in Notion, choose <strong>Connections</strong> and add the integration.</li>
                  <li>Paste the token on the Connection tab and test it.</li>
                </ol>
              </>
            ) : null}
          </div>
        </>
      ) : (
        <p className="faint">Switch it on to set it up.</p>
      )}
    </div>
  )
}

/** Removes trailing slashes without a backtracking pattern. */
function trimTrailingSlashes(text: string): string {
  let end = text.length
  while (end > 0 && text[end - 1] === '/') end--
  return text.slice(0, end)
}

interface LinearPanelProps {
  linear: LinearSettings
  status: IntegrationStatus | undefined
  setLinear(patch: Partial<LinearSettings>): Promise<void>
}

/** Linear issues assigned to the key's owner appear in the Work inbox; a run can comment back on its issue (ADR-0083). */
function LinearPanel({ linear, status, setLinear }: LinearPanelProps) {
  return (
    <div className="stack">
      <Switch checked={linear.enabled} onChange={(enabled) => void setLinear({ enabled })} label="Use Linear" description="Issues assigned to you in the inbox: start factories from them and comment on the issue with the result." />
      {linear.enabled ? (
        <>
          <Field label="API address" hint="Leave the default unless you use a proxy." info="Only https is accepted (http only for localhost).">
            {(id) => <CommitField id={id} mono value={linear.apiUrl} validate={apiUrlProblem} onCommit={(apiUrl) => void setLinear({ apiUrl: trimTrailingSlashes(apiUrl.trim()) })} />}
          </Field>
          <TokenField kind="linear" status={status} />
          <Field label="Teams" hint="Team keys, separated by commas (ENG, OPS). Empty lists issues from every team the key can see.">
            {(id) => <CommitField id={id} value={linear.teamKeys.join(', ')} placeholder="ENG, OPS" onCommit={(text) => void setLinear({ teamKeys: parseOwners(text).map((k) => k.toUpperCase()) })} />}
          </Field>
          <Connection kind="linear" status={status} />
          <p className="faint">Create a personal API key in Linear under Settings → Account → Security &amp; access. A key with read and comment access is enough.</p>
        </>
      ) : (
        <p className="faint">Switch it on to set it up.</p>
      )}
    </div>
  )
}

interface SlackPanelProps {
  slack: SlackSettings
  status: IntegrationStatus | undefined
  setSlack(patch: Partial<SlackSettings>): Promise<void>
}

/** Slack only receives: the saved incoming webhook posts to one channel, and only a message you previewed and confirmed (ADR-0083). */
function SlackPanel({ slack, status, setSlack }: SlackPanelProps) {
  return (
    <div className="stack">
      <Switch checked={slack.enabled} onChange={(enabled) => void setSlack({ enabled })} label="Use Slack" description="Post a run’s result to a channel. Nothing is read from Slack." />
      {slack.enabled ? (
        <>
          <div className="callout callout--info" role="note">
            <Icon name="shield" size={16} />
            <div className="callout__body">
              Only the text you see in the preview is sent, once you press Send. Mentions such as @channel are neutralised, so a model cannot notify anyone.
            </div>
          </div>
          <TokenField kind="slack" status={status} />
          <Connection kind="slack" status={status} />
          <p className="faint">In Slack, create an app, turn on Incoming Webhooks and add one for the channel. The webhook URL is the secret: it lets anyone who has it post there.</p>
        </>
      ) : (
        <p className="faint">Switch it on to set it up.</p>
      )}
    </div>
  )
}

interface TypesafePanelProps {
  typesafe: TypesafeSettings
  status: IntegrationStatus | undefined
  setTypesafe(patch: Partial<TypesafeSettings>): Promise<void>
}

/** TypeSafe answers the yes/no questions of judged conditions (ADR-0066). It never sees project files, only the one output asked about. */
function TypesafePanel({ typesafe, status, setTypesafe }: TypesafePanelProps) {
  return (
    <div className="stack">
      <Switch
        checked={typesafe.enabled}
        onChange={(enabled) => void setTypesafe({ enabled })}
        label="Use TypeSafe"
        description="Lets a step or a loop ask an AI a yes or no question about an output, instead of looking for a word."
      />
      {typesafe.enabled ? (
        <>
          <div className="callout callout--info" role="note">
            <Icon name="shield" size={16} />
            <div className="callout__body">
              Only the question you wrote and the one output it is about are sent (long outputs keep their end). No files, no memory, no keys. When TypeSafe is not sure or cannot answer, you are asked.
            </div>
          </div>
          <Field label="API address" hint="Leave the default unless you run a compatible service." info="Only https is accepted (http only for localhost).">
            {(id) => <CommitField id={id} mono value={typesafe.apiUrl} validate={apiUrlProblem} onCommit={(apiUrl) => void setTypesafe({ apiUrl: trimTrailingSlashes(apiUrl.trim()) })} />}
          </Field>
          <Field label="Model" hint="The model that answers. “jev-latest” follows the newest version.">
            {(id) => <CommitField id={id} mono value={typesafe.model} validate={(text) => (text.trim() === '' ? 'Enter a model name.' : undefined)} onCommit={(model) => void setTypesafe({ model: model.trim() })} />}
          </Field>
          <Switch
            checked={typesafe.planner}
            onChange={(planner) => void setTypesafe({ planner })}
            label="Also help the planner"
            description="Rates how hard each step is and picks skills with TypeSafe instead of asking a model. Sends the task text and the step prompts (shortened), never project files."
          />
          <Switch
            checked={typesafe.ci}
            onChange={(ci) => void setTypesafe({ ci })}
            label="Also read failing checks"
            description="When a followed pull request turns red, TypeSafe reads the scrubbed logs and says if a re-run is likelier than a fix. It only suggests; an automatic fix waits and “Fix now” still works."
          />
          <TokenField kind="typesafe" status={status} />
          <Connection kind="typesafe" status={status} />
        </>
      ) : (
        <p className="faint">Switch it on to set it up.</p>
      )}
    </div>
  )
}

function IntegrationCard({ entry, state, account, onOpen, onToggle }: { entry: IntegrationEntry; state: IntegrationCardState; account?: string; onOpen(): void; onToggle?(on: boolean): void }) {
  const badge = STATE_BADGE[state]
  const planned = state === 'planned'
  return (
    <li className={`integration-card${planned ? ' is-planned' : ''}`}>
      <button type="button" className="integration-card__main" disabled={planned} onClick={onOpen} aria-label={planned ? `${entry.name}, planned` : `Configure ${entry.name}`}>
        <span className="integration-card__top">
          <span className="integration-card__icon"><Icon name={entry.icon} size={20} /></span>
          <Badge tone={badge.tone}>{state === 'connected' && account ? `Connected as ${account}` : badge.label}</Badge>
        </span>
        <span className="integration-card__name">{entry.name}</span>
        <span className="integration-card__desc">{entry.description}</span>
      </button>
      <div className="integration-card__foot">
        <Button size="sm" disabled={planned} onClick={onOpen}>Configure</Button>
        {onToggle ? (
          <button
            type="button"
            role="switch"
            className="switch"
            aria-checked={state !== 'off'}
            aria-label={`Use ${entry.name}`}
            onClick={() => onToggle(state === 'off')}
          >
            <span className="switch__thumb" />
          </button>
        ) : null}
      </div>
    </li>
  )
}

export function IntegrationsSection() {
  const { data: settings, state, error } = useCatalog((s) => s.settings)
  const loadSettings = useCatalog((s) => s.loadSettings)
  const statuses = useIntegrations((s) => s.statuses)
  const loadStatuses = useIntegrations((s) => s.load)
  const statusState = useIntegrations((s) => s.state)
  const statusError = useIntegrations((s) => s.error)
  const secretBackend = useCatalog((s) => s.appInfo?.secretBackend)
  const [filter, setFilter] = useState<IntegrationFilter>('all')
  const [query, setQuery] = useState('')
  const [openId, setOpenId] = useState<string>()

  useEffect(() => {
    void loadStatuses()
  }, [loadStatuses])

  if (state === 'error' && !settings) return <ErrorState title="Could not load settings" message={error ?? 'Unknown error'} onRetry={() => void loadSettings()} />
  if (!settings) return <SkeletonBlock rows={6} label="Loading settings" />

  const { github, notion, typesafe, linear, slack } = settings.integrations
  const statusOf = (kind: IntegrationEntry['kind']): IntegrationStatus | undefined => statuses.find((s) => s.kind === kind)

  const save = async (next: Partial<{ github: GithubSettings; notion: NotionSettings; typesafe: TypesafeSettings; linear: LinearSettings; slack: SlackSettings }>): Promise<void> => {
    const saved = await saveSettings({ integrations: { ...settings.integrations, ...next } })
    if (saved) void loadStatuses()
  }
  const setGithub = (patch: Partial<GithubSettings>): Promise<void> => save({ github: { ...github, ...patch } })
  const setNotion = (patch: Partial<NotionSettings>): Promise<void> => save({ notion: { ...notion, ...patch } })
  const setTypesafe = (patch: Partial<TypesafeSettings>): Promise<void> => save({ typesafe: { ...typesafe, ...patch } })
  const setLinear = (patch: Partial<LinearSettings>): Promise<void> => save({ linear: { ...linear, ...patch } })
  const setSlack = (patch: Partial<SlackSettings>): Promise<void> => save({ slack: { ...slack, ...patch } })
  const toggles: Partial<Record<NonNullable<IntegrationEntry['kind']>, (enabled: boolean) => void>> = {
    github: (enabled) => void setGithub({ enabled }),
    notion: (enabled) => void setNotion({ enabled }),
    typesafe: (enabled) => void setTypesafe({ enabled }),
    linear: (enabled) => void setLinear({ enabled }),
    slack: (enabled) => void setSlack({ enabled })
  }

  // Without statuses every card would read "off" or "not configured" as if that were true: say they could not be read.
  const statusFailure =
    statusState === 'error' ? (
      <ErrorState compact title="Could not check your integrations" message={statusError ?? 'Unknown error'} onRetry={() => void loadStatuses()} />
    ) : null
  // Before the first answer every card would read "off": show a placeholder instead of a state that may not be true.
  const statusPending = statuses.length === 0 && (statusState === 'idle' || statusState === 'loading')
  const shown = filterIntegrations(INTEGRATIONS, statuses, filter, query)
  const sections = groupIntegrations(shown)
  const open = INTEGRATIONS.find((e) => e.id === openId)
  const keyNote = secretBackend === 'basic-text' ? ' This computer has no OS keychain, so tokens are only lightly protected.' : secretBackend === 'unavailable' ? ' Secure storage is unavailable, so tokens cannot be saved.' : ' Tokens are never shown again and stay in your keychain.'

  return (
    <div className="integrations stack">
      <p className="integrations__privacy">
        <Icon name="shield" size={16} />
        <span>Off by default. Nothing is sent without your confirmation.</span>
        <InfoTip topic="what leaves your computer" text={`Forgeloop talks only to the addresses you set, and writes only after you confirm what will be sent.${keyNote}`} />
      </p>
      {statusFailure}

      <div className="integrations__toolbar">
        <Segmented<IntegrationFilter>
          label="Show integrations"
          value={filter}
          options={[{ value: 'all', label: 'All' }, { value: 'connected', label: 'Connected' }, { value: 'not-connected', label: 'Available' }]}
          onChange={setFilter}
        />
        <SearchInput aria-label="Search integrations" placeholder="Search integrations" value={query} onChange={setQuery} className="integrations__search" />
      </div>

      {statusPending ? (
        <SkeletonBlock rows={5} label="Checking your integrations" />
      ) : shown.length === 0 ? (
        <EmptyState icon="search" title="No integrations match" description="Try another search, or show all integrations." />
      ) : (
        sections.map((section) => (
          <section key={section.id} className="integration-section" aria-label={section.label}>
            <header className="integration-section__head">
              <h3 className="integration-section__title">{section.label}</h3>
              <span className="faint">{section.hint}</span>
            </header>
            <ul className="integration-grid" aria-label={section.label}>
              {section.entries.map((entry) => {
                const status = statusOf(entry.kind)
                return (
                  <IntegrationCard
                    key={entry.id}
                    entry={entry}
                    state={cardState(entry, status)}
                    account={status?.account}
                    onOpen={() => setOpenId(entry.id)}
                    onToggle={entry.kind ? toggles[entry.kind] : undefined}
                  />
                )
              })}
            </ul>
          </section>
        ))
      )}

      <Modal open={!!open} onClose={() => setOpenId(undefined)} title={open?.name ?? ''} description={open ? STATE_BADGE[cardState(open, statusOf(open.kind))].label : undefined} size="lg" variant="drawer">
        {open?.kind === 'github' ? <GithubPanel github={github} status={statusOf('github')} setGithub={setGithub} /> : null}
        {open?.kind === 'notion' ? <NotionPanel notion={notion} status={statusOf('notion')} setNotion={setNotion} /> : null}
        {open?.kind === 'typesafe' ? <TypesafePanel typesafe={typesafe} status={statusOf('typesafe')} setTypesafe={setTypesafe} /> : null}
        {open?.kind === 'linear' ? <LinearPanel linear={linear} status={statusOf('linear')} setLinear={setLinear} /> : null}
        {open?.kind === 'slack' ? <SlackPanel slack={slack} status={statusOf('slack')} setSlack={setSlack} /> : null}
      </Modal>
    </div>
  )
}
