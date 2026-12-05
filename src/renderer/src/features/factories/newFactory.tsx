import { useRef, useState } from 'react'
import { newId } from '@shared/domain-helpers'
import { applyFactoryDefaults } from '@shared/factory-defaults-helpers'
import type { Factory } from '@shared/domain'
import type { ProjectFlow } from '@shared/api'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { EmptyState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { Modal } from '@/components/Modal'
import type { MenuItem } from '@/components/Menu'
import { errorMessage } from '@/lib/errors'
import { navigate } from '@/lib/router'
import { createStep } from '@/lib/steps'
import { useCatalog } from '@/state/catalog'
import { toast } from '@/state/toasts'
import { useUi } from '@/state/ui'

function blankFactory(): Factory {
  const now = Date.now()
  return {
    id: newId('factory'),
    name: 'Untitled factory',
    description: '',
    inputHint: 'Describe the task…',
    context: { include: [], exclude: [], maxBytes: 60_000, includeTree: true },
    steps: [createStep('custom')],
    createdAt: now,
    updatedAt: now,
    pinned: false
  }
}

/** Opens a factory that was just created or imported. Without a project folder, the setup wizard starts on the basics. */
export function openFactory(factory: Factory, tab: 'run' | 'setup' = 'setup'): void {
  useCatalog.getState().upsertFactory(factory)
  if (!factory.context.projectPath) useUi.getState().setSetupWizardFor(factory.id)
  navigate({ page: 'factory', id: factory.id, tab })
}

export interface NewFactoryActions {
  blank(): Promise<void>
  fromTemplate(): void
  fromFile(): Promise<void>
  fromText(): void
  fromProject(): void
}

export function useNewFactoryActions(): NewFactoryActions {
  const setImportTextOpen = useUi((s) => s.setImportTextOpen)
  const setNewFactoryOpen = useUi((s) => s.setNewFactoryOpen)
  const setProjectFlowsOpen = useUi((s) => s.setProjectFlowsOpen)
  return {
    blank: async () => {
      setNewFactoryOpen(false)
      try {
        openFactory(await api.factories.save(applyFactoryDefaults(blankFactory(), useCatalog.getState().settings.data?.factoryDefaults)))
      } catch (error) {
        toast.error('Could not create factory', errorMessage(error))
      }
    },
    fromTemplate: () => {
      setNewFactoryOpen(false)
      navigate({ page: 'templates' })
    },
    fromFile: async () => {
      setNewFactoryOpen(false)
      try {
        const imported = await api.factories.importFromFile()
        if (!imported) return
        toast.success('Factory imported', imported.name)
        openFactory(imported)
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
    { id: 'template', label: 'From template…', icon: 'grid', onSelect: actions.fromTemplate },
    { id: 'blank', label: 'Blank factory', icon: 'plus', onSelect: () => void actions.blank() },
    { id: 'file', label: 'Import from file…', icon: 'upload', separated: true, onSelect: () => void actions.fromFile() },
    { id: 'text', label: 'Import from pasted JSON…', icon: 'braces', onSelect: actions.fromText },
    { id: 'project', label: 'Import from project folder…', icon: 'folder', onSelect: actions.fromProject }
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
      const imported = await api.factories.importFromText(json)
      toast.success('Factory imported', imported.name)
      setJson('')
      close()
      openFactory(imported)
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
      description="Paste the JSON of an exported factory. Provider keys and project paths are never part of an export."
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
      <div className="field">
        <label className="field__label" htmlFor="import-json">Factory JSON</label>
        <textarea
          id="import-json"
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
        {error ? <p className="field__error" role="alert">{error}</p> : null}
      </div>
    </Modal>
  )
}

const HINTS: Record<string, string> = {
  template: 'Pick a ready-made factory from the gallery',
  blank: 'Start from a single custom step',
  file: 'Open a factory exported from Forgeloop',
  text: 'Paste the JSON of an exported factory',
  project: 'Pick a project folder and choose from the factories committed in .factory/flows'
}

function NewFactoryDialog() {
  const open = useUi((s) => s.newFactoryOpen)
  const setOpen = useUi((s) => s.setNewFactoryOpen)
  const items = newFactoryMenuItems(useNewFactoryActions())
  return (
    <Modal open={open} onClose={() => setOpen(false)} title="New factory" size="sm">
      <ul className="choice-list">
        {items.map((item) => (
          <li key={item.id}>
            <button type="button" className="choice" onClick={item.onSelect}>
              <span className="choice__title">{item.label}</span>
              <span className="choice__hint">{HINTS[item.id]}</span>
            </button>
          </li>
        ))}
      </ul>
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
      toast.success('Factory imported', `${imported.name}. Commands are not trusted and any schedule is off.`)
      close()
      openFactory(imported)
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
      description="Looks for factory files in .factory/flows. They start untrusted: commands ask for approval and schedules are off."
      size="lg"
      footer={<Button onClick={close}>Close</Button>}
    >
      <div className="stack">
        <div className="row">
          <Button icon="folder" onClick={() => void choose()}>{folder ? 'Choose another folder…' : 'Choose a folder…'}</Button>
          {folder ? <code className="truncate" title={folder}>{folder}</code> : null}
        </div>
        {error ? <p className="field__error" role="alert">{error}</p> : null}
        {folder && flows === undefined && !error ? <p className="muted" role="status">Looking for factories…</p> : null}
        {flows && flows.length === 0 ? (
          <EmptyState compact icon="folder" title="No factories here" description="Nothing was found in .factory/flows. Use “Save into project” on a factory's Setup page to add one." />
        ) : null}
        {flows && flows.length > 0 ? (
          <ul className="project-flows" aria-label="Factory files">
            {flows.map((flow) => (
              <li key={flow.file} className={`project-flow${flow.error ? ' project-flow--invalid' : ''}`}>
                <Icon name={flow.error ? 'errorCircle' : 'file'} size={16} />
                <div className="project-flow__text">
                  <strong>{flow.name ?? flow.file.split('/').pop()}</strong>
                  <code className="faint">{flow.file}</code>
                  {flow.error ? <span className="project-flow__error">{flow.error}</span> : null}
                </div>
                <Button size="sm" variant="primary" loading={busy === flow.file} disabled={!!flow.error || (busy !== undefined && busy !== flow.file)} onClick={() => void importOne(flow)}>
                  Import
                </Button>
              </li>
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
    </>
  )
}
