import { useEffect, useState } from 'react'
import { Button } from '@nevespvasco/dark-ui-kit'
import { api } from './api'
import { errorText, useBoard } from './hooks'
import { ProjectsView } from './views/ProjectsView'
import { SettingsView } from './views/SettingsView'
import { UsageView } from './views/UsageView'
import { WorkView } from './views/WorkView'

type View = 'work' | 'projects' | 'usage' | 'settings'
const VIEWS: { id: View; label: string }[] = [
  { id: 'work', label: 'Work' },
  { id: 'projects', label: 'Projects' },
  { id: 'usage', label: 'Usage' },
  { id: 'settings', label: 'Settings' }
]

/** The Autopilot window: four screens, and one switch that stops all autonomy at once. */
export function App() {
  const [view, setView] = useState<View>('work')
  const board = useBoard()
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

  const active = board.data?.tasks.filter((t) => t.phase === 'working' || t.phase === 'waiting-checks').length ?? 0
  const needs = board.data?.tasks.filter((t) => t.phase === 'blocked').length ?? 0

  return (
    <div className="ap-shell">
      <nav className="ap-nav" aria-label="Main">
        <div className="ap-brand">Autopilot</div>
        {VIEWS.map((v) => (
          <button key={v.id} type="button" aria-current={view === v.id ? 'page' : undefined} onClick={() => setView(v.id)}>
            <span>{v.label}</span>
            {v.id === 'work' && needs > 0 ? <span className="ap-faint" aria-label={`${needs} blocked`}>{needs} blocked</span> : null}
            {v.id === 'work' && needs === 0 && active > 0 ? <span className="ap-faint">{active} active</span> : null}
          </button>
        ))}
        <div className="ap-nav__spacer" />
        {problem ? <p role="alert" className="ap-faint">{problem}</p> : null}
        <Button variant={paused ? 'primary' : 'secondary'} size="sm" onClick={() => void togglePause()} aria-pressed={paused}>
          {paused ? 'Resume autonomy' : 'Pause autonomy'}
        </Button>
      </nav>
      <main className="ap-main">
        {view === 'work' ? <WorkView board={board} /> : null}
        {view === 'projects' ? <ProjectsView onChanged={() => void board.reload()} /> : null}
        {view === 'usage' ? <UsageView /> : null}
        {view === 'settings' ? <SettingsView /> : null}
      </main>
    </div>
  )
}
