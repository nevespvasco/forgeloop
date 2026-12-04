import { useEffect, useState, type ReactNode } from 'react'
import type { GithubSettings, IntegrationKind, IntegrationStatus, NotionSettings } from '@shared/domain'
import { extractNotionId } from '@shared/work'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { ErrorState } from '@/components/EmptyState'
import { Field, Segmented, Select, Switch } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { SkeletonBlock } from '@/components/Skeleton'
import { errorMessage } from '@/lib/errors'
import { describeSecretBackend } from '@/lib/secretStorage'
import { apiUrlProblem, parseOwners } from '@/lib/work'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { INTEGRATION_LABEL, useIntegrations } from '@/state/integrations'
import { saveSettings } from '@/state/theme'
import { toast } from '@/state/toasts'
import { InfoTip } from '@/components/InfoTip'

/** Text box that saves on blur or Enter, and only when the value is valid. Typing is never overwritten. */
function CommitField({
  id,
  value,
  placeholder,
  validate,
  onCommit,
  mono
}: {
  id: string
  value: string
  placeholder?: string
  /** Returns an error message, or undefined when the text is acceptable. */
  validate?(text: string): string | undefined
  onCommit(text: string): void
  mono?: boolean
}) {
  const [text, setText] = useState(value)
  const [error, setError] = useState<string>()
  useEffect(() => {
    setText(value)
    setError(undefined)
  }, [value])

  const commit = (): void => {
    const problem = validate?.(text)
    setError(problem)
    if (problem === undefined && text !== value) onCommit(text)
  }
  return (
    <>
      <input
        id={id}
        className={`input${mono ? ' input--mono' : ''}`}
        value={text}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit()
          else if (e.key === 'Escape') {
            setText(value)
            setError(undefined)
          }
        }}
      />
      {error ? <p id={`${id}-error`} className="field__error" role="alert">{error}</p> : null}
    </>
  )
}

/** The token is write-only: it can be replaced or removed, never read back. */
function TokenField({ kind, status }: { kind: IntegrationKind; status: IntegrationStatus | undefined }) {
  const replace = useIntegrations((s) => s.replace)
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState<'save' | 'remove'>()
  const label = INTEGRATION_LABEL[kind]
  const backend = useCatalog((s) => s.appInfo?.secretBackend)
  const real = backend === undefined || backend === 'os-keychain'

  const save = async (): Promise<void> => {
    setBusy('save')
    try {
      replace(await api.integrations.setSecret(kind, token))
      setToken('')
      toast.success(`${label} token saved`, `${real ? 'It is stored in your keychain.' : describeSecretBackend(backend).where} Use Test connection to check it.`)
    } catch (error) {
      toast.error('Could not save the token', errorMessage(error))
    } finally {
      setBusy(undefined)
    }
  }
  const remove = async (): Promise<void> => {
    const ok = await confirm({
      title: `Remove the ${label} token?`,
      message: `${label} stops working in Forgeloop until you add a token again. The token itself stays valid in ${label}; revoke it there if you no longer need it.`,
      confirmLabel: 'Remove token',
      danger: true
    })
    if (!ok) return
    setBusy('remove')
    try {
      replace(await api.integrations.clearSecret(kind))
      toast.success(`${label} token removed`)
    } catch (error) {
      toast.error('Could not remove the token', errorMessage(error))
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <Field
      label={`${label} token`}
      hint={status?.hasSecret ? `A token is stored${real ? ' in your keychain' : ' (weak protection: no OS keychain found)'}. Paste a new one to replace it.` : real ? 'Paste a token. It is encrypted with your keychain and never shown again.' : `Paste a token. ${describeSecretBackend(backend).where}`}
    >
      {(id) => (
        <div className="token-row">
          <input
            id={id}
            className="input input--mono"
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={status?.hasSecret ? '•••••••••••• (stored)' : 'Paste token'}
            value={token}
            onChange={(e) => setToken(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && token.trim() && !busy) {
                e.preventDefault()
                void save()
              }
            }}
          />
          <Button variant="primary" loading={busy === 'save'} disabled={token.trim() === '' || busy === 'remove'} onClick={() => void save()}>Save</Button>
          {status?.hasSecret ? <Button variant="ghost" icon="trash" loading={busy === 'remove'} disabled={busy === 'save'} onClick={() => void remove()}>Remove</Button> : null}
        </div>
      )}
    </Field>
  )
}

function Connection({ kind, status }: { kind: IntegrationKind; status: IntegrationStatus | undefined }) {
  const replace = useIntegrations((s) => s.replace)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string>()

  const test = async (): Promise<void> => {
    setBusy(true)
    setFailure(undefined)
    try {
      replace(await api.integrations.test(kind))
    } catch (error) {
      setFailure(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="connection" aria-live="polite">
      <div className="connection__row">
        <Button icon="refresh" loading={busy} disabled={!status?.enabled || !status.configured} onClick={() => void test()}>Test connection</Button>
        {status ? (
          <span className="connection__state">
            {status.account ? <Badge tone="success" icon="checkCircle">Connected as {status.account}</Badge> : status.configured ? <Badge icon="key">Token stored</Badge> : <Badge tone="warning" icon="alert">No token</Badge>}
          </span>
        ) : null}
      </div>
      {status && !status.account ? <p className="muted connection__detail">{status.detail}</p> : null}
      {failure ? (
        <div className="callout callout--error" role="alert">
          <Icon name="errorCircle" size={16} />
          <div className="callout__body"><div className="callout__title">Connection failed</div>{failure}</div>
        </div>
      ) : null}
      {status?.warnings.map((warning) => (
        <div key={warning} className="callout callout--warning" role="note">
          <Icon name="alert" size={16} />
          <div className="callout__body">{warning}</div>
        </div>
      ))}
      {status?.fix && !failure ? (
        <p className="check__fix"><Icon name="arrowRightSmall" size={13} /> <span><strong>Fix:</strong> {status.fix}</span></p>
      ) : null}
    </div>
  )
}

function Card({ title, icon, enabled, onToggle, description, children }: { title: string; icon: 'branch' | 'file'; enabled: boolean; onToggle(on: boolean): void; description: string; children: ReactNode }) {
  const headingId = `integration-${title.toLowerCase()}`
  return (
    <section className="card integration" aria-labelledby={headingId}>
      <div className="integration__head">
        <Icon name={icon} size={18} />
        <h2 id={headingId} className="design__heading">{title}</h2>
      </div>
      <Switch checked={enabled} onChange={onToggle} label={`Use ${title}`} description={description} />
      {enabled ? <div className="integration__body stack">{children}</div> : null}
    </section>
  )
}

export function IntegrationsSection() {
  const { data: settings, state, error } = useCatalog((s) => s.settings)
  const loadSettings = useCatalog((s) => s.loadSettings)
  const statuses = useIntegrations((s) => s.statuses)
  const loadStatuses = useIntegrations((s) => s.load)
  const secretBackend = useCatalog((s) => s.appInfo?.secretBackend)
  const factories = useCatalog((s) => s.factories.data)

  useEffect(() => {
    void loadStatuses()
  }, [loadStatuses])

  if (state === 'error' && !settings) return <ErrorState title="Could not load settings" message={error ?? 'Unknown error'} onRetry={() => void loadSettings()} />
  if (!settings) return <SkeletonBlock rows={6} label="Loading settings" />

  const { github, notion } = settings.integrations
  const ci = { watch: github.ci?.watch ?? false, autoFix: github.ci?.autoFix ?? false, factoryId: github.ci?.factoryId }
  const statusOf = (kind: IntegrationKind): IntegrationStatus | undefined => statuses.find((s) => s.kind === kind)

  const save = async (next: Partial<{ github: GithubSettings; notion: NotionSettings }>): Promise<void> => {
    const saved = await saveSettings({ integrations: { ...settings.integrations, ...next } })
    if (saved) void loadStatuses()
  }
  const setGithub = (patch: Partial<GithubSettings>): Promise<void> => save({ github: { ...github, ...patch } })
  const setNotion = (patch: Partial<NotionSettings>): Promise<void> => save({ notion: { ...notion, ...patch } })

  const idProblem = (text: string): string | undefined => (text.trim() === '' || extractNotionId(text) ? undefined : 'Paste a Notion link, or the 32-character id from it.')

  return (
    <div className="integrations stack">
      <div className="callout callout--info" role="note">
        <Icon name="shield" size={16} />
        <div className="callout__body">
          <div className="callout__title">Your data stays here unless you send it</div>
          Everything is off by default. Forgeloop talks only to the addresses below, and writes only after you confirm what will be sent. Tokens are never shown again{secretBackend === 'basic-text' ? ', but this computer has no OS keychain, so they are only lightly protected' : secretBackend === 'unavailable' ? ', and secure storage is unavailable so they cannot be saved' : ' and stay in your keychain'}.
        </div>
      </div>

      <Card title="GitHub" icon="branch" enabled={github.enabled} onToggle={(enabled) => void setGithub({ enabled })} description="Assigned issues, review requests and pull requests: start factories from them and post results back.">
        <Field label="API address" hint="https://api.github.com, or your GitHub Enterprise Server API." info="For GitHub Enterprise Server use https://your-host/api/v3. Only https is accepted (http only for localhost).">
          {(id) => <CommitField id={id} mono value={github.apiUrl} validate={apiUrlProblem} onCommit={(apiUrl) => void setGithub({ apiUrl: apiUrl.trim().replace(/\/+$/, '') })} />}
        </Field>
        <div className="field">
          <span className="field__label">Sign in with</span>
          <Segmented<GithubSettings['auth']>
            label="How Forgeloop signs in to GitHub"
            value={github.auth}
            options={[{ value: 'token', label: 'A token' }, { value: 'gh', label: 'GitHub CLI login' }]}
            onChange={(auth) => void setGithub({ auth })}
          />
          <p className="field__hint">
            {github.auth === 'gh' ? (
              <>
                Asks the `gh` command for its token each time; nothing is stored here.{' '}
                <InfoTip topic="the GitHub CLI login" text="A company SSO login you already did in gh keeps working." />
              </>
            ) : (
              'Uses a personal access token you paste below.'
            )}
          </p>
        </div>
        {github.auth === 'token' ? <TokenField kind="github" status={statusOf('github')} /> : null}
        <Field label="Only these owners" hint="Optional, comma-separated. Empty shows everything you can see.">
          {(id) => <CommitField id={id} value={github.owners.join(', ')} placeholder="acme, platform-team" onCommit={(text) => void setGithub({ owners: parseOwners(text) })} />}
        </Field>
        <Connection kind="github" status={statusOf('github')} />
        <div className="stack" role="group" aria-label="Pull request checks">
          <Switch
            checked={github.ci?.watch ?? false}
            onChange={(watch) => void setGithub({ ci: { ...ci, watch, autoFix: watch ? ci.autoFix : false } })}
            label="Follow pull request checks"
            description="Looks at GitHub about once a minute, only for pull requests you follow."
            info="Only while the app is open: nothing runs in the background when it is closed."
          />
          {ci.watch ? (
            <>
              <Switch
                checked={ci.autoFix}
                onChange={(autoFix) => void setGithub({ ci: { ...ci, autoFix } })}
                label="Allow fixing failing checks"
                description="A followed pull request with failing checks can start a run that proposes a fix."
                info="One run per failing commit, with its failure logs as untrusted input. The run only proposes a change: you approve, apply, commit and push it. It stops after a few attempts per pull request, counts against your daily budget, and each pull request must also opt in."
              />
              {ci.autoFix ? (
                <Field label="Factory that fixes failing checks" hint="Make one from the “Fix failing CI” template." info="If it has command steps they still ask for approval, as everywhere.">
                  {(id) => (
                    <Select id={id} value={ci.factoryId ?? ''} onChange={(e) => void setGithub({ ci: { ...ci, factoryId: e.target.value || undefined } })}>
                      <option value="">Choose a factory…</option>
                      {factories.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                    </Select>
                  )}
                </Field>
              ) : null}
            </>
          ) : null}
        </div>
        <details className="integration__help">
          <summary>Which token should I create?</summary>
          <p>Create a <strong>fine-grained personal access token</strong> limited to the repositories you work in, with only <strong>Issues: read and write</strong> and <strong>Pull requests: read and write</strong>. Read and write are needed to list, read the diff and post a comment. Do not give it Contents, Administration or Workflows. Classic tokens can reach every repository you can, so you will see a warning if you use one.</p>
          <p>For pull request checks also add <strong>Checks: read</strong> (check runs and statuses) and <strong>Actions: read</strong> (the logs of failed jobs). Updating a pull request description uses the <strong>Pull requests: write</strong> you already have. Pushing a fix uses your own git credentials, never this token.</p>
          <p>If your company requires SSO, authorise the token for your organisation after creating it, or use the GitHub CLI login option.</p>
        </details>
      </Card>

      <Card title="Notion" icon="file" enabled={notion.enabled} onToggle={(enabled) => void setNotion({ enabled })} description="A Notion task board in the inbox; read pages as input and save results as pages.">
        <Field label="API address" hint="Leave the default unless you run a compatible service." info="Only https is accepted (http only for localhost).">
          {(id) => <CommitField id={id} mono value={notion.apiUrl} validate={apiUrlProblem} onCommit={(apiUrl) => void setNotion({ apiUrl: apiUrl.trim().replace(/\/+$/, '') })} />}
        </Field>
        <TokenField kind="notion" status={statusOf('notion')} />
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
        <Connection kind="notion" status={statusOf('notion')} />
        <details className="integration__help">
          <summary>How do I connect Notion?</summary>
          <p>Create an <strong>internal integration</strong> in your Notion workspace and copy its token. Then open the database and the parent page in Notion, choose <strong>Connections</strong> and add the integration. Notion only shows an integration the pages that were shared with it.</p>
          <p>Give it the read content, update content and insert content capabilities. It does not need user information.</p>
        </details>
      </Card>
    </div>
  )
}
