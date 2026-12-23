import { useEffect, useMemo, type ReactNode } from 'react'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { SkeletonBlock } from '@/components/Skeleton'
import { Tabs, tabPanelProps, type TabItem } from '@/components/Tabs'
import { TaskTab } from '../task/TaskTab'
import { MissingProjectNotice } from '@/features/projects/ProjectChoice'
import { useDocumentTitle } from '@/lib/hooks'
import { doneTabs, providerProblems, readiness, runBlockers } from '@/lib/factoryFlow'
import { FACTORY_TABS, navigate, type FactorySettingsPart, type FactoryTab } from '@/lib/router'
import { isProviderUsable, useCatalog } from '@/state/catalog'
import { useUi } from '@/state/ui'
import { ModelSectionBody } from '../model/ModelTab'
import { StepsSectionBody } from '../steps/StepsTab'
import { FactorySkills } from '../skills/SkillsTab'
import { useFactoryDraft, type FactoryDraft } from '../useFactoryDraft'
import { FactorySettingsTab } from './FactorySettingsTab'
import { WorkspaceHeader } from './WorkspaceHeader'
import './workspace.css'

// The parts of a factory are tabs, in the order it is walked through. Task is also where it runs (ADR-0041). The project
// folder decides what {{files}}, {{diff}}, commands and applied files can do, so it is among the first (ADR-0024).
const TAB_LABEL: Record<FactoryTab, string> = { task: 'Task', steps: 'Steps', model: 'Models', skills: 'Skills', settings: 'Settings' }
const SETUP_BODY: Partial<Record<FactoryTab, (draft: FactoryDraft) => ReactNode>> = {
  steps: (draft) => <StepsSectionBody draft={draft} />,
  model: (draft) => <ModelSectionBody draft={draft} />,
  skills: (draft) => <FactorySkills draft={draft} />
}

interface Props {
  id: string
  tab: FactoryTab
  runId?: string
  /** The part of the Settings tab a link asked for. */
  part?: FactorySettingsPart
}

/** A factory: its name and actions, then the tabs it is set up and run from. */
export function FactoryWorkspace({ id, tab, runId, part }: Props) {
  const draft = useFactoryDraft(id)
  const { factory, load } = draft
  const runRequest = useUi((s) => s.runRequest)
  const requestRun = useUi((s) => s.requestRun)
  const providers = useCatalog((s) => s.providers.data)
  const settings = useCatalog((s) => s.settings.data)
  const project = useCatalog((s) => s.projects.data.find((p) => p.id === factory?.projectId))
  // The run button waits for the essentials and says what is missing (a provider that is not ready counts as missing).
  const ready = useMemo(() => {
    if (!factory) return undefined
    const problems = providerProblems(factory, providers, settings, isProviderUsable)
    return readiness(factory, problems.notReady.length === 0 && !problems.noneReady, runBlockers(factory, providers, settings).length > 0)
  }, [factory, providers, settings])
  useDocumentTitle(factory ? `${factory.name} · Forgeloop` : 'Factory · Forgeloop')

  // Running from another tab goes to Task, which then consumes the request.
  useEffect(() => {
    if (runRequest?.factoryId === id && tab !== 'task') navigate({ page: 'factory', id, tab: 'task' })
  }, [runRequest, id, tab])

  if (load === 'loading') {
    return (
      <div className="page"><div className="page__inner"><SkeletonBlock rows={6} label="Loading factory" /></div></div>
    )
  }
  if (load === 'error') {
    return <div className="page"><ErrorState title="Could not load factory" message={draft.loadError ?? 'Unknown error'} onRetry={draft.reload} /></div>
  }
  if (load === 'missing' || !factory) {
    return (
      <div className="page">
        <EmptyState icon="layers" title="Factory not found" description="It may have been deleted or imported on another machine.">
          <Button variant="primary" onClick={() => navigate({ page: 'factories' })}>Back to factories</Button>
        </EmptyState>
      </div>
    )
  }

  const done = doneTabs(factory)
  const tabs: readonly TabItem<FactoryTab>[] = FACTORY_TABS.map((tabId) => ({ id: tabId, label: TAB_LABEL[tabId], ...((done as ReadonlySet<string>).has(tabId) ? { done: true } : {}) }))
  const body = SETUP_BODY[tab]

  return (
    <div className="page page--fill workspace">
      <WorkspaceHeader draft={draft} project={project} ready={ready} onRun={() => requestRun(id)} />
      <div className="workspace__tabs">
        <Tabs label="Factory sections" idPrefix="workspace" tabs={tabs} value={tab} onChange={(next) => navigate({ page: 'factory', id, tab: next })} />
      </div>
      <div className="workspace__panel" {...tabPanelProps('workspace', tab)}>
        <div className="tab-scroll" key={tab}>
          <div className="setup-tab">
            <MissingProjectNotice draft={draft} />
            {tab === 'task' ? <TaskTab factory={factory} runId={runId} draft={draft} /> : tab === 'settings' ? <FactorySettingsTab draft={draft} part={part} /> : body?.(draft)}
          </div>
        </div>
      </div>
    </div>
  )
}
