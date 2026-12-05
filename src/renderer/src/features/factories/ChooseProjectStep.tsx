import { useMemo, useRef, useState } from 'react'
import type { Project } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Field } from '@/components/Fields'
import { errorMessage } from '@/lib/errors'
import { useCatalog } from '@/state/catalog'
import { toast } from '@/state/toasts'
import { pickProjectFolder } from './factoryActions'

const folderName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path

/**
 * The first step of every new factory (ADR-0046): which project it belongs to. Either one of the saved projects or a new one
 * (a folder and a name). The choice is final for the factory: inside it the project cannot be changed, only copied.
 */
export function ChooseProjectStep({ onPick }: { onPick(project: Project): void }) {
  const all = useCatalog((s) => s.projects.data)
  const projects = useMemo(() => all.filter((p) => p.archivedAt === undefined), [all])
  const [folder, setFolder] = useState<string>()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)

  const chooseFolder = async (): Promise<void> => {
    const picked = await pickProjectFolder()
    if (!picked) return
    setFolder(picked)
    setName(folderName(picked))
    window.setTimeout(() => nameRef.current?.select(), 0)
  }

  const create = async (): Promise<void> => {
    if (!folder) return
    setBusy(true)
    try {
      const project = await api.projects.createFromFolder(folder, name.trim() || undefined)
      useCatalog.getState().upsertProject(project)
      onPick(project)
    } catch (error) {
      toast.error('Could not add the project', errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="stack">
      <p className="muted">A factory belongs to one project and uses its folder and settings. You choose it now and it cannot be changed later; you can copy the factory to another project.</p>
      {projects.length > 0 ? (
        <ul className="choice-list" aria-label="Projects">
          {projects.map((p) => (
            <li key={p.id}>
              <button type="button" className="choice" onClick={() => onPick(p)}>
                <span className="choice__title">{p.name}</span>
                <span className="choice__hint truncate" title={p.path}>{p.path}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <section className="stack" aria-label="New project">
        {folder ? (
          <>
            <code className="truncate" title={folder}>{folder}</code>
            <Field label="Project name">
              {(id) => (
                <input
                  id={id}
                  ref={nameRef}
                  className="input"
                  value={name}
                  maxLength={80}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      void create()
                    }
                  }}
                />
              )}
            </Field>
            <div className="row">
              <Button variant="primary" loading={busy} onClick={() => void create()}>Create project and continue</Button>
              <Button onClick={() => void chooseFolder()}>Choose another folder…</Button>
            </div>
          </>
        ) : (
          <Button icon="folder" onClick={() => void chooseFolder()}>New project from a folder…</Button>
        )}
      </section>
    </div>
  )
}
