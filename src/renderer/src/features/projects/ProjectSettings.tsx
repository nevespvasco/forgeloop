import { useEffect, useState } from 'react'
import type { AppRunConfig, Project, WorkspaceConfig } from '@shared/domain'
import { appPlatformsOf, appRunIssues } from '@shared/domain-helpers'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Checkbox } from '@/components/Checkbox'
import { ErrorState } from '@/components/EmptyState'
import { Field, Select, TextInput } from '@/components/Fields'
import { FilterList } from '@/components/FilterList'
import { SettingsBlock } from '@/components/SettingsList'
import { PatternList } from '@/features/factories/PatternList'
import { ProjectFolderPicker } from '@/features/factories/ProjectFolderPicker'
import { WorkspaceFields } from '@/features/factories/WorkspaceSection'
import { scrollToPart } from '@/features/factories/workspace/scrollToPart'
import { useAsync } from '@/lib/hooks'
import { useCatalog } from '@/state/catalog'
import { useProjectDrafts, type ProjectEdits } from './projectDraft'
import { RunAppEditor } from './RunAppEditor'

const NO_VAULTS: readonly { id: string; name: string }[] = []
/** What Run app starts from when the project's files suggest nothing. */
const BLANK_APP: AppRunConfig = { web: { command: '', url: 'http://localhost:3000', readyTimeoutSec: 60, keep: 'until-stopped', open: true, screenshot: false } }

interface Props {
  draft: Project
  set(patch: ProjectEdits): void
}

export function ProjectSettings({ draft, set }: Props) {
  const workspace: WorkspaceConfig = draft.workspace ?? { mode: 'folder' }
  const setWorkspace = (next: WorkspaceConfig): void =>
    set({
      workspace:
        next.mode === 'folder'
          ? undefined
          : { mode: next.mode, ...(next.branchPattern ? { branchPattern: next.branchPattern } : {}), ...(next.mode === 'worktree' && next.worktreeRoot ? { worktreeRoot: next.worktreeRoot } : {}) }
    })
  return (
    <div>
      <SettingsBlock title="Project">
        <Field label="Name" error={draft.name.trim() === '' ? 'The project needs a name.' : undefined}>
          {(id) => <TextInput id={id} value={draft.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} />}
        </Field>
        <div className="field">
          <span className="field__label">Folder</span>
          <ProjectFolderPicker value={draft.path} onChange={(path) => set({ path })} />
        </div>
      </SettingsBlock>
      <SettingsBlock title="Where a run works">
        <WorkspaceFields value={workspace} onChange={setWorkspace} projectPath={draft.path} factoryName={draft.name} />
      </SettingsBlock>
      <RunAppSettings draft={draft} set={set} />
      <Notes draft={draft} set={set} />
      <TemplateLinks draft={draft} set={set} />
    </div>
  )
}

/** How the project's app is started. Nothing is read from the folder until "Set up" is pressed. */
function RunAppSettings({ draft, set }: Props) {
  const [looking, setLooking] = useState(false)
  const show = useProjectDrafts((s) => s.showRunApp)
  useEffect(() => {
    if (!show) return
    scrollToPart('project-run-app')
    useProjectDrafts.setState({ showRunApp: false })
  }, [show])

  const setUp = async (): Promise<void> => {
    setLooking(true)
    const suggested = await api.appRun.suggest(draft.id).catch((): AppRunConfig => ({}))
    set({ runApp: appPlatformsOf(suggested).length > 0 ? suggested : BLANK_APP })
    setLooking(false)
  }

  const app = draft.runApp
  const issue = app ? Object.values(appRunIssues(app))[0] : undefined
  return (
    <SettingsBlock
      id="project-run-app"
      title="Run app"
      description="Adds a Run app button to this project and its factories. It starts what you set here."
      action={app ? <Button size="sm" variant="ghost" onClick={() => set({ runApp: undefined })}>Remove</Button> : undefined}
    >
      {app ? (
        <>
          <RunAppEditor app={app} projectPath={draft.path} tests={false} onChange={(runApp) => set({ runApp })} />
          {issue ? <p className="field__error" role="status">{issue}</p> : null}
        </>
      ) : (
        <div className="row"><Button icon="play" loading={looking} onClick={() => void setUp()}>Set up Run app</Button></div>
      )}
    </SettingsBlock>
  )
}

function Notes({ draft, set }: Props) {
  const vaults = useCatalog((s) => s.settings.data?.integrations.obsidian.vaults) ?? NO_VAULTS
  if (vaults.length === 0 && !draft.obsidianVaultId) return null
  return (
    <SettingsBlock title="Notes">
      <Field label="Obsidian vault" hint="Where this project reads notes from and saves results to.">
        {(id) => (
          <Select id={id} value={draft.obsidianVaultId ?? ''} onChange={(e) => set({ obsidianVaultId: e.target.value === '' ? undefined : e.target.value })}>
            <option value="">None</option>
            {draft.obsidianVaultId && !vaults.some((v) => v.id === draft.obsidianVaultId) ? <option value={draft.obsidianVaultId}>{draft.obsidianVaultId} (removed)</option> : null}
            {vaults.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
          </Select>
        )}
      </Field>
      {draft.obsidianVaultId ? (
        <div className="field">
          <PatternList
            label="Notes the model may read"
            patterns={draft.obsidianContext?.include ?? []}
            placeholder="Reference/Style guide.md, Projects/**/*.md"
            multi
            emptyHint="None yet. Add notes, folders or patterns, relative to the vault."
            onChange={(include) => set({ obsidianContext: { maxBytes: draft.obsidianContext?.maxBytes ?? 60_000, include } })}
          />
          <p className="field__hint">Used where a prompt says {'{{vault}}'}. Hidden folders and credential files are never included.</p>
        </div>
      ) : null}
    </SettingsBlock>
  )
}

/** Which templates suit this project: only suggests, every template still works here. */
function TemplateLinks({ draft, set }: Props) {
  const { data, error, loading, reload } = useAsync(() => api.templates.list(), [])
  const linked = new Set(draft.templateIds)
  const toggle = (id: string): void => set({ templateIds: linked.has(id) ? draft.templateIds.filter((t) => t !== id) : [...draft.templateIds, id] })
  return (
    <SettingsBlock title="Suggested templates" description="Ticked ones are offered on this project’s Factories tab.">
      {error ? (
        <ErrorState compact title="Could not load templates" message={error} onRetry={reload} />
      ) : loading && !data ? (
        <p className="muted" role="status">Loading templates…</p>
      ) : (
        <FilterList
          items={data ?? []}
          getKey={(t) => t.id}
          getText={(t) => `${t.name} ${t.description ?? ''}`}
          isSelected={(t) => linked.has(t.id)}
          label="Templates"
          noun="template"
          renderItem={(t) => (
            <label className="project-templates__item">
              <Checkbox checked={linked.has(t.id)} onChange={() => toggle(t.id)} />
              <span className="truncate">{t.name}</span>
              {t.custom ? <span className="faint">yours</span> : null}
            </label>
          )}
        />
      )}
    </SettingsBlock>
  )
}
