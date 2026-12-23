import { useEffect, useState, type ReactNode } from 'react'
import { applyFactoryDefaults } from '@shared/factory-defaults-helpers'
import type { Factory, Project } from '@shared/domain'
import type { ProjectFlow } from '@shared/api'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Field, TextArea } from '@/components/Fields'
import { Icon, type IconName } from '@/components/Icon'
import { Modal } from '@/components/Modal'
import { SkeletonBlock } from '@/components/Skeleton'
import { rememberProject, useComposerSeed } from '@/features/home/homeProject'
import { blankFactory } from '@/lib/blankFactory'
import { errorMessage } from '@/lib/errors'
import { useAsync } from '@/lib/hooks'
import { navigate, parseHash, type FactoryTab } from '@/lib/router'
import { useCatalog } from '@/state/catalog'
import { hotStore } from '@/state/hot'
import { askFactoryIdentity } from '@/state/identity'
import { toast } from '@/state/toasts'
import { useTree } from '@/state/tree'
import { useUi } from '@/state/ui'
import { ChooseProjectStep } from './ChooseProjectStep'
import { IdentityDialog } from './IdentityDialog'
import './factories.css'

/** Said wherever a factory comes in from outside: what an import never brings with it. */
const IMPORT_NOTE = 'Commands ask first, and any schedule starts off.'

/** Opens a factory that was just created or imported, on its first tab. */
export function openFactory(factory: Factory, tab: FactoryTab = 'task'): void {
  useCatalog.getState().upsertFactory(factory)
  navigate({ page: 'factory', id: factory.id, tab })
}

/** What the dialog shows once the project is known: the ways to start, or one kind of import. */
type View = 'ways' | 'file' | 'text' | 'folder'

const useNewFactoryView = hotStore<{ view: View; set(view: View): void }>(import.meta.hot, 'newFactory.view', (set) => ({
  view: 'ways',
  set: (view) => set({ view })
}))

const openProjects = (): Project[] => useCatalog.getState().projects.data.filter((p) => p.archivedAt === undefined)

/**
 * Opens the one "New factory" dialog. Without a project it asks for one first: a factory never lands in whatever project was chosen the
 * last time (ADR-0046).
 */
export function openNewFactory({ projectId, view = 'ways' }: { projectId?: string; view?: View } = {}): void {
  const ui = useUi.getState()
  useNewFactoryView.getState().set(view)
  // Opening clears the project, so it is set after.
  ui.setNewFactoryOpen(true)
  ui.setNewFactoryProjectId(projectId ?? '')
}

function closeNewFactory(): void {
  useUi.getState().setNewFactoryOpen(false)
  useNewFactoryView.getState().set('ways')
}

/** An imported factory is named and described by the user now (the file's own name is the suggestion), like any new one. */
async function finishImport(imported: Factory): Promise<void> {
  // It exists from here on: the lists show it even when the next step fails.
  useCatalog.getState().upsertFactory(imported)
  const identity = await askFactoryIdentity({ name: imported.name, description: imported.description }, { projectId: imported.projectId, excludeId: imported.id })
  let named = imported
  if (identity && (identity.name !== imported.name || identity.description !== imported.description)) {
    try {
      named = await api.factories.save({ ...imported, ...identity })
    } catch (error) {
      toast.error('Could not rename', errorMessage(error))
    }
  }
  toast.success('Factory imported', `${named.name}. ${IMPORT_NOTE}`)
  openFactory(named)
}

async function importFile(projectId: string): Promise<void> {
  closeNewFactory()
  try {
    const imported = await api.factories.importFromFile(projectId)
    if (imported) await finishImport(imported)
  } catch (error) {
    toast.error('Import failed', errorMessage(error))
  }
}

async function createBlank(projectId: string): Promise<void> {
  closeNewFactory()
  const identity = await askFactoryIdentity({}, { projectId })
  if (!identity) return
  try {
    // The project decides the folder, the files and where a run works, so those defaults are left out.
    const settings = useCatalog.getState().settings.data
    const defaults = settings?.factoryDefaults
    const base = { ...blankFactory(identity), projectId }
    openFactory(await api.factories.save(applyFactoryDefaults(base, defaults ? { ...defaults, context: undefined, workspace: undefined } : undefined, settings?.savedPresets)))
  } catch (error) {
    toast.error('Could not create factory', errorMessage(error))
  }
}

/** Opens Home with this project chosen, to say what the factory should do (ADR-0082). */
function describe(projectId: string): void {
  closeNewFactory()
  rememberProject(projectId)
  // Home reads the remembered project when it opens; when it is already open it takes the project from here.
  if (parseHash(window.location.hash).page === 'home') useComposerSeed.getState().set({ task: '', projectId })
  navigate({ page: 'home' })
}

/** The template is chosen on the Templates page, which asks for the name when one is used. */
function chooseTemplate(projectId: string): void {
  closeNewFactory()
  useTree.getState().setTemplatesProject(projectId)
  navigate({ page: 'templates' })
}

export interface NewFactoryActions {
  fromFile(): Promise<void>
  fromText(): void
  fromProject(): void
}

const actions: NewFactoryActions = {
  fromFile: async () => {
    const projects = openProjects()
    const only = projects.length === 1 ? projects[0] : undefined
    if (only) await importFile(only.id)
    else openNewFactory({ view: 'file' })
  },
  fromText: () => openNewFactory({ view: 'text' }),
  fromProject: () => openNewFactory({ view: 'folder' })
}

/** Imports started from outside the dialog (the palette, the native menu). Each one asks for the project first. */
export function useNewFactoryActions(): NewFactoryActions {
  return actions
}

function Way({ icon, title, hint, lead, onSelect }: { icon: IconName; title: string; hint: string; lead?: boolean; onSelect(): void }) {
  return (
    <button type="button" className={`new-factory__way${lead ? ' new-factory__way--lead' : ''}`} onClick={onSelect} autoFocus={lead}>
      <Icon name={icon} size={16} />
      <span className="new-factory__text">
        <span className="new-factory__title">{title}</span>
        <span className="new-factory__hint">{hint}</span>
      </span>
      <Icon name="chevronRight" size={14} />
    </button>
  )
}

function Ways({ project }: { project: Project }) {
  const setView = useNewFactoryView((s) => s.set)
  return (
    <>
      <div className="new-factory__ways">
        <Way lead icon="sparkles" title="Describe it" hint="Say what it should do on Home. A model drafts the steps." onSelect={() => describe(project.id)} />
        <Way icon="grid" title="From a template" hint="Pick a ready-made factory and change what you want." onSelect={() => chooseTemplate(project.id)} />
        <Way icon="plus" title="From scratch" hint="Start empty and add the steps yourself." onSelect={() => void createBlank(project.id)} />
      </div>
      <section className="new-factory__import" aria-labelledby="new-factory-import">
        <h3 className="new-factory__label" id="new-factory-import">Import one you already have</h3>
        <div className="row row--wrap">
          <Button icon="file" onClick={() => void importFile(project.id)}>File…</Button>
          <Button icon="braces" onClick={() => setView('text')}>Pasted JSON</Button>
          <Button icon="folder" onClick={() => setView('folder')}>Project folder</Button>
        </div>
      </section>
    </>
  )
}

function ImportText({ project, onBack }: { project: Project; onBack(): void }) {
  const [json, setJson] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  const submit = async (): Promise<void> => {
    if (json.trim() === '' || busy) return
    setBusy(true)
    setError(undefined)
    try {
      const imported = await api.factories.importFromText(json, project.id)
      closeNewFactory()
      await finishImport(imported)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Field label="Exported factory (JSON)" hint={`Exports never hold keys or paths. ${IMPORT_NOTE}`} error={error}>
        {(id) => (
          <TextArea
            id={id}
            mono
            rows={12}
            autoFocus
            spellCheck={false}
            value={json}
            placeholder={'{ "format": "forgeloop.workflow", … }'}
            onChange={(e) => {
              setJson(e.target.value)
              setError(undefined)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                void submit()
              }
            }}
          />
        )}
      </Field>
      <div className="new-factory__footer">
        <Button variant="ghost" icon="chevronLeft" onClick={onBack}>Other ways to start</Button>
        <span className="spacer" />
        <Button variant="primary" loading={busy} disabled={json.trim() === ''} onClick={() => void submit()} shortcut="mod+enter">Import</Button>
      </div>
    </>
  )
}

/** Factories committed with the project (`.factory/flows`): see which files are valid, import one. */
function ImportFolder({ project, onBack }: { project: Project; onBack(): void }) {
  const { data: flows, error, loading, reload } = useAsync<ProjectFlow[]>(() => api.factories.listProjectFlows(project.path), [project.path])
  const [busy, setBusy] = useState<string>()
  const [problem, setProblem] = useState<string>()

  const importOne = async (flow: ProjectFlow): Promise<void> => {
    setBusy(flow.file)
    setProblem(undefined)
    try {
      const imported = await api.factories.importFromProject(project.path, flow.file)
      closeNewFactory()
      await finishImport(imported)
    } catch (e) {
      setProblem(errorMessage(e))
    } finally {
      setBusy(undefined)
    }
  }

  let body: ReactNode = null
  if (error) body = <ErrorState compact title="Could not read the folder" message={error} onRetry={reload} />
  else if (loading || !flows) body = <SkeletonBlock rows={3} label="Looking for factories" />
  else if (flows.length === 0)
    body = <EmptyState compact icon="folder" title="No factories in this folder" description="To add one, open a factory’s ⋯ menu and choose “Save in the project folder”." />
  else
    body = (
      <ul className="project-flows" aria-label="Factory files">
        {flows.map((flow) => (
          <li key={flow.file} className={`project-flow${flow.error ? ' project-flow--invalid' : ''}`}>
            <Icon name={flow.error ? 'errorCircle' : 'file'} size={16} />
            <div className="project-flow__text">
              <strong>{flow.name ?? flow.file.split('/').pop()}</strong>
              <code className="faint">{flow.file}</code>
              {flow.error ? <span className="project-flow__error">{flow.error}</span> : null}
            </div>
            <Button size="sm" loading={busy === flow.file} disabled={!!flow.error || (busy !== undefined && busy !== flow.file)} onClick={() => void importOne(flow)}>Import</Button>
          </li>
        ))}
      </ul>
    )

  return (
    <>
      <p className="muted">Factories saved in <code>.factory/flows</code> of this project. {IMPORT_NOTE}</p>
      {problem ? <p className="field__error" role="alert">{problem}</p> : null}
      {body}
      <div className="new-factory__footer">
        <Button variant="ghost" icon="chevronLeft" onClick={onBack}>Other ways to start</Button>
      </div>
    </>
  )
}

function NewFactoryDialog() {
  const open = useUi((s) => s.newFactoryOpen)
  const projectId = useUi((s) => s.newFactoryProjectId)
  const setProjectId = useUi((s) => s.setNewFactoryProjectId)
  const { view, set: setView } = useNewFactoryView()
  const all = useCatalog((s) => s.projects.data)
  // With a single project there is nothing to choose, unless the person asks to change it.
  const [choosing, setChoosing] = useState(false)
  useEffect(() => {
    if (!open) setChoosing(false)
  }, [open])
  const projects = all.filter((p) => p.archivedAt === undefined)
  const project = projects.find((p) => p.id === projectId) ?? (!choosing && projects.length === 1 ? projects[0] : undefined)
  const importing = view !== 'ways'

  const pick = (picked: Project): void => {
    if (view === 'file') return void importFile(picked.id)
    setProjectId(picked.id)
  }

  return (
    <Modal
      open={open}
      onClose={closeNewFactory}
      title={importing ? 'Import a factory' : 'New factory'}
      description={project ? undefined : projects.length > 0 ? 'Which project is it for? A factory stays in its project.' : 'A factory works in a project folder. Add yours to start.'}
      size={view === 'text' || view === 'folder' ? 'lg' : 'md'}
    >
      {project ? (
        <div className="new-factory">
          <p className="new-factory__project">
            <Icon name="folder" size={14} />
            <span className="muted">In</span>
            <strong className="truncate" title={project.path}>{project.name}</strong>
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setChoosing(true)
                setProjectId('')
              }}
            >
              Change project
            </button>
          </p>
          {view === 'text' ? (
            <ImportText project={project} onBack={() => setView('ways')} />
          ) : view === 'folder' ? (
            <ImportFolder key={project.id} project={project} onBack={() => setView('ways')} />
          ) : (
            <Ways project={project} />
          )}
        </div>
      ) : (
        <ChooseProjectStep onPick={pick} />
      )}
    </Modal>
  )
}

/** Global dialogs for creating and importing factories. Mount once. */
export function NewFactoryHost() {
  return (
    <>
      <NewFactoryDialog />
      <IdentityDialog />
    </>
  )
}
