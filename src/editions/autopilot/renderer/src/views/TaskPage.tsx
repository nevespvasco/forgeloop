import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AgentLanes, AgentOrchestration, Badge, Button, Combobox, CostWaterfall, CriticalPath, IconButton, type OrchNode, type TraceRow } from '@nevespvasco/dark-ui-kit'
import { ArrowLeft, Bot, CheckCheck, ChevronDown, ChevronUp, ClipboardList, Code2, ExternalLink, GitMerge, GitPullRequest, Hammer, ListChecks, Monitor, ScanSearch, ShieldCheck, Terminal, UserCheck, Workflow, XCircle } from 'lucide-react'
import type { TaskRow } from '@autopilot/shared/types'
import { sourceLabel } from '@autopilot/shared/source-label'
import { api } from '../api'
import { errorText, useLoad } from '../hooks'
import { costStepsOf } from '../lib/cost'
import { criticalPathOf, lanesOf, neighbourTask, orchestrationOf, PHASE_LABEL, PHASE_TONE, resumeLabel, switcherGroups, taskActions, type OrchestrationKind } from '../lib/work'

const STATUS_LABELS = { done: 'Done', running: 'Running', failed: 'Failed', needs: 'Needs you', queued: 'Queued' } as const
const KIT_TONE = { neutral: 'neutral', accent: 'neutral', success: 'success', warning: 'warning', error: 'danger', info: 'info' } as const

const ICON: Record<OrchestrationKind, ReactNode> = {
  task: <ClipboardList />,
  plan: <ListChecks />,
  read: <ScanSearch />,
  implement: <Code2 />,
  verify: <Workflow />,
  check: <Terminal />,
  review: <ShieldCheck />,
  fix: <Hammer />,
  ui: <Monitor />,
  'pull-request': <GitPullRequest />,
  ci: <CheckCheck />,
  approval: <UserCheck />,
  merge: <GitMerge />,
  tracker: <Bot />
}

/** One second of the page's own clock: the canvas and the trace tick with it while the task runs. */
function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])
  return running ? now : Date.now()
}

type TaskKey = { projectId: string; taskId: string }

type TraceView = 'steps' | 'lanes' | 'cost' | 'path'
const ORCH_ID = 'ap-task-orch'

/** Minutes as the lanes' axis shows them: "−5m", "−2h", "−1h 30m". */
function agoLabel(minutes: number): string {
  if (minutes < 60) return `−${Math.round(minutes)}m`
  const h = Math.floor(minutes / 60)
  const m = Math.round(minutes % 60)
  return m ? `−${h}h ${m}m` : `−${h}h`
}

/**
 * The kit's trace panel has tabs but draws only its waterfall, so the lanes are rendered into a host placed in that panel (its
 * last child); the waterfall is hidden by CSS while the lanes tab is on (`data-trace-view`).
 */
function useTraceHost(active: boolean, key: string): HTMLElement | null {
  const [host, setHost] = useState<HTMLElement | null>(null)
  useEffect(() => {
    if (!active) return
    const panel = document.getElementById(ORCH_ID)?.lastElementChild
    if (!(panel instanceof HTMLElement)) return
    const el = document.createElement('div')
    el.className = 'ap-task__lanes'
    panel.appendChild(el)
    setHost(el)
    return () => {
      el.remove()
      setHost(null)
    }
  }, [active, key])
  return host
}

const TRACE_H_KEY = 'ap.task.traceHeight'
const TRACE_MIN = 120

/**
 * A grip on the top edge of the trace panel: drag it (or use the arrow keys) to make the panel taller or shorter. The height is
 * kept for every tab and every task, and double-click puts the tab's own height back. The kit draws the panel, so the grip is
 * appended into it and the height is an inline flex-basis, which wins over the per-tab sizes in the stylesheet.
 */
function useTraceResize(active: boolean, key: string): void {
  useEffect(() => {
    if (!active) return
    const panel = document.getElementById(ORCH_ID)?.lastElementChild
    if (!(panel instanceof HTMLElement)) return
    const orch = panel.parentElement
    const maxHeight = (): number => Math.max(TRACE_MIN, (orch?.clientHeight ?? window.innerHeight) - 160)
    const clamp = (h: number): number => Math.min(maxHeight(), Math.max(TRACE_MIN, Math.round(h)))
    const apply = (h: number | null): void => {
      panel.style.flex = h === null ? '' : `0 0 ${clamp(h)}px`
    }
    const saved = Number(window.localStorage.getItem(TRACE_H_KEY))
    if (Number.isFinite(saved) && saved > 0) apply(saved)

    const grip = document.createElement('div')
    grip.className = 'ap-task__grip'
    grip.setAttribute('role', 'separator')
    grip.setAttribute('aria-orientation', 'horizontal')
    grip.setAttribute('aria-label', 'Resize the panel: drag, or use the up and down arrow keys. Double-click to reset')
    grip.tabIndex = 0
    if (getComputedStyle(panel).position === 'static') panel.style.position = 'relative'
    panel.appendChild(grip)

    const remember = (): void => {
      try {
        window.localStorage.setItem(TRACE_H_KEY, String(Math.round(panel.getBoundingClientRect().height)))
      } catch {
        /* a full or blocked store only means the height is not kept */
      }
    }
    const onDown = (event: PointerEvent): void => {
      event.preventDefault()
      const startY = event.clientY
      const startH = panel.getBoundingClientRect().height
      grip.setPointerCapture(event.pointerId)
      grip.dataset.dragging = 'true'
      const move = (e: PointerEvent): void => apply(startH + (startY - e.clientY))
      const up = (): void => {
        grip.removeEventListener('pointermove', move)
        grip.removeEventListener('pointerup', up)
        grip.removeEventListener('pointercancel', up)
        delete grip.dataset.dragging
        remember()
      }
      grip.addEventListener('pointermove', move)
      grip.addEventListener('pointerup', up)
      grip.addEventListener('pointercancel', up)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
      event.preventDefault()
      const step = event.shiftKey ? 80 : 24
      apply(panel.getBoundingClientRect().height + (event.key === 'ArrowUp' ? step : -step))
      remember()
    }
    const onReset = (): void => {
      apply(null)
      window.localStorage.removeItem(TRACE_H_KEY)
    }
    grip.addEventListener('pointerdown', onDown)
    grip.addEventListener('keydown', onKey)
    grip.addEventListener('dblclick', onReset)
    return () => {
      grip.remove()
      panel.style.flex = ''
    }
  }, [active, key])
}

const editable = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.getAttribute('role') === 'combobox' || target.closest('[role="listbox"]') !== null)

/**
 * Moves between the tasks of the open task's project without going back to the list: a list grouped by phase, and the
 * previous and next task (also on Alt+↑ and Alt+↓).
 */
function TaskSwitcher({ tasks, current, onSwitch }: { tasks: readonly TaskRow[]; current: TaskKey; onSwitch(task: TaskKey): void }) {
  const groups = switcherGroups(tasks, current.projectId)
  const count = groups.reduce((n, g) => n + g.tasks.length, 0)
  const go = (step: 1 | -1): void => {
    const next = neighbourTask(tasks, current, step)
    if (next && next.taskId !== current.taskId) onSwitch({ projectId: next.projectId, taskId: next.taskId })
  }
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!event.altKey || event.ctrlKey || event.metaKey || editable(event.target)) return
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
      event.preventDefault()
      go(event.key === 'ArrowDown' ? 1 : -1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  if (count < 2) return null
  return (
    <div className="ap-task__switch" role="group" aria-label="Other tasks of this project">
      <IconButton aria-label="Previous task (Alt+Up)" aria-keyshortcuts="Alt+ArrowUp" size="sm" variant="ghost" onClick={() => go(-1)}>
        <ChevronUp />
      </IconButton>
      {/* A searchable list (type an id or a word of the title). Not the kit's Select: that one inserts <style> elements, which the
          window's content security policy refuses. */}
      <Combobox
        className="ap-task__select"
        aria-label="Switch to another task of this project"
        value={[]}
        onValueChange={(values) => {
          const taskId = values.find((v) => v !== current.taskId)
          if (taskId) onSwitch({ projectId: current.projectId, taskId })
        }}
        options={groups.flatMap((g) => g.tasks.map((t) => ({ value: t.taskId, label: t.taskId, description: t.title.slice(0, 90), group: `${g.label} (${g.tasks.length})`, avatar: null, disabled: t.taskId === current.taskId })))}
        placeholder="Find a task"
        emptyText="No task of this project matches."
        hideFooter
      />
      <IconButton aria-label="Next task (Alt+Down)" aria-keyshortcuts="Alt+ArrowDown" size="sm" variant="ghost" onClick={() => go(1)}>
        <ChevronDown />
      </IconButton>
    </div>
  )
}

/**
 * The full page of one task: its whole life on the kit's orchestration canvas (the task, its five stages and what each is made
 * of), with the trace of its run under it. A running task is asked about every few seconds and its clock ticks every second.
 * The switcher at the top moves to another task of the same project in place.
 */
export function TaskPage({ row, wanted, tasks, onBack, onSwitch, onChanged }: { row: TaskRow | undefined; wanted: TaskKey | undefined; tasks: readonly TaskRow[]; onBack(): void; onSwitch(task: TaskKey): void; onChanged(): void }) {
  const run = useLoad(async () => (row?.runId ? api.runs.get(row.runId) : null), [row?.runId, row?.phase])
  const fixRun = useLoad(async () => (row?.fixRunId ? api.runs.get(row.fixRunId) : null), [row?.fixRunId, row?.phase])
  const config = useLoad(async () => (row ? api.setup.get(row.projectId) : null), [row?.projectId])
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()
  const [view, setView] = useState<TraceView>('steps')
  const live = row?.phase === 'working' || row?.phase === 'waiting-checks'
  const now = useNow(live)
  const { reload } = run
  const reloadFix = fixRun.reload
  const showing = !run.loading || !row?.runId
  const host = useTraceHost(view !== 'steps' && showing && !!row, `${row?.projectId}/${row?.taskId}`)
  useTraceResize(showing && !!row, `${row?.projectId}/${row?.taskId}`)
  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => {
      void reload()
      void reloadFix()
    }, 4000)
    return () => clearInterval(timer)
  }, [live, reload, reloadFix])

  const act = async (what: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    try {
      await what()
      setProblem(undefined)
      onChanged()
    } catch (error) {
      setProblem(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  const back = (
    <Button variant="ghost" size="sm" leadingIcon={<ArrowLeft />} onClick={onBack}>
      Work
    </Button>
  )
  if (!row)
    return (
      <div className="ap-task">
        <header className="ap-task__head">
          {back}
          {wanted ? <TaskSwitcher tasks={tasks} current={wanted} onSwitch={onSwitch} /> : null}
        </header>
        <p role="alert" className="ap-card">{wanted?.taskId ?? 'This task'} is no longer on the board.</p>
      </div>
    )

  const can = taskActions(row)
  const source = config.data ? sourceLabel(config.data.source.kind) : ''
  const drawn = orchestrationOf({ ...(run.data ? { run: run.data } : {}), task: row, ...(config.data ? { integrationBranch: config.data.integrationBranch } : {}), source }, now)
  const nodes: OrchNode[] = drawn.nodes.map((n) => ({
    id: n.id,
    tag: n.tag,
    name: n.name,
    icon: ICON[n.kind],
    status: n.status,
    task: n.task,
    tools: [],
    model: n.model,
    x: n.x,
    y: n.y,
    ...(n.parent ? { parent: n.parent } : {}),
    ...(n.cost ? { cost: n.cost } : {}),
    ...(n.time ? { time: n.time } : {}),
    ...(n.liveSeconds !== undefined ? { liveSeconds: n.liveSeconds } : {})
  }))
  const rows: TraceRow[] = drawn.rows.map((r) => ({ ...r, icon: ICON[r.depth > 0 ? 'check' : 'implement'] }))
  const total = Math.max(10, Math.ceil(drawn.runSeconds))
  const usage = run.data?.usage
  const lanes = lanesOf(run.data ?? undefined, now)
  const path = criticalPathOf({ run: run.data ?? undefined, fixRun: fixRun.data ?? undefined, fixAttempt: row.fixAttempts }, now)
  const costSteps = costStepsOf(run.data ?? undefined)

  return (
    <div className="ap-task" aria-label={`Task ${row.taskId}`}>
      <header className="ap-task__head">
        {back}
        <div className="ap-task__title">
          <h1>
            <span>{row.taskId}</span> {row.title}
          </h1>
          <p className="ap-muted">{row.reason ?? (row.agentState ? `In "${row.agentState}" in ${source || 'the tracker'}` : PHASE_LABEL[row.phase])}</p>
        </div>
        <TaskSwitcher tasks={tasks} current={row} onSwitch={onSwitch} />
        <div className="ap-actions">
          <Badge variant={KIT_TONE[PHASE_TONE[row.phase]]}>{PHASE_LABEL[row.phase]}</Badge>
          {row.fixRunId && row.phase !== 'blocked' ? <Badge variant="info">Fixing checks{row.fixAttempts ? `, attempt ${row.fixAttempts}` : ''}</Badge> : null}
          {row.pullRequestUrl ? (
            <a className="ap-task__pr" href={row.pullRequestUrl} target="_blank" rel="noreferrer">
              <GitPullRequest aria-hidden="true" /> #{row.pullRequest?.number} <ExternalLink aria-hidden="true" />
            </a>
          ) : null}
          {can.resume ? (
            <Button size="sm" variant="primary" loading={busy} onClick={() => void act(() => api.work.resumeTask(row.projectId, row.taskId))}>
              {resumeLabel(row, run.data)}
            </Button>
          ) : null}
        </div>
      </header>
      {problem ? <p role="alert" className="ap-card">{problem}</p> : null}
      {run.error ? <p role="alert" className="ap-card">Could not read the run: {run.error}</p> : null}
      {run.loading && row.runId ? (
        <p className="ap-muted ap-task__wait" role="status">Loading the run…</p>
      ) : (
        <AgentOrchestration
          key={`${row.projectId}/${row.taskId}`}
          id={ORCH_ID}
          data-trace-view={view}
          className="ap-task__orch"
          canvasClassName="ap-task__canvas"
          workflow={run.data?.factory.name ?? `${row.taskId} ${row.title}`}
          runId={run.data?.id ?? row.runId ?? '—'}
          liveLabel={live ? 'Live' : PHASE_LABEL[row.phase]}
          nodes={nodes}
          rootId={drawn.rootId}
          statusLabels={STATUS_LABELS}
          defaultZoom={54}
          labels={{ stop: 'Stop the task', noAgents: 'Nothing to draw yet.' }}
          trace={{
            tabs: [
              { id: 'steps', label: 'Steps', badge: rows.length },
              { id: 'lanes', label: 'Agent lanes', badge: lanes.lanes.length },
              { id: 'cost', label: 'Cost', badge: costSteps.length },
              { id: 'path', label: 'Critical path', badge: path.spans.length }
            ],
            header: 'Steps of this task',
            axis: [0, 0.25, 0.5, 0.75, 1].map((f) => ({ s: Math.round(total * f), label: `${Math.round(total * f)}s` })),
            rows,
            stats: {
              progress: `${rows.filter((r) => !r.running).length} of ${rows.length}`,
              tokens: usage ? usage.inputTokens + usage.outputTokens : 0,
              tokensPerSec: 0,
              cost: usage?.costUsd ?? 0,
              costPerSec: 0
            },
            runSeconds: drawn.runSeconds
          }}
          tab={view}
          onTabChange={(id) => setView(id === 'lanes' || id === 'cost' || id === 'path' ? id : 'steps')}
          {...(can.stop ? { onStop: () => void act(() => api.work.stopTask(row.projectId, row.taskId)) } : {})}
        />
      )}
      {host
        ? createPortal(
            view === 'path' ? (
              path.spans.length > 0 ? (
                <div className="ap-task__path">
                  {path.failure ? (
                    <p role="alert" className="ap-task__failure">
                      <XCircle aria-hidden="true" />
                      <span>
                        <strong>{path.failure.spanId ? `Failed at ${path.failure.title.replace(/^Failed · /, '')}` : 'The run failed'}</strong>
                        {path.failure.inFix ? ` in fix attempt ${row.fixAttempts ?? ''}`.trimEnd() : ''}
                        {': '}
                        {path.failure.error.replace(/\s+/g, ' ').slice(0, 300)}
                      </span>
                    </p>
                  ) : null}
                  <CriticalPath
                    className="ap-task__path-card"
                    title={run.data?.factory.name ?? row.taskId}
                    agents={path.agents}
                    spans={path.spans.map((s) => (path.failed.includes(s.id) ? { ...s, icon: <XCircle className="ap-task__path-fail" /> } : s))}
                    edges={path.edges}
                    tickEvery={path.tickEvery}
                    autoPlay={false}
                    agentColumnLabel="Stage"
                    hint={`Solid connectors are the longest chain: speeding up any other step does not make the task finish sooner.${path.collapsed ? " The wait for checks before the fix run is shortened." : ""}`}
                  />
                </div>
              ) : (
                <p className="ap-muted ap-task__lanes-empty">No step has run yet.</p>
              )
            ) : view === 'cost' ? (
              costSteps.length > 0 ? (
                <CostWaterfall
                  className="ap-task__cost-card"
                  title="What the task cost"
                  subtitle={run.data?.factory.name ?? row.taskId}
                  steps={costSteps}
                  autoPlay={false}
                  live={live}
                  emptyLabel="No step has run yet."
                />
              ) : (
                <p className="ap-muted ap-task__lanes-empty">No step has run yet.</p>
              )
            ) : lanes.lanes.length > 0 ? (
              <AgentLanes
                className="ap-task__lanes-card"
                title="Steps by stage"
                lanes={lanes.lanes.map((l) => ({ ...l, icon: ICON.implement }))}
                windowMinutes={lanes.windowMinutes}
                tickMinutes={lanes.tickMinutes}
                autoPlay={false}
                rangeLabel={`Whole run · ${agoLabel(lanes.windowMinutes).slice(1)}`}
                labels={{ now: live ? 'now' : 'end', tick: agoLabel }}
                needsYouLabel="Needs you"
              />
            ) : (
              <p className="ap-muted ap-task__lanes-empty">No step has run yet.</p>
            ),
            host
          )
        : null}
    </div>
  )
}
