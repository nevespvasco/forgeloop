import type { WorkspaceConfig } from '@shared/domain'
import { DEFAULT_BRANCH_PATTERN, branchNameFor } from '@shared/workspace-helpers'
import { api } from '@/api'
import { PathLabel } from '@/components/Bits'
import { Button } from '@/components/Button'
import { EmptyState } from '@/components/EmptyState'
import { Field, FieldGroup, Segmented } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { errorMessage } from '@/lib/errors'
import { toast } from '@/state/toasts'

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

/** The choices of "where a run works", without a frame: used by the factory card below and by Settings → New factories. */
export function WorkspaceFields({ value, onChange, projectPath, factoryName }: { value: WorkspaceConfig; onChange(next: WorkspaceConfig): void; projectPath?: string; factoryName: string }) {
  const workspace = value

  const pickRoot = async (): Promise<void> => {
    try {
      const picked = await api.project.pickDirectory()
      if (picked) onChange({ ...workspace, worktreeRoot: picked })
    } catch (error) {
      toast.error('Could not open the folder picker', errorMessage(error))
    }
  }

  const preview = branchNameFor(workspace.branchPattern, { factory: factoryName, run: 'run_a1b2c3', item: 'issue-12' })
  const set = onChange

  return (
    <>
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
            hint={`Fixed tokens only: {factory}, {item} (issue-12 or pr-7), {date}, {run}. For example: ${preview}`}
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
        <FieldGroup legend="Folder for the worktrees">
          {workspace.worktreeRoot ? (
            <div className="project-path">
              <PathLabel path={workspace.worktreeRoot} />
            </div>
          ) : (
            <EmptyState inline title="No folder chosen yet." description="Each run makes a subfolder here, named after its branch." />
          )}
          <div className="row">
            <Button icon="folder" onClick={() => void pickRoot()}>{workspace.worktreeRoot ? 'Change folder…' : 'Choose folder…'}</Button>
            {workspace.worktreeRoot ? <Button variant="ghost" onClick={() => set({ ...workspace, worktreeRoot: undefined })}>Clear</Button> : null}
          </div>
          <p className="field__hint">This folder is not exported with the factory: it belongs to this computer.</p>
        </FieldGroup>
      ) : null}
    </>
  )
}
