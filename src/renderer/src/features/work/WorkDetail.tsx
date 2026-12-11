import { useRef, useState } from 'react'
import type { WorkItemDetail, WorkItemRef } from '@shared/domain'
import { workItemKey, workItemLabel } from '@shared/work'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { CopyButton } from '@/components/CopyButton'
import { ErrorState } from '@/components/EmptyState'
import { Field, Select, TextInput } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { Markdown } from '@/components/Markdown'
import { SkeletonBlock } from '@/components/Skeleton'
import { errorMessage } from '@/lib/errors'
import { formatBytes, formatCount, formatRelative } from '@/lib/format'
import { useAsync } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { prRefOf } from '@/lib/ci'
import { stepsReadVariable } from '@/lib/steps'
import { CiPanel } from './CiPanel'
import { defaultFactoryId, defaultTask, runRequestId, tokenEstimateLabel } from '@/lib/work'
import { useCatalog } from '@/state/catalog'
import { assertProvidersAvailable } from '@/lib/runGuard'
import { toast } from '@/state/toasts'
import { Card } from '@/components/Card'

const CI_VIEW = {
  success: { tone: 'success', label: 'Checks passed' },
  failure: { tone: 'error', label: 'Checks failed' },
  pending: { tone: 'warning', label: 'Checks running' },
  none: { tone: 'neutral', label: 'No checks' }
} as const

/** Choose a factory and a one-line task, then start a run that knows which item it is about. */
function RunOnItem({ detail }: { detail: WorkItemDetail }) {
  const factories = useCatalog((s) => s.factories.data)
  const { item } = detail
  const [factoryId, setFactoryId] = useState(() => defaultFactoryId(item.ref, factories) ?? '')
  const readsItem = stepsReadVariable(factories.find((f) => f.id === factoryId)?.steps ?? [], 'item')
  const [task, setTask] = useState(() => defaultTask(item))
  const [busy, setBusy] = useState(false)
  // The same key is reused until a run really started, so a retry after a failed call cannot start two runs.
  const attempt = useRef(0)
  // A new panel is a new intent: without this, opening the same item again later would reuse an old key and be handed the old run.
  const nonce = useRef(Math.random().toString(36).slice(2, 8))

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
      <Card as="section" className="work-run" aria-labelledby="work-run-heading">
        <h3 id="work-run-heading" className="work-run__heading">Run a factory on this</h3>
        <p className="muted">You have no factories yet. The “Review a pull request” and “Work on an issue” templates are made for this.</p>
        <Button variant="primary" icon="grid" onClick={() => navigate({ page: 'templates' })}>Browse templates</Button>
      </Card>
    )
  }

  return (
    <Card as="section" className="work-run" aria-labelledby="work-run-heading">
      <h3 id="work-run-heading" className="work-run__heading">Run a factory on this</h3>
      <div className="work-run__fields">
        <Field label="Factory">
          {(id) => (
            <Select id={id} value={factoryId} onChange={(e) => setFactoryId(e.target.value)}>
              {factories.map((f) => <option key={f.id} value={f.id}>{f.name}{stepsReadVariable(f.steps, 'item') ? '' : ' (does not read the item)'}</option>)}
            </Select>
          )}
        </Field>
        <Field
          label="Task"
          hint={
            readsItem
              ? 'The factory also receives the whole item (its text and comments).'
              : 'This factory does not read the item: only the task line below is sent. Pick another factory, or add {{item}} to one of its prompts.'
          }
        >
          {(id) => (
            <TextInput
              id={id}
              
              value={task}
              onChange={(e) => setTask(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && task.trim() && factoryId) {
                  e.preventDefault()
                  void start()
                }
              }}
            />
          )}
        </Field>
      </div>
      <div className="work-run__actions">
        <Button variant="primary" icon="play" loading={busy} disabled={!factoryId || task.trim() === ''} onClick={() => void start()}>Run</Button>
      </div>
    </Card>
  )
}

function Facts({ detail }: { detail: WorkItemDetail }) {
  const { pr } = detail
  if (!pr) return null
  const ci = CI_VIEW[pr.ci]
  return (
    <dl className="work-facts" aria-label="Pull request">
      <div><dt>Branches</dt><dd className="mono">{pr.base} ← {pr.head}</dd></div>
      <div><dt>Changes</dt><dd className="mono">{pr.changedFiles} {pr.changedFiles === 1 ? 'file' : 'files'} · <span className="work-facts__add">+{formatCount(pr.additions)}</span> <span className="work-facts__del">−{formatCount(pr.deletions)}</span></dd></div>
      <div><dt>Checks</dt><dd><Badge tone={ci.tone}>{ci.label}</Badge></dd></div>
      <div><dt>Diff</dt><dd className="mono">{formatBytes(new TextEncoder().encode(pr.diff).length)}{pr.diffTruncated ? ' (cut to fit)' : ''}</dd></div>
    </dl>
  )
}

interface Props {
  itemRef: WorkItemRef
  /** Narrow windows show the detail instead of the list; this goes back. */
  onBack(): void
}

export function WorkDetail({ itemRef, onBack }: Props) {
  const { data: detail, error, loading, reload } = useAsync(() => api.integrations.getItem(itemRef), [workItemKey(itemRef)])

  return (
    <div className="work-detail">
      <div className="work-detail__bar">
        <button type="button" className="link-button work-detail__back" onClick={onBack}><Icon name="chevronLeft" size={16} /> All items</button>
      </div>
      {error ? (
        <ErrorState title={`Could not open ${workItemLabel(itemRef)}`} message={error} onRetry={reload} />
      ) : loading || !detail ? (
        <SkeletonBlock rows={9} label="Loading the item" />
      ) : (
        <article className="work-detail__body" aria-labelledby="work-detail-title">
          <header className="work-detail__header">
            <div className="work-detail__eyebrow">
              <span className="mono">{workItemLabel(detail.item.ref)}</span>
              <Badge tone={detail.item.state.toLowerCase() === 'open' ? 'success' : 'neutral'}>{detail.item.draft ? 'draft' : detail.item.state}</Badge>
              {detail.item.labels.map((l) => <Badge key={l}>{l}</Badge>)}
            </div>
            <h2 id="work-detail-title" className="work-detail__title">{detail.item.title}</h2>
            <p className="work-detail__sub faint">
              {detail.item.author ? `${detail.item.author} · ` : ''}updated {formatRelative(detail.item.updatedAt)} ·{' '}
              <a href={detail.item.url} target="_blank" rel="noreferrer noopener">Open in browser <Icon name="external" size={12} /></a>
            </p>
          </header>

          <RunOnItem detail={detail} />
          <Facts detail={detail} />
          {(() => {
            const prRef = prRefOf(detail.item.ref)
            return prRef && detail.pr ? <CiPanel pr={prRef} fallbackCi={detail.pr.ci} /> : null
          })()}

          <details className="work-section" open>
            <summary>Description</summary>
            {detail.body.trim() ? <Markdown source={detail.body} /> : <p className="faint">No description.</p>}
          </details>

          {detail.comments.length > 0 ? (
            <details className="work-section">
              <summary>Comments <span className="work__count">{detail.comments.length}</span></summary>
              <ul className="work-comments">
                {detail.comments.map((c, i) => (
                  <li key={`${c.author}:${c.createdAt}:${i}`} className="work-comment">
                    <div className="work-comment__head"><strong>{c.author}</strong> <span className="faint">{formatRelative(c.createdAt)}</span></div>
                    <Markdown source={c.body} />
                  </li>
                ))}
              </ul>
            </details>
          ) : null}

          <details className="work-section">
            <summary>What the model receives as {'{{item}}'} <span className="faint">{tokenEstimateLabel(detail.text.length)}</span></summary>
            {detail.truncated ? (
              <div className="callout callout--warning" role="note">
                <Icon name="alert" size={16} />
                <div className="callout__body">This item is long, so the text was cut to fit. The rest is not sent to the model.</div>
              </div>
            ) : null}
            <div className="work-text__bar">
              <span className="faint">Comments and descriptions are written by other people. A factory treats them as data, but read them before approving anything it proposes.</span>
              <CopyButton text={detail.text} label="Copy text" />
            </div>
            <pre className="work-text" tabIndex={0} aria-label="Text sent to the model">{detail.text}</pre>
          </details>
        </article>
      )}
    </div>
  )
}

