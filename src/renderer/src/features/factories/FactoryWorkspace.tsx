import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Button, IconButton } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Link } from '@/components/Link'
import { Menu } from '@/components/Menu'
import { Modal } from '@/components/Modal'
import { Segmented } from '@/components/Fields'
import { Spinner } from '@/components/Spinner'
import { StatusLabel } from '@/components/StatusLabel'
import { SkeletonBlock } from '@/components/Skeleton'
import { Tabs, tabPanelProps, type TabItem } from '@/components/Tabs'
import { RunTab } from '@/features/runs/RunTab'
import { useDocumentTitle } from '@/lib/hooks'
import { doneTabs, providerProblems, readiness, runBlockers } from '@/lib/factoryFlow'
import { navigate, type FactoryTab } from '@/lib/router'
import { isProviderUsable, useCatalog } from '@/state/catalog'
import { useUi } from '@/state/ui'
import { useTree } from '@/state/tree'
import { ScheduleTab } from './ScheduleTab'
import { ModelSectionBody, StepsSectionBody } from './FactorySections'
import { FactorySettings } from './FactorySettings'
import { FactorySkills } from './FactorySkills'
import { MissingProjectNotice } from '@/features/projects/ProjectChoice'
import { RunAppButton } from '@/features/projects/RunAppButton'
import { FlowFooter, NewFactoryNote, TAB_LABEL } from './FlowGuide'
import { archiveFactory, cleanUpRuns, deleteFactory, duplicateFactory, exportFactory, renameFactory } from './factoryActions'
import { useSaveAsTemplate } from '@/features/templates/useSaveAsTemplate'
import { useFactoryDraft, type FactoryDraft } from './useFactoryDraft'
import { VersionHistoryDialog } from './VersionHistoryDialog'
import './factories.css'

// The parts of a factory are tabs, in the order it is walked through. Task is also where it runs (ADR-0041). The project
// folder decides what {{files}}, {{diff}}, commands and applied files can do, so it is among the first (ADR-0024).
const TAB_IDS: readonly FactoryTab[] = ['task', 'steps', 'model', 'skills']
const SETUP_BODY: Partial<Record<FactoryTab, (draft: FactoryDraft) => ReactNode>> = {
  steps: (draft) => <StepsSectionBody draft={draft} />,
  model: (draft) => <ModelSectionBody draft={draft} />,
  skills: (draft) => <FactorySkills draft={draft} />
}

type DrawerSection = 'safety' | 'schedule'

/** Safety and budget, and the schedule: settings of the factory that are not part of setting it up. */
function SettingsDrawer({ draft, section, onClose }: { draft: FactoryDraft; section: DrawerSection | null; onClose(): void }) {
  const id = draft.factory?.id
  if (!id) return null
  return (
    <Modal open={section !== null} onClose={onClose} title="Factory settings" description="Limits, trust and scheduling for this factory." size="lg" variant="drawer">
      <div className="stack">
        <Segmented<DrawerSection>
          label="Settings"
          value={section ?? 'safety'}
          options={[
            { value: 'safety', label: 'Safety and budget' },
            { value: 'schedule', label: 'Schedule' }
          ]}
          onChange={(next) => navigate({ page: 'factory', id, tab: next })}
        />
        {section === 'safety' ? <FactorySettings draft={draft} /> : null}
        {section === 'schedule' ? <ScheduleTab draft={draft} /> : null}
      </div>
    </Modal>
  )
}

const shownTabOf = (tab: FactoryTab): FactoryTab => (tab === 'safety' || tab === 'schedule' ? 'task' : tab)

function SaveIndicator({ draft }: { draft: FactoryDraft }) {
  const { saveState, saveError, saveNow } = draft
  return (
    <span className="workspace__save" role="status" aria-live="polite">
      {saveState === 'saving' ? <StatusLabel tone="neutral"><Spinner size={12} /> Saving…</StatusLabel> : null}
      {saveState === 'saved' ? <StatusLabel tone="success" icon="check">Saved</StatusLabel> : null}
      {saveState === 'dirty' ? <StatusLabel tone="warning">Unsaved changes</StatusLabel> : null}
      {saveState === 'error' ? (
        <StatusLabel tone="error" icon="alert">
          Save failed{saveError ? `: ${saveError}` : ''}
          <Button variant="link" onClick={() => void saveNow()}>Retry</Button>
        </StatusLabel>
      ) : null}
    </span>
  )
}

interface Props {
  id: string
  tab: FactoryTab
  runId?: string
}

export function FactoryWorkspace({ id, tab, runId }: Props) {
  const draft = useFactoryDraft(id)
  const { factory, load } = draft
  const saveTemplate = useSaveAsTemplate()
  const [versionsOpen, setVersionsOpen] = useState(false)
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

  // Ctrl/Cmd+Enter from another tab jumps to Task; the Task tab then consumes the request.
  useEffect(() => {
    if (runRequest?.factoryId === id && shownTabOf(tab) !== 'task') navigate({ page: 'factory', id, tab: 'task' })
  }, [runRequest, id, tab])

  if (load === 'loading') {
    return (
      <div className="page"><div className="page__inner"><SkeletonBlock rows={6} label="Loading factory" /></div></div>
    )
  }
  if (load === 'error') {
    return (
      <div className="page"><div className="page__inner"><ErrorState title="Could not load factory" message={draft.loadError ?? 'Unknown error'} onRetry={draft.reload} /></div></div>
    )
  }
  if (load === 'missing' || !factory) {
    return (
      <div className="page">
        <div className="page__inner">
          <EmptyState icon="layers" title="Factory not found" description="It may have been deleted or imported on another machine.">
            <Button variant="primary" onClick={() => navigate({ page: 'factories' })}>Back to factories</Button>
          </EmptyState>
        </div>
      </div>
    )
  }

  const done = doneTabs(factory)
  const drawer: DrawerSection | null = tab === 'safety' || tab === 'schedule' ? tab : null
  // The drawer sits over the Task tab, so closing it leaves you there.
  const shownTab: FactoryTab = drawer ? 'task' : tab
  const tabs: readonly TabItem<FactoryTab>[] = TAB_IDS.map((tabId) => ({ id: tabId, label: TAB_LABEL[tabId], ...((done as ReadonlySet<string>).has(tabId) ? { done: true } : {}) }))
  const body = SETUP_BODY[shownTab]

  return (
    <div className="page page--fill workspace">
      <header className="workspace__header">
        <div className="workspace__title-row">
          <nav className="workspace__crumbs" aria-label="Breadcrumb">
            <Link to={{ page: 'factories' }} className="workspace__back">Factories</Link>
            <span className="workspace__sep" aria-hidden="true">/</span>
          </nav>
          <h1 className="workspace__title truncate">{factory.name}</h1>
          <IconButton icon="edit" size="sm" label="Rename factory" onClick={() => void renameFactory(factory, draft)} />
          {saveTemplate.dialog}
          <VersionHistoryDialog factory={factory} open={versionsOpen} onClose={() => setVersionsOpen(false)} onRestored={draft.reload} />
          <SaveIndicator draft={draft} />
          <span className="spacer" />
          <IconButton icon="sliders" size="sm" label="Factory settings: safety, budget and schedule" active={drawer !== null} onClick={() => navigate({ page: 'factory', id, tab: 'safety' })} />
          {project ? <RunAppButton project={project} /> : null}
          <IconButton
            icon="pin"
            size="sm"
            label={factory.pinned ? 'Unpin factory' : 'Pin factory'}
            active={factory.pinned}
            onClick={() => draft.update((f) => ({ ...f, pinned: !f.pinned }))}
          />
          <span className="workspace__run" title={ready && !ready.ready ? `Not ready: ${ready.missing.join(', ')}` : undefined}>
            <Button
              size="sm"
              variant="primary"
              icon="play"
              disabled={!ready?.ready}
              aria-describedby={ready && !ready.ready ? 'workspace-run-missing' : undefined}
              onClick={() => requestRun(id)}
            >
              Run
            </Button>
            {ready && !ready.ready ? <span id="workspace-run-missing" className="sr-only">Not ready: {ready.missing.join(', ')}.</span> : null}
          </span>
          <Menu
            iconOnly
            size="sm"
            align="end"
            label="Factory actions"
            items={[
              { id: 'duplicate', label: 'Duplicate', icon: 'copy', onSelect: () => void draft.saveNow().then(() => duplicateFactory(factory.id)).then((copy) => copy && navigate({ page: 'factory', id: copy.id, tab: 'task' })) },
              { id: 'copy', label: 'Copy to project…', icon: 'folder', onSelect: () => useTree.getState().setCopying(factory.id) },
              { id: 'template', label: 'Save as template…', icon: 'grid', onSelect: () => void draft.saveNow().then(() => saveTemplate.start(draft.factory ?? factory)) },
              { id: 'export', label: 'Export to file…', icon: 'download', onSelect: () => void draft.saveNow().then(() => exportFactory(factory.id)) },
              { id: 'versions', label: 'Version history…', icon: 'history', onSelect: () => void draft.saveNow().then(() => setVersionsOpen(true)) },
              { id: 'runs', label: 'Clean up runs…', icon: 'history', onSelect: () => cleanUpRuns({ factoryId: factory.id }) },
              { id: 'archive', label: 'Archive', icon: 'archive', separated: true, onSelect: () => void archiveFactory(factory, true).then((done) => done && navigate({ page: 'factories' })) },
              { id: 'delete', label: 'Delete…', icon: 'trash', danger: true, separated: true, onSelect: () => void deleteFactory(factory).then((gone) => gone && navigate({ page: 'factories' })) }
            ]}
          />
        </div>
        <Tabs
          label="Factory sections"
          idPrefix="workspace"
          tabs={tabs}
          value={shownTab}
          onChange={(next) => navigate({ page: 'factory', id, tab: next })}
        />
      </header>
      <div className="workspace__panel" {...tabPanelProps('workspace', shownTab)}>
        {body || shownTab === 'task' ? (
          <div className="tab-scroll" key={tab}>
            <div className="setup-tab">
              {shownTab === 'task' ? <NewFactoryNote factoryId={id} /> : null}
              <MissingProjectNotice draft={draft} />
              {shownTab === 'task' ? <RunTab factory={factory} runId={runId} draft={draft} /> : body?.(draft)}
              <FlowFooter factoryId={id} tab={shownTab} />
            </div>
          </div>
        ) : null}
      </div>
      <SettingsDrawer draft={draft} section={drawer} onClose={() => navigate({ page: 'factory', id, tab: 'task' })} />
    </div>
  )
}
