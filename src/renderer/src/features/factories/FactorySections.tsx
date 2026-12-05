import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Factory } from '@shared/domain'
import { Button } from '@/components/Button'
import { Field, NumberField, Segmented, Switch } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { InfoTip } from '@/components/InfoTip'
import { ProviderModelPicker } from '@/components/ProviderModelPicker'
import { formatBytes, pluralize } from '@/lib/format'
import { describeMissingFolder, stepsUsingFolder } from '@/lib/projectFolder'
import { countCommandSteps, countDeviceSteps, countLeafSteps } from '@/lib/steps'
import { ModelStrategyCard } from '@/features/models/ModelStrategyCard'
import { SkillScopeContext } from '@/features/skills/SkillScope'
import { BreakdownDialog } from './BreakdownDialog'
import { ContextInspector } from './ContextInspector'
import { DefaultIgnores } from './DefaultIgnores'
import { FlowGraph } from './FlowGraph'
import { GitPanel } from './GitPanel'
import { PatternList } from './PatternList'
import { ProjectFiles } from './ProjectFiles'
import { ProjectFolderPicker } from './ProjectFolderPicker'
import { SaveAsDefault } from './SaveAsDefault'
import { StepFocusContext, StepList, type StepFocus } from './StepsEditor'
import { WorkspaceSection } from './WorkspaceSection'
import type { FactoryDraft } from './useFactoryDraft'

/*
 * The parts of a factory shown as tabs. One implementation each.
 */

/** Name and description. */
export function BasicsFields({ draft }: { draft: FactoryDraft }) {
  const { factory, update } = draft
  if (!factory) return null
  return (
    <>
      <Field label="Name">
        {(id) => (
          <input
            id={id}
            className="input"
            value={factory.name}
            onChange={(e) => update((f) => ({ ...f, name: e.target.value }))}
            onBlur={() => {
              if (factory.name.trim() === '') update((f) => ({ ...f, name: 'Untitled factory' }))
            }}
          />
        )}
      </Field>
      <Field label="Description">
        {(id) => (
          <textarea
            id={id}
            className="input"
            rows={2}
            value={factory.description}
            placeholder="What is this factory for?"
            onChange={(e) => update((f) => ({ ...f, description: e.target.value }))}
          />
        )}
      </Field>
    </>
  )
}

/** What the project folder is for, and what the steps lose without one. Shown as a tooltip beside its heading. */
export function projectFolderTip(steps: Factory['steps']): string {
  const lost = describeMissingFolder(stepsUsingFolder(steps))
  return `The folder this factory reads code from, runs commands in and applies proposed files to.${lost ? ` Without one: ${lost}` : ''}`
}

/** The project folder: recent folders and Browse. */
export function ProjectFolderField({ draft, manage = true }: { draft: FactoryDraft; manage?: boolean }) {
  const { factory, update } = draft
  if (!factory) return null
  const projectPath = factory.context.projectPath
  const setPath = (path: string | undefined): void => {
    update((f) => ({ ...f, context: { ...f.context, projectPath: path } }))
    // Saved right away: a run started next reads the stored factory, not this draft.
    void draft.saveNow()
  }
  return (
    <ProjectFolderPicker value={projectPath} onChange={setPath} manage={manage} emptyHint="No folder chosen yet." />
  )
}

/** The task box's hint and the factory's own provider and model. */
export function TaskFields({ draft }: { draft: FactoryDraft }) {
  const { factory, update } = draft
  if (!factory) return null
  return (
    <>
      <Field label="Task box placeholder" hint="The grey example text in the Run tab's task box, so whoever runs this factory knows what to write. It does not reach the model.">
        {(id) => (
          <input
            id={id}
            className="input"
            value={factory.inputHint}
            placeholder="Describe the task…"
            onChange={(e) => update((f) => ({ ...f, inputHint: e.target.value }))}
          />
        )}
      </Field>
      <div className="task-preview" aria-hidden="true">
        <span className="task-preview__label">Task</span>
        <div className="task-preview__box">{factory.inputHint || 'Describe the task…'}</div>
      </div>
      <div className="field">
        <span className="field__label">Default provider and model</span>
        <ProviderModelPicker
          inheritLabel="App default"
          value={{ providerId: factory.providerId, model: factory.model }}
          onChange={(choice) => update((f) => ({ ...f, providerId: choice.providerId, model: choice.model }))}
        />
      </div>
    </>
  )
}

/** Task: the hint and the default model, then how models are chosen per step. */
export function TaskSectionBody({ draft }: { draft: FactoryDraft }) {
  if (!draft.factory) return null
  return (
    <>
      <section className="card design__meta" aria-label="Task and default model">
        <TaskFields draft={draft} />
        <div className="card__head card__head--end">
          <SaveAsDefault factory={draft.factory} section="model" />
        </div>
      </section>
      <ModelStrategyCard factory={draft.factory} update={draft.update} />
    </>
  )
}

type View = 'steps' | 'flow'

/** The steps, as a list or a flow, with "Break down a goal with AI". */
export function StepsSectionBody({ draft }: { draft: FactoryDraft }) {
  const { factory, update } = draft
  const [breakdownOpen, setBreakdownOpen] = useState(false)
  const [view, setView] = useState<View>('steps')
  const [focus, setFocus] = useState<StepFocus | null>(null)

  // Clicking a node in the flow: go back to the list and open that step.
  const selectFromFlow = useCallback((id: string) => {
    setView('steps')
    setFocus({ id, nonce: Date.now() })
  }, [])

  const steps = factory?.steps
  const summary = useMemo(() => {
    if (!steps) return ''
    const commands = countCommandSteps(steps)
    const devices = countDeviceSteps(steps)
    return `${pluralize(countLeafSteps(steps), 'model call')}${commands > 0 ? `, ${pluralize(commands, 'command')}` : ''}${devices > 0 ? `, ${pluralize(devices, 'device step')}` : ''} per run.`
  }, [steps])

  if (!factory) return null

  return (
    <>
      <div className="design__steps-head">
        <p className="muted">{summary} Alt+↑/↓ reorders the focused step.</p>
        <div className="design__steps-actions">
          <Segmented<View>
            label="Steps view"
            size="sm"
            value={view}
            options={[
              { value: 'steps', label: 'Steps' },
              { value: 'flow', label: 'Flow' }
            ]}
            onChange={(next) => {
              setFocus(null)
              setView(next)
            }}
          />
          <Button icon="sparkles" onClick={() => setBreakdownOpen(true)}>Break down a goal with AI</Button>
        </div>
      </div>
      {view === 'flow' ? (
        factory.steps.length === 0 ? (
          <p className="step-list__empty"><Icon name="flow" size={14} /> No steps yet. Switch to Steps and add one to see the flow.</p>
        ) : (
          <FlowGraph steps={factory.steps} onSelect={selectFromFlow} />
        )
      ) : (
        <StepFocusContext.Provider value={focus}>
          <SkillScopeContext.Provider
            value={{ projectPath: factory.context.projectPath, factorySkills: factory.skills ?? [], allowUserSkills: factory.allowUserSkills === true }}
          >
            <StepList
              steps={factory.steps}
              rootSteps={factory.steps}
              projectPath={factory.context.projectPath}
              onChange={(next) => update((f) => ({ ...f, steps: next }))}
            />
          </SkillScopeContext.Provider>
        </StepFocusContext.Provider>
      )}
      <BreakdownDialog
        open={breakdownOpen}
        factory={factory}
        onClose={() => setBreakdownOpen(false)}
        onApply={(next, mode) => update((f) => ({ ...f, steps: mode === 'replace' ? next : [...f.steps, ...next] }))}
      />
    </>
  )
}

/**
 * Everything about the project: the folder, git, where a run works, the files the model sees, and (beside them) the
 * project's files and the context inspector.
 */
export function ProjectSectionBody({ draft }: { draft: FactoryDraft }) {
  const { factory, update } = draft
  // Files change on disk while the page is open: the refresh button and coming back to the window re-read them.
  const [revision, setRevision] = useState(0)
  const refresh = useCallback((): void => setRevision((n) => n + 1), [])
  useEffect(() => {
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [refresh])

  if (!factory) return null
  const { context } = factory
  const projectPath = context.projectPath
  const setContext = (patch: Partial<typeof context>): void => update((f) => ({ ...f, context: { ...f.context, ...patch } }))
  const toggleInclude = (path: string): void =>
    setContext({ include: context.include.includes(path) ? context.include.filter((p) => p !== path) : [...context.include, path] })

  return (
    <div className="setup-project">
      <div className="setup-project__settings stack">
        <section className="card" aria-labelledby="project-folder-heading">
          <h3 id="project-folder-heading" className="design__heading">Project folder <InfoTip topic="the project folder" text={projectFolderTip(factory.steps)} /></h3>
          <ProjectFolderField draft={draft} />
        </section>

        {projectPath ? <GitPanel projectPath={projectPath} revision={revision} onChanged={refresh} /> : null}

        <WorkspaceSection draft={draft} />

        <section className="card" aria-labelledby="rules-heading">
          <div className="card__head">
            <h3 id="rules-heading" className="design__heading">Files the model sees <span className="faint">(<code>{'{{files}}'}</code>)</span></h3>
            <SaveAsDefault factory={factory} section="files" />
          </div>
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

      <div className="setup-project__preview stack">
        <section className="card" aria-labelledby="tree-heading">
          <h3 id="tree-heading" className="design__heading">Project files</h3>
          <p className="muted">Click a file or folder to add it to, or remove it from, the include list. Search covers the whole folder.</p>
          {projectPath ? (
            <ProjectFiles projectPath={projectPath} context={context} revision={revision} onRefresh={refresh} onToggleInclude={toggleInclude} onChange={setContext} />
          ) : (
            <p className="faint">Choose a project folder to browse its files.</p>
          )}
        </section>
        <section className="card" aria-labelledby="inspector-heading">
          <h3 id="inspector-heading" className="design__heading">Context inspector</h3>
          <ContextInspector projectPath={projectPath} context={context} revision={revision} />
        </section>
      </div>
    </div>
  )
}


/** The first tab: name, description and the project folder (recent folders first). The rest of the project is on the Project tab. */
export function BasicsSectionBody({ draft }: { draft: FactoryDraft }) {
  const { factory } = draft
  if (!factory) return null
  return (
    <>
      <section className="card design__meta" aria-label="Factory details">
        <BasicsFields draft={draft} />
      </section>
      <section className="card" aria-labelledby="basics-folder-heading">
        <h3 id="basics-folder-heading" className="design__heading">Project folder <InfoTip topic="the project folder" text={projectFolderTip(factory.steps)} /></h3>
        <ProjectFolderField draft={draft} manage={false} />
      </section>
    </>
  )
}
