import type { WorkspaceConfig } from '@shared/domain'
import { DEFAULT_BRANCH_PATTERN, branchNameFor } from '@shared/workspace-helpers'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Field, Segmented } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { errorMessage } from '@/lib/errors'
import { toast } from '@/state/toasts'
import type { FactoryDraft } from './useFactoryDraft'

type Mode = WorkspaceConfig['mode']

const MODES: { value: Mode; label: string }[] = [
  { value: 'folder', label: 'The project folder' },
  { value: 'branch', label: 'A new branch' },
  { value: 'worktree', label: 'A new worktree' }
]

const DESCRIPTION: Record<Mode, string> = {
  folder: 'Steps work in the project folder as it is. Use this when a skill or a command step already makes its own branch or worktree.',
  branch: 'Each run switches your project folder to a new branch, and the changes it makes land there. Commit or stash your own uncommitted work first.',
  worktree: 'Each run gets its own copy of the project on a new branch (a git “worktree”, a second checkout kept in a separate folder), so your own checkout and its uncommitted work are never touched.'
}

/** Where a run works: the project folder, a new branch, or a new worktree (ADR-0033). Made before the first step. */
export function WorkspaceSection({ draft }: { draft: FactoryDraft }) {
  const { factory, update } = draft
  if (!factory) return null
  const workspace: WorkspaceConfig = factory.workspace ?? { mode: 'folder' }
  const projectPath = factory.context.projectPath

  const set = (next: WorkspaceConfig): void =>
    update((f) => {
      if (next.mode === 'folder') return { ...f, workspace: undefined }
      return { ...f, workspace: { mode: next.mode, ...(next.branchPattern ? { branchPattern: next.branchPattern } : {}), ...(next.mode === 'worktree' && next.worktreeRoot ? { worktreeRoot: next.worktreeRoot } : {}) } }
    })

  const pickRoot = async (): Promise<void> => {
    try {
      const picked = await api.project.pickDirectory()
      if (picked) set({ ...workspace, worktreeRoot: picked })
    } catch (error) {
      toast.error('Could not open the folder picker', errorMessage(error))
    }
  }

  const preview = branchNameFor(workspace.branchPattern, { factory: factory.name, run: 'run_a1b2c3', item: 'issue-12' })

  return (
    <section className="card" aria-labelledby="workspace-heading">
      <h2 id="workspace-heading" className="design__heading">Where a run works</h2>
      <Segmented label="Where a run works" value={workspace.mode} options={MODES} onChange={(mode) => set({ ...workspace, mode })} />
      <p className="field__hint">{DESCRIPTION[workspace.mode]}</p>

      {workspace.mode !== 'folder' ? (
        <>
          {!projectPath ? (
            <div className="callout callout--warning" role="alert">
              <Icon name="alert" size={16} />
              <div className="callout__body">
                <div className="callout__title">Choose a project folder first</div>
                The branch is made in the project folder, which also has to be a git repository.
              </div>
            </div>
          ) : null}
          <Field
            label="Branch name"
            hint={
              <>
                Fixed tokens only: <code>{'{factory}'}</code>, <code>{'{item}'}</code> (issue-12 or pr-7), <code>{'{date}'}</code>, <code>{'{run}'}</code>. For example: <code>{preview}</code>
              </>
            }
          >
            {(id) => (
              <input
                id={id}
                className="input"
                value={workspace.branchPattern ?? ''}
                placeholder={DEFAULT_BRANCH_PATTERN}
                spellCheck={false}
                onChange={(e) => set({ ...workspace, branchPattern: e.target.value.trim() === '' ? undefined : e.target.value })}
              />
            )}
          </Field>
        </>
      ) : null}

      {workspace.mode === 'worktree' ? (
        <div className="field">
          <span className="field__label">Folder for the worktrees</span>
          {workspace.worktreeRoot ? (
            <div className="project-path">
              <Icon name="folder" />
              <code className="truncate" title={workspace.worktreeRoot}>{workspace.worktreeRoot}</code>
            </div>
          ) : (
            <p className="muted">No folder chosen yet. Each run makes a subfolder here, named after its branch.</p>
          )}
          <div className="row">
            <Button icon="folder" onClick={() => void pickRoot()}>{workspace.worktreeRoot ? 'Change folder…' : 'Choose folder…'}</Button>
            {workspace.worktreeRoot ? <Button variant="ghost" onClick={() => set({ ...workspace, worktreeRoot: undefined })}>Clear</Button> : null}
          </div>
          <p className="field__hint">This folder is not exported with the factory: it belongs to this computer.</p>
        </div>
      ) : null}
    </section>
  )
}
