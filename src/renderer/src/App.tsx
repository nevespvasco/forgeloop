import { useEffect, useRef } from 'react'
import { api } from '@/api'
import { ArchivedDialog, CopyToProjectDialog } from '@/features/shell/ProjectDialogs'
import { ConfirmHost } from '@/components/ConfirmHost'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { Toasts } from '@/components/Toasts'
import { FactoryWorkspace } from '@/features/factories/workspace/FactoryPage'
import { FactoriesPage } from '@/features/factories/FactoriesPage'
import { HomePage } from '@/features/home/HomePage'
import { NewFactoryHost } from '@/features/factories/newFactory'
import { HistoryPage } from '@/features/history/HistoryPage'
import { MemoryPage } from '@/features/memory/MemoryPage'
import { CommandPalette } from '@/features/palette/CommandPalette'
import { useStaticCommands } from '@/features/palette/commands'
import { ShortcutsDialog } from '@/features/palette/ShortcutsDialog'
import { SettingsPage } from '@/features/settings/SettingsPage'
import { AppFrame } from '@/features/shell/AppFrame'
import { startUnsavedSync } from '@/features/shell/unsavedSync'
import { useGlobalHotkeys } from '@/features/shell/useGlobalHotkeys'
import { ProjectsPage } from '@/features/projects/ProjectsPage'
import { TemplateEditorPage } from '@/features/templates/TemplateEditorPage'
import { TemplatesPage } from '@/features/templates/TemplatesPage'
import { UsagePage } from '@/features/usage/UsagePage'
import { NeedsYouPage } from '@/features/needs/NeedsYouPage'
import { WorkPage } from '@/features/work/WorkPage'
import { enterFrom, playPageEnter } from '@/lib/pageEnter'
import { useRoute, type Route } from '@/lib/router'
import { useCatalog } from '@/state/catalog'
import { startRunSync, useAwaitingCount } from '@/state/runs'
import { startUpdateSync } from '@/state/updates'
import { startAppRunSync } from '@/state/appRun'
import { useApplyAppearance } from '@/state/theme'
import { useUi, watchWindowWidth } from '@/state/ui'
import type { MenuCommand } from '@shared/api'

function Page({ route }: { route: Route }) {
  switch (route.page) {
    case 'home':
      return <HomePage />
    case 'factories':
      return <FactoriesPage />
    case 'work':
      return <WorkPage />
    case 'needs-you':
      return <NeedsYouPage />
    case 'factory':
      return <FactoryWorkspace key={route.id} id={route.id} tab={route.tab} runId={route.runId} part={route.part} />
    case 'history':
      return <HistoryPage runId={route.runId} step={route.step} board={route.board} />
    case 'projects':
      return <ProjectsPage id={route.id} tab={route.tab} />
    case 'templates':
      return route.id ? <TemplateEditorPage key={route.id} id={route.id} /> : <TemplatesPage />
    case 'memory':
      return <MemoryPage />
    case 'usage':
      return <UsagePage />
    case 'settings':
      return <SettingsPage section={route.section} />
  }
}

const MENU_TO_COMMAND: Partial<Record<MenuCommand, string>> = {
  'new-factory': 'new-factory',
  'import-factory': 'import-file',
  'open-settings': 'open-settings'
}

function useMenuCommands(): void {
  const commands = useStaticCommands()
  useEffect(
    () =>
      api.onMenuCommand((command) => {
        if (command === 'open-palette') useUi.getState().openPalette()
        else commands.find((c) => c.id === MENU_TO_COMMAND[command])?.run()
      }),
    [commands]
  )
}

export function App() {
  const route = useRoute()
  const awaiting = useAwaitingCount()
  useApplyAppearance()
  useGlobalHotkeys(route)
  useMenuCommands()

  useEffect(() => {
    const catalog = useCatalog.getState()
    void catalog.loadSettings()
    void catalog.loadFactories()
    void catalog.loadProjects()
    void catalog.loadProviders()
    void catalog.loadAppInfo()
    const stopRuns = startRunSync()
    const stopUpdates = startUpdateSync()
    const stopAppRun = startAppRunSync()
    const stopUnsaved = startUnsavedSync()
    return () => {
      stopRuns()
      stopUpdates()
      stopAppRun()
      stopUnsaved()
    }
  }, [])

  useEffect(() => watchWindowWidth(), [])

  useEffect(() => {
    document.title = awaiting > 0 ? `(${awaiting}) Forgeloop` : 'Forgeloop'
  }, [awaiting])

  const routeKey = route.page === 'factory' ? `factory/${route.id}` : route.page
  const mainRef = useRef<HTMLDivElement>(null)
  const lastPage = useRef<Route['page'] | undefined>(undefined)
  useEffect(() => {
    // Not on first paint: startup should not animate, only navigation.
    const from = lastPage.current
    lastPage.current = route.page
    if (from && mainRef.current) playPageEnter(mainRef.current, enterFrom(from, route.page))
    // `route.page` is part of the key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey])

  return (
    <>
      <a className="skip-link" href="#main">Skip to content</a>
      <AppFrame>
        <div ref={mainRef} id="main" className="main" tabIndex={-1}>
          <ErrorBoundary resetKey={routeKey}>
            <Page route={route} />
          </ErrorBoundary>
        </div>
      </AppFrame>
      <CommandPalette />
      <ShortcutsDialog />
      <NewFactoryHost />
      <ConfirmHost />
      <CopyToProjectDialog />
      <ArchivedDialog />
      <Toasts />
    </>
  )
}
