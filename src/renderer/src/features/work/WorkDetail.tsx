import { useMemo, useRef, useState } from 'react'
import type { WorkItemDetail, WorkItemRef } from '@shared/domain'
import { workItemKey, workItemLabel } from '@shared/work'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Callout } from '@/components/Callout'
import { CopyButton } from '@/components/CopyButton'
import { ErrorState } from '@/components/EmptyState'
import { Field, Select, TextInput } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { Markdown } from '@/components/Markdown'
import { SkeletonBlock } from '@/components/Skeleton'
import { prRefOf } from '@/lib/ci'
import { errorMessage } from '@/lib/errors'
import { formatCount, formatRelative } from '@/lib/format'
import { useAsync } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { assertProvidersAvailable } from '@/lib/runGuard'
import { stepsReadVariable } from '@/lib/steps'
import { defaultFactoryId, defaultTask, runRequestId, tokenEstimateLabel } from '@/lib/work'
import { useCatalog } from '@/state/catalog'
import { toast } from '@/state/toasts'
import { CiPanel } from './CiPanel'

/** What was chosen and typed for one item. The list keeps it, so looking at another item never loses it. */
export interface RunDraft {
  factoryId?: string
  task?: string
}

interface RunProps {
  detail: WorkItemDetail
  draft: RunDraft
  onDraft(patch: RunDraft): void
}

/** Choose a factory and a one-line task, then start a run that knows which item it is about. */
function RunOnItem({ detail, draft, onDraft }: RunProps) {
  const all = useCatalog((s) => s.factories.data)
  const factories = useMemo(() => all.filter((f) => f.archivedAt === undefined), [all])
  const { item } = detail
  const factoryId = draft.factoryId ?? defaultFactoryId(item.ref, factories) ?? ''
  const task = draft.task ?? defaultTask(item)
  const readsItem = stepsReadVariable(factories.find((f) => f.id === factoryId)?.steps ?? [], 'item')
  const [busy, setBusy] = useState(false)
  // The same key is reused until a run really started, so a retry after a failed call cannot start two runs.
  const attempt = useRef(0)
  // A new panel is a new intent: without this, opening the same item again later would reuse an old key and be handed the old run.
  const nonce = useRef(crypto.randomUUID().slice(0, 8))

  const start = async (): Promise<void> => {
    setBusy(true)
    try {
      const chosen = factories.find((f) => f.id === factoryId)
      if (chosen) assertProvidersAvailable(chosen)
      const { runId } = await api.runs.start({ factoryId, input: task.trim(), origin: item.ref, requestId: runRequestId(item.ref, `${nonce.current}${attempt.current}`) })
      attempt.current += 1
      navigate({ page: 'factory', id: factoryId, tab: 'task', runId })
    } catch (error) {
      toast.error('Could not start the run', errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  if (factories.length === 0) {
    return (
      <section className="pane__foot work-run" aria-label="Run a factory on this">
        <p className="muted">You have no factories yet. Two templates are made for this: “Review a pull request” and “Work on an issue”.</p>
        <Button variant="primary" icon="grid" onClick={() => navigate({ page: 'templates' })}>Browse templates</Button>
      </section>
    )
  }

  return (
    <section className="pane__foot work-run" aria-label="Run a factory on this">
      <Field label="Factory">
        {(id) => (
          <Select id={id} value={factoryId} onChange={(e) => onDraft({ factoryId: e.target.value })}>
            {factories.map((f) => <option key={f.id} value={f.id}>{f.name}{stepsReadVariable(f.steps, 'item') ? '' : ' (does not read the item)'}</option>)}
          </Select>
        )}
      </Field>
      <Field label="Task">
        {(id) => (
          <TextInput
            id={id}
            aria-describedby="work-run-hint"
            value={task}
            onChange={(e) => onDraft({ task: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && task.trim() && factoryId) {
                e.preventDefault()
                void start()
              }
            }}
          />
        )}
      </Field>
      <Button variant="primary" icon="play" loading={busy} disabled={!factoryId || task.trim() === ''} onClick={() => void start()}>Run</Button>
      <p id="work-run-hint" className="field__hint work-run__hint">
        {readsItem
          ? 'Sent together with the item: its text and comments.'
          : 'This factory only gets this line, not the item. Pick another one, or add {{item}} to one of its prompts.'}
      </p>
    </section>
  )
}

function Facts({ detail: { item, pr } }: { detail: WorkItemDetail }) {
  return (
    <dl className="facts" aria-label="About this item">
      <dt>State</dt>
      <dd>{item.draft ? 'draft' : item.state}</dd>
      {item.labels.length > 0 ? <><dt>Labels</dt><dd>{item.labels.join(', ')}</dd></> : null}
      {item.author ? <><dt>Author</dt><dd>{item.author}</dd></> : null}
      <dt>Updated</dt>
      <dd>{formatRelative(item.updatedAt)}</dd>
      {pr ? (
        <>
          <dt>Branches</dt>
          <dd className="mono">{pr.base} ← {pr.head}</dd>
          <dt>Changes</dt>
          <dd className="mono">{pr.changedFiles} {pr.changedFiles === 1 ? 'file' : 'files'} · <span className="work-facts__add">+{formatCount(pr.additions)}</span> <span className="work-facts__del">−{formatCount(pr.deletions)}</span></dd>
          {pr.diffTruncated ? <><dt>Diff</dt><dd>Cut to fit: the model does not get all of it</dd></> : null}
        </>
      ) : null}
    </dl>
  )
}

interface Props {
  itemRef: WorkItemRef
  draft: RunDraft
  onDraft(patch: RunDraft): void
}

/** One item: what it is and says, and pinned under it the factory to run on it. */
export function WorkDetail({ itemRef, draft, onDraft }: Props) {
  const { data: detail, error, loading, reload } = useAsync(() => api.integrations.getItem(itemRef), [workItemKey(itemRef)])
  if (error) return <ErrorState title={`Could not open ${workItemLabel(itemRef)}`} message={error} onRetry={reload} />
  if (loading || !detail) return <div className="pane__body"><SkeletonBlock rows={9} label="Loading the item" /></div>

  const { item } = detail
  const prRef = prRefOf(item.ref)
  const label = workItemLabel(item.ref)
  // A repository is already in the label of its issues and pull requests.
  const itemLabel = item.container && !label.startsWith(item.container) ? `${item.container} · ${label}` : label
  return (
    <>
      <header className="pane__head">
        <div className="pane__title">
          <h2 className="work-detail__title">{item.title}</h2>
          <p className="work-detail__where">{itemLabel}</p>
        </div>
        {item.url ? (
          <Button size="sm" variant="ghost" asChild><a href={item.url} target="_blank" rel="noreferrer noopener">Open in browser <Icon name="external" size={12} /></a></Button>
        ) : null}
      </header>
      <div className="pane__scroll">
        <article className="pane__body" aria-label={item.title}>
          <Facts detail={detail} />
          {prRef && detail.pr ? <CiPanel pr={prRef} fallbackCi={detail.pr.ci} /> : null}
          <section className="pane-section">
            <h3>Description</h3>
            {detail.body.trim() ? <div className="prose-width"><Markdown source={detail.body} /></div> : <p className="faint">No description.</p>}
          </section>
          {detail.comments.length > 0 ? (
            <section className="pane-section">
              <h3>Comments <span className="page-header__count">{detail.comments.length}</span></h3>
              <ul className="work-comments prose-width">
                {detail.comments.map((c, i) => (
                  <li key={`${c.author}:${c.createdAt}:${i}`}>
                    <p><strong>{c.author}</strong> <span className="faint">{formatRelative(c.createdAt)}</span></p>
                    <Markdown source={c.body} />
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <section className="pane-section work-text">
            <h3>What the model reads <span className="page-header__count">{tokenEstimateLabel(detail.text.length)}</span></h3>
            {detail.truncated ? (
              <Callout tone="warning" role="note" icon={<Icon name="alert" size={16} />}>This item is long, so the text was cut to fit. The rest is not sent to the model.</Callout>
            ) : null}
            <div className="work-text__bar">
              <p className="muted">Other people wrote this text. Read it before you approve anything a run proposes from it.</p>
              <CopyButton text={detail.text} label="Copy text" />
            </div>
            <pre tabIndex={0} aria-label="Text sent to the model">{detail.text}</pre>
          </section>
        </article>
      </div>
      <RunOnItem detail={detail} draft={draft} onDraft={onDraft} />
    </>
  )
}
