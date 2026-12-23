import type { WorkspaceConfig } from '@shared/domain'
import { DEFAULT_BRANCH_PATTERN, branchNameFor } from '@shared/workspace-helpers'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Field, TextInput } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { errorMessage } from '@/lib/errors'
import { toast } from '@/state/toasts'
import { Callout } from '@/components/Callout'
import { ChoiceCards, type Choice } from './steps/ChoiceCards'
import './steps/steps.css'

type Mode = WorkspaceConfig['mode']

const MODES: readonly Choice<Mode>[] = [
  { value: 'folder', label: 'In the project folder', description: 'On whatever branch it is on. Choose this when a step makes its own branch.' },
  { value: 'branch', label: 'On a new branch', description: 'Each run switches the project folder to a new branch. Commit or stash your own changes first.' },
  { value: 'worktree', label: 'In a separate copy', description: 'Each run gets its own copy on a new branch (a git worktree). Your folder and its changes are never touched.' }
]

/** The choices of "where a run works", without a frame: used by a project's Settings. */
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
      <ChoiceCards label="Where a run works" value={workspace.mode} options={MODES} onChange={(mode) => set({ ...workspace, mode })} />
      {workspace.mode !== 'folder' ? (
        <>
          {!projectPath ? (
            <Callout tone="warning" role="alert" icon={<Icon name="alert" size={16} />} title="Choose a project folder first">
              The branch is made in the project folder, which also has to be a git repository.
            </Callout>
          ) : null}
          <Field
            label="Branch name"
            hint={`For example: ${preview}`}
            info="You can use {factory}, {item} (issue-12 or pr-7), {date} and {run}."
          >
            {(id) => (
              <TextInput
                id={id}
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
          <span className="field__label">Folder for the copies</span>
          {workspace.worktreeRoot ? (
            <div className="project-path">
              <Icon name="folder" />
              <code className="truncate" title={workspace.worktreeRoot}>{workspace.worktreeRoot}</code>
            </div>
          ) : (
            <p className="muted">None chosen yet. Each run makes a subfolder in it, named after its branch.</p>
          )}
          <div className="row">
            <Button icon="folder" onClick={() => void pickRoot()}>{workspace.worktreeRoot ? 'Change folder…' : 'Choose folder…'}</Button>
            {workspace.worktreeRoot ? <Button variant="ghost" onClick={() => set({ ...workspace, worktreeRoot: undefined })}>Clear</Button> : null}
          </div>
        </div>
      ) : null}
    </>
  )
}
