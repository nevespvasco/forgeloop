import { useRef, useState } from 'react'
import type { WorkItemDetail, WorkItemRef } from '@shared/domain'
import { workItemKey, workItemLabel } from '@shared/work'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { ExternalLink } from '@/components/Bits'
import { Button } from '@/components/Button'
import { Card, CardHeader } from '@/components/Card'
import { CodeBlock } from '@/components/CodeBlock'
import { CountBadge } from '@/components/CountBadge'
import { Disclosure } from '@/components/Disclosure'
import { ErrorState } from '@/components/EmptyState'
import { Field, Select } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { KeyValue } from '@/components/KeyValue'
import { Markdown } from '@/components/Markdown'
import { MetaRow } from '@/components/MetaRow'
import { RelativeTime } from '@/components/RelativeTime'
import { SkeletonBlock } from '@/components/Skeleton'
import { errorMessage } from '@/lib/errors'
import { formatBytes, formatCount, pluralize } from '@/lib/format'
import { useAsync } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { CI_BADGE, prRefOf } from '@/lib/ci'
import { stepsReadVariable } from '@/lib/steps'
import { CiPanel } from './CiPanel'
import { BackLink } from './MasterDetail'
import { WorkLabels } from './WorkLabels'
import { defaultFactoryId, defaultTask, runRequestId, tokenEstimateLabel, workStateTone } from '@/lib/work'
import { useCatalog } from '@/state/catalog'
import { assertProvidersAvailable } from '@/lib/runGuard'
import { toast } from '@/state/toasts'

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
      <Card aria-labelledby="work-run-heading">
        <CardHeader id="work-run-heading" as="h3" title="Run a factory on this" />
        <p className="muted">You have no factories yet. The “Review a pull request” and “Work on an issue” templates are made for this.</p>
        <Button variant="primary" icon="grid" onClick={() => navigate({ page: 'templates' })}>Browse templates</Button>
      </Card>
    )
  }

  return (
    <Card aria-labelledby="work-run-heading">
      <CardHeader id="work-run-heading" as="h3" title="Run a factory on this" />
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
            <input
              id={id}
              className="input"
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
  const ci = CI_BADGE[pr.ci]
  return (
    <Card as="div">
      <KeyValue
        layout="inline"
        aria-label="Pull request"
        items={[
          { label: 'Branches', mono: true, value: `${pr.base} ← ${pr.head}` },
          {
            label: 'Changes',
            mono: true,
            value: (
              <>
                {pluralize(pr.changedFiles, 'file')} · <span className="work-facts__add">+{formatCount(pr.additions)}</span> <span className="work-facts__del">−{formatCount(pr.deletions)}</span>
              </>
            )
          },
          { label: 'Checks', value: <Badge tone={ci.tone}>{ci.label}</Badge> },
          { label: 'Diff', mono: true, value: `${formatBytes(new TextEncoder().encode(pr.diff).length)}${pr.diffTruncated ? ' (cut to fit)' : ''}` }
        ]}
      />
    </Card>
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
      <BackLink onClick={onBack}>All items</BackLink>
      {error ? (
        <ErrorState title={`Could not open ${workItemLabel(itemRef)}`} message={error} onRetry={reload} />
      ) : loading || !detail ? (
        <SkeletonBlock rows={9} label="Loading the item" />
      ) : (
        <article className="work-detail__body" aria-labelledby="work-detail-title">
          <header className="work-detail__header">
            <MetaRow
              tone="muted"
              items={[
                <span key="ref" className="mono">{workItemLabel(detail.item.ref)}</span>,
                <Badge key="state" tone={workStateTone(detail.item)}>{detail.item.draft ? 'draft' : detail.item.state}</Badge>,
                detail.item.labels.length > 0 ? <WorkLabels key="labels" labels={detail.item.labels} /> : null
              ]}
            />
            <h2 id="work-detail-title" className="work-detail__title">{detail.item.title}</h2>
            <MetaRow
              tone="muted"
              items={[
                detail.item.author,
                <span key="updated">updated <RelativeTime at={detail.item.updatedAt} /></span>,
                <ExternalLink key="open" href={detail.item.url}>Open in browser</ExternalLink>
              ]}
            />
          </header>

          <RunOnItem detail={detail} />
          <Facts detail={detail} />
          {(() => {
            const prRef = prRefOf(detail.item.ref)
            return prRef && detail.pr ? <CiPanel pr={prRef} fallbackCi={detail.pr.ci} /> : null
          })()}

          <Card as="div">
            <Disclosure variant="row" defaultOpen label="Description">
              <div className="work-section__body">
                {detail.body.trim() ? <Markdown source={detail.body} /> : <p className="faint">No description.</p>}
              </div>
            </Disclosure>
          </Card>

          {detail.comments.length > 0 ? (
            <Card as="div">
              <Disclosure variant="row" label="Comments" aside={<CountBadge count={detail.comments.length} tone="neutral" label={pluralize(detail.comments.length, 'comment')} />}>
                <ul className="work-comments work-section__body">
                  {detail.comments.map((c, i) => (
                    <li key={`${c.author}:${c.createdAt}:${i}`} className="work-comment">
                      <div className="work-comment__head"><strong>{c.author}</strong> <span className="faint"><RelativeTime at={c.createdAt} /></span></div>
                      <Markdown source={c.body} />
                    </li>
                  ))}
                </ul>
              </Disclosure>
            </Card>
          ) : null}

          <Card as="div">
            <Disclosure variant="row" label={<>What the model receives as {'{{item}}'}</>} aside={<span className="faint">{tokenEstimateLabel(detail.text.length)}</span>}>
              <div className="work-text work-section__body">
                {detail.truncated ? (
                  <div className="callout callout--warning" role="note">
                    <Icon name="alert" size={16} />
                    <div className="callout__body">This item is long, so the text was cut to fit. The rest is not sent to the model.</div>
                  </div>
                ) : null}
                <p className="faint work-text__note">Comments and descriptions are written by other people. A factory treats them as data, but read them before approving anything it proposes.</p>
                <CodeBlock label="Text sent to the model" copy maxHeight="lg">{detail.text}</CodeBlock>
              </div>
            </Disclosure>
          </Card>
        </article>
      )}
    </div>
  )
}
