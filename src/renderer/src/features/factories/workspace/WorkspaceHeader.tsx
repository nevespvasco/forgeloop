import type { ReactNode } from 'react'
import type { Factory, Project } from '@shared/domain'
import { Button, IconButton } from '@/components/Button'
import { Menu } from '@/components/Menu'
import { PageHeader } from '@/components/PageHeader'
import { RunAppButton, WithRunApp, type RunApp } from '@/features/projects/RunAppButton'
import { renameFactory } from '../factoryActions'
import { useFactoryMenu } from '../useFactoryMenu'
import type { FactoryDraft } from '../useFactoryDraft'
import { SaveIndicator } from './SaveIndicator'

interface Props {
  draft: FactoryDraft
  project: Project | undefined
  /** The tabs. */
  children: ReactNode
  /** A run cannot start yet: the strip under the header says why. */
  blocked: boolean
  /** Left out on the Task tab, which has its own Run beside the task. */
  onRun: (() => void) | undefined
}

/** One row: the project it belongs to, the name, the autosave state, the tabs, and the factory's actions. */
export function WorkspaceHeader(props: Props) {
  const { project } = props
  return project ? <WithRunApp project={project}>{(app) => <HeaderBody {...props} app={app} />}</WithRunApp> : <HeaderBody {...props} app={undefined} />
}

function HeaderBody(props: Props & { app: RunApp | undefined }) {
  const { factory } = props.draft
  return factory ? <Header {...props} factory={factory} /> : null
}

function Header({ draft, project, blocked, onRun, app, factory, children }: Props & { app: RunApp | undefined; factory: Factory }) {
  const menu = useFactoryMenu(factory, draft)
  return (
    <>
      <PageHeader
        title={factory.name}
        parent={project ? { label: project.name, to: { page: 'projects', id: project.id } } : { label: 'Factories', to: { page: 'factories' } }}
        beside={
          <>
            <IconButton icon="edit" size="sm" label="Rename factory" onClick={() => void renameFactory(factory, draft)} />
            <SaveIndicator draft={draft} />
          </>
        }
        actions={
          <>
            {app ? <RunAppButton app={app} /> : null}
            {onRun ? <Button variant="primary" icon="play" disabled={blocked} onClick={onRun}>Run</Button> : null}
            <Menu
              iconOnly
              align="end"
              label="Factory actions"
              items={[...(app ? app.items : []), ...menu.items.map((item, i) => (i === 0 && app ? { ...item, separated: true } : item))]}
            />
          </>
        }
      >
        {children}
      </PageHeader>
      {app?.dialogs}
      {menu.dialog}
    </>
  )
}
