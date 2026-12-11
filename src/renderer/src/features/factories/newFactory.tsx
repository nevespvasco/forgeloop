import { useRef, useState } from 'react'
import { newId } from '@shared/domain-helpers'
import { applyFactoryDefaults } from '@shared/factory-defaults-helpers'
import type { Factory } from '@shared/domain'
import type { ProjectFlow } from '@shared/api'
import { api } from '@/api'
import { PathLabel } from '@/components/Bits'
import { Button } from '@/components/Button'
import { EmptyState } from '@/components/EmptyState'
import { Field } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { ListRow } from '@/components/ListRow'
import { MetaRow } from '@/components/MetaRow'
import { Modal } from '@/components/Modal'
import { SectionHeading } from '@/components/SectionHeading'
import { SkeletonBlock } from '@/components/Skeleton'
import type { MenuItem } from '@/components/Menu'
import { errorMessage } from '@/lib/errors'
import { navigate, type FactoryTab } from '@/lib/router'
import { useCatalog } from '@/state/catalog'
import { toast } from '@/state/toasts'
import { useTree } from '@/state/tree'
import { useUi } from '@/state/ui'
import { ChooseProjectStep } from './ChooseProjectStep'
import { askFactoryIdentity, type FactoryIdentity } from '@/state/identity'
import { IdentityDialog } from './IdentityDialog'
import { rememberProject } from '@/features/home/homeProject'
import './factories.css'

export function blankFactory(identity: Partial<FactoryIdentity> = {}): Factory {
  const now = Date.now()
  return {
    id: newId('factory'),
    name: identity.name ?? 'New factory',
    description: identity.description ?? '',
    inputHint: 'Describe the task…',
    context: { include: [], exclude: [], maxBytes: 60_000, includeTree: true },
    // A new factory starts empty: the steps come from "Set up with AI" or are added by hand.
    steps: [],
    createdAt: now,
    updatedAt: now,
    pinned: false
  }
}

/** Opens a factory that was just created or imported, on its first tab, with the short note about following the tabs. */
export function openFactory(factory: Factory, tab: FactoryTab = 'task'): void {
  useCatalog.getState().upsertFactory(factory)
  useUi.getState().setGuideFor(factory.id)
  navigate({ page: 'factory', id: factory.id, tab })
}

/** An imported factory is named and described by the user now (the file's own name is the suggestion), like any new one. */
async function nameImported(imported: Factory): Promise<Factory> {
  const identity = await askFactoryIdentity({ name: imported.name, description: imported.description }, { projectId: imported.projectId, excludeId: imported.id })
  if (!identity || (identity.name === imported.name && identity.description === imported.description)) return imported
  return api.factories.save({ ...imported, ...identity })
}

export interface NewFactoryActions {
  /** Opens Home with the project chosen here, to say what the factory should do (ADR-0082). */
  describe(): void
  start(): Promise<void>
  fromTemplate(): Promise<void>
  fromFile(): Promise<void>
  fromText(): void
  fromProject(): void
}

export function useNewFactoryActions(): NewFactoryActions {
  const setImportTextOpen = useUi((s) => s.setImportTextOpen)
  const setNewFactoryOpen = useUi((s) => s.setNewFactoryOpen)
  const setProjectFlowsOpen = useUi((s) => s.setProjectFlowsOpen)
  return {
    describe: () => {
      setNewFactoryOpen(false)
      const projectId = useUi.getState().newFactoryProjectId
      if (projectId) rememberProject(projectId)
      navigate({ page: 'home' })
    },
    start: async () => {
      setNewFactoryOpen(false)
      const projectId = useUi.getState().newFactoryProjectId
      const identity = await askFactoryIdentity({}, { projectId })
      if (!identity) return
      try {
        // The project decides the folder, the files and where a run works, so those defaults are left out.
        const defaults = useCatalog.getState().settings.data?.factoryDefaults
        const base = { ...blankFactory(identity), projectId }
        openFactory(await api.factories.save(applyFactoryDefaults(base, defaults ? { ...defaults, context: undefined, workspace: undefined } : undefined, useCatalog.getState().settings.data?.savedPresets)))
      } catch (error) {
        toast.error('Could not create factory', errorMessage(error))
      }
    },
    fromTemplate: async () => {
      setNewFactoryOpen(false)
      // The template is chosen on the Templates page, which asks for the name when one is used.
      useTree.getState().setTemplatesProject(useUi.getState().newFactoryProjectId || null)
      navigate({ page: 'templates' })
    },
    fromFile: async () => {
      setNewFactoryOpen(false)
      try {
        const imported = await api.factories.importFromFile(useUi.getState().newFactoryProjectId)
        if (!imported) return
        const named = await nameImported(imported)
        toast.success('Factory imported', named.name)
        openFactory(named)
      } catch (error) {
        toast.error('Import failed', errorMessage(error))
      }
    },
    fromText: () => {
      setNewFactoryOpen(false)
      setImportTextOpen(true)
    },
    fromProject: () => {
      setNewFactoryOpen(false)
      setProjectFlowsOpen(true)
    }
  }
}

export function newFactoryMenuItems(actions: NewFactoryActions): MenuItem[] {
  return [
    { id: 'describe', label: 'Describe it', icon: 'sparkles', onSelect: actions.describe },
    { id: 'new', label: 'Start a new factory', icon: 'plus', onSelect: () => void actions.start() },
    { id: 'template', label: 'From template…', icon: 'grid', separated: true, onSelect: () => void actions.fromTemplate() },
    { id: 'file', label: 'Import file…', icon: 'upload', separated: true, onSelect: () => void actions.fromFile() },
    { id: 'text', label: 'Paste JSON…', icon: 'braces', onSelect: actions.fromText },
    { id: 'project', label: 'From project folder…', icon: 'folder', onSelect: actions.fromProject }
  ]
}

function ImportTextDialog() {
  const open = useUi((s) => s.importTextOpen)
  const setOpen = useUi((s) => s.setImportTextOpen)
  const [json, setJson] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const textRef = useRef<HTMLTextAreaElement>(null)

  const close = (): void => {
    setOpen(false)
    setError(undefined)
  }

  const submit = async (): Promise<void> => {
    setBusy(true)
    setError(undefined)
    try {
      const imported = await api.factories.importFromText(json, useUi.getState().newFactoryProjectId)
      setJson('')
      close()
      const named = await nameImported(imported)
      toast.success('Factory imported', named.name)
      openFactory(named)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={close}
      title="Import factory"
      description="Paste an exported factory. Exports never hold keys or paths."
      size="lg"
      initialFocus={textRef}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={json.trim() === ''} onClick={() => void submit()} shortcut="mod+enter">
            Import
          </Button>
        </>
      }
    >
      <Field label="Factory JSON" error={error}>
        {(id) => (
          <textarea
            id={id}
            ref={textRef}
            className="input input--mono"
            rows={14}
            spellCheck={false}
            value={json}
            placeholder={'{ "format": "forgeloop.workflow", … }'}
            onChange={(e) => setJson(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && json.trim()) {
                e.preventDefault()
                void submit()
              }
            }}
          />
        )}
      </Field>
    </Modal>
  )
}

/** Building one from nothing is the single lead choice; the rest start from something that exists. */
const LEAD = ['describe', 'new']
const SHORT: Record<string, { label: string; hint?: string }> = {
  describe: { label: 'Describe it', hint: 'Say what it should do; a model drafts the steps' },
  new: { label: 'Start a new factory', hint: 'Name it, then describe the task' },
  template: { label: 'Template' },
  file: { label: 'File' },
  text: { label: 'Pasted JSON' },
  project: { label: 'Project folder' }
}

function NewFactoryDialog() {
  const open = useUi((s) => s.newFactoryOpen)
  const setOpen = useUi((s) => s.setNewFactoryOpen)
  const projectId = useUi((s) => s.newFactoryProjectId)
  const setProjectId = useUi((s) => s.setNewFactoryProjectId)
  const project = useCatalog((s) => s.projects.data.find((p) => p.id === projectId))
  const items = newFactoryMenuItems(useNewFactoryActions())
  const close = (): void => {
    setOpen(false)
  }
  return (
    <Modal
      open={open}
      onClose={close}
      title={project ? 'New factory' : 'Choose a project'}
      description={project ? undefined : 'A factory stays in the project you pick.'}
      size={project ? 'md' : 'sm'}
    >
      {project ? (
        <div className="new-factory">
          <button type="button" className="new-factory__project" onClick={() => setProjectId('')} title={`${project.path}. Choose another project`}>
            <Icon name="folder" size={14} />
            <span className="truncate">{project.name}</span>
            <span className="new-factory__change">Change</span>
          </button>
          {items.filter((item) => LEAD.includes(item.id)).map((item) => (
            <button key={item.id} type="button" className="new-factory__tile new-factory__tile--lead new-factory__tile--wide" onClick={item.onSelect} data-autofocus="">
              <span className="new-factory__icon" aria-hidden="true">{item.icon ? <Icon name={item.icon} size={16} /> : null}</span>
              <span className="new-factory__go" aria-hidden="true"><Icon name="arrowRightSmall" size={14} /></span>
              <span className="new-factory__title">{SHORT[item.id]?.label ?? item.label}</span>
              <span className="new-factory__hint">{SHORT[item.id]?.hint}</span>
            </button>
          ))}
          <div className="new-factory__more">
            <SectionHeading as="h3" size="overline" id="new-factory-from">Or start from</SectionHeading>
            <ul className="new-factory__secondary" aria-labelledby="new-factory-from">
              {items.filter((item) => !LEAD.includes(item.id)).map((item) => (
                <li key={item.id}>
                  <button type="button" className="new-factory__option" onClick={item.onSelect} title={item.label}>
                    {item.icon ? <Icon name={item.icon} size={14} /> : null}
                    <span>{SHORT[item.id]?.label ?? item.label}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : (
        <ChooseProjectStep onPick={(p) => setProjectId(p.id)} />
      )}
    </Modal>
  )
}

/** Workflows committed with a project (`.factory/flows/*.flow.json`): pick a folder, see which files are valid, import one. */
function ProjectFlowsDialog() {
  const open = useUi((s) => s.projectFlowsOpen)
  const setOpen = useUi((s) => s.setProjectFlowsOpen)
  const [folder, setFolder] = useState<string>()
  const [flows, setFlows] = useState<ProjectFlow[]>()
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<string>()

  const close = (): void => {
    setOpen(false)
    setFolder(undefined)
    setFlows(undefined)
    setError(undefined)
  }

  const choose = async (): Promise<void> => {
    setError(undefined)
    try {
      const picked = await api.project.pickDirectory()
      if (!picked) return
      setFolder(picked)
      setFlows(undefined)
      setFlows(await api.factories.listProjectFlows(picked))
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  const importOne = async (flow: ProjectFlow): Promise<void> => {
    if (!folder) return
    setBusy(flow.file)
    setError(undefined)
    try {
      const imported = await api.factories.importFromProject(folder, flow.file)
      useCatalog.getState().upsertProject((await api.projects.createFromFolder(folder)))
      close()
      const named = await nameImported(imported)
      toast.success('Factory imported', `${named.name}. Commands are not trusted and any schedule is off.`)
      openFactory(named)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <Modal
      open={open}
      onClose={close}
      title="Import from a project folder"
      description="Finds factories in .factory/flows. Commands ask first; schedules start off."
      size="lg"
      footer={<Button onClick={close}>Close</Button>}
    >
      <div className="stack">
        <div className="row">
          <Button icon="folder" onClick={() => void choose()}>{folder ? 'Choose another folder…' : 'Choose a folder…'}</Button>
          {folder ? <PathLabel path={folder} /> : null}
        </div>
        {error ? <p className="field__error" role="alert">{error}</p> : null}
        {folder && flows === undefined && !error ? <SkeletonBlock rows={2} label="Looking for factories" /> : null}
        {flows && flows.length === 0 ? (
          <EmptyState compact icon="folder" title="No factories here" description="Nothing was found in .factory/flows. Use “Save into project” in a factory's settings to add one." />
        ) : null}
        {flows && flows.length > 0 ? (
          <ul className="project-flows" aria-label="Factory files">
            {flows.map((flow) => (
              <ListRow
                key={flow.file}
                className={flow.error ? 'project-flow--invalid' : undefined}
                leading={flow.error ? 'errorCircle' : 'file'}
                title={flow.name ?? flow.file.split('/').pop()}
                meta={
                  <MetaRow
                    items={[
                      <code key="file">{flow.file}</code>,
                      flow.error ? <span key="error" className="project-flow__error">{flow.error}</span> : null
                    ]}
                  />
                }
                trailing={
                  <Button size="sm" variant="primary" loading={busy === flow.file} disabled={!!flow.error || (busy !== undefined && busy !== flow.file)} onClick={() => void importOne(flow)}>
                    Import
                  </Button>
                }
              />
            ))}
          </ul>
        ) : null}
      </div>
    </Modal>
  )
}

/** Global dialogs for creating and importing factories. Mount once. */
export function NewFactoryHost() {
  return (
    <>
      <NewFactoryDialog />
      <ImportTextDialog />
      <ProjectFlowsDialog />
      <IdentityDialog />
    </>
  )
}
