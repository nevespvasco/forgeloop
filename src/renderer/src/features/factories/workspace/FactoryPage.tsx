import { useEffect, useMemo, type ReactNode } from 'react'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { SkeletonBlock } from '@/components/Skeleton'
import { Tabs, tabPanelProps, type TabItem } from '@/components/Tabs'
import { TaskTab } from '../task/TaskTab'
import { MissingProjectNotice } from '@/features/projects/ProjectChoice'
import { useDocumentTitle } from '@/lib/hooks'
import { doneTabs, providerProblems, readiness, runBlockers } from '@/lib/factoryFlow'
import { navigate, type FactoryTab } from '@/lib/router'
import { isProviderUsable, useCatalog } from '@/state/catalog'
import { useUi } from '@/state/ui'
import { ModelSectionBody } from '../model/ModelTab'
import { StepsSectionBody } from '../steps/StepsTab'
import { FactorySkills } from '../skills/SkillsTab'
import { useFactoryDraft, type FactoryDraft } from '../useFactoryDraft'
import { FlowFooter, NewFactoryNote, TAB_LABEL } from './FlowNav'
import { SettingsDrawer, type DrawerSection } from './SettingsDrawer'
import { WorkspaceHeader } from './WorkspaceHeader'
import './workspace.css'

// The parts of a factory are tabs, in the order it is walked through. Task is also where it runs (ADR-0041). The project
// folder decides what {{files}}, {{diff}}, commands and applied files can do, so it is among the first (ADR-0024).
const TAB_IDS: readonly FactoryTab[] = ['task', 'steps', 'model', 'skills']
const SETUP_BODY: Partial<Record<FactoryTab, (draft: FactoryDraft) => ReactNode>> = {
  steps: (draft) => <StepsSectionBody draft={draft} />,
  model: (draft) => <ModelSectionBody draft={draft} />,
  skills: (draft) => <FactorySkills draft={draft} />
}

interface Props {
  id: string
  tab: FactoryTab
  runId?: string
}

/** A factory: its name and actions, then the tabs it is set up and run from. */
export function FactoryWorkspace({ id, tab, runId }: Props) {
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

  // The settings drawer sits over the Task tab, so Ctrl/Cmd+Enter from another tab or the drawer jumps to Task, which
  // then consumes the request.
  const drawer: DrawerSection | null = tab === 'safety' || tab === 'schedule' ? tab : null
  const shownTab: FactoryTab = drawer ? 'task' : tab
  useEffect(() => {
    if (runRequest?.factoryId === id && shownTab !== 'task') navigate({ page: 'factory', id, tab: 'task' })
  }, [runRequest, id, shownTab])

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
  const tabs: readonly TabItem<FactoryTab>[] = TAB_IDS.map((tabId) => ({ id: tabId, label: TAB_LABEL[tabId], ...((done as ReadonlySet<string>).has(tabId) ? { done: true } : {}) }))
  const body = SETUP_BODY[shownTab]

  return (
    <div className="page page--fill workspace">
      <WorkspaceHeader draft={draft} project={project} ready={ready} settingsOpen={drawer !== null} onRun={() => requestRun(id)} />
      <div className="workspace__tabs">
        <Tabs label="Factory sections" idPrefix="workspace" tabs={tabs} value={shownTab} onChange={(next) => navigate({ page: 'factory', id, tab: next })} />
      </div>
      <div className="workspace__panel" {...tabPanelProps('workspace', shownTab)}>
        {body || shownTab === 'task' ? (
          <div className="tab-scroll" key={tab}>
            <div className="setup-tab">
              {shownTab === 'task' ? <NewFactoryNote factoryId={id} /> : null}
              <MissingProjectNotice draft={draft} />
              {shownTab === 'task' ? <TaskTab factory={factory} runId={runId} draft={draft} /> : body?.(draft)}
              <FlowFooter factoryId={id} tab={shownTab} />
            </div>
          </div>
        ) : null}
      </div>
      <SettingsDrawer draft={draft} section={drawer} onClose={() => navigate({ page: 'factory', id, tab: 'task' })} />
    </div>
  )
}
