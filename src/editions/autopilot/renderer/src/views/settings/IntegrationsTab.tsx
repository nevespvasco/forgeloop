import { useState } from 'react'
import { Callout, Dialog, DialogContent, FieldInput, FormField, SecretField, SegmentedControl } from 'aifactory-ui'
import type { IntegrationsSettings, IntegrationStatus } from '@shared/domain'
import { trimChars } from '@shared/paths'
import { api } from '../../api'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Button, ErrorNote, Loading, Row, Section, Status, SwitchRow } from '../../components/ui'
import { errorText, useLoad } from '../../hooks'
import type { IntegrationId } from '../../lib/route'
import { integrationStanding, testPassed } from '../../lib/settings'
import { useReportUnsaved } from '../../lib/unsaved'
import { KeyStorageNote } from './KeyStorageNote'
import { QualityLine } from './QualityLine'

interface Entry { id: IntegrationId; label: string; why: string }
const GROUPS: { title: string; hint?: string; entries: Entry[] }[] = [
  { title: 'Where the code goes', entries: [{ id: 'github', label: 'GitHub', why: 'Pull requests, checks, reviews and the merge.' }] },
  {
    title: 'Where tasks come from',
    hint: 'One is enough. Each project says which one it reads.',
    entries: [
      { id: 'linear', label: 'Linear', why: 'Tasks assigned to you, and their states.' },
      { id: 'notion', label: 'Notion', why: 'Tasks assigned to you on one board.' },
      { id: 'obsidian', label: 'Obsidian', why: 'Notes in a vault on this computer. Only a note’s status line is ever rewritten.' }
    ]
  }
]
const TYPESAFE: Entry = { id: 'typesafe', label: 'TypeSafe', why: 'Sizes tasks and reads review comments. Without it every task counts as large, and a review comment holds the merge.' }
const ENTRIES = [...GROUPS.flatMap((g) => g.entries), TYPESAFE]

/** GitHub's "new fine-grained token" page with the name and what Autopilot needs filled in (it opens, checks, reads logs and merges). */
const GITHUB_TOKEN_URL = `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams({
  name: 'Forgeloop Autopilot', description: 'Forgeloop Autopilot: pull requests, checks and the merge',
  pull_requests: 'write', contents: 'write', issues: 'write', checks: 'read', actions: 'read'
}).toString()}`

type Save = (next: IntegrationsSettings) => Promise<void>

/** The tools Autopilot works with, by what they are for, each with what it still needs. */
export function IntegrationsTab({ open: wanted }: { open?: IntegrationId }) {
  const settings = useLoad(() => api.settings.get())
  const status = useLoad(() => api.integrations.status())
  const [open, setOpen] = useState<IntegrationId | undefined>(wanted)
  // What the last test of each one said, for as long as this page is open.
  const [failed, setFailed] = useState<Partial<Record<IntegrationId, boolean>>>({})
  const reload = async (): Promise<void> => void (await Promise.all([settings.reload(), status.reload()]))

  if (settings.error) return <ErrorNote title="Could not read the settings" onRetry={() => void settings.reload()}>{settings.error}</ErrorNote>
  if (!settings.data) return <Loading label="Loading the integrations" />
  const current = settings.data.integrations
  const entry = ENTRIES.find((e) => e.id === open)
  const line = (e: Entry) => {
    const state = integrationStanding(e.id, current, status.data?.find((s) => s.kind === e.id), failed[e.id])
    return (
      <li key={e.id}>
        <Row label={e.label} hint={e.why}>
          <Status tone={state.tone}>{state.label}</Status>
          <Button aria-label={`Set up ${e.label}`} onClick={() => setOpen(e.id)}>Set up</Button>
        </Row>
      </li>
    )
  }
  return (
    <>
      {status.error ? <ErrorNote title="Could not read the state of the integrations" onRetry={() => void status.reload()}>{status.error}</ErrorNote> : null}
      {GROUPS.map((g) => <Section key={g.title} title={g.title} hint={g.hint}><ul>{g.entries.map(line)}</ul></Section>)}
      <Section title="Optional"><ul>{line(TYPESAFE)}<QualityLine /></ul></Section>
      {entry ? (
        <Dialog open onOpenChange={(o) => { if (!o) setOpen(undefined) }}>
          <DialogContent title={entry.label} description={entry.why} size="lg" footer={<Button onClick={() => setOpen(undefined)}>Close</Button>}>
            <Setup
              key={entry.id}
              entry={entry}
              current={current}
              status={status.data?.find((s) => s.kind === entry.id)}
              save={async (next) => {
                await api.settings.set({ integrations: next })
                await reload()
              }}
              reload={reload}
              onTested={(ok) => setFailed((f) => ({ ...f, [entry.id]: !ok }))}
            />
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  )
}

/** One integration, in the order it is set up. Every change is saved at once, and a failure is shown here, next to what failed. */
function Setup({ entry, current, status, save, reload, onTested }: { onTested(ok: boolean): void; entry: Entry; current: IntegrationsSettings; status: IntegrationStatus | undefined; save: Save; reload(): Promise<void> }) {
  const { id, label } = entry
  const [problem, setProblem] = useState<string | undefined>()
  const guard = async (action: () => Promise<unknown>): Promise<boolean> => {
    try {
      await action()
      setProblem(undefined)
      return true
    } catch (error) {
      setProblem(errorText(error))
      return false
    }
  }
  const on = current[id].enabled
  const ci = current.github.ci
  return (
    <div className="ap-form" role="group" aria-label={`Set up ${label}`}>
      <div className="ap-panel">
        <SwitchRow label={`Use ${label}`} hint={id === 'obsidian' ? undefined : `Nothing is sent to ${label} until this is on.`} checked={on} onChange={(enabled) => void guard(() => save({ ...current, [id]: { ...current[id], enabled } }))} />
        {id === 'github' ? (
          <SwitchRow
            label="Follow and fix failing checks"
            hint="Watches the pull requests Autopilot opens and fixes their failing checks. Required before a project can be switched on."
            checked={Boolean(ci?.watch && ci.autoFix)}
            onChange={(next) => void guard(() => save({ ...current, github: { ...current.github, ci: { ...ci, watch: next, autoFix: next } } }))}
          />
        ) : null}
      </div>
      {problem ? <ErrorNote onDismiss={() => setProblem(undefined)}>{problem}</ErrorNote> : null}
      {id === 'obsidian' ? <Vaults current={current} save={save} guard={guard} /> : <SignIn id={id} label={label} current={current} status={status} save={save} reload={reload} guard={guard} onTested={onTested} />}
      {id === 'notion' ? <Board current={current} save={save} guard={guard} /> : null}
    </div>
  )
}

type Guard = (action: () => Promise<unknown>) => Promise<boolean>

function SignIn({ id, label, current, status, save, reload, guard, onTested }: { onTested(ok: boolean): void; id: Exclude<IntegrationId, 'obsidian'>; label: string; current: IntegrationsSettings; status: IntegrationStatus | undefined; save: Save; reload(): Promise<void>; guard: Guard }) {
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState<'save' | 'test' | undefined>()
  const [result, setResult] = useState<{ ok: boolean; message: string; warnings: string[] } | undefined>()
  const [removing, setRemoving] = useState(false)
  const on = current[id].enabled
  const usesCli = id === 'github' && current.github.auth === 'gh'
  useReportUnsaved('integration', !usesCli && secret.trim() !== '')
  const word = id === 'github' ? 'token' : 'key'

  const test = async (): Promise<void> => {
    setBusy('test')
    setResult(undefined)
    try {
      const r = await api.integrations.test(id)
      const ok = testPassed(r)
      onTested(ok)
      setResult({ ok, message: ok ? `Connected as ${r.account}.` : [r.detail, r.fix].filter(Boolean).join(' '), warnings: r.warnings })
    } catch (error) {
      onTested(false)
      setResult({ ok: false, message: errorText(error), warnings: [] })
    } finally {
      setBusy(undefined)
    }
  }
  const saveKey = async (): Promise<void> => {
    if (!secret.trim() || busy) return
    setBusy('save')
    setResult(undefined)
    const saved = await guard(async () => {
      await api.integrations.setSecret(id, secret.trim())
      setSecret('')
      await reload()
    })
    setBusy(undefined)
    if (saved && on) await test()
    else if (saved) setResult({ ok: true, message: `Saved. Switch ${label} on, at the top, to use it.`, warnings: [] })
  }
  return (
    <>
      {id === 'github' ? (
        <div className="ap-field-group">
          <span id="github-auth">Sign in with</span>
          <SegmentedControl
            aria-label="How Autopilot signs in to GitHub"
            value={current.github.auth}
            onValueChange={(auth) => {
              setResult(undefined)
              void guard(() => save({ ...current, github: { ...current.github, auth: auth as IntegrationsSettings['github']['auth'] } }))
            }}
            options={[{ value: 'token', label: 'A token' }, { value: 'gh', label: 'GitHub CLI login' }]}
          />
        </div>
      ) : null}
      {usesCli ? (
        <Callout tone="info">
          Autopilot asks the <code>gh</code> command for its token each time, so nothing is stored here. If the login expires, run <code>gh auth login</code> again. That login can reach every repository you can; a token limited to chosen repositories is safer.
        </Callout>
      ) : (
        <>
          <form
            className="ap-create__row"
            onSubmit={(e) => {
              e.preventDefault()
              void saveKey()
            }}
          >
            <FormField label={id === 'github' ? 'Token' : 'API key'} hint={status?.hasSecret ? 'One is saved. A new one replaces it.' : undefined}>
              <SecretField mono autoComplete="off" labels={{ show: `Show ${word}`, hide: `Hide ${word}` }} placeholder={id === 'github' ? 'github_pat_…' : undefined} value={secret} onChange={(e) => setSecret(e.target.value)} />
            </FormField>
            <Button type="submit" variant="primary" loading={busy === 'save'} disabled={!secret.trim()}>{on ? 'Save and test' : 'Save'}</Button>
          </form>
          {id === 'github' ? (
            <p className="ap-muted">
              No token yet? <a className="ap-link" href={GITHUB_TOKEN_URL} target="_blank" rel="noreferrer noopener">Create one on GitHub</a>. Limit it to your repositories; it needs Pull requests, Contents and Issues (write), and Checks and Actions (read).
            </p>
          ) : null}
          <KeyStorageNote />
        </>
      )}
      {result ? <div role="status"><Callout tone={result.ok ? 'success' : 'danger'} title={result.ok ? undefined : 'The test failed'}>{result.message}</Callout></div> : null}
      {result?.warnings.map((w) => <Callout key={w} tone="warning">{w}</Callout>)}
      <div className="ap-actions">
        {!usesCli && status?.hasSecret ? <Button variant="danger" onClick={() => setRemoving(true)}>Remove {word}…</Button> : null}
        <Button loading={busy === 'test'} disabled={!on || !status?.configured} onClick={() => void test()}>Test connection</Button>
        {!on ? <span className="ap-muted">Switch it on to test it.</span> : null}
      </div>
      <ConfirmDialog
        open={removing}
        title={`Remove the ${label} ${word}?`}
        description={`It is deleted from this computer. Projects that use ${label} stop until you add one again.`}
        confirmLabel={`Remove ${word}`}
        danger
        onConfirm={async () => {
          await api.integrations.clearSecret(id)
          setResult(undefined)
          await reload()
        }}
        onClose={() => setRemoving(false)}
      />
    </>
  )
}

function Board({ current, save, guard }: { current: IntegrationsSettings; save: Save; guard: Guard }) {
  const saved = current.notion.databaseId ?? ''
  const [board, setBoard] = useState(saved)
  const [busy, setBusy] = useState(false)
  const changed = board.trim() !== saved
  useReportUnsaved('integration', changed)
  return (
    <form
      className="ap-create__row"
      onSubmit={(e) => {
        e.preventDefault()
        if (!changed) return
        setBusy(true)
        void guard(() => save({ ...current, notion: { ...current.notion, databaseId: board.trim() || undefined } })).finally(() => setBusy(false))
      }}
    >
      <FormField label="Board database id" hint="Only tasks assigned to you on this board are picked up."><FieldInput value={board} spellCheck={false} autoComplete="off" onChange={(e) => setBoard(e.target.value)} /></FormField>
      <Button type="submit" loading={busy} disabled={!changed}>Save board</Button>
    </form>
  )
}

/** The vaults the edition may open: a folder each. A vault has no key, only a folder that is never left (ADR-0109). */
function Vaults({ current, save, guard }: { current: IntegrationsSettings; save: Save; guard: Guard }) {
  const [removing, setRemoving] = useState<string | undefined>()
  const { obsidian } = current
  const set = (patch: Partial<IntegrationsSettings['obsidian']>): Promise<void> => save({ ...current, obsidian: { ...obsidian, ...patch } })
  const add = (): Promise<boolean> =>
    guard(async () => {
      const path = await api.project.pickDirectory()
      if (!path) return
      const name = path.split('/').filter(Boolean).pop() ?? 'Vault'
      const taken = new Set(obsidian.vaults.map((v) => v.id))
      const base = trimChars(name.toLowerCase().replace(/[^\w-]+/g, '-'), '-').slice(0, 40) || 'vault'
      let id = base
      for (let n = 2; taken.has(id); n++) id = `${base}-${n}`
      await set({ enabled: true, vaults: [...obsidian.vaults, { id, name, path }] })
    })
  const vault = obsidian.vaults.find((v) => v.id === removing)
  return (
    <>
      <Callout tone="info" title="What Autopilot does in a vault">
        It reads the notes of a folder you choose in a project’s setup. When a task moves, it rewrites that note’s status line and nothing else; it never edits the text of a note, and a follow-up is a new note with no status.
      </Callout>
      <div className="ap-panel">
        {obsidian.vaults.length === 0 ? <Row label="No vault yet" hint="Add the folder you open in Obsidian."><Button variant="primary" onClick={() => void add()}>Add a vault</Button></Row> : (
          <ul aria-label="Vaults">
            {obsidian.vaults.map((v) => <li key={v.id}><Row label={v.name} hint={v.path}><Button aria-label={`Remove ${v.name}`} onClick={() => setRemoving(v.id)}>Remove…</Button></Row></li>)}
          </ul>
        )}
      </div>
      {obsidian.vaults.length ? <div className="ap-actions"><Button onClick={() => void add()}>Add a vault</Button></div> : null}
      <ConfirmDialog open={Boolean(vault)} title={`Remove ${vault?.name ?? 'this vault'}?`} description="Projects that read this vault stop until another is chosen. The folder and its notes are not touched." confirmLabel="Remove" danger onConfirm={() => set({ vaults: obsidian.vaults.filter((v) => v.id !== removing) })} onClose={() => setRemoving(undefined)} />
    </>
  )
}
