import { useEffect } from 'react'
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
import { navigate, type FactoryTab } from '@/lib/router'
import { useUi } from '@/state/ui'
import { ContextTab } from './ContextTab'
import { ScheduleTab } from './ScheduleTab'
import { DesignTab } from './DesignTab'
import { ProjectFolderDialog } from './ProjectFolderDialog'
import { deleteFactory, duplicateFactory, exportFactory } from './factoryActions'
import { useSaveAsTemplate } from '@/features/templates/useSaveAsTemplate'
import { useFactoryDraft, type FactoryDraft } from './useFactoryDraft'
import './factories.css'

// Context comes before Design: the project folder decides what {{files}}, {{diff}}, commands and applied files can do,
// so it is set up first (ADR-0024).
const TABS: readonly TabItem<FactoryTab>[] = [
  { id: 'run', label: 'Run' },
  { id: 'context', label: 'Context' },
  { id: 'design', label: 'Design' },
  { id: 'schedule', label: 'Schedule' }
]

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
  const folderSetupFor = useUi((s) => s.folderSetupFor)
  const setFolderSetupFor = useUi((s) => s.setFolderSetupFor)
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

  return (
    <div className="page page--fill workspace">
      <ProjectFolderDialog
        open={folderSetupFor === id}
        factory={factory}
        onProjectPath={setProjectPath}
        onClose={() => setFolderSetupFor(null)}
      />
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
              { id: 'duplicate', label: 'Duplicate', icon: 'copy', onSelect: () => void draft.saveNow().then(() => duplicateFactory(factory.id)).then((copy) => copy && navigate({ page: 'factory', id: copy.id, tab: 'design' })) },
              { id: 'template', label: 'Save as template…', icon: 'grid', onSelect: () => void draft.saveNow().then(() => saveTemplate.start(draft.factory ?? factory)) },
              { id: 'export', label: 'Export to file…', icon: 'download', onSelect: () => void draft.saveNow().then(() => exportFactory(factory.id)) },
              { id: 'delete', label: 'Delete…', icon: 'trash', danger: true, separated: true, onSelect: () => void deleteFactory(factory).then((gone) => gone && navigate({ page: 'factories' })) }
            ]}
          />
        </div>
        <Tabs
          label="Factory sections"
          idPrefix="workspace"
          tabs={TABS}
          value={tab}
          onChange={(next) => navigate({ page: 'factory', id, tab: next })}
        />
      </header>
      <div className="workspace__panel" {...tabPanelProps('workspace', tab)}>
        {tab === 'run' ? <RunTab factory={factory} runId={runId} onProjectPath={setProjectPath} /> : null}
        {tab === 'design' ? <DesignTab draft={draft} /> : null}
        {tab === 'context' ? <ContextTab draft={draft} /> : null}
        {tab === 'schedule' ? <ScheduleTab draft={draft} /> : null}
      </div>
    </div>
  )
}
