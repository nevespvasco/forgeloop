import { useMemo, useState } from 'react'
import type { GitBranches, GitPullResult } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Field, Select } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { Modal } from '@/components/Modal'
import { SkeletonBlock } from '@/components/Skeleton'
import { errorMessage } from '@/lib/errors'
import { defaultPullTarget, pullTargets } from '@/lib/git'
import { useAsync } from '@/lib/hooks'

interface Props {
  projectPath: string
  onClose(): void
  onPulled(result: GitPullResult): void
}

/**
 * Brings the checked-out branch up to date with a remote branch: fetch and fast-forward only (ADR-0032). The Pull button is
 * the confirmation: the dialog says which branch moves, from which remote branch and in which folder before it is pressed.
 */
export function PullDialog({ projectPath, onClose, onPulled }: Props) {
  const { data, error, loading, reload, setData } = useAsync(() => api.git.branches(projectPath), [projectPath])
  const [choice, setChoice] = useState<string>()
  const [busy, setBusy] = useState<'fetch' | 'pull'>()
  const [problem, setProblem] = useState<string>()

  const targets = useMemo(() => (data ? pullTargets(data) : []), [data])
  const selected = targets.find((t) => t.value === choice) ?? (data ? defaultPullTarget(data, targets) : undefined)
  const canPull = !!data?.isRepo && !!data.current && !!selected

  const fetchRemote = async (): Promise<void> => {
    if (!selected) return
    setBusy('fetch')
    setProblem(undefined)
    try {
      setData(await api.git.fetch(projectPath, selected.remote))
    } catch (e) {
      setProblem(errorMessage(e))
    } finally {
      setBusy(undefined)
    }
  }

  const pull = async (): Promise<void> => {
    if (!selected) return
    setBusy('pull')
    setProblem(undefined)
    try {
      onPulled(await api.git.pull({ projectPath, remote: selected.remote, branch: selected.branch }))
    } catch (e) {
      // From git itself: uncommitted changes, diverged branches, a run using the folder...
      setProblem(errorMessage(e))
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Pull a branch"
      description="Fetches the remote and fast-forwards the current branch. Nothing is merged, rebased or discarded."
      size="sm"
      footer={
        <>
          <Button onClick={onClose} disabled={busy !== undefined}>Cancel</Button>
          <Button variant="primary" icon="download" loading={busy === 'pull'} disabled={!canPull || busy === 'fetch'} onClick={() => void pull()}>
            {selected && data?.current ? `Pull into ${data.current}` : 'Pull'}
          </Button>
        </>
      }
    >
      {error && !data ? (
        <ErrorState compact title="Could not read the branches" message={error} onRetry={reload} />
      ) : loading && !data ? (
        <SkeletonBlock rows={3} label="Reading branches" />
      ) : data ? (
        <PullForm data={data} targets={targets} selected={selected?.value} onChoose={setChoice} busy={busy} onFetch={() => void fetchRemote()} />
      ) : null}
      {data && selected && data.current ? (
        <p className="muted pull-summary">
          <Icon name="branch" size={14} />
          <span>
            <code>{data.current}</code> moves to <code>{selected.value}</code>. Files in <code title={projectPath}>{projectPath}</code> change.
            It stops, and changes nothing, if the branches have diverged.
          </span>
        </p>
      ) : null}
      {problem ? (
        <div className="callout callout--error" role="alert">
          <Icon name="alert" size={16} />
          <div className="callout__body">{problem}</div>
        </div>
      ) : null}
    </Modal>
  )
}

interface FormProps {
  data: GitBranches
  targets: ReturnType<typeof pullTargets>
  selected: string | undefined
  onChoose(value: string): void
  busy: 'fetch' | 'pull' | undefined
  onFetch(): void
}

function PullForm({ data, targets, selected, onChoose, busy, onFetch }: FormProps) {
  if (!data.isRepo) return <EmptyState compact icon="branch" title="Not a git repository" description="This folder has no git history to pull into." />
  if (data.remotes.length === 0)
    return <EmptyState compact icon="branch" title="No remote to pull from" description="Forgeloop only talks to remotes that use https or ssh; add one with git remote add." />
  if (!data.current) return <EmptyState compact icon="branch" title="Not on a branch" description="The project is in a detached HEAD state. Switch to a branch first." />
  return (
    <div className="stack">
      <Field label="Pull from" hint={data.upstream ? `${data.current} tracks ${data.upstream}.` : `${data.current} has no upstream.`}>
        {(id) => (
          <Select id={id} value={selected ?? ''} disabled={busy !== undefined} onChange={(e) => onChoose(e.target.value)}>
            {targets.length === 0 ? <option value="">No remote branches yet</option> : null}
            {targets.map((t) => <option key={t.value} value={t.value}>{t.value}</option>)}
          </Select>
        )}
      </Field>
      <div className="row">
        <Button size="sm" icon="refresh" loading={busy === 'fetch'} disabled={busy === 'pull' || !selected} onClick={onFetch}>Refresh from remote</Button>
        <span className="faint">Contacts {data.remotes.map((r) => `${r.name} (${r.repo})`).join(', ')}. Only when you press it.</span>
      </div>
    </div>
  )
}
