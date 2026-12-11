import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { Project } from '@shared/domain'
import { api } from '@/api'
import { PathLabel } from '@/components/Bits'
import { Button } from '@/components/Button'
import { ErrorState } from '@/components/EmptyState'
import { Field } from '@/components/Fields'
import { SearchInput } from '@/components/SearchInput'
import { SkeletonBlock } from '@/components/Skeleton'
import { ResultCount } from '@/components/Toolbar'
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
  const projectsState = useCatalog((s) => s.projects.state)
  const projectsError = useCatalog((s) => s.projects.error)
  const loadProjects = useCatalog((s) => s.loadProjects)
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
    if (next < 0 && filterable) listRef.current?.closest('.filter-list')?.querySelector<HTMLInputElement>('input[type="search"]')?.focus()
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
      {projects.length === 0 && projectsState === 'error' ? (
        <ErrorState compact title="Could not load your projects" message={projectsError ?? 'Unknown error'} onRetry={() => void loadProjects()} />
      ) : projects.length === 0 && (projectsState === 'loading' || projectsState === 'idle') ? (
        <SkeletonBlock rows={3} label="Loading projects" />
      ) : projects.length > 0 ? (
        <div className="filter-list">
          {filterable ? (
            <div className="filter-list__bar">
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
              <ResultCount count={shown.length} total={projects.length} noun="project" />
            </div>
          ) : null}
          {shown.length > 0 ? (
            <ul ref={listRef} className="filter-list__items" aria-label="Projects" onKeyDown={onListKeyDown}>
              {shown.map((p) => (
                <li key={p.id}>
                  <button type="button" className="project-pick__option" onClick={() => onPick(p)} title={p.path}>
                    <span className="project-pick__name truncate">{p.name}</span>
                    {/* Cut from the start: paths share their beginning, the end tells them apart. */}
                    <PathLabel path={p.path} className="project-pick__path" />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="filter-list__empty">
              No project matches “{query.trim()}”.{' '}
              <Button variant="link" onClick={() => setQuery('')}>Clear the filter</Button>
            </p>
          )}
        </div>
      ) : null}
      <section className="stack" aria-label="New project">
        {folder ? (
          <>
            <PathLabel path={folder} />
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
              <Button variant="primary" loading={busy} onClick={() => void create()}>Continue</Button>
              <Button variant="ghost" onClick={() => void chooseFolder()}>Change folder</Button>
            </div>
          </>
        ) : (
          <Button icon="plus" variant="ghost" onClick={() => void chooseFolder()}>Add a project folder…</Button>
        )}
      </section>
    </div>
  )
}
