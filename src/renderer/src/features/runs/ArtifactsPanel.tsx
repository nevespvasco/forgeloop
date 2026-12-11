import { useEffect, useMemo, useState } from 'react'
import type { Artifact, Run, StepRun } from '@shared/domain'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Sha } from '@/components/Bits'
import { Button } from '@/components/Button'
import { Card, CardHeader } from '@/components/Card'
import { CodeBlock } from '@/components/CodeBlock'
import { ErrorState } from '@/components/EmptyState'
import { Collapse } from '@/components/Collapse'
import { Field } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { ListRow } from '@/components/ListRow'
import { MetaRow } from '@/components/MetaRow'
import { SectionHeading } from '@/components/SectionHeading'
import { SkeletonBlock } from '@/components/Skeleton'
import { Toolbar } from '@/components/Toolbar'
import { planPreview } from '@/lib/diff'
import { errorMessage } from '@/lib/errors'
import { pluralize } from '@/lib/format'
import { defaultCommitMessage, pendingCommitFiles } from '@/lib/git'
import { useAsync } from '@/lib/hooks'
import { canProduceArtifacts, latestPerFile } from '@/lib/runs'
import { flattenTimeline, buildTimeline } from '@/lib/timeline'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'
import { DiffView } from './DiffView'

interface Group {
  step: StepRun
  artifacts: Artifact[]
}

type Applied = Record<string, 'created' | 'updated' | 'superseded'>

/** What the run header needs to say about proposed files: how many files, and how many still wait to be applied. */
export interface ArtifactsSummary {
  files: number
  pending: number
}

const keyOf = (a: Artifact): string => `${a.path}\u0000${a.file}`

/** Loads proposed files for every succeeded step that can produce them. `pending` is true while a step's files have not answered yet. */
function useArtifacts(run: Run): { groups: Group[]; failed: string | undefined; pending: boolean; retry(): void } {
  const [groups, setGroups] = useState<Record<string, Artifact[]>>({})
  // Steps whose files could not be read: shown as a failure with a retry, never as "no files".
  const [failed, setFailed] = useState<Record<string, string>>({})
  const [attempt, setAttempt] = useState(0)
  const eligible = useMemo(
    () => flattenTimeline(buildTimeline(run)).filter(canProduceArtifacts),
    [run]
  )
  const eligibleKey = eligible.map((s) => s.path).join('|')

  useEffect(() => {
    let cancelled = false
    for (const step of eligible) {
      if (groups[step.path]) continue
      api.runs
        .artifacts(run.id, step.path)
        .then((artifacts) => {
          if (cancelled) return
          setGroups((g) => ({ ...g, [step.path]: artifacts }))
          setFailed(({ [step.path]: _gone, ...rest }) => rest)
        })
        .catch((error: unknown) => !cancelled && setFailed((f) => ({ ...f, [step.path]: errorMessage(error) })))
    }
    return () => {
      cancelled = true
    }
    // `groups` is intentionally read, not tracked: each path is fetched once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run.id, eligibleKey, attempt])

  const failures = Object.values(failed)
  const pending = eligible.some((step) => groups[step.path] === undefined && failed[step.path] === undefined)
  return {
    pending,
    groups: eligible.map((step) => ({ step, artifacts: groups[step.path] ?? [] })).filter((g) => g.artifacts.length > 0),
    failed: failures.length === 0 ? undefined : failures.length === 1 ? failures[0] : `${failures[0]} (and ${failures.length - 1} more steps)`,
    retry: () => setAttempt((n) => n + 1)
  }
}

function NewFileLines({ lines }: { lines: readonly string[] }) {
  return (
    <pre className="artifact__code" tabIndex={0} aria-label="Proposed file contents">
      {lines.map((line, i) => (
        <span key={i} className="artifact__line artifact__line--add">
          <span className="artifact__gutter" aria-hidden="true">+</span>
          {line || ' '}
          {'\n'}
        </span>
      ))}
    </pre>
  )
}

/** Shows what applying an artifact would change: a real diff against the file's current contents. */
function ArtifactPreview({ artifact, projectPath }: { artifact: Artifact; projectPath: string | undefined }) {
  const lookup = artifact.exists !== false && projectPath !== undefined
  const { data, error, loading, reload } = useAsync(
    () => (lookup ? api.project.readFile(projectPath, artifact.file) : Promise.resolve(undefined)),
    [artifact.runId, artifact.path, artifact.file, projectPath, lookup]
  )

  // A diff is quadratic in the worst case: compute it when the content or the current file changes, not on every render.
  const plan = useMemo(() => planPreview(artifact.content, lookup ? data : undefined), [artifact.content, lookup, data])

  if (lookup && error) return <ErrorState compact title="Could not read the current file" message={error} onRetry={reload} />
  if (lookup && loading) return <SkeletonBlock rows={4} label="Loading current file" />

  // Without a project folder there is nothing to compare with; an artifact the engine flagged as new is shown as all additions.
  const note = (tone: 'warning' | 'info', text: string) => (
    <p className="artifact__note"><Icon name={tone === 'warning' ? 'alert' : 'info'} size={13} /> {text}</p>
  )
  return (
    <div className="artifact__preview">
      {plan.kind === 'new' ? (
        <>
          {artifact.exists === true && !lookup ? note('warning', 'Replaces an existing file. Set a project folder to compare against its current contents.') : null}
          {artifact.exists === true && lookup ? note('info', 'The file no longer exists in the project, so it will be created.') : null}
          <NewFileLines lines={plan.lines} />
        </>
      ) : null}
      {plan.kind === 'identical' ? note('info', 'The proposed contents are identical to the current file. Applying changes nothing.') : null}
      {plan.kind === 'binary' ? note('warning', 'The current file is binary, so no diff can be shown. Applying replaces it with the proposed text.') : null}
      {plan.kind === 'truncated' ? (
        <>
          {note('warning', 'The current file is too large to load completely, so a diff would be misleading. Showing the proposed version only; review it carefully.')}
          <NewFileLines lines={plan.lines} />
        </>
      ) : null}
      {plan.kind === 'diff' ? (
        <>
          {plan.eolNote ? note('info', plan.eolNote) : null}
          <DiffView rows={plan.rows} stats={plan.stats} label={`Changes to ${artifact.file}`} />
        </>
      ) : null}
    </div>
  )
}

interface CommitState {
  sha: string
  files: string[]
}

/** After applying files: commit exactly those files from the run. */
function CommitPanel({ run, files, committed, onCommitted }: { run: Run; files: string[]; committed: CommitState | undefined; onCommitted(state: CommitState): void }) {
  const projectPath = run.factory.context.projectPath
  const [message, setMessage] = useState(() => defaultCommitMessage(run.input))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  const commit = async (): Promise<void> => {
    if (!projectPath) return
    setBusy(true)
    setError(undefined)
    try {
      const { sha } = await api.git.commit({ projectPath, message: message.trim(), files, runId: run.id })
      onCommitted({ sha, files })
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  if (files.length === 0) {
    return committed ? (
      <div className="callout callout--success commit" role="status">
        <Icon name="checkCircle" size={16} />
        <div className="callout__body">
          <div className="callout__title">Committed <Sha value={committed.sha} /></div>
          {pluralize(committed.files.length, 'file')} committed from this run.
        </div>
      </div>
    ) : null
  }

  return (
    <Card tone="sunken" className="commit" aria-labelledby="commit-heading">
      <SectionHeading as="h4" size="sub" id="commit-heading" count={files.length}>Commit applied files</SectionHeading>
      <ul className="commit__files" aria-label="Files to commit">
        {files.map((file) => <ListRow key={file} leading="file" title={<code>{file}</code>} />)}
      </ul>
      <Field label="Commit message">
        {(id) => (
          <textarea
            id={id}
            className="input"
            rows={2}
            value={message}
            spellCheck
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && message.trim()) {
                e.preventDefault()
                void commit()
              }
            }}
          />
        )}
      </Field>
      {error ? (
        <div className="callout callout--error" role="alert">
          <Icon name="errorCircle" size={16} />
          <div className="callout__body"><div className="callout__title">Commit failed</div><CodeBlock maxHeight="sm">{error}</CodeBlock></div>
        </div>
      ) : null}
      <Toolbar
        className="commit__actions"
        end={
          <Button variant="primary" icon="check" loading={busy} disabled={!projectPath || message.trim() === ''} onClick={() => void commit()}>
            Commit
          </Button>
        }>
        <span className="faint">Stages only these files; nothing else in the working tree is touched.</span>
      </Toolbar>
    </Card>
  )
}

export function ArtifactsPanel({ run, onSummary }: { run: Run; onSummary?(summary: ArtifactsSummary): void }) {
  const { groups, failed: artifactsError, pending: artifactsPending, retry: retryArtifacts } = useArtifacts(run)
  const [eventsError, setEventsError] = useState<string>()
  const [eventsLoaded, setEventsLoaded] = useState(false)
  // Only the first answer shows a skeleton: a step that finishes later adds its files without blanking the panel.
  const [settled, setSettled] = useState(false)
  const [eventsAttempt, setEventsAttempt] = useState(0)
  const [applied, setApplied] = useState<Applied>({})
  const [previewing, setPreviewing] = useState<ReadonlySet<string>>(new Set())
  // The file being written right now, so its own row shows the wait during Apply all.
  const [applying, setApplying] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [uncommitted, setUncommitted] = useState<string[]>([])
  const [committed, setCommitted] = useState<CommitState>()
  const projectPath = run.factory.context.projectPath

  // Files applied in an earlier visit (and not committed since) come from the audit trail.
  useEffect(() => {
    let cancelled = false
    setEventsError(undefined)
    api.runs
      .events(run.id)
      .then((events) => !cancelled && setUncommitted((current) => [...new Set([...pendingCommitFiles(events), ...current])]))
      .catch((error: unknown) => !cancelled && setEventsError(errorMessage(error)))
      .finally(() => !cancelled && setEventsLoaded(true))
    return () => {
      cancelled = true
    }
  }, [run.id, eventsAttempt])

  const all = groups.flatMap((g) => g.artifacts)
  const pending = all.filter((a) => !applied[keyOf(a)])
  // One version per file: a loop that proposes the same file every pass is one file to apply, not three.
  const pendingLatest = latestPerFile(pending)
  const filesCount = latestPerFile(all).length
  const pendingCount = pendingLatest.length
  useEffect(() => {
    onSummary?.({ files: filesCount, pending: pendingCount })
  }, [filesCount, pendingCount, onSummary])
  useEffect(() => {
    if (!artifactsPending && eventsLoaded) setSettled(true)
  }, [artifactsPending, eventsLoaded])
  const loadFailures = (
    <>
      {artifactsError ? <ErrorState compact title="Could not load proposed files" message={artifactsError} onRetry={retryArtifacts} /> : null}
      {eventsError ? (
        <ErrorState compact title="Could not check for applied files not yet committed" message={eventsError} onRetry={() => setEventsAttempt((n) => n + 1)} />
      ) : null}
    </>
  )
  if (all.length === 0 && uncommitted.length === 0 && !committed) {
    if (artifactsError || eventsError) return <Card className="artifacts" aria-label="Proposed files">{loadFailures}</Card>
    return settled ? null : <SkeletonBlock rows={2} label="Loading proposed files" />
  }

  const apply = async (items: Artifact[]): Promise<void> => {
    const overwrites = items.filter((a) => a.exists).length
    const ok = await confirm({
      title: items.length === 1 ? 'Apply file to project?' : `Apply ${items.length} files to project?`,
      message: `${items.map((a) => `${a.exists ? 'Overwrite' : 'Create'}  ${a.file}`).join('\n')}\n\nTarget folder:\n${projectPath ?? '(no project folder set)'}${
        overwrites > 0 ? `\n\n${pluralize(overwrites, 'existing file')} will be overwritten.` : ''
      }`,
      confirmLabel: items.length === 1 ? 'Apply' : 'Apply all',
      // Replacing a file cannot be undone from here, so it is asked like any other destructive step.
      danger: overwrites > 0
    })
    if (!ok) return
    setBusy(true)
    const failures: string[] = []
    for (const artifact of items) {
      setApplying(keyOf(artifact))
      try {
        const result = await api.runs.applyArtifact(run.id, artifact)
        setApplied((a) => {
          const next: Applied = { ...a, [keyOf(artifact)]: result.created ? 'created' : 'updated' }
          // Earlier versions of the same file are replaced by this one.
          const at = all.indexOf(artifact)
          for (const older of all.slice(0, Math.max(at, 0))) if (older.file === artifact.file && !next[keyOf(older)]) next[keyOf(older)] = 'superseded'
          return next
        })
        setUncommitted((files) => (files.includes(result.file) ? files : [...files, result.file]))
        setCommitted(undefined)
      } catch (error) {
        failures.push(`${artifact.file}: ${errorMessage(error)}`)
      }
    }
    setBusy(false)
    setApplying(undefined)
    const done = items.length - failures.length
    if (done > 0) toast.success(`Applied ${pluralize(done, 'file')}`, projectPath)
    if (failures.length > 0) toast.error(`${pluralize(failures.length, 'file')} not applied`, failures.join('\n'))
  }

  if (all.length === 0) {
    return (
      <Card className="artifacts" aria-label="Applied files">
        {loadFailures}
        <CommitPanel run={run} files={uncommitted} committed={committed} onCommitted={(c) => { setUncommitted([]); setCommitted(c) }} />
      </Card>
    )
  }

  return (
    <Card className="artifacts" id="proposed-files" aria-labelledby="artifacts-heading">
      {loadFailures}
      <CardHeader
        as="h3"
        id="artifacts-heading"
        title="Proposed files"
        count={filesCount === all.length ? all.length : `${pluralize(filesCount, 'file')} · ${pluralize(all.length, 'version')}`}
        actions={
          <>
            {!projectPath ? <span className="faint">Set a folder on the project to apply files.</span> : null}
            <Button
              variant="primary"
              size="sm"
              icon="download"
              disabled={!projectPath || pendingLatest.length === 0}
              loading={busy}
              onClick={() => void apply(pendingLatest)}
            >
              Apply all{pendingLatest.length !== filesCount ? ` (${pendingLatest.length})` : ''}
            </Button>
          </>
        }
      />
      {groups.map(({ step, artifacts }) => (
        <div key={step.path} className="artifact-group">
          <SectionHeading as="h4" size="sub" aside={step.iteration ? <span className="faint">iteration {step.iteration}</span> : undefined}>{step.title}</SectionHeading>
          <ul className="artifact-list">
            {artifacts.map((artifact) => {
              const key = keyOf(artifact)
              const state = applied[key]
              const open = previewing.has(key)
              return (
                <li key={key} className="artifact">
                  <ListRow
                    as="div"
                    leading="file"
                    title={
                      <span className="artifact__title">
                        <code className="artifact__file truncate">{artifact.file}</code>
                        <Badge tone={artifact.exists ? 'warning' : 'success'}>{artifact.exists ? 'Overwrite' : 'New file'}</Badge>
                      </span>
                    }
                    meta={<MetaRow items={[artifact.language, pluralize(artifact.content.split('\n').length, 'line')]} />}
                    trailing={
                      <>
                        {state === 'superseded' ? <Badge tone="neutral">Replaced by a later version</Badge> : state ? <Badge tone="success" icon="check">{state === 'created' ? 'Created' : 'Updated'}</Badge> : null}
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-expanded={open}
                          onClick={() =>
                            setPreviewing((p) => {
                              const next = new Set(p)
                              if (next.has(key)) next.delete(key)
                              else next.add(key)
                              return next
                            })
                          }
                        >
                          {open ? 'Hide' : 'Preview'}
                        </Button>
                        <Button size="sm" loading={applying === key} disabled={!projectPath || (busy && applying !== key) || state !== undefined} onClick={() => void apply([artifact])}>
                          Apply to project
                        </Button>
                      </>
                    }
                  />
                  <Collapse open={open}><ArtifactPreview artifact={artifact} projectPath={projectPath} /></Collapse>
                </li>
              )
            })}
          </ul>
        </div>
      ))}
      <CommitPanel
        run={run}
        files={uncommitted}
        committed={committed}
        onCommitted={(c) => {
          setUncommitted([])
          setCommitted(c)
        }}
      />
    </Card>
  )
}
