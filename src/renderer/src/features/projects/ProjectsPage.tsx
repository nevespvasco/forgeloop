import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Project, WorkspaceConfig } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Field, NumberField, Switch } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { Link } from '@/components/Link'
import { PageHeader } from '@/components/PageHeader'
import { SkeletonCards } from '@/components/Skeleton'
import { ContextInspector } from '@/features/factories/ContextInspector'
import { DefaultIgnores } from '@/features/factories/DefaultIgnores'
import { GitPanel } from '@/features/factories/GitPanel'
import { PatternList } from '@/features/factories/PatternList'
import { ProjectFiles } from '@/features/factories/ProjectFiles'
import { ProjectFolderPicker } from '@/features/factories/ProjectFolderPicker'
import { WorkspaceFields } from '@/features/factories/WorkspaceSection'
import { errorMessage } from '@/lib/errors'
import { formatBytes, pluralize } from '@/lib/format'
import { useAsync, useDocumentTitle } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { useCatalog } from '@/state/catalog'
import { toast } from '@/state/toasts'
import { addProjectFromFolder, deleteProject, newFactoryFromTemplateInProject, newFactoryInProject } from './projectActions'
import './projects.css'

const same = (a: Project, b: Project): boolean => JSON.stringify(a) === JSON.stringify(b)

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
        <ul className="project-templates">
          {(data ?? []).map((t) => (
            <li key={t.id}>
              <label className="project-templates__item">
                <input type="checkbox" checked={linked.has(t.id)} onChange={() => toggle(t.id)} />
                <span className="truncate">{t.name}</span>
                {t.custom ? <span className="faint">yours</span> : null}
              </label>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function ProjectEditor({ project }: { project: Project }) {
  const [draft, setDraft] = useState(project)
  const [saving, setSaving] = useState(false)
  const factories = useCatalog((s) => s.factories.data)
  const using = useMemo(() => factories.filter((f) => f.projectId === project.id), [factories, project.id])
  const { data: templates } = useAsync(() => api.templates.list(), [])

  // Another tab of the page (or a save) changed the stored project: start from it again.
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

  return (
    <div className="project-editor stack">
      <div className="project-editor__bar">
        <h2 className="project-editor__title truncate">{project.name}</h2>
        <div className="row">
          <Button variant="primary" icon="plus" onClick={() => void newFactoryInProject(project)}>New factory here</Button>
          <Button variant="ghost" disabled={!dirty || saving} onClick={() => setDraft(project)}>Revert</Button>
          <Button variant="primary" disabled={!dirty} loading={saving} onClick={() => void save()}>Save project</Button>
        </div>
      </div>
      {dirty ? (
        <p className="muted" role="status">
          Unsaved changes. {using.length > 0 ? `${pluralize(using.length, 'factory', 'factories')} in this project will see them once you save.` : null}
        </p>
      ) : null}

      {suggested.length > 0 ? (
        <section className="card" aria-labelledby="project-start-heading">
          <h3 id="project-start-heading" className="design__heading">Start from a template</h3>
          <div className="row row--wrap">
            {suggested.map((t) => (
              <Button key={t.id} icon="grid" onClick={() => void newFactoryFromTemplateInProject(t.id, project)}>{t.name}</Button>
            ))}
          </div>
        </section>
      ) : null}

      <section className="card" aria-labelledby="project-details-heading">
        <h3 id="project-details-heading" className="design__heading">Project</h3>
        <Field label="Name">
          {(id) => <input id={id} className="input" value={draft.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} />}
        </Field>
        <ProjectFolderPicker value={draft.path} onChange={(path) => path && set({ path })} manage={false} />
        <p className="field__hint">Factories in this project work in this folder. Changing it moves all of them.</p>
      </section>

      <section className="card" aria-labelledby="project-files-heading">
        <h3 id="project-files-heading" className="design__heading">Files the model sees</h3>
        <p className="muted">Every factory in this project reads these files. They are set here and nowhere else.</p>
        <PatternList multi label="Include" patterns={draft.context.include} placeholder="src/**/*.ts, README.md, docs" onChange={(include) => setContext({ include })} />
        <PatternList multi label="Exclude" patterns={draft.context.exclude} placeholder="**/*.test.ts, dist" onChange={(exclude) => setContext({ exclude })} />
        <DefaultIgnores disabled={draft.context.disabledDefaults ?? []} onChange={(disabledDefaults) => setContext({ disabledDefaults })} />
        <Field label="Size limit (bytes)" hint={`Currently ${formatBytes(draft.context.maxBytes)}. Larger limits cost more tokens.`}>
          {(id) => <NumberField id={id} min={1024} max={2_000_000} step={1024} value={draft.context.maxBytes} onCommit={(maxBytes) => setContext({ maxBytes })} />}
        </Field>
        <Switch checked={draft.context.includeTree} onChange={(includeTree) => setContext({ includeTree })} label="Include directory tree" description="Adds a folder overview before the file contents." />
      </section>

      <section className="card" aria-labelledby="project-workspace-heading">
        <h3 id="project-workspace-heading" className="design__heading">Where a run works</h3>
        <WorkspaceFields value={workspace} onChange={setWorkspace} projectPath={draft.path} factoryName={project.name} />
      </section>

      <GitPanel projectPath={draft.path} revision={revision} onChanged={refresh} />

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

      <TemplateLinks project={draft} onChange={(templateIds) => set({ templateIds })} />

      <section className="card" aria-labelledby="project-factories-heading">
        <h3 id="project-factories-heading" className="design__heading">Factories in this project</h3>
        {using.length === 0 ? (
          <p className="muted">None yet. Use <strong>New factory here</strong>.</p>
        ) : (
          <ul className="project-factories">
            {using.map((f) => (
              <li key={f.id}>
                <Link to={{ page: 'factory', id: f.id, tab: 'task' }} className="project-factories__link">
                  <Icon name="layers" size={16} />
                  <span className="truncate">{f.name}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="row">
        <Button variant="danger" icon="trash" onClick={() => void deleteProject(project, using.length).then((gone) => gone && navigate({ page: 'projects' }))}>Delete project</Button>
      </div>
    </div>
  )
}

export function ProjectsPage({ id }: { id?: string }) {
  useDocumentTitle('Projects · Forgeloop')
  const slice = useCatalog((s) => s.projects)
  const loadProjects = useCatalog((s) => s.loadProjects)
  // Archived projects are restored or deleted from Archived in the sidebar.
  const projects = useMemo(() => slice.data.filter((p) => p.archivedAt === undefined), [slice.data])
  const selected = projects.find((p) => p.id === id)

  // With no project chosen, the first one opens, so the page is never half empty.
  useEffect(() => {
    if (!id && projects[0]) navigate({ page: 'projects', id: projects[0].id }, { replace: true })
  }, [id, projects])

  const add = async (): Promise<void> => {
    const project = await addProjectFromFolder()
    if (project) navigate({ page: 'projects', id: project.id })
  }

  return (
    <div className="page">
      <PageHeader
        title="Projects"
        subtitle="A folder with the settings that belong to it. Factories in a project use them, and can still change anything for themselves."
        actions={<Button variant="primary" icon="plus" onClick={() => void add()}>Add project…</Button>}
      />
      <div className="page__inner">
        {slice.state === 'error' ? (
          <ErrorState title="Could not load projects" message={slice.error ?? 'Unknown error'} onRetry={() => void loadProjects()} />
        ) : slice.state !== 'ready' && projects.length === 0 ? (
          <SkeletonCards label="Loading projects" />
        ) : projects.length === 0 ? (
          <EmptyState icon="folder" title="No projects yet" description="Add the folders you work in once, set what the model should see, and pick one when you create a factory.">
            <Button variant="primary" icon="plus" onClick={() => void add()}>Add project…</Button>
          </EmptyState>
        ) : (
          <div className="projects-layout">
            <nav aria-label="Projects" className="projects-list">
              <ul>
                {projects.map((p) => (
                  <li key={p.id}>
                    <Link to={{ page: 'projects', id: p.id }} className={`projects-list__item${p.id === id ? ' is-active' : ''}`} aria-current={p.id === id ? 'page' : undefined}>
                      <Icon name="folder" size={16} />
                      <span className="projects-list__text">
                        <span className="truncate">{p.name}</span>
                        <span className="faint truncate" title={p.path}>{p.path}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
            {selected ? (
              <ProjectEditor key={selected.id} project={selected} />
            ) : (
              <EmptyState icon="folder" title="That project is gone" description="Choose another one from the list." />
            )}
          </div>
        )}
      </div>
    </div>
  )
}
