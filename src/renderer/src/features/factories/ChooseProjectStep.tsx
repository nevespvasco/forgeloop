import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { Project } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Field } from '@/components/Fields'
import { SearchInput } from '@/components/SearchInput'
import { errorMessage } from '@/lib/errors'
import { PROJECT_FILTER_THRESHOLD, rankProjects } from '@/lib/projectPicker'
import { useCatalog } from '@/state/catalog'
import { toast } from '@/state/toasts'
import { pickProjectFolder } from './factoryActions'
import './factories.css'

const folderName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path

/**
 * The first step of every new factory (ADR-0046): which project it belongs to. Either one of the saved projects or a new one
 * (a folder and a name). The choice is final for the factory: inside it the project cannot be changed, only copied.
 * The list is built for many projects: recently used first, one compact row each, scrolling inside a capped height, and a
 * filter box once there are more than a handful.
 */
export function ChooseProjectStep({ onPick, autoFocusFilter = true }: { onPick(project: Project): void; autoFocusFilter?: boolean }) {
  const all = useCatalog((s) => s.projects.data)
  const recents = useCatalog((s) => s.settings.data?.recentProjects)
  const loadSettings = useCatalog((s) => s.loadSettings)
  const [query, setQuery] = useState('')
  const listRef = useRef<HTMLUListElement>(null)
  const projects = useMemo(() => rankProjects(all, recents), [all, recents])
  const shown = useMemo(() => (query.trim() ? rankProjects(all, recents, query) : projects), [all, recents, query, projects])
  const filterable = projects.length > PROJECT_FILTER_THRESHOLD
  const [folder, setFolder] = useState<string>()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)
  // Recently used folders order the list; read them again whenever the step appears.
  useEffect(() => {
    void loadSettings()
  }, [loadSettings])

  const options = (): HTMLButtonElement[] => [...(listRef.current?.querySelectorAll<HTMLButtonElement>('button.project-pick__option') ?? [])]
  // Arrow keys walk the list (Home/End jump); from the filter box Down enters it and Enter takes the first match.
  const onListKeyDown = (event: KeyboardEvent<HTMLUListElement>): void => {
    const items = options()
    const at = items.indexOf(document.activeElement as HTMLButtonElement)
    const next =
      event.key === 'ArrowDown' ? Math.min(at + 1, items.length - 1)
      : event.key === 'ArrowUp' ? at - 1
      : event.key === 'Home' ? 0
      : event.key === 'End' ? items.length - 1
      : undefined
    if (next === undefined) return
    event.preventDefault()
    if (next < 0 && filterable) listRef.current?.closest('.project-pick')?.querySelector<HTMLInputElement>('input[type="search"]')?.focus()
    else items[Math.max(next, 0)]?.focus()
  }
  const onFilterKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      options()[0]?.focus()
    } else if (event.key === 'Enter' && shown[0]) {
      event.preventDefault()
      onPick(shown[0])
    }
  }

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
        <div className="project-pick">
          {filterable ? (
            <div className="project-pick__bar">
              <SearchInput
                aria-label="Filter projects"
                placeholder="Filter by name or folder"
                value={query}
                onChange={setQuery}
                onKeyDown={onFilterKeyDown}
                autoFocus={autoFocusFilter}
                autoComplete="off"
                spellCheck={false}
              />
              <span className="project-pick__count" aria-live="polite">
                {query.trim() ? `${shown.length} of ${projects.length}` : `${projects.length} projects`}
              </span>
            </div>
          ) : null}
          {shown.length > 0 ? (
            <ul ref={listRef} className="project-pick__list" aria-label="Projects" onKeyDown={onListKeyDown}>
              {shown.map((p) => (
                <li key={p.id}>
                  <button type="button" className="project-pick__option" onClick={() => onPick(p)} title={p.path}>
                    <span className="project-pick__name truncate">{p.name}</span>
                    {/* Cut from the start: paths share their beginning, the end tells them apart. */}
                    <span className="project-pick__path truncate"><span dir="ltr">{p.path}</span></span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="project-pick__empty">
              No project matches “{query.trim()}”.{' '}
              <button type="button" className="link-button" onClick={() => setQuery('')}>Clear the filter</button>
            </p>
          )}
        </div>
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
