import { useCallback, useEffect, useRef, useState } from 'react'
import { AppShell, type AppNavSection } from 'aifactory-ui'
import { CirclePause, FolderGit2, Gauge, ListChecks, Pause, Play, Settings as SettingsIcon } from 'lucide-react'
import { api } from './api'
import { AutopilotMark } from '@shared/ui/BrandMarks'
import { SiblingButton, useSiblingHotkey, useSiblingSwitch } from './components/SiblingButton'
import { CommandMenu, OPEN_KEYS, useCommandMenuHotkey } from './components/CommandMenu'
import { ConfirmDialog } from './components/ConfirmDialog'
import { Button, ErrorNote } from './components/ui'
import type { CommandTarget } from './lib/command-menu'
import { leavesProject, type Route, type View } from './lib/route'
import { countGroups } from './lib/work'
import { errorText, useBoard } from './hooks'
import { ProjectsView } from './views/ProjectsView'
import { SettingsView } from './views/SettingsView'
import { TaskPage } from './views/TaskPage'
import { UsageView } from './views/UsageView'
import { WorkView } from './views/WorkView'

const VIEWS: { id: View; label: string; icon: typeof ListChecks }[] = [
  { id: 'work', label: 'Work', icon: ListChecks },
  { id: 'projects', label: 'Projects', icon: FolderGit2 },
  { id: 'usage', label: 'Usage', icon: Gauge },
  { id: 'settings', label: 'Settings', icon: SettingsIcon }
]
const NAV: AppNavSection[] = [{ id: 'main', items: VIEWS.map((v) => ({ id: v.id, label: v.label, icon: <v.icon className="size-[1.125rem] stroke-[1.5]" aria-hidden="true" /> })) }]

export interface OpenTask {
  projectId: string
  taskId: string
}

/** Below this width the kit's frame always shows its icon rail (`SCREEN_COMPACT_BELOW`). */
function useNarrow(): boolean {
  const query = '(max-width: 767px)'
  const [narrow, setNarrow] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const list = window.matchMedia(query)
    const on = (): void => setNarrow(list.matches)
    list.addEventListener('change', on)
    return () => list.removeEventListener('change', on)
  }, [])
  return narrow
}

/**
 * The Autopilot window (ADR-0178): the kit's frame around four screens, the page of one task and the page of one project. The top bar is
 * the same at every width and with the sidebar folded, because the switch that stops all autonomy is in it. Every way of going
 * somewhere (sidebar, command menu, a button in a screen) goes through `go`, which asks before unsaved changes of a project are left.
 */
export function App() {
  const [route, setRoute] = useState<Route>({ view: 'work' })
  const [visit, setVisit] = useState(0)
  const [rail, setRail] = useState(false)
  const [menu, setMenu] = useState(false)
  const [leaving, setLeaving] = useState<Route | undefined>()
  const [problem, setProblem] = useState<string | undefined>()
  const unsaved = useRef(false)
  const current = useRef(route)
  current.current = route
  const narrow = useNarrow()
  const board = useBoard()
  const sibling = useSiblingSwitch()
  useSiblingHotkey(sibling.press)
  const paused = board.data?.paused ?? false

  // The interface scale is the one appearance setting there is (the app has a single theme).
  useEffect(() => {
    void api.settings.get().then((s) => document.documentElement.style.setProperty('--ui-scale', String(s.uiScale)), () => undefined)
  }, [])

  const move = useCallback((to: Route): void => {
    setRoute(to)
    // A place asked for twice is opened again: the same project from the command menu, the same dialog from a checklist.
    setVisit((n) => n + 1)
  }, [])
  const go = useCallback(
    (to: Route): void => {
      if (unsaved.current && leavesProject(current.current, to)) setLeaving(to)
      else move(to)
    },
    [move]
  )
  const setUnsaved = useCallback((dirty: boolean): void => {
    unsaved.current = dirty
  }, [])

  const setPaused = useCallback(
    async (next: boolean): Promise<void> => {
      try {
        await api.autonomy.setPaused(next)
        setProblem(undefined)
        await board.reload()
      } catch (error) {
        setProblem(errorText(error))
      }
    },
    [board.reload]
  )

  const toggleMenu = useCallback(() => setMenu((m) => !m), [])
  useCommandMenuHotkey(toggleMenu)
  const choose = useCallback(
    (target: CommandTarget): void => {
      if (target.kind === 'pause') void setPaused(true)
      else if (target.kind === 'task') go({ view: 'work', task: { projectId: target.projectId, taskId: target.taskId } })
      else if (target.kind === 'project') go({ view: 'projects', projectId: target.projectId })
      else go({ view: target.view })
    },
    [go, setPaused]
  )

  const tasks = board.data?.tasks ?? []
  const counts = countGroups(tasks)
  const open = route.view === 'work' ? route.task : undefined
  const reload = useCallback(() => void board.reload(), [board.reload])

  return (
    <AppShell
      fluid
      className="ap-app"
      // The kit draws `brand` as a workspace switcher (with an arrow); Autopilot has nothing to switch, so the header is a plain label.
      brand={{ name: 'Autopilot', icon: <AutopilotMark size={20} className="ap-brand-mark" /> }}
      sidebarHeader={<span className="ap-brand"><AutopilotMark size={20} className="ap-brand-mark" />Autopilot</span>}
      nav={NAV}
      activeId={route.view}
      collapsed={rail}
      railToggle={!narrow}
      onToggleSidebar={() => setRail((r) => !r)}
      onNavigate={(id) => go({ view: id as View })}
      searchPlaceholder="Search"
      searchShortcut={OPEN_KEYS}
      onSearch={() => setMenu(true)}
      labels={{ sidebar: 'Sidebar', primary: 'Main', toggleSidebar: rail ? 'Show the sidebar' : 'Hide the sidebar' }}
      headerHeight={48}
      header={
        <div className="ap-top" aria-live="polite">
          {paused ? <span className="ap-top__paused"><CirclePause aria-hidden="true" />Paused</span> : null}
          {counts['needs-you'] > 0 ? (
            <button type="button" className="ap-top__needs" onClick={() => go({ view: 'work' })}>{counts['needs-you']} {counts['needs-you'] === 1 ? 'needs' : 'need'} you</button>
          ) : null}
          {counts.working > 0 ? <span>{counts.working} working</span> : null}
          {board.data && counts['needs-you'] + counts.working === 0 && !paused ? <span>No task is working</span> : null}
        </div>
      }
      headerActions={
        <div className="ap-top__actions">
          <SiblingButton switcher={sibling} />
          <Button variant={paused ? 'primary' : 'secondary'} leadingIcon={paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />} onClick={() => void setPaused(!paused)}>
            {paused ? 'Resume autonomy' : 'Pause autonomy'}
          </Button>
        </div>
      }
      contentClassName="ap-content"
    >
      {problem ? <div className="ap-band"><ErrorNote onDismiss={() => setProblem(undefined)}>{problem}</ErrorNote></div> : null}
      {paused ? (
        <p className="ap-band ap-band--paused">Autonomy is paused: no task starts, is fixed or is merged until you resume it. Work already under way goes on to its end.</p>
      ) : null}
      {open ? (
        <TaskPage
          key={`${open.projectId}/${open.taskId}`}
          row={tasks.find((t) => t.projectId === open.projectId && t.taskId === open.taskId)}
          wanted={open}
          tasks={tasks}
          project={board.data?.projects.find((p) => p.id === open.projectId)}
          paused={paused}
          waiting={!board.data}
          go={go}
          onChanged={reload}
        />
      ) : null}
      {route.view === 'work' && !open ? <WorkView board={board} go={go} /> : null}
      {route.view === 'projects' ? <ProjectsView key={`${route.projectId ?? ''}/${visit}`} route={route} go={go} setUnsaved={setUnsaved} onChanged={reload} /> : null}
      {route.view === 'usage' ? <UsageView onOpenTask={(task) => go({ view: 'work', task })} /> : null}
      {route.view === 'settings' ? <SettingsView key={visit} /> : null}
      <CommandMenu open={menu} onOpenChange={setMenu} board={board.data} onChoose={choose} />
      <ConfirmDialog
        open={leaving !== undefined}
        title="Leave without saving?"
        description="The changes to this project's setup have not been saved."
        confirmLabel="Discard changes"
        danger
        onClose={() => setLeaving(undefined)}
        onConfirm={() => {
          unsaved.current = false
          if (leaving) move(leaving)
        }}
      />
    </AppShell>
  )
}
