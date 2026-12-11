import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Project, WorkspaceConfig } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Field, NumberField, Switch } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { FilterList } from '@/components/FilterList'
import { Link } from '@/components/Link'
import { Menu } from '@/components/Menu'
import { Tabs, tabPanelProps, type TabItem } from '@/components/Tabs'
import { ContextInspector } from '@/features/factories/ContextInspector'
import { DefaultIgnores } from '@/features/factories/DefaultIgnores'
import { GitPanel } from '@/features/factories/GitPanel'
import { PatternList } from '@/features/factories/PatternList'
import { StandardExcludes } from '@/features/factories/StandardExcludes'
import { ProjectFiles } from '@/features/factories/ProjectFiles'
import { ProjectFolderPicker } from '@/features/factories/ProjectFolderPicker'
import { WorkspaceFields } from '@/features/factories/WorkspaceSection'
import { errorMessage } from '@/lib/errors'
import { formatBytes, pluralize } from '@/lib/format'
import { useAsync, useDocumentTitle } from '@/lib/hooks'
import { useBusy } from '@/lib/useBusy'
import { navigate, type ProjectTab } from '@/lib/router'
import { useCatalog } from '@/state/catalog'
import { toast } from '@/state/toasts'
import { cleanUpRuns } from '@/features/factories/factoryActions'
import { archiveProject, deleteProject, newFactoryFromTemplateInProject, newFactoryInProject } from './projectActions'
import { AutopilotPanel } from './AutopilotPanel'
import { RunAppButton } from './RunAppButton'
import '@/features/factories/factories.css'
import './projects.css'

/** Templates shown as quick-start buttons before the rest fold into “+N more”. */
const START_LIMIT = 6

const same = (a: Project, b: Project): boolean => JSON.stringify(a) === JSON.stringify(b)

const TABS: readonly TabItem<ProjectTab>[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'files', label: 'Files' },
  { id: 'workspace', label: 'Where it runs' },
  { id: 'git', label: 'Git' }
]

/** Which templates suit this project: only orders and suggests, every template still works here. */
function TemplateLinks({ project, onChange }: { project: Project; onChange(templateIds: string[]): void }) {
  const { data, error, loading, reload } = useAsync(() => api.templates.list(), [])
  const linked = new Set(project.templateIds)
  const toggle = (id: string): void => onChange(linked.has(id) ? project.templateIds.filter((t) => t !== id) : [...project.templateIds, id])
  return (
    <section className="card" aria-labelledby="project-templates-heading">
      <h3 id="project-templates-heading" className="design__heading">Templates for this project</h3>
      <p className="muted">Ticked templates are offered first when you start a factory here. Every other template still works in this project.</p>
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
              <input type="checkbox" checked={linked.has(t.id)} onChange={() => toggle(t.id)} />
              <span className="truncate">{t.name}</span>
              {t.custom ? <span className="faint">yours</span> : null}
            </label>
          )}
        />
      )}
    </section>
  )
}


export function ProjectWorkspace({ project, tab }: { project: Project; tab: ProjectTab }) {
  useDocumentTitle(`${project.name} · Forgeloop`)
  const [draft, setDraft] = useState(project)
  const [saving, setSaving] = useState(false)
  const [showAllStarts, setShowAllStarts] = useState(false)
  const quickStart = useBusy()
  const factories = useCatalog((s) => s.factories.data)
  const using = useMemo(() => factories.filter((f) => f.projectId === project.id && f.archivedAt === undefined), [factories, project.id])
  const { data: templates } = useAsync(() => api.templates.list(), [])

  // A save (or another window) changed the stored project: start from it again.
  useEffect(() => setDraft(project), [project])

  // Files change on disk while the page is open: the refresh button and coming back to the window re-read them.
  const [revision, setRevision] = useState(0)
  const refresh = useCallback((): void => setRevision((n) => n + 1), [])
  useEffect(() => {
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [refresh])

  const dirty = !same(draft, project)
  const set = (patch: Partial<Project>): void => setDraft((d) => ({ ...d, ...patch }))
  const setContext = (patch: Partial<Project['context']>): void => setDraft((d) => ({ ...d, context: { ...d.context, ...patch } }))
  const workspace: WorkspaceConfig = draft.workspace ?? { mode: 'folder' }
  const setWorkspace = (next: WorkspaceConfig): void =>
    set({
      workspace:
        next.mode === 'folder'
          ? undefined
          : { mode: next.mode, ...(next.branchPattern ? { branchPattern: next.branchPattern } : {}), ...(next.mode === 'worktree' && next.worktreeRoot ? { worktreeRoot: next.worktreeRoot } : {}) }
    })

  const save = async (): Promise<void> => {
    if (draft.name.trim() === '') {
      toast.error('A project needs a name')
      return
    }
    setSaving(true)
    try {
      const saved = await api.projects.save({ ...draft, name: draft.name.trim() })
      useCatalog.getState().upsertProject(saved)
      // Factories in the project see the new values: read them again.
      void useCatalog.getState().loadFactories()
      toast.success('Project saved', saved.name)
    } catch (error) {
      toast.error('Could not save the project', errorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  const suggested = (templates ?? []).filter((t) => project.templateIds.includes(t.id))
  const go = (next: ProjectTab): void => navigate({ page: 'projects', id: project.id, tab: next })

  return (
    <div className="page page--fill workspace">
      <header className="workspace__header">
        <div className="workspace__title-row">
          <nav className="workspace__crumbs" aria-label="Breadcrumb">
            <Link to={{ page: 'projects' }} className="workspace__back">Projects</Link>
            <span className="workspace__sep" aria-hidden="true">/</span>
          </nav>
          <h1 className="workspace__title truncate">{project.name}</h1>
          <span
            className={`save-indicator save-indicator--${dirty ? 'dirty' : 'saved'}`}
            role="status"
            aria-live="polite"
            title={dirty && using.length > 0 ? `${pluralize(using.length, 'factory', 'factories')} will see the changes once you save` : undefined}
          >
            {dirty ? 'Unsaved changes' : null}
          </span>
          <span className="spacer" />
          <RunAppButton project={project} />
          <Button size="sm" icon="plus" onClick={() => void newFactoryInProject(project)}>New factory here</Button>
          <Button size="sm" variant="ghost" disabled={!dirty || saving} onClick={() => setDraft(project)}>Revert</Button>
          <Button size="sm" variant="primary" disabled={!dirty} loading={saving} onClick={() => void save()}>Save project</Button>
          <Menu
            iconOnly
            size="sm"
            align="end"
            label="Project actions"
            items={[
              { id: 'runs', label: 'Clean up runs…', icon: 'history', onSelect: () => cleanUpRuns({ projectId: project.id }) },
              { id: 'archive', label: 'Archive', icon: 'archive', separated: true, onSelect: () => void archiveProject(project, true).then((done) => done && navigate({ page: 'projects' })) },
              { id: 'delete', label: 'Delete…', icon: 'trash', danger: true, separated: true, onSelect: () => void deleteProject(project, using.length).then((gone) => gone && navigate({ page: 'projects' })) }
            ]}
          />
        </div>
        <Tabs label="Project sections" idPrefix="project" tabs={TABS} value={tab} onChange={go} />
      </header>
      <div className="workspace__panel" {...tabPanelProps('project', tab)}>
        <div className="tab-scroll" key={tab}>
          <div className="setup-tab">
            {tab === 'overview' ? (
              <>
                <section className="card" aria-labelledby="project-details-heading">
                  <h3 id="project-details-heading" className="design__heading">Project</h3>
                  <Field label="Name">
                    {(id) => <input id={id} className="input" value={draft.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} />}
                  </Field>
                  <ProjectFolderPicker value={draft.path} onChange={(path) => path && set({ path })} manage={false} />
                  <p className="field__hint">Factories in this project work in this folder. Changing it moves all of them.</p>
                </section>

                {suggested.length > 0 ? (
                  <section className="card" aria-labelledby="project-start-heading">
                    <h3 id="project-start-heading" className="design__heading">Start from a template</h3>
                    <div className="row row--wrap">
                      {(showAllStarts ? suggested : suggested.slice(0, START_LIMIT)).map((t) => (
                        <Button key={t.id} icon="grid" loading={quickStart.busy === t.id} onClick={() => void quickStart.run(t.id, () => newFactoryFromTemplateInProject(t.id, project))}>{t.name}</Button>
                      ))}
                      {suggested.length > START_LIMIT ? (
                        <button type="button" className="link-button" aria-expanded={showAllStarts} onClick={() => setShowAllStarts((v) => !v)}>
                          {showAllStarts ? 'Show fewer' : `+${suggested.length - START_LIMIT} more`}
                        </button>
                      ) : null}
                    </div>
                  </section>
                ) : null}

                <section className="card" aria-labelledby="project-factories-heading">
                  <h3 id="project-factories-heading" className="design__heading">Factories in this project</h3>
                  {using.length === 0 ? (
                    <p className="muted">None yet. Use <strong>New factory here</strong>.</p>
                  ) : (
                    <FilterList
                      items={using}
                      getKey={(f) => f.id}
                      getText={(f) => f.name}
                      label="Factories in this project"
                      noun="factory"
                      nounPlural="factories"
                      renderItem={(f) => (
                        <Link to={{ page: 'factory', id: f.id, tab: 'task' }} className="project-factories__link">
                          <Icon name="layers" size={16} />
                          <span className="truncate">{f.name}</span>
                        </Link>
                      )}
                    />
                  )}
                </section>

                <TemplateLinks project={draft} onChange={(templateIds) => set({ templateIds })} />
              </>
            ) : null}

            {tab === 'files' ? (
              <>
                <section className="card" aria-labelledby="project-files-heading">
                  <h3 id="project-files-heading" className="design__heading">Files the model sees</h3>
                  <p className="muted">Every factory in this project reads these files. They are set here and nowhere else.</p>
                  <PatternList multi label="Include" patterns={draft.context.include} placeholder="src/**/*.ts, README.md, docs" onChange={(include) => setContext({ include })} />
                  <PatternList multi label="Exclude" patterns={draft.context.exclude} placeholder="**/*.test.ts, dist" onChange={(exclude) => setContext({ exclude })} />
                  <StandardExcludes exclude={draft.context.exclude} onChange={(exclude) => setContext({ exclude })} />
                  <DefaultIgnores disabled={draft.context.disabledDefaults ?? []} onChange={(disabledDefaults) => setContext({ disabledDefaults })} />
                  <Field label="Size limit (bytes)" hint={`Currently ${formatBytes(draft.context.maxBytes)}. Larger limits cost more tokens.`}>
                    {(id) => <NumberField id={id} min={1024} max={2_000_000} step={1024} value={draft.context.maxBytes} onCommit={(maxBytes) => setContext({ maxBytes })} />}
                  </Field>
                  <Switch checked={draft.context.includeTree} onChange={(includeTree) => setContext({ includeTree })} label="Include directory tree" description="Adds a folder overview before the file contents." />
                </section>

                <section className="card" aria-labelledby="project-tree-heading">
                  <h3 id="project-tree-heading" className="design__heading">Project files</h3>
                  <p className="muted">Click a file or folder to add it to, or remove it from, the include list. Search covers the whole folder.</p>
                  <ProjectFiles
                    projectPath={draft.path}
                    context={{ ...draft.context, projectPath: draft.path }}
                    revision={revision}
                    onRefresh={refresh}
                    onToggleInclude={(path) => setContext({ include: draft.context.include.includes(path) ? draft.context.include.filter((p) => p !== path) : [...draft.context.include, path] })}
                    onChange={(patch) => {
                      const { projectPath: _folder, ...rest } = patch
                      setContext(rest)
                    }}
                  />
                </section>

                <section className="card" aria-labelledby="project-inspector-heading">
                  <h3 id="project-inspector-heading" className="design__heading">Context inspector</h3>
                  <ContextInspector projectPath={draft.path} context={{ ...draft.context, projectPath: draft.path }} revision={revision} />
                </section>
              </>
            ) : null}

            {tab === 'workspace' ? (
              <section className="card" aria-labelledby="project-autopilot-heading">
                <h3 id="project-autopilot-heading" className="design__heading">Autopilot</h3>
                <AutopilotPanel project={project} factories={factories} />
              </section>
            ) : null}

            {tab === 'workspace' ? (
              <section className="card" aria-labelledby="project-workspace-heading">
                <h3 id="project-workspace-heading" className="design__heading">Where a run works</h3>
                <WorkspaceFields value={workspace} onChange={setWorkspace} projectPath={draft.path} factoryName={project.name} />
              </section>
            ) : null}

            {tab === 'git' ? <GitPanel projectPath={draft.path} revision={revision} onChanged={refresh} /> : null}
          </div>
        </div>
      </div>
    </div>
  )
}

export function MissingProject() {
  return (
    <div className="page">
      <EmptyState icon="folder" title="That project is gone" description="It may have been deleted.">
        <Button variant="primary" onClick={() => navigate({ page: 'projects' })}>Back to projects</Button>
      </EmptyState>
    </div>
  )
}
