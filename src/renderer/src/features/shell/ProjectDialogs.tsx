import { useEffect, useMemo, useState } from 'react'
import type { Factory, Project } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Field, Select } from '@/components/Fields'
import { FilterList } from '@/components/FilterList'
import { Modal } from '@/components/Modal'
import { Badge } from '@/components/Badge'
import { copyFactoryToProject, archiveFactory, deleteFactory } from '@/features/factories/factoryActions'
import { archiveProject, deleteProject } from '@/features/projects/projectActions'
import { navigate, useRoute } from '@/lib/router'
import { useCatalog } from '@/state/catalog'
import { useTree } from '@/state/tree'
import { useBusy } from '@/lib/useBusy'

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

type ArchivedItem =
  | { kind: 'project'; id: string; name: string; parent?: undefined; project: Project }
  | { kind: 'factory'; id: string; name: string; parent: string | undefined; factory: Factory }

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
  const rows = useBusy()
  const nothing = factories.length === 0 && projects.length === 0
  const items = useMemo<ArchivedItem[]>(
    () => [
      ...projects.map((project): ArchivedItem => ({ kind: 'project', id: project.id, name: project.name, project })),
      ...factories.map((factory): ArchivedItem => ({ kind: 'factory', id: factory.id, name: factory.name, parent: allProjects.find((p) => p.id === factory.projectId)?.name, factory }))
    ],
    [projects, factories, allProjects]
  )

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
        <FilterList
          items={items}
          getKey={(item) => `${item.kind}:${item.id}`}
          getText={(item) => `${item.name} ${item.parent ?? ''}`}
          label="Archived projects and factories"
          noun="archived item"
          renderItem={(item) =>
            item.kind === 'project' ? (
              <div className="archived-list__row">
                <span className="archived-list__name truncate">{item.name} <Badge>Project</Badge></span>
                <Button size="sm" variant="danger" loading={rows.busy === `delete:${item.id}`} disabled={rows.busy !== undefined && rows.busy !== `delete:${item.id}`} onClick={() => void rows.run(`delete:${item.id}`, () => deleteProject(item.project, factories.filter((f) => f.projectId === item.id).length))}>Delete…</Button>
                <Button size="sm" loading={rows.busy === `restore:${item.id}`} disabled={rows.busy !== undefined && rows.busy !== `restore:${item.id}`} onClick={() => void rows.run(`restore:${item.id}`, () => archiveProject(item.project, false))}>Restore</Button>
              </div>
            ) : (
              <div className="archived-list__row">
                <span className="archived-list__name truncate">
                  {item.name} {item.parent ? <span className="faint">in {item.parent}</span> : null}
                </span>
                <Button size="sm" variant="danger" loading={rows.busy === `delete:${item.id}`} disabled={rows.busy !== undefined && rows.busy !== `delete:${item.id}`} onClick={() => void rows.run(`delete:${item.id}`, () => deleteFactory(item.factory).then((gone) => away(gone, item.id)))}>Delete…</Button>
                <Button size="sm" loading={rows.busy === `restore:${item.id}`} disabled={rows.busy !== undefined && rows.busy !== `restore:${item.id}`} onClick={() => void rows.run(`restore:${item.id}`, () => archiveFactory(item.factory, false))}>Restore</Button>
              </div>
            )
          }
        />
      )}
    </Modal>
  )
}
