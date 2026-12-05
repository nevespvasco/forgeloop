import { useEffect, useMemo, useState } from 'react'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Field, Select } from '@/components/Fields'
import { Modal } from '@/components/Modal'
import { Badge } from '@/components/Badge'
import { copyFactoryToProject, archiveFactory, deleteFactory } from '@/features/factories/factoryActions'
import { archiveProject, deleteProject } from '@/features/projects/projectActions'
import { navigate, useRoute } from '@/lib/router'
import { useCatalog } from '@/state/catalog'
import { useTree } from '@/state/tree'

/** Copy a factory into another project: the only way to use a factory elsewhere, since a factory never changes project (ADR-0046). */
export function CopyToProjectDialog() {
  const id = useTree((s) => s.copying)
  const close = useTree((s) => s.setCopying)
  const allFactories = useCatalog((s) => s.factories.data)
  const allProjects = useCatalog((s) => s.projects.data)
  const factory = allFactories.find((f) => f.id === id)
  const projects = useMemo(() => allProjects.filter((p) => p.archivedAt === undefined && p.id !== factory?.projectId), [allProjects, factory?.projectId])
  const [target, setTarget] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => setTarget(projects[0]?.id ?? ''), [id, projects])

  const submit = async (): Promise<void> => {
    if (!factory) return
    setBusy(true)
    const copy = await copyFactoryToProject(factory, target)
    setBusy(false)
    if (copy) {
      close(null)
      navigate({ page: 'factory', id: copy.id, tab: 'task' })
    }
  }

  return (
    <Modal
      open={id !== null && factory !== undefined}
      onClose={() => close(null)}
      title="Copy to a project"
      description={factory ? `A copy of “${factory.name}” is made in the project you choose. The original stays where it is.` : undefined}
      size="sm"
      footer={
        <>
          <Button onClick={() => close(null)}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!target} onClick={() => void submit()}>Copy</Button>
        </>
      }
    >
      <Field label="Project" hint={projects.length === 0 ? 'There is no other project yet. Add one on the Projects page.' : 'The copy uses the project\'s folder and settings.'}>
        {(fieldId) => (
          <Select id={fieldId} value={target} onChange={(e) => setTarget(e.target.value)}>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        )}
      </Field>
    </Modal>
  )
}

/** Archived projects and factories: restore them, delete them, or look at their runs. Archived runs are in History. */
export function ArchivedDialog() {
  const open = useTree((s) => s.archivedOpen)
  const setOpen = useTree((s) => s.setArchivedOpen)
  const setScope = useTree((s) => s.setHistoryScope)
  const route = useRoute()
  const allFactories = useCatalog((s) => s.factories.data)
  const allProjects = useCatalog((s) => s.projects.data)
  const factories = useMemo(() => allFactories.filter((f) => f.archivedAt !== undefined), [allFactories])
  const projects = useMemo(() => allProjects.filter((p) => p.archivedAt !== undefined), [allProjects])
  const projectName = (id: string | undefined): string | undefined => allProjects.find((p) => p.id === id)?.name
  const nothing = factories.length === 0 && projects.length === 0

  const openRuns = (): void => {
    setScope({ archivedOnly: true })
    setOpen(false)
    navigate({ page: 'history' })
  }
  const away = (gone: boolean, factoryId?: string): void => {
    if (gone && route.page === 'factory' && route.id === factoryId) navigate({ page: 'factories' })
  }

  return (
    <Modal
      open={open}
      onClose={() => setOpen(false)}
      title="Archived"
      description="Archived items are hidden and never run on a schedule. Their runs stay in History."
      footer={
        <>
          <Button onClick={openRuns} icon="history">Archived runs</Button>
          <Button variant="primary" onClick={() => setOpen(false)}>Done</Button>
        </>
      }
    >
      {nothing ? (
        <p className="muted">Nothing is archived. Archive a project or factory from its ⋯ menu in the sidebar to tidy it away without losing it.</p>
      ) : (
        <ul className="archived-list">
          {projects.map((p) => (
            <li key={p.id} className="archived-list__row">
              <span className="archived-list__name truncate">{p.name} <Badge>Project</Badge></span>
              <Button size="sm" onClick={() => void archiveProject(p, false)}>Restore</Button>
              <Button size="sm" variant="danger" onClick={() => void deleteProject(p, factories.filter((f) => f.projectId === p.id).length)}>Delete…</Button>
            </li>
          ))}
          {factories.map((f) => (
            <li key={f.id} className="archived-list__row">
              <span className="archived-list__name truncate">
                {f.name} {projectName(f.projectId) ? <span className="faint">in {projectName(f.projectId)}</span> : null}
              </span>
              <Button size="sm" onClick={() => void archiveFactory(f, false)}>Restore</Button>
              <Button size="sm" variant="danger" onClick={() => void deleteFactory(f).then((gone) => away(gone, f.id))}>Delete…</Button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  )
}
