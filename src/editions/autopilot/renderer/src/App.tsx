import { useCallback, useEffect, useState } from 'react'
import { AppShell, Button, type AppNavSection } from '@nevespvasco/dark-ui-kit'
import { FolderGit2, Gauge, ListChecks, Settings as SettingsIcon } from 'lucide-react'
import { api } from './api'
import { AutopilotMark } from './components/AutopilotMark'
import { SiblingButton, useSiblingHotkey, useSiblingSwitch } from './components/SiblingButton'
import { CommandMenu, OPEN_KEYS, useCommandMenuHotkey } from './components/CommandMenu'
import type { CommandTarget } from './lib/command-menu'
import { errorText, useBoard } from './hooks'
import { ProjectsView } from './views/ProjectsView'
import { SettingsView } from './views/SettingsView'
import { TaskPage } from './views/TaskPage'
import { UsageView } from './views/UsageView'
import { WorkView } from './views/WorkView'

const brand = { name: 'Autopilot', icon: <AutopilotMark size={20} className="ap-brand-mark" /> }

type View = 'work' | 'projects' | 'usage' | 'settings'
const VIEWS: { id: View; label: string; icon: typeof ListChecks }[] = [
  { id: 'work', label: 'Work', icon: ListChecks },
  { id: 'projects', label: 'Projects', icon: FolderGit2 },
  { id: 'usage', label: 'Usage', icon: Gauge },
  { id: 'settings', label: 'Settings', icon: SettingsIcon }
]

export interface OpenTask {
  projectId: string
  taskId: string
}

/** Below this width the kit's frame shows its icon rail (`SCREEN_COMPACT_BELOW`). */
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

/** The Autopilot window: the kit's application frame around four screens and the full page of one task, and one switch that stops all autonomy at once. */
export function App() {
  const [view, setView] = useState<View>('work')
  const [open, setOpen] = useState<OpenTask | undefined>()
  const [rail, setRail] = useState(false)
  const [menu, setMenu] = useState(false)
  const [focusProject, setFocusProject] = useState<string | undefined>()
  const narrow = useNarrow()
  const board = useBoard()
  const sibling = useSiblingSwitch()
  useSiblingHotkey(sibling.press)
  const [problem, setProblem] = useState<string | undefined>()
  const paused = board.data?.paused ?? false

  // The interface scale is the one appearance setting there is (the app has a single theme).
  useEffect(() => {
    void api.settings.get().then((s) => document.documentElement.style.setProperty('--ui-scale', String(s.uiScale)), () => undefined)
  }, [])

  const togglePause = async (): Promise<void> => {
    try {
      await api.autonomy.setPaused(!paused)
      setProblem(undefined)
      await board.reload()
    } catch (error) {
      setProblem(errorText(error))
    }
  }

  const toggleMenu = useCallback(() => setMenu((m) => !m), [])
  useCommandMenuHotkey(toggleMenu)
  const choose = useCallback(
    (target: CommandTarget): void => {
      if (target.kind === 'pause') {
        void togglePause()
        return
      }
      setFocusProject(target.kind === 'project' ? target.projectId : undefined)
      if (target.kind === 'task') {
        setView('work')
        setOpen({ projectId: target.projectId, taskId: target.taskId })
      } else {
        setView(target.kind === 'project' ? 'projects' : target.view)
        setOpen(undefined)
      }
    },
    // togglePause reads `paused`; the menu only offers Pause while autonomy runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paused]
  )

  const active = board.data?.tasks.filter((t) => t.phase === 'working' || t.phase === 'waiting-checks').length ?? 0
  const needs = board.data?.tasks.filter((t) => t.phase === 'blocked').length ?? 0
  const nav: AppNavSection[] = [
    {
      id: 'main',
      items: VIEWS.map((v) => ({
        id: v.id,
        label: v.label,
        icon: <v.icon className="size-[1.125rem] stroke-[1.5]" aria-hidden="true" />,
        ...(v.id === 'work' && needs > 0
          ? { trailing: <span className="ap-nav-count" data-tone="danger">{needs} blocked</span> }
          : v.id === 'work' && active > 0
            ? { trailing: <span className="ap-nav-count">{active} active</span> }
            : {})
      }))
    }
  ]
  const pause = (
    <Button variant={paused ? 'primary' : 'secondary'} size="sm" onClick={() => void togglePause()} aria-pressed={paused}>
      {paused ? 'Resume autonomy' : 'Pause autonomy'}
    </Button>
  )
  // The frame hides its footer on the icon rail; the switch that stops everything then moves to the top bar, so it is never out of reach.
  const footerHidden = rail || narrow
  const task = open ? board.data?.tasks.find((t) => t.projectId === open.projectId && t.taskId === open.taskId) : undefined
  const onTask = view === 'work' && open !== undefined

  return (
    <AppShell
      fluid
      className="ap-app"
      brand={brand}
      // The kit draws `brand` as a workspace switcher (with an arrow); Autopilot has nothing to switch, so the header is a plain label.
      sidebarHeader={<span className="ap-brand">{brand.icon}{brand.name}<SiblingButton switcher={sibling} /></span>}
      nav={nav}
      activeId={view}
      collapsed={rail}
      onToggleSidebar={() => setRail((r) => !r)}
      onNavigate={(id) => {
        setView(id as View)
        setOpen(undefined)
        setFocusProject(undefined)
      }}
      searchPlaceholder="Search"
      searchShortcut={OPEN_KEYS}
      onSearch={() => setMenu(true)}
      labels={{ sidebar: 'Sidebar', primary: 'Main', toggleSidebar: rail ? 'Show the sidebar' : 'Hide the sidebar' }}
      sidebarFooter={
        <div className="ap-sidebar-foot">
          {problem ? <p role="alert" className="ap-faint">{problem}</p> : null}
          {pause}
        </div>
      }
      {...(footerHidden ? { headerActions: <>{problem ? <span role="alert" className="ap-faint">{problem}</span> : null}<SiblingButton switcher={sibling} />{pause}</> } : {})}
      contentClassName={onTask ? 'overflow-hidden' : undefined}
    >
      {onTask ? (
        <TaskPage
          key={`${open.projectId}/${open.taskId}`}
          row={task}
          wanted={open}
          tasks={board.data?.tasks ?? []}
          onBack={() => setOpen(undefined)}
          onSwitch={setOpen}
          onChanged={() => void board.reload()}
        />
      ) : (
        <div className="ap-page">
          {view === 'work' ? <WorkView board={board} onOpen={setOpen} /> : null}
          {view === 'projects' ? <ProjectsView key={focusProject ?? ''} focus={focusProject} onChanged={() => void board.reload()} /> : null}
          {view === 'usage' ? (
            <UsageView
              onOpenTask={(task) => {
                setView('work')
                setOpen(task)
              }}
            />
          ) : null}
          {view === 'settings' ? <SettingsView /> : null}
        </div>
      )}
      <CommandMenu open={menu} onOpenChange={setMenu} board={board.data} onChoose={choose} />
    </AppShell>
  )
}
