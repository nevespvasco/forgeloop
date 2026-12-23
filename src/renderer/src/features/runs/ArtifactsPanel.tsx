import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { Artifact, Run, StepRun } from '@shared/domain'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Card } from '@/components/Card'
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
import { Collapse } from 'aifactory-ui'
import { Callout } from '@/components/Callout'

interface Group {
  step: StepRun
  artifacts: Artifact[]
}

type Applied = Record<string, 'created' | 'updated' | 'superseded'>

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
function CommitPanel({ primary, run, files, committed, onCommitted }: { primary: boolean; run: Run; files: string[]; committed: CommitState | undefined; onCommitted(state: CommitState): void }) {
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
      <h4 id="commit-heading" className="commit__title">Commit the applied files ({files.length})</h4>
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
        <span className="faint">Only these files are committed. Nothing else in the folder is touched.</span>
        <span className="spacer" />
        <Button variant={primary ? 'primary' : 'secondary'} icon="check" loading={busy} disabled={!projectPath || message.trim() === ''} onClick={() => void commit()}>
          Commit
        </Button>
      </div>
    </section>
  )
}

interface PanelProps {
  run: Run
  /** The run is still going. */
  active: boolean
  /** Something above matters more (a question, a failure, an opened pull request): the files are one line that opens. */
  folded: boolean
  /** Applying is what the page is for now. */
  primary: boolean
}

/** The files this run proposes: look, apply to the project, commit. Each file once, at its latest version. */
export function ArtifactsPanel({ run, active, folded, primary }: PanelProps) {
  const { groups, failed: artifactsError, retry: retryArtifacts } = useArtifacts(run)
  const [eventsError, setEventsError] = useState<string>()
  const [neverApplied, setNeverApplied] = useState(false)
  const [eventsAttempt, setEventsAttempt] = useState(0)
  const [applied, setApplied] = useState<Applied>({})
  const [previewing, setPreviewing] = useState<ReadonlySet<string>>(new Set())
  const [older, setOlder] = useState<ReadonlySet<string>>(new Set())
  const [opened, setOpened] = useState<boolean>()
  // The file being written right now, so its own row shows the wait while several are applied.
  const [applying, setApplying] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [uncommitted, setUncommitted] = useState<string[]>([])
  const [committed, setCommitted] = useState<CommitState>()
  const projectPath = run.factory.context.projectPath

  // Files applied in an earlier visit (and not committed since) come from the run's log.
  useEffect(() => {
    let cancelled = false
    setEventsError(undefined)
    api.runs
      .events(run.id)
      .then((events) => {
        if (cancelled) return
        setUncommitted((current) => [...new Set([...pendingCommitFiles(events), ...current])])
        // Applied and committed before counts as a change too.
        setNeverApplied(!events.some((e) => e.type === 'artifact.applied'))
      })
      .catch((error: unknown) => !cancelled && setEventsError(errorMessage(error)))
    return () => {
      cancelled = true
    }
  }, [run.id, eventsAttempt])

  const all = groups.flatMap((g) => g.artifacts)
  const latest = latestPerFile(all)
  // A file whose block never closed is shown but cannot be applied: it is probably cut short (ADR-0114).
  // The newest version that can be applied counts, so a cut-short last round does not hide a whole one before it.
  const pending = latestPerFile(all.filter((a) => !a.incomplete)).filter((a) => !applied[keyOf(a)])
  const commit = <CommitPanel primary={pending.length === 0} run={run} files={uncommitted} committed={committed} onCommitted={(c) => { setUncommitted([]); setCommitted(c) }} />
  const loadFailures = (
    <>
      {artifactsError ? <ErrorState compact title="Could not load the files this run proposes" message={artifactsError} onRetry={retryArtifacts} /> : null}
      {eventsError ? <ErrorState compact title="Could not check for applied files not yet committed" message={eventsError} onRetry={() => setEventsAttempt((n) => n + 1)} /> : null}
    </>
  )
  const hasFailure = artifactsError !== undefined || eventsError !== undefined
  if (all.length === 0) {
    if (uncommitted.length === 0 && !committed && !hasFailure) return null
    return <Card as="section" className="run-card" aria-label="Applied files">{loadFailures}{commit}</Card>
  }

  const apply = async (items: Artifact[]): Promise<void> => {
    if (busy) return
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
          for (const other of all.slice(0, Math.max(at, 0))) if (other.file === artifact.file && !next[keyOf(other)]) next[keyOf(other)] = 'superseded'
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

  const toggle = (set: typeof setPreviewing, key: string): void =>
    set((current) => {
      const next = new Set(current)
      if (!next.delete(key)) next.add(key)
      return next
    })
  const from = (artifact: Artifact): string => {
    const step = groups.find((g) => g.step.path === artifact.path)?.step
    return step ? `${step.title}${step.iteration ? `, round ${step.iteration}` : ''}` : ''
  }
  const row = (artifact: Artifact, extra?: ReactNode): ReactNode => {
    const key = keyOf(artifact)
    const state = applied[key]
    const open = previewing.has(key)
    // With one file the button at the bottom is the same button.
    const own = pending.length > 1 || extra === undefined || pending[0] !== artifact
    return (
      <>
        <div className="artifact__row">
          <div className="artifact__text">
            <code className="artifact__file">{artifact.file}</code>
            <span className="muted">
              {artifact.incomplete
                ? 'Cut short: the answer ended before this file did, so it cannot be applied.'
                : `${artifact.exists ? 'Replaces a file' : 'New file'} · ${pluralize(artifact.content.split('\n').length, 'line')} · from ${from(artifact)}`}
            </span>
          </div>
          {state === 'superseded' ? <Badge>Replaced by a later version</Badge> : state ? <Badge tone="success" icon="check">{state === 'created' ? 'Created' : 'Updated'}</Badge> : null}
          {extra}
          <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => toggle(setPreviewing, key)}>{open ? 'Hide changes' : 'See changes'}</Button>
          {own && state === undefined && !artifact.incomplete ? (
            <Button size="sm" loading={applying === key} disabled={!projectPath || (busy && applying !== key)} aria-label={`Apply ${artifact.file}`} onClick={() => void apply([artifact])}>Apply…</Button>
          ) : null}
        </div>
        <Collapse open={open}>{open ? <ArtifactPreview artifact={artifact} projectPath={projectPath} /> : null}</Collapse>
      </>
    )
  }
  const shown = opened ?? !folded
  // Said only when it is certain: a step may have edited files itself, a pull request may hold them, or they were applied on an earlier visit.
  const untouched = uncommitted.length === 0 && !committed && eventsError === undefined && neverApplied && Object.keys(applied).length === 0 && !run.stepRuns.some((s) => s.cliEdits || s.pullRequest?.result)

  return (
    <Card as="section" className="run-card" id="proposed-files" aria-labelledby="artifacts-heading">
      {loadFailures}
      <div className="run-card__head">
        <Icon name="file" size={18} />
        <h3 id="artifacts-heading" className="run-card__title">{pluralize(latest.length, 'proposed file')}{active ? ' so far' : ''}</h3>
        <span className="spacer" />
        {folded || opened !== undefined ? <Button size="sm" variant="ghost" aria-expanded={shown} onClick={() => setOpened(!shown)}>{shown ? 'Hide' : 'Show'}</Button> : null}
      </div>
      {shown ? (
        <>
          <p className="muted">
            {!projectPath
              ? 'This project has no folder, so the files cannot be applied. Set one in the project’s settings.'
              : pending.length === latest.length
                ? `${untouched ? 'Nothing has been changed in your project yet. ' : ''}Look at each file, then apply what you want.`
                : pending.length > 0
                  ? `${pluralize(pending.length, 'file')} not applied yet.`
                  : 'Everything that can be applied is in your project.'}
          </p>
          <ul className="artifact-list">
            {latest.map((artifact) => {
              const earlier = all.filter((a) => a.file === artifact.file && a !== artifact)
              const open = older.has(artifact.file)
              return (
                <li key={artifact.file} className="artifact">
                  {row(
                    artifact,
                    earlier.length > 0 ? <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => toggle(setOlder, artifact.file)}>{open ? 'Hide earlier versions' : `${pluralize(earlier.length, 'earlier version')}`}</Button> : null
                  )}
                  {open ? <ul className="artifact-list artifact-list--older" aria-label={`Earlier versions of ${artifact.file}`}>{earlier.map((a) => <li key={keyOf(a)}>{row(a)}</li>)}</ul> : null}
                </li>
              )
            })}
          </ul>
          {pending.length > 0 ? (
            <div className="run-card__actions">
              <span className="spacer" />
              <Button variant={primary ? 'primary' : 'secondary'} disabled={!projectPath} loading={busy} onClick={() => void apply(pending)}>
                {pending.length === 1 ? 'Apply to project…' : `Apply all ${pending.length} files…`}
              </Button>
            </div>
          ) : null}
          {commit}
        </>
      ) : null}
    </Card>
  )
}
