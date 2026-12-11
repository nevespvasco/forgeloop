import { useRef, useState } from 'react'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button, IconButton } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Field, TextInput } from '@/components/Fields'
import { Collapse } from '@/components/Collapse'
import { Icon } from '@/components/Icon'
import { Modal } from '@/components/Modal'
import { SkeletonBlock } from '@/components/Skeleton'
import { errorMessage } from '@/lib/errors'
import { pluralize } from '@/lib/format'
import { describeChange, describePull } from '@/lib/git'
import { useAsync } from '@/lib/hooks'
import { toast } from '@/state/toasts'
import { PullDialog } from './PullDialog'
import { Card } from '@/components/Card'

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
      description="Creates the branch from the current HEAD and checks it out."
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

/** Compact view of the project's git state: branch, HEAD, changed files, and a new-branch action. */
export function GitPanel({ projectPath, revision = 0, onChanged }: { projectPath: string; revision?: number; onChanged?(): void }) {
  const { data: status, error, loading, reload } = useAsync(() => api.git.status(projectPath), [projectPath, revision])
  const [showChanges, setShowChanges] = useState(false)
  const [branchOpen, setBranchOpen] = useState(false)
  const [pullOpen, setPullOpen] = useState(false)
  const listId = 'git-changes'

  return (
    <Card as="section" className="git-panel" aria-labelledby="git-heading">
      <div className="git-panel__head">
        <h2 id="git-heading" className="design__heading"><Icon name="branch" size={16} /> Git</h2>
        <span className="spacer" />
        <IconButton icon="refresh" label="Refresh git status" size="sm" onClick={reload} disabled={loading} />
      </div>

      {error && !status ? (
        <ErrorState compact title="Could not read git status" message={error} onRetry={reload} />
      ) : loading && !status ? (
        <SkeletonBlock rows={3} label="Reading git status" />
      ) : status && !status.isRepo ? (
        <EmptyState compact icon="branch" title="Not a git repository" description="Run git init in this folder to track what the factory changes, use {{diff}} in prompts and commit applied files." />
      ) : status ? (
        <div className="git-panel__body" aria-busy={loading}>
          {error ? (
            <div className="callout callout--warning" role="status">
              <Icon name="alert" size={16} />
              <div className="callout__body">Could not refresh: {error}. What follows may be out of date.</div>
              <Button size="sm" variant="ghost" icon="refresh" onClick={reload}>Retry</Button>
            </div>
          ) : null}
          <dl className="git-panel__facts">
            <div><dt>Branch</dt><dd><Badge tone="accent" icon="branch">{status.branch ?? '(detached)'}</Badge></dd></div>
            <div><dt>HEAD</dt><dd>{status.head ? <code>{status.head}</code> : <span className="faint">no commits yet</span>}</dd></div>
            {status.ahead || status.behind ? (
              <div><dt>Upstream</dt><dd className="mono">{status.ahead ? `↑${status.ahead}` : ''} {status.behind ? `↓${status.behind}` : ''}</dd></div>
            ) : null}
            <div>
              <dt>Changes</dt>
              <dd>
                {status.changes.length === 0 ? (
                  <span className="faint">Working tree clean</span>
                ) : (
                  <button type="button" className="link-button" aria-expanded={showChanges} aria-controls={listId} onClick={() => setShowChanges((s) => !s)}>
                    {pluralize(status.changes.length, 'changed file')} <Icon name="chevronRight" size={12} className="chevron-turn" />
                  </button>
                )}
              </dd>
            </div>
          </dl>
          {status.changes.length > 0 ? (
            <Collapse open={showChanges} id={listId}>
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
            </Collapse>
          ) : null}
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
    </Card>
  )
}
