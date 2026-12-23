import { Breadcrumb } from 'aifactory-ui'
import type { Factory, Project } from '@shared/domain'
import { Button, IconButton } from '@/components/Button'
import { Menu } from '@/components/Menu'
import { RunAppButton, WithRunApp, type RunApp } from '@/features/projects/RunAppButton'
import { routeHref } from '@/lib/router'
import type { Readiness } from '@/lib/factoryFlow'
import { renameFactory } from '../factoryActions'
import { useFactoryMenu } from '../useFactoryMenu'
import type { FactoryDraft } from '../useFactoryDraft'
import { SaveIndicator } from './SaveIndicator'

interface Props {
  draft: FactoryDraft
  project: Project | undefined
  /** What a run still needs, or undefined while the factory loads. */
  ready: Readiness | undefined
  onRun(): void
}

/** The trail, the name, the autosave state and the factory's actions. The tabs sit below it. */
export function WorkspaceHeader(props: Props) {
  const { project } = props
  return project ? <WithRunApp project={project}>{(app) => <HeaderBody {...props} app={app} />}</WithRunApp> : <HeaderBody {...props} app={undefined} />
}

function HeaderBody(props: Props & { app: RunApp | undefined }) {
  const { factory } = props.draft
  return factory ? <Header {...props} factory={factory} /> : null
}

function Header({ draft, project, ready, onRun, app, factory }: Props & { app: RunApp | undefined; factory: Factory }) {
  const menu = useFactoryMenu(factory, draft)
  const trail = [
    { id: 'factories', label: 'Factories', href: routeHref({ page: 'factories' }) },
    ...(project ? [{ id: 'project', label: project.name, href: routeHref({ page: 'projects', id: project.id }) }] : []),
    { id: 'factory', label: factory.name }
  ]
  return (
    <header className="workspace__header">
      <Breadcrumb items={trail} className="workspace__crumbs" />
      <div className="workspace__title-row">
        <h1 className="workspace__title truncate">{factory.name}</h1>
        <IconButton icon="edit" size="sm" label="Rename factory" onClick={() => void renameFactory(factory, draft)} />
        <SaveIndicator draft={draft} />
        <span className="spacer" />
        {app ? <RunAppButton app={app} /> : null}
        <span className="workspace__run" title={ready && !ready.ready ? `Not ready: ${ready.missing.join(', ')}` : undefined}>
          <Button size="sm" variant="primary" icon="play" disabled={!ready?.ready} aria-describedby={ready && !ready.ready ? 'workspace-run-missing' : undefined} onClick={onRun}>
            Run
          </Button>
          {ready && !ready.ready ? <span id="workspace-run-missing" className="sr-only">Not ready: {ready.missing.join(', ')}.</span> : null}
        </span>
        <Menu
          iconOnly
          size="sm"
          align="end"
          label="Factory actions"
          items={[...(app ? app.items : []), ...menu.items.map((item, i) => (i === 0 && app ? { ...item, separated: true } : item))]}
        />
        {app?.dialogs}
        {menu.dialog}
      </div>
    </header>
  )
}
