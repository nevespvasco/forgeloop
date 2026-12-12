import { useEffect, useState } from 'react'
import { Button, ContextWindow, CostWaterfall, EmptyState, FlowBuilder, Switch, type FlowStep } from '@nevespvasco/dark-ui-kit'
import type { ChecklistItem, DetectedCommands, EnvView, ProjectCard, PromotionChoice } from '@autopilot/shared/api'
import type { EditionProjectConfig, StateEvent } from '@autopilot/shared/types'
import { STATE_EVENTS } from '@autopilot/shared/types'
import { sourceLabel } from '@autopilot/shared/source-label'
import { Bot, CheckCheck, ClipboardList, Code2, GitBranch, GitMerge, GitPullRequest, Workflow } from 'lucide-react'
import { api } from '../api'
import { errorText, useLoad } from '../hooks'
import { contextOf, costStepsOf } from '../lib/cost'
import { EVENT_LABEL, formIssues, joinList, parseLimit, parsePercent, setState, splitList } from '../lib/setup'

/** The fixed spine every task follows (ADR-0094), drawn with the kit's flow canvas so the person sees what will happen. */
const SPINE: FlowStep[] = [
  { id: 'take', icon: <ClipboardList />, title: 'Take the task', subtitle: 'Ready and assigned to you', kind: 'Intake', description: 'Moves it to the "work started" state.' },
  { id: 'worktree', icon: <GitBranch />, title: 'Make a worktree', subtitle: 'From the integration branch', kind: 'Git', description: 'Filtered .env, detected install. Never your project folder.' },
  { id: 'build', icon: <Code2 />, title: 'Plan and implement', subtitle: 'Model, tier chosen per step', kind: 'Agent', description: 'Project skills first.' },
  { id: 'verify', icon: <Workflow />, title: 'Verify until clean', subtitle: 'Your tests plus the reviews the task needs', kind: 'Loop', description: 'Security, architecture, design, UI, data, API, performance, dependencies.' },
  { id: 'pr', icon: <GitPullRequest />, title: 'Open the pull request', subtitle: 'Into the integration branch', kind: 'Pull request', description: 'Plan in the body, reviewers when checks pass.' },
  { id: 'ci', icon: <CheckCheck />, title: 'Follow the checks', subtitle: 'Fix until green or blocked', kind: 'CI', description: 'At most the number of attempts you set.' },
  { id: 'merge', icon: <GitMerge />, title: 'Merge on approval', subtitle: 'Only with a human approval', kind: 'Merge', description: 'Resolved threads and no open topic. Never production.' },
  { id: 'back', icon: <Bot />, title: 'Write back', subtitle: 'State, follow-ups, worktree removed', kind: 'Tracker', description: 'The task ends here.' }
]

/** `focus` opens that project's setup, as when the command menu chose it. */
export function ProjectsView({ onChanged, focus }: { onChanged(): void; focus?: string | undefined }) {
  const board = useLoad(() => api.work.board())
  const [selected, setSelected] = useState<string | undefined>(focus)
  const [problem, setProblem] = useState<string | undefined>()

  const add = async (): Promise<void> => {
    try {
      const path = await api.project.pickDirectory()
      if (!path) return
      const card = await api.setup.addProject(path)
      setProblem(undefined)
      await board.reload()
      setSelected(card.id)
      onChanged()
    } catch (error) {
      setProblem(errorText(error))
    }
  }

  const projects = board.data?.projects ?? []
  const chosen = projects.find((p) => p.id === selected)

  return (
    <>
      <header className="ap-head">
        <h1>Projects</h1>
        <Button variant="primary" size="sm" onClick={() => void add()}>Add a project</Button>
      </header>
      {problem ? <p role="alert" className="ap-card">{problem}</p> : null}
      {board.loading ? <p className="ap-muted" role="status">Loading…</p> : null}
      {board.error ? <p role="alert" className="ap-card">Could not read the projects: {board.error}</p> : null}
      {!board.loading && projects.length === 0 ? <EmptyState title="No projects yet" description="A project is a folder with a git repository. Each one has its own tasks, branches and rules." /> : null}
      <ul className="ap-list" aria-label="Projects">
        {projects.map((p) => (
          <li key={p.id} className="ap-card">
            <div className="ap-row">
              <strong>{p.name}</strong>
              <span className="ap-code">{p.path}</span>
              <span className="ap-faint">{sourceLabel(p.source)} · {p.enabled ? 'on' : 'off'}{p.ready ? '' : ' · setup incomplete'}</span>
              <Button size="sm" onClick={() => setSelected(selected === p.id ? undefined : p.id)} aria-expanded={selected === p.id}>{selected === p.id ? 'Close' : 'Set up'}</Button>
            </div>
          </li>
        ))}
      </ul>
      {chosen ? <LastTask key={`last-${chosen.id}`} projectId={chosen.id} runId={lastRunId(board.data?.tasks ?? [], chosen.id)} /> : null}
      {chosen ? <Setup key={chosen.id} project={chosen} onSaved={() => { void board.reload(); onChanged() }} onRemoved={() => { setSelected(undefined); void board.reload(); onChanged() }} /> : null}
      <section className="ap-card" aria-label="How a task runs">
        <h2>How a task runs</h2>
        <FlowBuilder className="ap-flow" title="Every task" steps={SPINE} hint="The middle is chosen per task; the steps around it never change." canvasHeight={SPINE.length * 146} labels={{ run: 'Preview', running: 'Previewing' }} />
      </section>
    </>
  )
}

/** The run of the project's most recently touched task that has one. */
function lastRunId(tasks: readonly { projectId: string; runId?: string | undefined; updatedAt: number }[], projectId: string): string | undefined {
  return tasks.filter((t) => t.projectId === projectId && t.runId).sort((a, b) => b.updatedAt - a.updatedAt)[0]?.runId
}

/** What the project's latest task cost, step by step, and what filled the model's window at its last step. */
function LastTask({ projectId, runId }: { projectId: string; runId: string | undefined }) {
  const run = useLoad(async () => (runId ? api.runs.get(runId) : null), [projectId, runId])
  if (!runId) return <section className="ap-card ap-muted" aria-label="Last task">No task has run in this project yet.</section>
  if (run.loading) return <p className="ap-muted" role="status">Loading the last task…</p>
  if (run.error) return <p role="alert" className="ap-card">Could not read the last task: {run.error}</p>
  const steps = costStepsOf(run.data ?? undefined)
  const context = contextOf(run.data ?? undefined)
  return (
    <section className="ap-cost-pair" aria-label="Last task">
      <CostWaterfall title="Last task" subtitle={run.data?.factory.name} steps={steps} autoPlay={false} live={run.data?.status === 'running'} emptyLabel="No step has run yet." />
      {context?.limit ? (
        <ContextWindow title="What the model saw last" model={{ name: context.model }} categories={context.categories} limit={context.limit} warnAt={0.8} showAction={false} />
      ) : (
        <section className="ap-card ap-context">
          <h2>What the model saw last</h2>
          <p className="ap-muted">{context ? `${context.model} did not report the size of its window.` : 'No model step has recorded its prompt yet.'}</p>
        </section>
      )}
    </section>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="ap-field"><span>{label}</span>{children}</label>
}

function Setup({ project, onSaved, onRemoved }: { project: ProjectCard; onSaved(): void; onRemoved(): void }) {
  const [config, setConfig] = useState<EditionProjectConfig | undefined>()
  const [branches, setBranches] = useState<string[]>([])
  const [checklist, setChecklist] = useState<ChecklistItem[]>([])
  const [env, setEnv] = useState<EnvView | undefined>()
  const [commands, setCommands] = useState<DetectedCommands | undefined>()
  const [promotions, setPromotions] = useState<PromotionChoice[]>([])
  const [states, setStates] = useState<string[]>([])
  const [vaults, setVaults] = useState<{ id: string; name: string }[]>([])
  const [message, setMessage] = useState<{ ok: boolean; text: string } | undefined>()
  const [newBranch, setNewBranch] = useState('develop')
  const [overrideKey, setOverrideKey] = useState('')
  const [overrideValue, setOverrideValue] = useState('')

  const refresh = async (): Promise<void> => {
    const [c, b, l, e, cmd] = await Promise.all([api.setup.get(project.id), api.setup.branches(project.id).catch(() => []), api.setup.checklist(project.id).catch(() => []), api.setup.env(project.id).catch(() => undefined), api.setup.commands(project.id).catch(() => undefined)])
    setConfig(c)
    setBranches(b)
    setChecklist(l)
    setEnv(e)
    setCommands(cmd)
    setPromotions(await api.setup.promotionChoices(project.id).catch(() => []))
    setStates(await api.setup.sourceStates(project.id).catch(() => []))
    setVaults((await api.settings.get().catch(() => undefined))?.integrations.obsidian.vaults.map((v) => ({ id: v.id, name: v.name })) ?? [])
  }
  useEffect(() => {
    refresh().catch((e) => setMessage({ ok: false, text: errorText(e) }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id])

  if (!config) return <p className="ap-muted" role="status">Loading the setup…</p>
  const patch = (next: Partial<EditionProjectConfig>): void => setConfig({ ...config, ...next })
  const issues = formIssues(config, branches)

  const save = async (next: EditionProjectConfig = config): Promise<void> => {
    try {
      await api.setup.save(project.id, next)
      setMessage({ ok: true, text: 'Saved.' })
      await refresh()
      onSaved()
    } catch (error) {
      setMessage({ ok: false, text: errorText(error) })
    }
  }
  const run = async (action: () => Promise<unknown>): Promise<void> => {
    try {
      await action()
      setMessage(undefined)
      await refresh()
    } catch (error) {
      setMessage({ ok: false, text: errorText(error) })
    }
  }

  return (
    <section className="ap-card" aria-label={`Setup of ${project.name}`}>
      <h2>{project.name}</h2>
      <div className="ap-row">
        <Switch checked={config.enabled} aria-label="Autonomy for this project" onCheckedChange={(on) => void save({ ...config, enabled: on })} />
        <span>{config.enabled ? 'Autonomy is on for this project' : 'Autonomy is off'}</span>
      </div>
      {!config.enabled && issues.length > 0 ? <ul className="ap-list ap-faint">{issues.map((i) => <li key={i}>{i}</li>)}</ul> : null}
      {message ? <p role={message.ok ? 'status' : 'alert'} className={message.ok ? 'ap-muted' : undefined}>{message.text}</p> : null}

      <h3>Where tasks come from</h3>
      <div className="ap-row">
        <Field label="Source">
          <select value={config.source.kind} onChange={(e) => patch({ source: e.target.value === 'notion' ? { kind: 'notion' } : e.target.value === 'obsidian' ? { kind: 'obsidian', statusField: 'status' } : { kind: 'linear' } })}>
            <option value="linear">Linear</option>
            <option value="notion">Notion</option>
            <option value="obsidian">Obsidian notes</option>
          </select>
        </Field>
        {config.source.kind === 'linear' ? (
          <Field label="Team key (optional)">
            <input value={config.source.teamKey ?? ''} maxLength={20} onChange={(e) => patch({ source: { kind: 'linear', ...(e.target.value ? { teamKey: e.target.value.toUpperCase() } : {}) } })} />
          </Field>
        ) : config.source.kind === 'obsidian' ? (
          <ObsidianSourceFields source={config.source} vaults={vaults} onChange={(source) => patch({ source })} />
        ) : (
          <>
            <Field label="People property"><input value={config.source.assigneeProperty ?? ''} onChange={(e) => patch({ source: { ...config.source, kind: 'notion', assigneeProperty: e.target.value } })} /></Field>
            <Field label="Your Notion user id"><input value={config.source.assigneeUserId ?? ''} onChange={(e) => patch({ source: { ...config.source, kind: 'notion', assigneeUserId: e.target.value } })} /></Field>
            <Field label="Status property"><input value={config.source.statusProperty ?? ''} onChange={(e) => patch({ source: { ...config.source, kind: 'notion', statusProperty: e.target.value } })} /></Field>
          </>
        )}
        <Field label="Ready states (comma separated)">
          <input value={joinList(config.readyStates)} list="ap-states" onChange={(e) => patch({ readyStates: splitList(e.target.value) })} />
        </Field>
      </div>
      <datalist id="ap-states">{states.map((s) => <option key={s} value={s} />)}</datalist>

      <h3>States your tasks move through</h3>
      <p className="ap-faint">Leave one empty to leave the task where it is for that event.</p>
      <div className="ap-row">
        {STATE_EVENTS.map((event: StateEvent) => (
          <Field key={event} label={EVENT_LABEL[event]}>
            <input value={config.stateMap[event] ?? ''} list="ap-states" onChange={(e) => setConfig(setState(config, event, e.target.value))} />
          </Field>
        ))}
      </div>

      <h3>Branches</h3>
      <div className="ap-row">
        <Field label="Integration branch (where work lands)">
          <select value={config.integrationBranch} onChange={(e) => patch({ integrationBranch: e.target.value })}>
            {[...new Set([config.integrationBranch, ...branches])].map((b) => <option key={b} value={b}>{b}</option>)}
          </select>
        </Field>
        <Field label="Production branches (never touched)">
          <input value={joinList(config.prodBranches)} onChange={(e) => patch({ prodBranches: splitList(e.target.value) })} />
        </Field>
      </div>
      {!branches.includes(config.integrationBranch) ? (
        <div className="ap-row">
          <Field label="New integration branch"><input value={newBranch} onChange={(e) => setNewBranch(e.target.value)} /></Field>
          <Button size="sm" onClick={() => void run(async () => { await api.setup.createIntegrationBranch(project.id, newBranch); patch({ integrationBranch: newBranch }) })}>Create it from the current branch</Button>
        </div>
      ) : null}

      <h3>Review and merge</h3>
      <div className="ap-row">
        <Field label="Reviewers (GitHub users)"><input value={joinList(config.reviewers.users)} onChange={(e) => patch({ reviewers: { ...config.reviewers, users: splitList(e.target.value) } })} /></Field>
        <Field label="Review teams"><input value={joinList(config.reviewers.teams)} onChange={(e) => patch({ reviewers: { ...config.reviewers, teams: splitList(e.target.value) } })} /></Field>
        <Field label="Fix attempts before blocking"><input type="number" min={1} max={10} value={config.maxFixAttempts} onChange={(e) => patch({ maxFixAttempts: Math.min(10, Math.max(1, Number(e.target.value) || 1)) })} /></Field>
      </div>

      <h3>Cost and concurrency</h3>
      <div className="ap-row">
        <Field label="Tasks at once in this project (working or waiting for checks; empty = no limit)"><input inputMode="numeric" value={config.maxActiveTasks ?? ''} onChange={(e) => patch({ maxActiveTasks: parseLimit(e.target.value, config.maxActiveTasks) })} /></Field>
        <Field label="Window kept for fixes (%)"><input inputMode="numeric" value={Math.round(config.reserveFraction * 100)} onChange={(e) => patch({ reserveFraction: parsePercent(e.target.value, config.reserveFraction) })} /></Field>
        <Field label="Sub-agents at most"><input type="number" min={0} max={4} value={config.maxSubagents} onChange={(e) => patch({ maxSubagents: Math.min(4, Math.max(0, Number(e.target.value) || 0)) })} /></Field>
      </div>

      <h3>After the merge</h3>
      <Field label="What shows a task reached production (read only)">
        <select value={JSON.stringify(config.promotion)} onChange={(e) => patch({ promotion: JSON.parse(e.target.value) as EditionProjectConfig['promotion'] })}>
          {[...promotions.map((p) => p.signal), config.promotion].filter((s, i, all) => all.findIndex((o) => JSON.stringify(o) === JSON.stringify(s)) === i).map((s) => {
            const found = promotions.find((p) => JSON.stringify(p.signal) === JSON.stringify(s))
            return <option key={JSON.stringify(s)} value={JSON.stringify(s)}>{found?.label ?? (s.kind === 'none' ? 'Do not follow it' : s.kind)}{found?.suggested ? ' (suggested)' : ''}</option>
          })}
        </select>
      </Field>

      <h3>Skills and environment</h3>
      <Field label="Allowed skill sources, owner/repo@commit (one per line)">
        <textarea value={config.skillRepos.join('\n')} onChange={(e) => patch({ skillRepos: splitList(e.target.value) })} />
      </Field>
      <div className="ap-row">
        <Switch checked={config.learnSkills} aria-label="Learn skills from repeated failures" onCheckedChange={(on) => patch({ learnSkills: on })} />
        <span>When the same check fails on three tasks, propose a skill for it as a pull request to the integration branch</span>
      </div>
      <Field label="Hosts that mean production (values pointing at them are never copied)">
        <input value={joinList(config.prodHosts)} onChange={(e) => patch({ prodHosts: splitList(e.target.value) })} />
      </Field>
      {env ? (
        <div>
          <p className="ap-muted">Names only, never values. Files: {env.files.join(', ') || 'none'}.</p>
          {env.missing.length ? <p role="alert">Missing: {env.missing.join(', ')}</p> : null}
          {env.suspectedProd.length ? <p>Look like production, so not copied: {env.suspectedProd.join(', ')}</p> : null}
          {env.overrides.length ? <p>With their own value for the worktree: {env.overrides.join(', ')}</p> : null}
          <div className="ap-row">
            <Field label="Variable"><input value={overrideKey} onChange={(e) => setOverrideKey(e.target.value)} /></Field>
            <Field label="Value used on the worktree"><input type="password" autoComplete="off" value={overrideValue} onChange={(e) => setOverrideValue(e.target.value)} /></Field>
            <Button size="sm" disabled={!overrideKey || !overrideValue} onClick={() => void run(async () => { await api.setup.setEnvOverride(project.id, overrideKey, overrideValue); setOverrideKey(''); setOverrideValue('') })}>Save value</Button>
            {env.overrides.map((k) => <Button key={k} size="sm" variant="danger" onClick={() => void run(() => api.setup.clearEnvOverride(project.id, k))}>Forget {k}</Button>)}
          </div>
        </div>
      ) : null}
      {commands ? <p className="ap-code">Commands found in {commands.source}: {[commands.install, commands.lint, commands.typecheck, commands.test, commands.build].filter(Boolean).join(' · ') || 'none'}</p> : null}

      <h3>Checklist</h3>
      <ul className="ap-list" aria-label="Checklist">
        {checklist.map((c) => (
          <li key={c.id} className="ap-check" data-ok={c.ok}>
            <span className="ap-check__mark" aria-hidden="true">{c.ok ? '✓' : '!'}</span>
            <span>{c.label}{c.ok ? '' : c.hint ? <span className="ap-faint"> — {c.hint}</span> : null}<span className="sr-only">{c.ok ? ' (ok)' : ' (to do)'}</span></span>
          </li>
        ))}
      </ul>

      <div className="ap-actions">
        <Button variant="danger" size="sm" onClick={() => void run(async () => { await api.setup.removeProject(project.id); onRemoved() })}>Remove project</Button>
        <Button variant="primary" size="sm" onClick={() => void save()}>Save</Button>
      </div>
    </section>
  )
}

type ObsidianSource = Extract<EditionProjectConfig['source'], { kind: 'obsidian' }>

/**
 * Where the tasks are in a vault (ADR-0102): a folder, the header field that holds the status, and the person. Every part is needed,
 * the assignee included: there is no "every ready note". Autopilot rewrites the status line of a note and nothing else.
 */
function ObsidianSourceFields({ source, vaults, onChange }: { source: ObsidianSource; vaults: { id: string; name: string }[]; onChange(source: ObsidianSource): void }) {
  const set = (patch: Partial<ObsidianSource>): void => onChange({ ...source, ...patch })
  return (
    <>
      <Field label="Vault">
        <select value={source.vaultId ?? ''} onChange={(e) => set({ vaultId: e.target.value || undefined })}>
          <option value="">Choose a vault…</option>
          {vaults.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </select>
      </Field>
      <Field label="Folder of the tasks"><input value={source.folder ?? ''} maxLength={400} placeholder="Tasks" onChange={(e) => set({ folder: e.target.value })} /></Field>
      <Field label="Status field"><input value={source.statusField} maxLength={59} onChange={(e) => set({ statusField: e.target.value || 'status' })} /></Field>
      <Field label="Assignee field"><input value={source.assigneeField ?? ''} maxLength={59} placeholder="assignee" onChange={(e) => set({ assigneeField: e.target.value })} /></Field>
      <Field label="Your name in that field (required)"><input value={source.assigneeValue ?? ''} maxLength={120} onChange={(e) => set({ assigneeValue: e.target.value })} /></Field>
    </>
  )
}
