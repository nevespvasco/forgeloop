import { useRef, useState } from 'react'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button, IconButton } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Field, TextInput } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { SettingsBlock } from '@/components/SettingsList'
import { Modal } from '@/components/Modal'
import { SkeletonBlock } from '@/components/Skeleton'
import { errorMessage } from '@/lib/errors'
import { pluralize } from '@/lib/format'
import { describeChange, describePull } from '@/lib/git'
import { useAsync } from '@/lib/hooks'
import { toast } from '@/state/toasts'
import { PullDialog } from './PullDialog'
import { Callout } from '@/components/Callout'

function NewBranchDialog({ projectPath, open, onClose, onCreated }: { projectPath: string; open: boolean; onClose(): void; onCreated(branch: string): void }) {
  const [name, setName] = useState('')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  const close = (): void => {
    setName('')
    setError(undefined)
    onClose()
  }

  const submit = async (): Promise<void> => {
    const trimmed = name.trim()
    if (trimmed === '') {
      setError('A branch name is required.')
      input.current?.focus()
      return
    }
    setBusy(true)
    setError(undefined)
    try {
      const status = await api.git.createBranch(projectPath, trimmed)
      onCreated(status.branch ?? trimmed)
      close()
    } catch (e) {
      // The message comes from git itself (invalid characters, already exists, ...).
      setError(errorMessage(e))
      input.current?.focus()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={close}
      title="New branch"
      description="Starts from the last commit and switches the folder to it."
      size="sm"
      initialFocus={input}
      footer={
        <>
          <Button onClick={close} disabled={busy}>Cancel</Button>
          <Button variant="primary" icon="branch" loading={busy} onClick={() => void submit()}>Create and switch</Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <Field label="Branch name" error={error} hint="For example feature/rate-limiting">
          {(id) => (
            <TextInput
              id={id}
              ref={input}
              mono
              value={name}
              spellCheck={false}
              autoComplete="off"
              aria-invalid={error ? true : undefined}
              onChange={(e) => {
                setName(e.target.value)
                setError(undefined)
              }}
            />
          )}
        </Field>
      </form>
    </Modal>
  )
}

/** The project's git state: branch, last commit and uncommitted files, with New branch and Pull. Committing and pushing happen from a run. */
export function GitPanel({ projectPath, revision = 0, onChanged }: { projectPath: string; revision?: number; onChanged?(): void }) {
  const { data: status, error, loading, reload } = useAsync(() => api.git.status(projectPath), [projectPath, revision])
  const [branchOpen, setBranchOpen] = useState(false)
  const [pullOpen, setPullOpen] = useState(false)

  return (
    <SettingsBlock title="Git" className="git-panel" action={<IconButton icon="refresh" label="Refresh git status" size="sm" onClick={reload} disabled={loading} />}>
      {error && !status ? (
        <ErrorState compact title="Could not read git status" message={error} onRetry={reload} />
      ) : loading && !status ? (
        <SkeletonBlock rows={3} label="Reading git status" />
      ) : status && !status.isRepo ? (
        <EmptyState compact icon="branch" title="Not a git repository" description="Run git init in this folder to see what a run changed and to commit it." />
      ) : status ? (
        <div className="git-panel__body" aria-busy={loading}>
          {error ? (
            <Callout tone="warning" role="status" icon={<Icon name="alert" size={16} />} action={<Button size="sm" variant="ghost" icon="refresh" onClick={reload}>Retry</Button>}>
              Could not refresh: {error}. What follows may be out of date.
            </Callout>
          ) : null}
          <dl className="git-panel__facts">
            <div><dt>Branch</dt><dd>{status.branch ? <strong className="mono">{status.branch}</strong> : <span className="faint">Not on a branch</span>}</dd></div>
            <div><dt>Last commit</dt><dd>{status.head ? <code>{status.head}</code> : <span className="faint">None yet</span>}</dd></div>
            {status.ahead ? <div><dt>To push</dt><dd>{pluralize(status.ahead, 'commit')}</dd></div> : null}
            {status.behind ? <div><dt>To pull</dt><dd>{pluralize(status.behind, 'commit')}</dd></div> : null}
          </dl>
          <div className="git-panel__work">
            <h3 className="git-panel__title">{status.changes.length === 0 ? 'No uncommitted changes' : pluralize(status.changes.length, 'uncommitted change')}</h3>
            {status.changes.length > 0 ? (
              <ul className="git-panel__changes" aria-label="Changed files">
                {status.changes.map((change) => {
                  const kind = describeChange(change.code)
                  return (
                    <li key={change.path}>
                      <Badge tone={kind.tone}>{kind.label}</Badge>
                      <code className="truncate" title={change.path}>{change.path}</code>
                    </li>
                  )
                })}
              </ul>
            ) : null}
          </div>
          <div className="row">
            <Button size="sm" icon="plus" onClick={() => setBranchOpen(true)}>New branch…</Button>
            <Button size="sm" icon="download" onClick={() => setPullOpen(true)}>Pull…</Button>
          </div>
        </div>
      ) : null}

      {pullOpen ? (
        <PullDialog
          projectPath={projectPath}
          onClose={() => setPullOpen(false)}
          onPulled={(result) => {
            setPullOpen(false)
            toast.success(result.commits === 0 ? 'Already up to date' : `Updated ${result.before}..${result.after}`, describePull(result))
            reload()
            // The files under the folder changed: the tree, search and inspector re-read them.
            onChanged?.()
          }}
        />
      ) : null}

      <NewBranchDialog
        projectPath={projectPath}
        open={branchOpen}
        onClose={() => setBranchOpen(false)}
        onCreated={(branch) => {
          toast.success('Branch created', `Switched to ${branch}`)
          reload()
        }}
      />
    </SettingsBlock>
  )
}
