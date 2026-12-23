import { useEffect } from 'react'
import { AppNav, type AppNavItem, type AppNavSection } from 'aifactory-ui'
import { Button, IconButton } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { Kbd } from '@/components/Kbd'
import { LogoMark } from '@/components/LogoMark'
import { Tooltip } from '@/components/Tooltip'
import { PAGE_SHORTCUTS } from '@/features/palette/commands'
import { pluralize } from '@/lib/format'
import { navigate, useRoute } from '@/lib/router'
import { readyVersion } from '@/lib/updates'
import { summarizeChecks, useDoctor } from '@/state/doctor'
import { useAwaitingCount } from '@/state/runs'
import { useUi } from '@/state/ui'
import { installUpdate, useUpdates } from '@/state/updates'
import { AllowanceDock } from './AllowanceDock'
import { ProjectTree } from './ProjectTree'
import { SiblingButton } from './SiblingButton'

type NavPage = (typeof PAGE_SHORTCUTS)[number]['route']['page']

/** The work of the day first, then what it draws on; Settings is pinned to the bottom (ADR-0177). */
const NAV_GROUPS: readonly { id: string; label?: string; pages: readonly NavPage[] }[] = [
  { id: 'work', pages: ['home', 'needs-you', 'factories', 'work', 'history'] },
  { id: 'library', label: 'Library', pages: ['projects', 'templates', 'memory', 'usage'] }
]

export function Sidebar() {
  const route = useRoute()
  const collapsed = useUi((s) => s.sidebarCollapsed)
  const toggleSidebar = useUi((s) => s.toggleSidebar)
  const openPalette = useUi((s) => s.openPalette)
  const setNewFactoryOpen = useUi((s) => s.setNewFactoryOpen)
  const awaiting = useAwaitingCount()
  const updateVersion = useUpdates((s) => readyVersion(s.status))
  const problems = summarizeChecks(useDoctor((s) => s.checks)).fail
  useEffect(() => {
    if (useDoctor.getState().state === 'idle') void useDoctor.getState().load()
  }, [])

  const item = (page: NavPage): AppNavItem | null => {
    const entry = PAGE_SHORTCUTS.find((p) => p.route.page === page)
    if (!entry) return null
    const waiting = page === 'needs-you' && awaiting > 0
    return {
      id: page,
      // The collapsed sidebar has no room for the count: the name says it and the icon carries a dot.
      label: waiting && collapsed ? `${entry.label}: ${awaiting} waiting` : entry.label,
      icon: <span className={waiting && collapsed ? 'sidebar__icon sidebar__icon--waiting' : 'sidebar__icon'}><Icon name={entry.icon} size={18} /></span>,
      trailing: waiting ? <span className="sidebar__count" aria-label={`${awaiting} waiting for you`}>{awaiting}</span> : undefined
    }
  }
  const section = (id: string, pages: readonly NavPage[], label?: string): AppNavSection => ({
    id,
    ...(label && !collapsed ? { label } : {}),
    items: pages.map(item).filter((i): i is AppNavItem => i !== null)
  })
  const activeId = route.page === 'factory' ? 'factories' : route.page
  const go = (page: string): void => {
    const entry = PAGE_SHORTCUTS.find((p) => p.route.page === page)
    if (entry) navigate(entry.route)
  }

  return (
    <aside className={`sidebar${collapsed ? ' sidebar--collapsed' : ''}`} aria-label="Sidebar">
      <div className="sidebar__top">
        <div className="sidebar__brand" aria-hidden={collapsed || undefined}>
          <LogoMark className="sidebar__logo" size={18} />
          <span className="sidebar__name">Forgeloop</span>
        </div>
        <SiblingButton collapsed={collapsed} />
        <IconButton
          icon="sidebar"
          label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          shortcut="mod+b"
          size="sm"
          onClick={toggleSidebar}
          tooltipSide={collapsed ? 'right' : 'bottom'}
        />
      </div>

      <div className="sidebar__start">
        {collapsed ? (
          <IconButton icon="plus" variant="secondary" label="New factory" shortcut="mod+n" tooltipSide="right" onClick={() => setNewFactoryOpen(true)} />
        ) : (
          <Button icon="plus" className="sidebar__new" onClick={() => setNewFactoryOpen(true)}>New factory</Button>
        )}
        <Tooltip label="Search or run a command" shortcut="mod+k" side="right">
          <button type="button" className="sidebar__search" onClick={() => openPalette()} aria-label="Search or run a command">
            <Icon name="search" size={14} />
            <span className="sidebar__search-label">Search</span>
            <Kbd shortcut="mod+k" />
          </button>
        </Tooltip>
      </div>

      <div className="sidebar__nav">
        <AppNav label="Main" sections={NAV_GROUPS.map((group) => section(group.id, group.pages, group.label))} activeId={activeId} onNavigate={go} collapsed={collapsed} gap={12} />
      </div>

      {!collapsed ? <ProjectTree /> : null}

      {!collapsed ? <AllowanceDock /> : null}

      <div className="sidebar__footer">
        {updateVersion ? (
          <Tooltip label={`Restart to install Forgeloop ${updateVersion}`} side="right">
            <button type="button" className="sidebar__update" onClick={() => void installUpdate()} aria-label={`Restart to install Forgeloop ${updateVersion}`}>
              <Icon name="download" size={14} />
              <span className="sidebar__link-label">Restart to update</span>
            </button>
          </Tooltip>
        ) : null}
        {problems > 0 ? (
          <Tooltip label={`${pluralize(problems, 'problem')} to fix before factories can run`} side="right">
            <button type="button" className="sidebar__setup" onClick={() => navigate({ page: 'settings', section: 'general' })} aria-label={`Finish setup: ${pluralize(problems, 'problem')} to fix`}>
              <Icon name="alert" size={14} />
              <span className="sidebar__link-label">Finish setup</span>
              <span className="sidebar__setup-count" aria-hidden="true">{problems}</span>
            </button>
          </Tooltip>
        ) : null}
        <AppNav label="App" sections={[section('app', ['settings'])]} activeId={activeId} onNavigate={go} collapsed={collapsed} />
      </div>
    </aside>
  )
}
