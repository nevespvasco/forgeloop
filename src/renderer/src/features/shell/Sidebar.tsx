import { AppNav, Badge, type AppNavItem, type AppNavSection } from '@nevespvasco/dark-ui-kit'
import { Icon } from '@/components/Icon'
import { LogoMark } from '@/components/LogoMark'
import { IconButton } from '@/components/Button'
import { AllowanceDock } from './AllowanceDock'
import { SetupRing } from './SetupRing'
import { SiblingButton } from './SiblingButton'
import { ProjectTree } from './ProjectTree'
import { Kbd } from '@/components/Kbd'
import { Tooltip } from '@/components/Tooltip'
import { PAGE_SHORTCUTS } from '@/features/palette/commands'
import { navigate, useRoute } from '@/lib/router'
import { readyVersion } from '@/lib/updates'
import { useAwaitingCount } from '@/state/runs'
import { useUi } from '@/state/ui'
import { installUpdate, useUpdates } from '@/state/updates'

type NavPage = (typeof PAGE_SHORTCUTS)[number]['route']['page']

/** Daily work first, reference material second, configuration last (pinned to the bottom). */
const NAV_GROUPS: readonly (readonly NavPage[])[] = [['home', 'factories', 'work', 'history', 'usage'], ['projects', 'templates', 'memory']]
const FOOTER_PAGE: NavPage = 'settings'

export function Sidebar() {
  const route = useRoute()
  const collapsed = useUi((s) => s.sidebarCollapsed)
  const toggleSidebar = useUi((s) => s.toggleSidebar)
  const openPalette = useUi((s) => s.openPalette)
  const awaiting = useAwaitingCount()
  const updateVersion = useUpdates((s) => readyVersion(s.status))

  const item = (page: NavPage): AppNavItem | null => {
    const entry = PAGE_SHORTCUTS.find((p) => p.route.page === page)
    if (!entry) return null
    // Something is waiting for you: the Work link opens straight onto the board where it is.
    const badge = page === 'work' ? awaiting : 0
    return {
      id: page,
      label: entry.label,
      icon: <Icon name={entry.icon} size={18} />,
      trailing: badge > 0 ? <Badge shape="count" variant="accent" aria-label={`${badge} awaiting approval`}>{badge}</Badge> : page === 'settings' ? <SetupRing /> : undefined
    }
  }
  const section = (id: string, pages: readonly NavPage[]): AppNavSection => ({ id, items: pages.map(item).filter((i): i is AppNavItem => i !== null) })
  const activeId = route.page === 'factory' ? 'factories' : route.page

  const go = (page: string): void => {
    const entry = PAGE_SHORTCUTS.find((p) => p.route.page === page)
    if (!entry) return
    navigate(page === 'work' && awaiting > 0 ? { page: 'work', tab: 'decisions' } : entry.route)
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

      <Tooltip label="Search or run…" shortcut="mod+k" side="right">
        <button type="button" className="sidebar__search" onClick={() => openPalette()} aria-label="Open command palette">
          <Icon name="search" size={14} />
          <span className="sidebar__search-label">Search or run…</span>
          <Kbd shortcut="mod+k" />
        </button>
      </Tooltip>

      <div className="sidebar__nav">
        <AppNav label="Main" sections={NAV_GROUPS.map((group, index) => section(`group-${index}`, group))} activeId={activeId} onNavigate={go} collapsed={collapsed} gap={12} />
      </div>

      {!collapsed ? <ProjectTree /> : null}

      {!collapsed ? <AllowanceDock /> : null}

      <div className="sidebar__footer">
        {updateVersion ? (
          <Tooltip label={`Restart to install Forgeloop ${updateVersion}`} side="right">
            <button
              type="button"
              className="sidebar__update"
              onClick={() => void installUpdate()}
              aria-label={`Restart to install Forgeloop ${updateVersion}`}
            >
              <Icon name="download" size={14} />
              <span className="sidebar__link-label">Restart to update</span>
            </button>
          </Tooltip>
        ) : null}
        <AppNav label="App" sections={[section('app', [FOOTER_PAGE])]} activeId={activeId} onNavigate={go} collapsed={collapsed} />
      </div>
    </aside>
  )
}
