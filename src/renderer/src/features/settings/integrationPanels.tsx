import { useState } from 'react'
import type { GithubSettings, IntegrationStatus, LinearSettings, NotionSettings, ObsidianSettings, ObsidianVault, SlackSettings, TypesafeSettings } from '@shared/domain'
import { OBSIDIAN_MAX_VAULTS, newVaultId, obsidianFolderProblem } from '@shared/obsidian-helpers'
import { trimTrailingSlashes } from '@shared/paths'
import { extractNotionId } from '@shared/work'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Callout } from '@/components/Callout'
import { Field, Segmented, Switch } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { MoreOptions } from '@/components/MoreOptions'
import { errorMessage } from '@/lib/errors'
import { githubPermissions, githubTokenUrl } from '@/lib/integrations'
import { apiUrlProblem, parseOwners } from '@/lib/work'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'
import { CommitField, Connection, TokenField } from './integrationFields'

interface PanelProps<T> {
  value: T
  status: IntegrationStatus | undefined
  set(patch: Partial<T>): Promise<void>
}

function ApiAddress({ value, hint, onSave }: { value: string; hint: string; onSave(apiUrl: string): void }) {
  return (
    <Field label="API address" hint={hint} info="Only https is accepted (http only for localhost).">
      {(id) => <CommitField id={id} mono value={value} validate={apiUrlProblem} onCommit={(text) => onSave(trimTrailingSlashes(text.trim()))} />}
    </Field>
  )
}

export function GithubPanel({ value: github, status, set }: PanelProps<GithubSettings>) {
  const ci = { watch: github.ci?.watch ?? false, autoFix: github.ci?.autoFix ?? false, factoryId: github.ci?.factoryId }
  const usesToken = github.auth === 'token'
  const needsToken = usesToken && !status?.hasSecret
  return (
    <>
      <Field label="Sign in with" hint={usesToken ? 'A personal access token you paste below.' : 'Asks the gh command for its token each time. Nothing is stored here, and a company SSO login done in gh keeps working.'}>
        {() => (
          <Segmented<GithubSettings['auth']>
            label="How Forgeloop signs in to GitHub"
            value={github.auth}
            options={[{ value: 'token', label: 'A token' }, { value: 'gh', label: 'GitHub CLI login' }]}
            onChange={(auth) => void set({ auth })}
          />
        )}
      </Field>
      {needsToken ? <GithubPermissions followingChecks={ci.watch} /> : null}
      {usesToken ? <TokenField kind="github" status={status} /> : null}
      <Connection kind="github" status={status} />
      <Field label="Only these owners" hint="Optional, separated by commas. Empty shows everything you can see.">
        {(id) => <CommitField id={id} value={github.owners.join(', ')} placeholder="acme, platform-team" onCommit={(text) => void set({ owners: parseOwners(text) })} />}
      </Field>
      <Switch
        checked={ci.watch}
        onChange={(watch) => void set({ ci: { ...ci, watch, autoFix: watch ? ci.autoFix : false } })}
        label="Follow pull request checks"
        description="Looks at GitHub about once a minute, only for pull requests you follow and only while the app is open."
      />
      {ci.watch ? (
        <Switch
          checked={ci.autoFix}
          onChange={(autoFix) => void set({ ci: { ...ci, autoFix } })}
          label="Allow fixing failing checks"
          description="Failing checks can start a run. The run only proposes a fix. You approve and push it."
          info="One run per failing commit, with its failure logs as untrusted input. It stops after a few attempts per pull request, counts against your daily limits, and each pull request must also opt in. Choose which factory fixes them on the factory's pull request step."
        />
      ) : null}
      {usesToken && !needsToken ? (
        <MoreOptions label="Token permissions">
          <GithubPermissions followingChecks={ci.watch} />
        </MoreOptions>
      ) : null}
      <MoreOptions label="Advanced" changed={[github.apiUrl]}>
        <ApiAddress value={github.apiUrl} hint="For GitHub Enterprise Server use https://your-host/api/v3." onSave={(apiUrl) => void set({ apiUrl })} />
      </MoreOptions>
    </>
  )
}

function GithubPermissions({ followingChecks }: { followingChecks: boolean }) {
  return (
    <>
      <div className="settings-line">
        <span>Create a fine-grained token, only for the repositories you work in, with these permissions.</span>
        <Button asChild size="sm"><a href={githubTokenUrl(followingChecks)} target="_blank" rel="noreferrer noopener">Create a token on GitHub ↗</a></Button>
      </div>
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
          {githubPermissions(followingChecks).map((row) => (
            <tr key={row.name}>
              <th scope="row">{row.name}</th>
              <td>{row.access}</td>
              <td className="muted">{row.why}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <Callout tone="warning" role="note" icon={<Icon name="alert" size={16} />}>
        Do not give it Contents, Administration or Workflows. Pushing a fix uses your own git login, never this token.
      </Callout>
      <p className="field__hint">A classic token can reach every repository you can. If your company requires SSO, authorise the token for your organisation after creating it, or use the GitHub CLI login.</p>
    </>
  )
}

const notionIdProblem = (text: string): string | undefined => (text.trim() === '' || extractNotionId(text) ? undefined : 'Paste a Notion link, or the 32-character id from it.')
const notionId = (text: string): string | undefined => (text.trim() === '' ? undefined : (extractNotionId(text) ?? undefined))

export function NotionPanel({ value: notion, status, set }: PanelProps<NotionSettings>) {
  return (
    <>
      <ol className="integration-steps">
        <li>Create an <strong>internal integration</strong> in your Notion workspace and copy its token.</li>
        <li>Give it the <strong>read content</strong>, <strong>update content</strong> and <strong>insert content</strong> capabilities.</li>
        <li>Open the database and the parent page in Notion, choose <strong>Connections</strong> and add the integration. Notion shows it nothing else.</li>
        <li>Paste the token here and test it.</li>
      </ol>
      <TokenField kind="notion" status={status} />
      <Connection kind="notion" status={status} />
      <Field label="Task board database" hint="Optional. Paste its link; its pages are listed in Work.">
        {(id) => <CommitField id={id} mono value={notion.databaseId ?? ''} placeholder="https://www.notion.so/…" validate={notionIdProblem} onCommit={(text) => void set({ databaseId: notionId(text) })} />}
      </Field>
      <Field label="Save results under this page" hint="Optional. Paste its link; “Save as a new Notion page” creates pages there.">
        {(id) => <CommitField id={id} mono value={notion.parentPageId ?? ''} placeholder="https://www.notion.so/…" validate={notionIdProblem} onCommit={(text) => void set({ parentPageId: notionId(text) })} />}
      </Field>
      <MoreOptions label="Advanced" changed={[notion.apiUrl]}>
        <ApiAddress value={notion.apiUrl} hint="Leave as it is unless you run a compatible service." onSave={(apiUrl) => void set({ apiUrl })} />
      </MoreOptions>
    </>
  )
}

/** Linear issues assigned to the key's owner appear in Work; a run can comment back on its issue (ADR-0083). */
export function LinearPanel({ value: linear, status, set }: PanelProps<LinearSettings>) {
  return (
    <>
      <p className="muted">In Linear, create a personal API key under Settings → Account → Security &amp; access. Read and comment access is enough.</p>
      <TokenField kind="linear" status={status} />
      <Connection kind="linear" status={status} />
      <Field label="Only these teams" hint="Optional. Team keys separated by commas. Empty lists every team the key can see.">
        {(id) => <CommitField id={id} value={linear.teamKeys.join(', ')} placeholder="ENG, OPS" onCommit={(text) => void set({ teamKeys: parseOwners(text).map((k) => k.toUpperCase()) })} />}
      </Field>
      <MoreOptions label="Advanced" changed={[linear.apiUrl]}>
        <ApiAddress value={linear.apiUrl} hint="Leave as it is unless you use a proxy." onSave={(apiUrl) => void set({ apiUrl })} />
      </MoreOptions>
    </>
  )
}

/** Slack only receives: the saved incoming webhook posts to one channel, and only a message you previewed and confirmed (ADR-0083). */
export function SlackPanel({ status }: Pick<PanelProps<SlackSettings>, 'status'>) {
  return (
    <>
      <p className="muted">In Slack, create an app, turn on Incoming Webhooks and add one for the channel. The webhook URL is the secret: it lets anyone who has it post there.</p>
      <TokenField kind="slack" status={status} />
      <Connection kind="slack" status={status} />
      <Callout tone="info" role="note" icon={<Icon name="shield" size={16} />}>
        Only the text you see in the preview is sent, once you press Send. Mentions such as @channel are neutralised, so a model cannot notify anyone.
      </Callout>
    </>
  )
}

/**
 * Obsidian vaults are folders on this computer (ADR-0109): no token, no network. Each vault can have a folder for new notes and an
 * inbox folder with the values of its `status` field that mean "ready". Removing a vault only forgets the path; no note is touched.
 */
export function ObsidianPanel({ value: obsidian, status, set }: PanelProps<ObsidianSettings>) {
  const [adding, setAdding] = useState(false)
  const change = (id: string, patch: Partial<ObsidianVault>): Promise<void> => set({ vaults: obsidian.vaults.map((v) => (v.id === id ? { ...v, ...patch } : v)) })

  const add = async (): Promise<void> => {
    setAdding(true)
    try {
      const path = await api.project.pickDirectory()
      if (!path) return
      const name = path.split('/').filter(Boolean).pop() ?? 'Vault'
      const id = newVaultId(name, obsidian.vaults.map((v) => v.id))
      await set({ enabled: true, vaults: [...obsidian.vaults, { id, name, path }] })
    } catch (error) {
      toast.error('Could not add the vault', errorMessage(error))
    } finally {
      setAdding(false)
    }
  }
  const remove = async (vault: ObsidianVault): Promise<void> => {
    const ok = await confirm({
      title: `Remove “${vault.name}”?`,
      message: 'Forgeloop forgets this folder. Your notes are not touched. Projects that used this vault go back to using none.',
      confirmLabel: 'Remove vault',
      danger: true
    })
    if (ok) await set({ vaults: obsidian.vaults.filter((v) => v.id !== vault.id) })
  }

  return (
    <>
      <Callout tone="info" role="note" icon={<Icon name="shield" size={16} />}>
        Forgeloop only opens the folders you add here, never follows a link out of one, and skips hidden folders such as .obsidian. A note is written only after you press Send on a preview, and never over a note you changed meanwhile.
      </Callout>
      {obsidian.vaults.length === 0 ? <p className="muted">No vault yet. Add the folder you open in Obsidian.</p> : null}
      {obsidian.vaults.map((vault) => (
        <section key={vault.id} className="vault" aria-label={`Vault ${vault.name}`}>
          <div className="vault__path">
            <code>{vault.path}</code>
            <Button size="sm" icon="external" onClick={() => void api.project.openInFileManager(vault.path).catch((e: unknown) => toast.error('Could not open the folder', errorMessage(e)))}>Open folder</Button>
            <Button size="sm" variant="danger" icon="trash" onClick={() => void remove(vault)}>Remove…</Button>
          </div>
          <Field label="Name">
            {(id) => <CommitField id={id} value={vault.name} validate={(text) => (text.trim() === '' ? 'Enter a name.' : undefined)} onCommit={(name) => void change(vault.id, { name: name.trim() })} />}
          </Field>
          <MoreOptions label="Folders in this vault" changed={[vault.publishFolder && `new notes in ${vault.publishFolder}`, vault.inboxFolder && `work from ${vault.inboxFolder}`]}>
            <Field label="Folder for new notes" hint="Empty uses the vault's top folder.">
              {(id) => <CommitField id={id} mono value={vault.publishFolder ?? ''} placeholder="Forgeloop" validate={obsidianFolderProblem} onCommit={(text) => void change(vault.id, { publishFolder: text.trim() === '' ? undefined : text })} />}
            </Field>
            <Field label="Folder with your tasks" hint="Notes here with a ready status are listed in Work. Empty lists none.">
              {(id) => <CommitField id={id} mono value={vault.inboxFolder ?? ''} placeholder="Tasks" validate={obsidianFolderProblem} onCommit={(text) => void change(vault.id, { inboxFolder: text.trim() === '' ? undefined : text })} />}
            </Field>
            <Field label="Status values that mean ready" hint="Separated by commas.">
              {(id) => <CommitField id={id} value={(vault.readyValues ?? []).join(', ')} placeholder="ready" onCommit={(text) => void change(vault.id, { readyValues: parseOwners(text) })} />}
            </Field>
          </MoreOptions>
        </section>
      ))}
      <div className="settings-line">
        <Button icon="plus" loading={adding} disabled={obsidian.vaults.length >= OBSIDIAN_MAX_VAULTS} onClick={() => void add()}>Add vault</Button>
        {obsidian.vaults.length >= OBSIDIAN_MAX_VAULTS ? <span className="muted">{OBSIDIAN_MAX_VAULTS} vaults is the most.</span> : null}
      </div>
      <Connection kind="obsidian" status={status} />
    </>
  )
}

/** TypeSafe answers the yes/no questions of judged conditions (ADR-0066). It never sees project files, only the one output asked about. */
export function TypesafePanel({ value: typesafe, status, set }: PanelProps<TypesafeSettings>) {
  return (
    <>
      <TokenField kind="typesafe" status={status} />
      <Connection kind="typesafe" status={status} />
      <Callout tone="info" role="note" icon={<Icon name="shield" size={16} />}>
        Only the question you wrote and the one output it is about are sent (long outputs keep their end). No files, no memory, no keys. When TypeSafe is not sure or cannot answer, you are asked.
      </Callout>
      <Switch
        checked={typesafe.planner}
        onChange={(planner) => void set({ planner })}
        label="Also help the planner"
        description="Rates how hard each step is and picks skills. Sends the task text and the step prompts (shortened), never project files."
      />
      <Switch
        checked={typesafe.ci}
        onChange={(ci) => void set({ ci })}
        label="Also read failing checks"
        description="Sends the scrubbed logs of a followed pull request and says if a re-run is likelier than a fix. It only suggests: an automatic fix waits, and “Fix now” still works."
      />
      <MoreOptions label="Advanced" changed={[typesafe.model, typesafe.apiUrl]}>
        <Field label="Model" hint="“jev-latest” follows the newest version.">
          {(id) => <CommitField id={id} mono value={typesafe.model} validate={(text) => (text.trim() === '' ? 'Enter a model name.' : undefined)} onCommit={(model) => void set({ model: model.trim() })} />}
        </Field>
        <ApiAddress value={typesafe.apiUrl} hint="Leave as it is unless you run a compatible service." onSave={(apiUrl) => void set({ apiUrl })} />
      </MoreOptions>
    </>
  )
}
