import { useEffect, type ReactNode } from 'react'
import { Button, IconButton } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { Link } from '@/components/Link'
import { Menu } from '@/components/Menu'
import { Spinner } from '@/components/Spinner'
import { SkeletonBlock } from '@/components/Skeleton'
import { Tabs, tabPanelProps, type TabItem } from '@/components/Tabs'
import { RunTab } from '@/features/runs/RunTab'
import { useDocumentTitle } from '@/lib/hooks'
import { doneTabs } from '@/lib/factoryFlow'
import { navigate, type FactoryTab } from '@/lib/router'
import { useUi } from '@/state/ui'
import { ScheduleTab } from './ScheduleTab'
import { BasicsSectionBody, ProjectSectionBody, StepsSectionBody, TaskSectionBody } from './FactorySections'
import { FactorySettings } from './FactorySettings'
import { FactorySkills } from './FactorySkills'
import { FlowFooter, NewFactoryNote, TAB_LABEL } from './FlowGuide'
import { deleteFactory, duplicateFactory, exportFactory } from './factoryActions'
import { useSaveAsTemplate } from '@/features/templates/useSaveAsTemplate'
import { useFactoryDraft, type FactoryDraft } from './useFactoryDraft'
import './factories.css'

// The parts of a factory are tabs, in the order it is set up, with Run and Schedule after them (ADR-0041). The project
// folder decides what {{files}}, {{diff}}, commands and applied files can do, so it is among the first (ADR-0024).
const TAB_IDS: readonly FactoryTab[] = ['basics', 'project', 'task', 'steps', 'skills', 'safety', 'run', 'schedule']
const SETUP_BODY: Partial<Record<FactoryTab, (draft: FactoryDraft) => ReactNode>> = {
  basics: (draft) => <BasicsSectionBody draft={draft} />,
  project: (draft) => <ProjectSectionBody draft={draft} />,
  task: (draft) => <TaskSectionBody draft={draft} />,
  steps: (draft) => <StepsSectionBody draft={draft} />,
  skills: (draft) => <FactorySkills draft={draft} />,
  safety: (draft) => <FactorySettings draft={draft} />
}

function SaveIndicator({ draft }: { draft: FactoryDraft }) {
  const { saveState, saveError, saveNow } = draft
  return (
    <span className={`save-indicator save-indicator--${saveState}`} role="status" aria-live="polite">
      {saveState === 'saving' ? <><Spinner size={12} /> Saving…</> : null}
      {saveState === 'saved' ? <><Icon name="check" size={12} /> Saved</> : null}
      {saveState === 'dirty' ? <>Unsaved changes</> : null}
      {saveState === 'error' ? (
        <>
          <Icon name="alert" size={12} /> Save failed{saveError ? `: ${saveError}` : ''}
          <button type="button" className="link-button" onClick={() => void saveNow()}>Retry</button>
        </>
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
  const runRequest = useUi((s) => s.runRequest)
  useDocumentTitle(factory ? `${factory.name} · Forgeloop` : 'Factory · Forgeloop')

  // Ctrl/Cmd+Enter from another tab jumps to Run; the Run tab then consumes the request.
  useEffect(() => {
    if (runRequest?.factoryId === id && tab !== 'run') navigate({ page: 'factory', id, tab: 'run' })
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

  const setProjectPath = (projectPath: string): void => {
    draft.update((f) => ({ ...f, context: { ...f.context, projectPath } }))
    // Saved right away: a run started next reads the stored factory, not this draft.
    void draft.saveNow()
  }

  const done = doneTabs(factory)
  const tabs: readonly TabItem<FactoryTab>[] = TAB_IDS.map((tabId) => ({ id: tabId, label: TAB_LABEL[tabId], ...((done as ReadonlySet<string>).has(tabId) ? { done: true } : {}) }))
  const body = SETUP_BODY[tab]

  return (
    <div className="page page--fill workspace">
      <header className="workspace__header">
        <div className="workspace__title-row">
          <nav className="workspace__crumbs" aria-label="Breadcrumb">
            <Link to={{ page: 'factories' }} className="workspace__back">Factories</Link>
            <span className="workspace__sep" aria-hidden="true">/</span>
          </nav>
          <h1 className="workspace__title truncate">{factory.name}</h1>
          {saveTemplate.dialog}
          <SaveIndicator draft={draft} />
          <span className="spacer" />
          <IconButton
            icon="pin"
            size="sm"
            label={factory.pinned ? 'Unpin factory' : 'Pin factory'}
            active={factory.pinned}
            onClick={() => draft.update((f) => ({ ...f, pinned: !f.pinned }))}
          />
          <Menu
            iconOnly
            size="sm"
            align="end"
            label="Factory actions"
            items={[
              { id: 'duplicate', label: 'Duplicate', icon: 'copy', onSelect: () => void draft.saveNow().then(() => duplicateFactory(factory.id)).then((copy) => copy && navigate({ page: 'factory', id: copy.id, tab: 'basics' })) },
              { id: 'template', label: 'Save as template…', icon: 'grid', onSelect: () => void draft.saveNow().then(() => saveTemplate.start(draft.factory ?? factory)) },
              { id: 'export', label: 'Export to file…', icon: 'download', onSelect: () => void draft.saveNow().then(() => exportFactory(factory.id)) },
              { id: 'delete', label: 'Delete…', icon: 'trash', danger: true, separated: true, onSelect: () => void deleteFactory(factory).then((gone) => gone && navigate({ page: 'factories' })) }
            ]}
          />
        </div>
        <Tabs
          label="Factory sections"
          idPrefix="workspace"
          tabs={tabs}
          value={tab}
          onChange={(next) => navigate({ page: 'factory', id, tab: next })}
        />
      </header>
      <div className="workspace__panel" {...tabPanelProps('workspace', tab)}>
        {tab === 'run' ? <RunTab factory={factory} runId={runId} onProjectPath={setProjectPath} /> : null}
        {body ? (
          <div className="tab-scroll" key={tab}>
            <div className="setup-tab">
              {tab === 'basics' ? <NewFactoryNote factoryId={id} /> : null}
              {body(draft)}
              <FlowFooter factoryId={id} tab={tab} />
            </div>
          </div>
        ) : null}
        {tab === 'schedule' ? <ScheduleTab draft={draft} /> : null}
      </div>
    </div>
  )
}
