import { useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { Switch, Tabs, TabsContent } from 'aifactory-ui'
import type { ChecklistItem, DetectedCommands, EnvView, ProjectCard, PromotionChoice } from '@autopilot/shared/api'
import { normalizeApp } from '@autopilot/shared/task-app'
import type { EditionProjectConfig } from '@autopilot/shared/types'
import { api } from '../../api'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { ProjectRoute } from '../../components/ProjectRoute'
import { Button, DetailHead, ErrorNote, Frame, Loading, MoreMenu, SaveBar, Section, TabBar } from '../../components/ui'
import { errorText } from '../../hooks'
import type { ProjectTab, Route } from '../../lib/route'
import { formIssues, issueCountByTab, leftToDo, SETUP_TABS, type LeftItem } from '../../lib/setup'
import { useReportUnsaved } from '../../lib/unsaved'
import { AdvancedTab } from './AdvancedTab'
import { EnvironmentTab } from './EnvironmentTab'
import { LimitsTab } from './LimitsTab'
import { MergeTab } from './MergeTab'
import { TasksTab } from './TasksTab'

interface Facts {
  branches: string[]
  checklist: ChecklistItem[]
  env?: EnvView
  commands?: DetectedCommands
  promotions: PromotionChoice[]
  states: string[]
  vaults: { id: string; name: string }[]
  app: { command: string; url: string } | null
}
const NOTHING: Facts = { branches: [], checklist: [], promotions: [], states: [], vaults: [], app: null }

const text = (config: EditionProjectConfig): string => JSON.stringify(normalizeApp(config))

/**
 * One project: whether it works by itself, what is left to do, and its setup (ADR-0178). What is typed is a draft until Save. The switch
 * and the two actions that happen at once (a branch, a value for a variable) change only their own part of it.
 */
export function ProjectPage({ project, paused, tab: wanted, go, setUnsaved, onChanged }: { project: ProjectCard; paused: boolean; tab: ProjectTab | undefined; go(route: Route): void; setUnsaved(dirty: boolean): void; onChanged(): void }) {
  const id = project.id
  const { wide } = useContext(Frame)
  const [saved, setSaved] = useState<EditionProjectConfig | undefined>()
  const [draft, setDraft] = useState<EditionProjectConfig | undefined>()
  const [facts, setFacts] = useState<Facts | undefined>()
  const [unread, setUnread] = useState<string | undefined>()
  const [problem, setProblem] = useState<string | undefined>()
  const [switching, setSwitching] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [tab, setTab] = useState<ProjectTab>(wanted ?? 'tasks')

  /** What the app finds on this computer. Each part may fail alone: the form still works. */
  const look = useCallback(async (): Promise<void> => {
    const or = <T,>(p: Promise<T>, fallback: T): Promise<T> => p.catch(() => fallback)
    const [branches, checklist, env, commands, promotions, states, app, settings] = await Promise.all([
      or(api.setup.branches(id), []),
      or(api.setup.checklist(id), []),
      or<EnvView | undefined>(api.setup.env(id), undefined),
      or<DetectedCommands | undefined>(api.setup.commands(id), undefined),
      or(api.setup.promotionChoices(id), []),
      or(api.setup.sourceStates(id), []),
      or(api.setup.suggestApp(id), null),
      api.settings.get().catch(() => undefined)
    ])
    setFacts({ branches, checklist, ...(env ? { env } : {}), ...(commands ? { commands } : {}), promotions, states, app, vaults: settings?.integrations.obsidian.vaults.map((v) => ({ id: v.id, name: v.name })) ?? [] })
  }, [id])
  const load = useCallback(async (): Promise<void> => {
    try {
      setUnread(undefined)
      const config = await api.setup.get(id)
      setSaved(config)
      setDraft(config)
      await look()
    } catch (error) {
      setUnread(errorText(error))
    }
  }, [id, look])
  useEffect(() => void load(), [load])

  const dirty = useMemo(() => Boolean(saved && draft && text(saved) !== text(draft)), [saved, draft])
  useEffect(() => {
    setUnsaved(dirty)
    return () => setUnsaved(false)
  }, [dirty, setUnsaved])
  useReportUnsaved('project', dirty)

  const back = wide ? undefined : { label: 'All projects', onClick: () => go({ view: 'projects' }) }
  if (!saved || !draft) {
    return (
      <article className="ap-detail">
        <DetailHead title={project.name} context={project.path} back={back} />
        {unread ? <ErrorNote title="Could not read the setup" onRetry={() => void load()}>{unread}</ErrorNote> : <Loading label="Loading the setup" lines={5} />}
      </article>
    )
  }

  const known = facts ?? NOTHING
  const patch = (next: Partial<EditionProjectConfig>): void => {
    setDone(false)
    setDraft((d) => (d ? { ...d, ...next } : d))
  }
  /** A part that is stored at once: the same change goes into what is saved and into the draft, and nothing else moves. */
  const stored = (next: Partial<EditionProjectConfig>): void => {
    setSaved((s) => (s ? { ...s, ...next } : s))
    setDraft((d) => (d ? { ...d, ...next } : d))
  }
  const counts = issueCountByTab(facts ? formIssues(draft, known.branches) : [])
  const left = facts ? leftToDo(id, draft, known.branches, known.checklist) : []
  const blocked = left.some((i) => i.blocks)

  const save = async (): Promise<void> => {
    setBusy(true)
    setProblem(undefined)
    try {
      await api.setup.save(id, draft)
      setSaved(normalizeApp(draft))
      setDraft(normalizeApp(draft))
      setDone(true)
      onChanged()
      await look()
    } catch (error) {
      setProblem(errorText(error))
    } finally {
      setBusy(false)
    }
  }
  const setEnabled = async (enabled: boolean): Promise<void> => {
    try {
      await api.work.setProjectEnabled(id, enabled)
      stored({ enabled })
      setSwitching(undefined)
      onChanged()
    } catch (error) {
      setSwitching(errorText(error))
    }
  }
  const open = (route: Route): void => {
    if (route.view === 'projects' && route.projectId === id && route.tab) setTab(route.tab)
    else go(route)
  }
  const why = saved.enabled ? (paused ? 'It is on, and takes tasks again when you resume autonomy.' : 'It takes ready tasks by itself.') : dirty ? 'Save the changes first.' : blocked ? 'Finish what is left below first.' : 'It takes no tasks until you switch it on.'

  return (
    <article className="ap-detail">
      <DetailHead
        title={project.name}
        context={project.path}
        back={back}
        actions={
          <>
            <label className="ap-enable" htmlFor="ap-enabled">Work on this project by itself</label>
            <Switch id="ap-enabled" aria-describedby="ap-enabled-why" checked={saved.enabled} disabled={!saved.enabled && (dirty || blocked || !facts)} onCheckedChange={(on) => void setEnabled(on)} />
            <MoreMenu label="More actions for this project" items={[{ id: 'remove', label: 'Remove project…', danger: true, onSelect: () => setRemoving(true) }]} />
          </>
        }
      />
      <p className="ap-muted ap-why" id="ap-enabled-why">{why}</p>
      {switching ? <ErrorNote onDismiss={() => setSwitching(undefined)}>{switching}</ErrorNote> : null}
      <ProjectRoute config={draft} onOpen={setTab} />
      {facts ? <WhatIsLeft items={left} onOpen={open} /> : <Loading label="Looking at the project" lines={2} />}

      <Tabs variant="underline" className="ap-detail__tabs" value={tab} onValueChange={(t) => setTab(t as ProjectTab)}>
        <TabBar label="Parts of the setup" tabs={SETUP_TABS.map((t) => ({ ...t, count: counts[t.id] }))} />
        <TabsContent value="tasks" className="ap-tab ap-form-pane"><TasksTab config={draft} patch={patch} vaults={known.vaults} states={known.states} go={go} /></TabsContent>
        <TabsContent value="merge" className="ap-tab ap-form-pane">
          <MergeTab
            config={draft}
            patch={patch}
            branches={facts ? known.branches : [draft.integrationBranch]}
            promotions={known.promotions}
            onCreateBranch={async (name) => {
              const branches = await api.setup.createIntegrationBranch(id, name)
              setFacts((f) => (f ? { ...f, branches } : f))
              patch({ integrationBranch: name })
            }}
          />
        </TabsContent>
        <TabsContent value="environment" className="ap-tab ap-form-pane">
          {facts ? (
            <EnvironmentTab
              config={draft}
              patch={patch}
              env={known.env}
              commands={known.commands}
              appSuggestion={known.app}
              onRetry={() => void look()}
              onSetOverride={async (key, value) => {
                await api.setup.setEnvOverride(id, key, value)
                stored({ envOverrides: (await api.setup.get(id)).envOverrides })
                await look()
              }}
              onClearOverride={async (key) => {
                await api.setup.clearEnvOverride(id, key)
                stored({ envOverrides: (await api.setup.get(id)).envOverrides })
                await look()
              }}
            />
          ) : <Loading label="Reading the environment" />}
        </TabsContent>
        <TabsContent value="limits" className="ap-tab ap-form-pane"><LimitsTab config={draft} patch={patch} /></TabsContent>
        <TabsContent value="advanced" className="ap-tab ap-form-pane"><AdvancedTab config={draft} patch={patch} /></TabsContent>
      </Tabs>

      <p role="status" className={done && !dirty ? 'ap-saved' : 'sr-only'}>{done && !dirty ? 'Saved.' : ''}</p>
      {dirty ? <SaveBar busy={busy} problem={problem} onSave={() => void save()} onDiscard={() => { setDraft(saved); setProblem(undefined) }} /> : null}

      <ConfirmDialog
        open={removing}
        title={`Remove ${project.name} from Autopilot?`}
        description="Its setup and its list of tasks are deleted, with the blocked and waiting ones. This cannot be undone."
        confirmLabel="Remove project"
        danger
        onClose={() => setRemoving(false)}
        onConfirm={async () => {
          await api.setup.removeProject(id)
          setUnsaved(false)
          onChanged()
          go({ view: 'projects' })
        }}
      >
        <p>Your folder, your tasks in their own tool and the open pull requests are not touched. Past runs stay in Usage.</p>
      </ConfirmDialog>
    </article>
  )
}

/** Everything still to do, in one list, each with the button that goes there. */
function WhatIsLeft({ items, onOpen }: { items: LeftItem[]; onOpen(route: Route): void }) {
  if (items.length === 0) return null
  const list = (some: LeftItem[]) => some.map((i) => (
    <div className="ap-item" key={i.id}>
      <div className="ap-item__text">
        <span className="ap-item__label">{i.text}</span>
        {i.hint ? <span className="ap-item__hint">{i.hint}</span> : null}
      </div>
      {i.to ? <div className="ap-item__control"><Button aria-label={`${labelOf(i.to)}: ${i.text}`} onClick={() => onOpen(i.to as Route)}>{labelOf(i.to)}</Button></div> : null}
    </div>
  ))
  const must = items.filter((i) => i.blocks)
  const nice = items.filter((i) => !i.blocks)
  return (
    <>
      {must.length ? <Section title="Left to do before it can work">{list(must)}</Section> : null}
      {nice.length ? <Section title="Worth a look" hint="It can work without these, but not as well.">{list(nice)}</Section> : null}
    </>
  )
}
const labelOf = (to: Route): string => (to.view === 'projects' ? `Go to ${SETUP_TABS.find((t) => t.id === to.tab)?.label ?? 'setup'}` : 'Open integration')
