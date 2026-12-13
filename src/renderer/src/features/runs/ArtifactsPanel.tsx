import { useEffect, useMemo, useState } from 'react'
import type { Artifact, Run, StepRun } from '@shared/domain'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { SkeletonBlock } from '@/components/Skeleton'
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
import { TextArea } from '@/components/Fields'
import { Collapse } from '@nevespvasco/dark-ui-kit'
import { Callout } from '@/components/Callout'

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

/** Loads proposed files for every succeeded step that can produce them. */
function useArtifacts(run: Run): { groups: Group[]; failed: string | undefined; retry(): void } {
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
  return {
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
      <Callout tone="success" role="status" icon={<Icon name="checkCircle" size={16} />} title={<>Committed <code>{committed.sha}</code></>} className="commit">
{pluralize(committed.files.length, 'file')} committed from this run.
        
</Callout>
    ) : null
  }

  return (
    <section className="commit" aria-labelledby="commit-heading">
      <div className="commit__head">
        <Icon name="branch" size={16} />
        <h4 id="commit-heading" className="commit__title">Commit applied files</h4>
        <Badge>{files.length}</Badge>
      </div>
      <ul className="commit__files" aria-label="Files to commit">
        {files.map((file) => <li key={file}><code>{file}</code></li>)}
      </ul>
      <label className="field__label" htmlFor="commit-message">Commit message</label>
      <TextArea
        id="commit-message"
        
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
      {error ? (
        <Callout tone="danger" role="alert" icon={<Icon name="errorCircle" size={16} />} title="Commit failed">
<pre className="commit__error">{error}</pre>
</Callout>
      ) : null}
      <div className="commit__actions">
        <span className="faint">Stages only these files; nothing else in the working tree is touched.</span>
        <span className="spacer" />
        <Button variant="primary" icon="check" loading={busy} disabled={!projectPath || message.trim() === ''} onClick={() => void commit()}>
          Commit
        </Button>
      </div>
    </section>
  )
}

export function ArtifactsPanel({ run, onSummary }: { run: Run; onSummary?(summary: ArtifactsSummary): void }) {
  const { groups, failed: artifactsError, retry: retryArtifacts } = useArtifacts(run)
  const [eventsError, setEventsError] = useState<string>()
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
    return () => {
      cancelled = true
    }
  }, [run.id, eventsAttempt])

  const all = groups.flatMap((g) => g.artifacts)
  // A file whose block never closed is shown but cannot be applied: it is probably cut short (ADR-0114).
  const pending = all.filter((a) => !applied[keyOf(a)] && !a.incomplete)
  // One version per file: a loop that proposes the same file every pass is one file to apply, not three.
  const pendingLatest = latestPerFile(pending)
  const filesCount = latestPerFile(all).length
  const pendingCount = pendingLatest.length
  useEffect(() => {
    onSummary?.({ files: filesCount, pending: pendingCount })
  }, [filesCount, pendingCount, onSummary])
  const loadFailures = (
    <>
      {artifactsError ? <ErrorState compact title="Could not load proposed files" message={artifactsError} onRetry={retryArtifacts} /> : null}
      {eventsError ? (
        <ErrorState compact title="Could not check for applied files not yet committed" message={eventsError} onRetry={() => setEventsAttempt((n) => n + 1)} />
      ) : null}
    </>
  )
  if (all.length === 0 && uncommitted.length === 0 && !committed) {
    return artifactsError || eventsError ? <section className="artifacts" aria-label="Proposed files">{loadFailures}</section> : null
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
      <section className="artifacts" aria-label="Applied files">
        {loadFailures}
        <CommitPanel run={run} files={uncommitted} committed={committed} onCommitted={(c) => { setUncommitted([]); setCommitted(c) }} />
      </section>
    )
  }

  return (
    <section className="artifacts" id="proposed-files" aria-labelledby="artifacts-heading">
      {loadFailures}
      <div className="artifacts__head">
        <h3 id="artifacts-heading" className="artifacts__title"><Icon name="file" size={16} /> Proposed files</h3>
        <Badge>{filesCount === all.length ? all.length : `${filesCount} files · ${all.length} versions`}</Badge>
        <span className="spacer" />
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
      </div>
      {groups.map(({ step, artifacts }) => (
        <div key={step.path} className="artifact-group">
          <h4 className="artifact-group__title">
            {step.title}
            {step.iteration ? <span className="faint"> · iteration {step.iteration}</span> : null}
          </h4>
          <ul className="artifact-list">
            {artifacts.map((artifact) => {
              const key = keyOf(artifact)
              const state = applied[key]
              const open = previewing.has(key)
              return (
                <li key={key} className="artifact">
                  <div className="artifact__row">
                    <Icon name="file" size={15} />
                    <code className="artifact__file truncate">{artifact.file}</code>
                    {artifact.incomplete ? <Badge tone="error" title="The answer ended before this file was closed, so it is probably cut short and cannot be applied.">Incomplete</Badge> : <Badge tone={artifact.exists ? 'warning' : 'success'}>{artifact.exists ? 'Overwrite' : 'New file'}</Badge>}
                    <span className="faint">{artifact.language} · {pluralize(artifact.content.split('\n').length, 'line')}</span>
                    <span className="spacer" />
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
                    <Button size="sm" loading={applying === key} disabled={!projectPath || (busy && applying !== key) || state !== undefined || artifact.incomplete !== undefined} onClick={() => void apply([artifact])}>
                      Apply to project
                    </Button>
                  </div>
                  <Collapse open={open}>{open ? <ArtifactPreview artifact={artifact} projectPath={projectPath} /> : null}</Collapse>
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
    </section>
  )
}
