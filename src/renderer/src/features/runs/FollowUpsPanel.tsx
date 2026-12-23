import { useMemo, useState } from 'react'
import type { Run } from '@shared/domain'
import { followUpsOf, type FollowUp } from '@shared/follow-ups'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { EmptyState } from '@/components/EmptyState'
import { Field, Select, TextArea, TextInput } from '@/components/Fields'
import { Menu, type MenuItem } from '@/components/Menu'
import { Modal } from '@/components/Modal'
import { errorMessage } from '@/lib/errors'
import { chooseFollowUpFactory, followUpStatus, followUpTask, issueRepoOf, openFollowUpCount } from '@/lib/followUps'
import { assertProvidersAvailable } from '@/lib/runGuard'
import { navigate } from '@/lib/router'
import { useCatalog } from '@/state/catalog'
import { toast } from '@/state/toasts'
import { useComposerSeed } from '../home/homeProject'
import { PublishDialog } from './publish'
import type { PublishChoice } from '@/lib/publish'
import type { PublishRequest } from '@shared/domain'

/**
 * What the agent noticed and left out (ADR-0084). It only lists: every action here is a person's, and the run it starts is an
 * ordinary run of a factory of the same project.
 */
export function FollowUpsPanel({ run }: { run: Run }) {
  const items = followUpsOf(run)
  const [starting, setStarting] = useState<FollowUp | null>(null)
  const [issue, setIssue] = useState<{ request: PublishRequest } | null>(null)
  if (items.length === 0) return null
  const open = openFollowUpCount(items)

  const draft = (f: FollowUp): void => {
    useComposerSeed.getState().set({ task: followUpTask(f), ...(run.factory.projectId ? { projectId: run.factory.projectId } : {}) })
    navigate({ page: 'home' })
  }
  const dismiss = async (f: FollowUp): Promise<void> => {
    try {
      await api.runs.dismissFollowUp(run.id, f.id)
    } catch (error) {
      toast.error('Could not dismiss the follow-up', errorMessage(error))
    }
  }
  const choice: PublishChoice = { id: 'github-issue', label: 'Create a GitHub issue', icon: 'send', target: { kind: 'github-issue', repo: '', followUpId: '' } }

  return (
    <section className="run-card followups" aria-labelledby={`followups-${run.id}`}>
      <h3 id={`followups-${run.id}`} className="followups__heading">Follow-ups <span className="muted">work a step noticed and left out{open > 0 ? '' : ', all dealt with'}</span></h3>
      <ul className="followups__list">
        {items.map((f) => {
          const status = followUpStatus(f)
          const actions: MenuItem[] = [
            { id: 'issue', label: 'Create an issue…', icon: 'send', onSelect: () => setIssue({ request: { runId: run.id, target: { kind: 'github-issue', repo: issueRepoOf(run) ?? '', followUpId: f.id } } }) },
            { id: 'draft', label: 'Draft a factory for it', icon: 'sparkles', onSelect: () => draft(f) },
            { id: 'dismiss', label: 'Dismiss', icon: 'x', separated: true, onSelect: () => void dismiss(f) }
          ]
          return (
            <li key={f.id} className={`followups__item followups__item--${status}`}>
              <div className="followups__text">
                <p className="followups__title">{f.title}</p>
                {f.detail ? <p className="muted followups__detail">{f.detail}</p> : null}
                {f.reason ? <p className="muted">Why it was left out: {f.reason}</p> : null}
              </div>
              {status === 'open' ? (
                <div className="followups__actions">
                  <Button size="sm" onClick={() => setStarting(f)}>Start a run…</Button>
                  <Menu iconOnly size="sm" align="end" label={`More for “${f.title}”`} items={actions} />
                </div>
              ) : (
                <Badge>{status === 'started' ? 'Run started' : 'Dismissed'}</Badge>
              )}
            </li>
          )
        })}
      </ul>
      <StartFromFollowUp run={run} followUp={starting} onClose={() => setStarting(null)} />
      <IssueDialog request={issue?.request ?? null} choice={choice} onClose={() => setIssue(null)} />
    </section>
  )
}

/** Asks for the repository when it cannot be guessed, then shows the preview as every other publish does. */
function IssueDialog({ request, choice, onClose }: { request: PublishRequest | null; choice: PublishChoice; onClose(): void }) {
  const [repo, setRepo] = useState<string | undefined>(undefined)
  const guessed = request?.target.kind === 'github-issue' ? request.target.repo : ''
  const chosen = repo ?? guessed
  // A stable object: the dialog loads its preview whenever the request changes, so a new one per render would reload forever.
  const final = useMemo<PublishRequest | null>(
    () => (request && request.target.kind === 'github-issue' ? { ...request, target: { ...request.target, repo: chosen } } : null),
    [request, chosen]
  )
  if (request && request.target.kind === 'github-issue' && chosen === '') {
    return <RepoAsk onChoose={setRepo} onClose={onClose} />
  }
  return <PublishDialog request={final} choice={choice} onClose={() => { setRepo(undefined); onClose() }} />
}

function RepoAsk({ onChoose, onClose }: { onChoose(repo: string): void; onClose(): void }) {
  const [value, setValue] = useState('')
  const repo = value.trim()
  const next = (): void => {
    if (repo) onChoose(repo)
  }
  return (
    <Modal
      open
      onClose={onClose}
      title="Create a GitHub issue"
      size="sm"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!repo} onClick={next}>See the preview</Button>
        </>
      }
    >
      <Field label="Repository" hint="As owner/name.">
        {(id) => <TextInput id={id} value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && next()} />}
      </Field>
    </Modal>
  )
}

/** Starts a run of a factory of the same project, with the follow-up as its task. The person can edit the task first. */
function StartFromFollowUp({ run, followUp, onClose }: { run: Run; followUp: FollowUp | null; onClose(): void }) {
  const factories = useCatalog((s) => s.factories.data)
  const { options, chosen } = chooseFollowUpFactory(factories, run.factory.projectId, run.factoryId)
  const [factoryId, setFactoryId] = useState<string | undefined>(undefined)
  const [task, setTask] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const id = factoryId ?? chosen
  const text = task ?? (followUp ? followUpTask(followUp) : '')

  const close = (): void => {
    setFactoryId(undefined)
    setTask(undefined)
    onClose()
  }
  const start = async (): Promise<void> => {
    const factory = options.find((f) => f.id === id)
    if (!followUp || !factory) return
    setBusy(true)
    try {
      assertProvidersAvailable(factory)
      const { runId } = await api.runs.start({ factoryId: factory.id, input: text.trim(), followUpOf: { runId: run.id, followUpId: followUp.id } })
      close()
      navigate({ page: 'factory', id: factory.id, tab: 'task', runId })
    } catch (error) {
      toast.error('Could not start the run', errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={followUp !== null}
      onClose={close}
      title="Start a run from this follow-up"
      size="md"
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" icon="play" loading={busy} disabled={!id || text.trim() === ''} onClick={() => void start()}>Run</Button>
        </>
      }
    >
      {options.length === 0 ? (
        <EmptyState compact icon="layers" title="No factory in this project to run it" description="Describe the work on Home and a factory is drafted for it.">
          <Button onClick={() => { close(); navigate({ page: 'home' }) }}>Go to Home</Button>
        </EmptyState>
      ) : (
        <div className="stack">
          <Field label="Factory">
            {(fid) => (
              <Select id={fid} value={id ?? ''} onChange={(e) => setFactoryId(e.target.value)}>
                {options.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </Select>
            )}
          </Field>
          <Field label="Task">
            {(fid) => <TextArea id={fid} rows={6} value={text} onChange={(e) => setTask(e.target.value)} />}
          </Field>
        </div>
      )}
    </Modal>
  )
}
