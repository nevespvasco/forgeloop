import { useEffect, useMemo, type ReactNode } from 'react'
import { AppShell, type AppNavItem, type AppNavSection } from 'aifactory-ui'
import { Icon, type IconName } from '@/components/Icon'
import { LogoMark } from '@/components/LogoMark'
import { PAGE_SHORTCUTS } from '@/features/palette/commands'
import { pluralize } from '@/lib/format'
import { shortcutText } from '@/lib/platform'
import { sidebarFactories } from '@/lib/projectTree'
import { navigate, useRoute } from '@/lib/router'
import { readyVersion } from '@/lib/updates'
import { useMedia } from '@/lib/useMedia'
import { useCatalog } from '@/state/catalog'
import { summarizeChecks, useDoctor } from '@/state/doctor'
import { useAwaitingCount } from '@/state/runs'
import { useUi } from '@/state/ui'
import { installUpdate, useUpdates } from '@/state/updates'
import { SiblingButton } from './SiblingButton'
import { useUsageNote } from './useUsageNote'

type NavPage = (typeof PAGE_SHORTCUTS)[number]['route']['page']

const FACTORY = 'factory:'

/**
 * The window: the kit's shell with one page in it (ADR-0177). Everything in the sidebar is a row, so everything is still there when it
 * is folded to icons: making a factory, what needs you, finishing the setup, an update that is ready.
 */
export function AppFrame({ children }: { children: ReactNode }) {
  const route = useRoute()
  const preferCollapsed = useUi((s) => s.sidebarCollapsed)
  // The kit shows icons only below this width, whatever it is told.
  const rail = useMedia('(max-width: 767.98px)')
  const collapsed = preferCollapsed || rail
  const toggleSidebar = useUi((s) => s.toggleSidebar)
  const openPalette = useUi((s) => s.openPalette)
  const setNewFactoryOpen = useUi((s) => s.setNewFactoryOpen)
  const awaiting = useAwaitingCount()
  const usage = useUsageNote()
  const updateVersion = useUpdates((s) => readyVersion(s.status))
  const problems = summarizeChecks(useDoctor((s) => s.checks)).fail
  const factories = useCatalog((s) => s.factories.data)
  const shortlist = useMemo(() => sidebarFactories(factories), [factories])
  useEffect(() => {
    if (useDoctor.getState().state === 'idle') void useDoctor.getState().load()
  }, [])

  const icon = (name: IconName, dot = false): ReactNode => <span className={`nav-icon${dot ? ' nav-icon--dot' : ''}`}><Icon name={name} size={17} /></span>
  const page = (id: NavPage): AppNavItem[] => {
    const entry = PAGE_SHORTCUTS.find((p) => p.route.page === id)
    if (!entry) return []
    if (id === 'needs-you' && awaiting > 0) {
      // Folded there is no room for the count: the name says it and the icon carries a dot.
      return [{ id, label: collapsed ? `${entry.label}: ${awaiting} waiting` : entry.label, icon: icon(entry.icon, collapsed), trailing: <span className="nav-count" aria-label={`${awaiting} waiting for you`}>{awaiting}</span> }]
    }
    if (id === 'usage' && usage) {
      return [{ id, label: collapsed && usage.level !== 'ok' ? `${entry.label}: ${usage.label}` : entry.label, icon: icon(entry.icon, collapsed && usage.level !== 'ok'), trailing: <span className={`nav-note nav-note--${usage.level}`} title={usage.label} aria-label={usage.label}>{usage.text}</span> }]
    }
    return [{ id, label: entry.label, icon: icon(entry.icon) }]
  }
  const nav: AppNavSection[] = [
    { id: 'work', items: [{ id: 'new-factory', label: 'New factory', icon: icon('plus') }, ...(['home', 'needs-you', 'factories', 'work', 'history'] as const).flatMap(page)] },
    { id: 'library', ...(collapsed ? {} : { label: 'Library' }), items: (['projects', 'templates', 'memory', 'usage'] as const).flatMap(page) },
    ...(collapsed || shortlist.items.length === 0 ? [] : [{ id: 'factories', label: shortlist.pinned ? 'Pinned factories' : 'Recent factories', items: shortlist.items.map((f) => ({ id: `${FACTORY}${f.id}`, label: f.name })) }]),
    {
      id: 'app',
      items: [
        ...(problems > 0 ? [{ id: 'setup', label: collapsed ? `Finish setup: ${pluralize(problems, 'problem')} to fix` : 'Finish setup', icon: icon('alert', collapsed), trailing: <span className="nav-note nav-note--warn" aria-label={`${pluralize(problems, 'problem')} to fix`}>{problems}</span> }] : []),
        ...(updateVersion ? [{ id: 'update', label: `Restart to update to ${updateVersion}`, icon: icon('download', collapsed) }] : []),
        ...page('settings')
      ]
    }
  ]
  const go = (id: string): void => {
    if (id === 'new-factory') setNewFactoryOpen(true)
    else if (id === 'setup') navigate({ page: 'settings', section: 'general' })
    else if (id === 'update') void installUpdate()
    else if (id.startsWith(FACTORY)) navigate({ page: 'factory', id: id.slice(FACTORY.length), tab: 'task' })
    else {
      const entry = PAGE_SHORTCUTS.find((p) => p.route.page === id)
      if (entry) navigate(entry.route)
    }
  }
  const listed = route.page === 'factory' && !collapsed && shortlist.items.some((f) => f.id === route.id)
  const activeId = route.page === 'factory' ? (listed ? `${FACTORY}${route.id}` : 'factories') : route.page

  return (
    <AppShell
      fluid
      className={`app${collapsed ? ' app--collapsed' : ''}`}
      brand={{ name: 'Forgeloop', icon: <span className="app__brand-rail"><LogoMark size={20} /><SiblingButton collapsed /></span> }}
      sidebarHeader={<div className="app__brand"><LogoMark size={20} />Forgeloop<SiblingButton collapsed={false} /></div>}
      nav={nav}
      activeId={activeId}
      onNavigate={go}
      collapsed={collapsed}
      railToggle={!rail}
      onToggleSidebar={toggleSidebar}
      searchPlaceholder="Search"
      searchShortcut={shortcutText('mod+k')}
      onSearch={() => openPalette()}
      labels={{ sidebar: 'Sidebar', primary: 'Main', toggleSidebar: collapsed ? 'Expand sidebar' : 'Collapse sidebar' }}
      contentClassName="app__content"
    >
      {children}
    </AppShell>
  )
}
