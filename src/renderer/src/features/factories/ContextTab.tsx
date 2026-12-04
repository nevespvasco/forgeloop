import { useEffect, useState } from 'react'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Field, NumberField, Switch } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { errorMessage } from '@/lib/errors'
import { formatBytes } from '@/lib/format'
import { describeMissingFolder, stepsUsingFolder } from '@/lib/projectFolder'
import { toast } from '@/state/toasts'
import { ContextInspector } from './ContextInspector'
import { DefaultIgnores } from './DefaultIgnores'
import { GitPanel } from './GitPanel'
import { PatternList } from './PatternList'
import { ProjectFiles } from './ProjectFiles'
import { WorkspaceSection } from './WorkspaceSection'
import type { FactoryDraft } from './useFactoryDraft'

export function ContextTab({ draft }: { draft: FactoryDraft }) {
  const { factory, update } = draft
  if (!factory) return null
  const { context } = factory
  const projectPath = context.projectPath

  // Files change on disk while the tab is open: the refresh button and coming back to the window re-read them.
  const [revision, setRevision] = useState(0)
  const refresh = (): void => setRevision((n) => n + 1)
  useEffect(() => {
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])

  const setContext = (patch: Partial<typeof context>): void => update((f) => ({ ...f, context: { ...f.context, ...patch } }))

  const pickDirectory = async (): Promise<void> => {
    try {
      const picked = await api.project.pickDirectory()
      if (picked) setContext({ projectPath: picked })
    } catch (error) {
      toast.error('Could not open the folder picker', errorMessage(error))
    }
  }

  const toggleInclude = (path: string): void =>
    setContext({ include: context.include.includes(path) ? context.include.filter((p) => p !== path) : [...context.include, path] })

  return (
    <div className="tab-scroll">
      <div className="context">
        <div className="context__settings stack">
          <section className="card" aria-labelledby="project-heading">
            <h2 id="project-heading" className="design__heading">Project folder</h2>
            {projectPath ? (
              <div className="project-path">
                <Icon name="folder" />
                <code className="truncate" title={projectPath}>{projectPath}</code>
              </div>
            ) : (
              <p className="muted">No folder selected. Without one, {describeMissingFolder(stepsUsingFolder(factory.steps)) || 'steps that need your files cannot run'}.</p>
            )}
            <div className="row">
              <Button icon="folder" onClick={() => void pickDirectory()}>{projectPath ? 'Change folder…' : 'Choose folder…'}</Button>
              {projectPath ? (
                <>
                  <Button variant="ghost" icon="external" onClick={() => void api.project.openInFileManager(projectPath).catch((e: unknown) => toast.error('Could not open folder', errorMessage(e)))}>Reveal</Button>
                  <Button variant="ghost" onClick={() => setContext({ projectPath: undefined })}>Clear</Button>
                </>
              ) : null}
            </div>
          </section>

          {projectPath ? <GitPanel projectPath={projectPath} revision={revision} onChanged={refresh} /> : null}

          <WorkspaceSection draft={draft} />

          <section className="card" aria-labelledby="rules-heading">
            <h2 id="rules-heading" className="design__heading">Files the model sees <span className="faint">(<code>{'{{files}}'}</code>)</span></h2>
            <PatternList
              multi
              label="Include"
              patterns={context.include}
              placeholder="src/**/*.ts, README.md, docs"
              emptyHint={<>Nothing included: the model sees only the folder tree, not what is inside your files. Click files on the right, or add patterns here (separate several with commas).</>}
              onChange={(include) => setContext({ include })}
            />
            <PatternList multi label="Exclude" patterns={context.exclude} placeholder="**/*.test.ts, dist" onChange={(exclude) => setContext({ exclude })} />
            <DefaultIgnores disabled={context.disabledDefaults ?? []} onChange={(disabledDefaults) => setContext({ disabledDefaults })} />
            <Field label="Size limit (bytes)" hint={`Currently ${formatBytes(context.maxBytes)}. Larger limits cost more tokens.`}>
              {(id) => <NumberField id={id} min={1024} max={2_000_000} step={1024} value={context.maxBytes} onCommit={(maxBytes) => setContext({ maxBytes })} />}
            </Field>
            <Switch checked={context.includeTree} onChange={(includeTree) => setContext({ includeTree })} label="Include directory tree" description="Adds a folder overview before the file contents." />
          </section>
        </div>

        <div className="context__preview stack">
          <section className="card" aria-labelledby="tree-heading">
            <h2 id="tree-heading" className="design__heading">Project files</h2>
            <p className="muted">Click a file or folder to add it to, or remove it from, the include list. Search covers the whole folder.</p>
            {projectPath ? (
              <ProjectFiles projectPath={projectPath} context={context} revision={revision} onRefresh={refresh} onToggleInclude={toggleInclude} onChange={setContext} />
            ) : (
              <p className="faint">Choose a project folder to browse its files.</p>
            )}
          </section>
          <section className="card" aria-labelledby="inspector-heading">
            <h2 id="inspector-heading" className="design__heading">Context inspector</h2>
            <ContextInspector projectPath={projectPath} context={context} revision={revision} />
          </section>
        </div>
      </div>
    </div>
  )
}
