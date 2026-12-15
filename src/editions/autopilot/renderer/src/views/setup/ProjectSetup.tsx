import { useEffect, useState } from 'react'
import { Button, Switch, Tabs, TabsContent, TabsList, TabsTrigger } from '@nevespvasco/dark-ui-kit'
import type { ChecklistItem, DetectedCommands, EnvView, ProjectCard, PromotionChoice } from '@autopilot/shared/api'
import type { EditionProjectConfig } from '@autopilot/shared/types'
import { api } from '../../api'
import { errorText } from '../../hooks'
import { formIssues, issueCountByTab, SETUP_TABS, type SetupTab } from '../../lib/setup'
import { EnvironmentTab } from './EnvironmentTab'
import { LimitsTab } from './LimitsTab'
import { MergeTab } from './MergeTab'
import { SetupChecklist } from './SetupChecklist'
import { StatesTab } from './StatesTab'
import { TasksTab } from './TasksTab'

/** One project's setup (ADR-0093): five tabs of a few fields each, with what is still missing always in view beside them. */
export function ProjectSetup({ project, onSaved, onRemoved }: { project: ProjectCard; onSaved(): void; onRemoved(): void }) {
  const [config, setConfig] = useState<EditionProjectConfig | undefined>()
  const [branches, setBranches] = useState<string[]>([])
  const [checklist, setChecklist] = useState<ChecklistItem[]>([])
  const [env, setEnv] = useState<EnvView | undefined>()
  const [commands, setCommands] = useState<DetectedCommands | undefined>()
  const [promotions, setPromotions] = useState<PromotionChoice[]>([])
  const [states, setStates] = useState<string[]>([])
  const [vaults, setVaults] = useState<{ id: string; name: string }[]>([])
  const [appSuggestion, setAppSuggestion] = useState<{ command: string; url: string } | null>(null)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | undefined>()
  const [tab, setTab] = useState<SetupTab>('tasks')

  const refresh = async (): Promise<void> => {
    const [c, b, l, e, cmd] = await Promise.all([api.setup.get(project.id), api.setup.branches(project.id).catch(() => []), api.setup.checklist(project.id).catch(() => []), api.setup.env(project.id).catch(() => undefined), api.setup.commands(project.id).catch(() => undefined)])
    setConfig(c)
    setBranches(b)
    setChecklist(l)
    setEnv(e)
    setCommands(cmd)
    setPromotions(await api.setup.promotionChoices(project.id).catch(() => []))
    setStates(await api.setup.sourceStates(project.id).catch(() => []))
    setAppSuggestion(await api.setup.suggestApp(project.id).catch(() => null))
    setVaults((await api.settings.get().catch(() => undefined))?.integrations.obsidian.vaults.map((v) => ({ id: v.id, name: v.name })) ?? [])
  }
  useEffect(() => {
    refresh().catch((e) => setMessage({ ok: false, text: errorText(e) }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id])

  if (!config) return <p className="ap-muted" role="status">Loading the setup…</p>
  const patch = (next: Partial<EditionProjectConfig>): void => setConfig({ ...config, ...next })
  const issues = formIssues(config, branches)
  const counts = issueCountByTab(issues)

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
  const tabProps = { config, patch }

  return (
    <section className="ap-card" aria-label={`Setup of ${project.name}`}>
      <header className="ap-setup__head">
        <div>
          <h2>{project.name}</h2>
          <span className="ap-code">{project.path}</span>
        </div>
        <div className="ap-row">
          <Switch checked={config.enabled} aria-label="Autonomy for this project" onCheckedChange={(on) => void save({ ...config, enabled: on })} />
          <span>{config.enabled ? 'Autonomy is on for this project' : 'Autonomy is off'}</span>
        </div>
      </header>
      {message ? <p role={message.ok ? 'status' : 'alert'} className={message.ok ? 'ap-muted' : undefined}>{message.text}</p> : null}

      <div className="ap-setup">
        <Tabs variant="underline" value={tab} onValueChange={(id) => setTab(id as SetupTab)} className="ap-setup__main">
          <TabsList aria-label="Parts of the setup" className="ap-tabs">
            {SETUP_TABS.map((t) => <TabsTrigger key={t.id} value={t.id} count={counts[t.id] > 0 ? counts[t.id] : undefined}>{t.label}</TabsTrigger>)}
          </TabsList>
          <TabsContent value="tasks" className="ap-tab"><TasksTab {...tabProps} vaults={vaults} states={states} /></TabsContent>
          <TabsContent value="states" className="ap-tab"><StatesTab {...tabProps} /></TabsContent>
          <TabsContent value="merge" className="ap-tab">
            <MergeTab {...tabProps} branches={branches} onCreateBranch={(name) => void run(async () => { await api.setup.createIntegrationBranch(project.id, name); patch({ integrationBranch: name }) })} />
          </TabsContent>
          <TabsContent value="limits" className="ap-tab"><LimitsTab {...tabProps} /></TabsContent>
          <TabsContent value="environment" className="ap-tab">
            <EnvironmentTab
              {...tabProps}
              promotions={promotions}
              env={env}
              commands={commands}
              appSuggestion={appSuggestion}
              onSetOverride={(key, value) => run(() => api.setup.setEnvOverride(project.id, key, value))}
              onClearOverride={(key) => void run(() => api.setup.clearEnvOverride(project.id, key))}
            />
          </TabsContent>
        </Tabs>
        <SetupChecklist issues={issues} checklist={checklist} enabled={config.enabled} current={tab} onOpen={setTab} />
      </div>
      <datalist id="ap-states">{states.map((s) => <option key={s} value={s} />)}</datalist>

      <div className="ap-actions ap-actions--split">
        <Button variant="danger" size="sm" onClick={() => void run(async () => { await api.setup.removeProject(project.id); onRemoved() })}>Remove project</Button>
        <Button variant="primary" size="sm" onClick={() => void save()}>Save</Button>
      </div>
    </section>
  )
}
