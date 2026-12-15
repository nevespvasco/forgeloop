import { useEffect, useState, type ReactNode } from 'react'
import type { Factory } from '@shared/domain'
import { isClaudeCli, isProviderAdded, newCommandAccess, type CommandAccessLevel } from '@shared/domain-helpers'
import { api } from '@/api'
import { Field, Select, Switch } from '@/components/Fields'
import { useCatalog } from '@/state/catalog'
import { CommandAccessEditor } from '../CommandAccessEditor'
import { Icon, type IconName } from '@/components/Icon'
import { cleanBudget } from '@/lib/budget'
import { globalCeilings } from '@shared/spend'
import { LimitInput } from '@/components/LimitInput'
import { errorMessage } from '@/lib/errors'
import { countCommandSteps, countDeviceSteps } from '@/lib/steps'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'
import { SaveAsDefault } from '../SaveAsDefault'
import { AutonomyEditor } from '../AutonomyEditor'
import { PauseAutonomy } from '../PauseAutonomy'
import { supervisedPolicy } from '@shared/autonomy-helpers'
import type { FactoryDraft } from '../useFactoryDraft'
import { Card } from '@/components/Card'
import { CardHeader, InfoTip } from '@nevespvasco/dark-ui-kit'
import { Callout } from '@/components/Callout'

const LEVEL_NAMES: Record<CommandAccessLevel, string> = { edits: 'Edits only', allowed: 'Allowed commands', all: 'Everything' }

export type SettingsPart = 'budget' | 'safety' | 'agents'

/** A group of settings in the drawer: a titled card, so every part reads the same way. */
function Group({ icon, title, description, action, children }: { icon: IconName; title: string; description?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <Card as="section" className="factory-settings__group" aria-label={title}>
      <CardHeader icon={<Icon name={icon} size={18} />} title={title} description={description} action={action} />
      {children}
    </Card>
  )
}

/** Run limits, command trust and agent options for one factory, one part of the drawer at a time. */
export function SafetyPanel({ draft, part = 'budget' }: { draft: FactoryDraft; part?: SettingsPart }) {
  // The body calls hooks; returning before them while the draft loads would change their order between renders.
  return draft.factory ? <FactorySettingsBody draft={draft} factory={draft.factory} part={part} /> : null
}

function FactorySettingsBody({ draft, factory, part }: { draft: FactoryDraft; factory: NonNullable<FactoryDraft['factory']>; part: SettingsPart }) {
  const appForEachOn = useCatalog((s) => s.settings.data?.forEach?.enabled === true)
  const { update } = draft
  const commands = countCommandSteps(factory.steps) + countDeviceSteps(factory.steps)
  const budget = factory.budget
  const projectPath = factory.context.projectPath

  const setBudget = (patch: { maxCostUsd?: number | undefined; maxTokens?: number | undefined }): void =>
    update((f) => {
      const next = { maxCostUsd: f.budget?.maxCostUsd, maxTokens: f.budget?.maxTokens, ...patch }
      return withBudget(f, cleanBudget(next.maxCostUsd, next.maxTokens))
    })

  const providers = useCatalog((s) => s.providers.data)
  // A run budget cannot be looser than the daily limits for all providers (ADR-0058).
  const ceilings = globalCeilings(useCatalog((s) => s.settings.data))
  const claude = providers.find((p) => isProviderAdded(p) && isClaudeCli(p))
  const claudeDefault = claude?.commandAccess
  // Shown when the Claude CLI is in the user's list, or the factory already carries a setting that would otherwise be hidden.
  const showAccess = claude !== undefined || factory.commandAccess !== undefined
  const effectiveLevel: CommandAccessLevel = factory.commandAccess?.level ?? claudeDefault?.level ?? 'edits'
  const wantsSuggestions = showAccess && factory.commandAccess?.level === 'allowed' && !!projectPath
  const [suggestions, setSuggestions] = useState<string[]>([])
  useEffect(() => {
    if (!wantsSuggestions) return
    let current = true
    api.factories.suggestCommands(factory.id).then(
      (found) => current && setSuggestions(found),
      () => current && setSuggestions([])
    )
    return () => {
      current = false
    }
  }, [wantsSuggestions, factory.id, projectPath])

  /** `own` starts from what the provider says, so the lists the user already tuned there are kept; the level is then chosen in the editor below. */
  const setAccessChoice = (choice: 'inherit' | 'own'): void =>
    update((f) => {
      const { commandAccess: _access, unattendedCommandAccess: _unattended, ...rest } = f
      if (choice === 'inherit') return rest
      return { ...rest, commandAccess: { ...(f.commandAccess ?? claudeDefault ?? newCommandAccess()) } }
    })

  const setUnattended = async (on: boolean): Promise<void> => {
    if (on) {
      const ok = await confirm({
        title: 'Give CI and scheduled runs the same access?',
        message:
          'Runs started by a followed pull request or a schedule would be able to edit files and run commands without anyone watching. CI runs read logs and pull request text that other people can write, so a crafted message could make the model run commands on this computer. Commands on the ask-first list still wait for you. Imported factories never inherit this setting.',
        confirmLabel: 'Allow unattended runs',
        danger: true
      })
      if (!ok) return
    }
    update((f) => {
      const { unattendedCommandAccess: _old, ...rest } = f
      return on ? { ...rest, unattendedCommandAccess: true } : rest
    })
  }

  const setTrust = async (on: boolean): Promise<void> => {
    if (on) {
      const ok = await confirm({
        title: 'Trust commands in this factory?',
        message:
          'Command steps will run immediately, without showing you the command first. Anyone who can change this factory can then run any shell command as you. Imported factories never inherit this setting.',
        confirmLabel: 'Trust commands',
        danger: true
      })
      if (!ok) return
    }
    update((f) => {
      const { trustCommands: _old, ...rest } = f
      return on ? { ...rest, trustCommands: true } : rest
    })
  }

  return (
    <div className="stack">
      {part === 'budget' ? (
        <>
          <Group icon="barChart" title="Budget" description={<>Stops a run once it passes a limit. Both are optional. <InfoTip topic="the budget" text="The run fails with “Budget exceeded”. Leave a box empty for no limit." /></>}>
            <div className="form-row">
              <Field label="Max cost (USD)" hint="Uses provider pricing from Settings. Steps without pricing are not counted.">
                {(id) => (
                  <LimitInput id={id} label="Max cost" prefix="$" value={budget?.maxCostUsd} placeholder="No limit" ceilings={ceilings} onCommit={(maxCostUsd) => setBudget({ maxCostUsd })} />
                )}
              </Field>
              <Field label="Max tokens" hint="Input and output tokens of the whole run.">
                {(id) => (
                  <LimitInput id={id} label="Max tokens" integer value={budget?.maxTokens} placeholder="No limit" ceilings={ceilings} onCommit={(maxTokens) => setBudget({ maxTokens })} />
                )}
              </Field>
            </div>
            <SaveAsDefault factory={factory} section="budget" />
          </Group>

          <Group icon="layers" title="For each item" description="Steps that run once per item.">
            <Field label="Steps that run once per item" hint="Each copy costs like a run of its own, and you are asked before the copies start unless this factory’s autonomy allows it. Importing always goes back to the app default.">
              {(id) => (
                <Select id={id} value={factory.forEach ?? 'inherit'} onChange={(e) => update((f) => ({ ...f, forEach: e.target.value as 'inherit' | 'on' | 'off' }))}>
                  <option value="inherit">Use the app default ({appForEachOn ? 'on' : 'off'})</option>
                  <option value="on">On for this factory</option>
                  <option value="off">Off for this factory</option>
                </Select>
              )}
            </Field>
          </Group>
        </>
      ) : null}

      {part === 'safety' ? (
        <>
          <Group icon="terminal" title="Commands" description="Whether command and device steps ask before they run.">
            <Switch
              checked={factory.trustCommands === true}
              onChange={(on) => void setTrust(on)}
              label="Trust commands (run without asking)"
              showDescription
              description={
                commands > 0
                  ? `Off by default. This factory has ${commands} command or device step${commands === 1 ? '' : 's'}; each one asks for approval before it runs.`
                  : 'Off by default. Applies to command and device steps; this factory has none yet.'
              }
            />
            {factory.trustCommands ? (
              <Callout tone="warning" role="note" icon={<Icon name="alert" size={16} />} title="Commands run without asking">
                Command steps run immediately with your permissions, including on a schedule. Only enable this for factories you wrote or reviewed.{' '}
                <InfoTip topic="trusted commands" text="Exporting never includes this setting, and importing always resets it." />
              </Callout>
            ) : null}
          </Group>

          {showAccess ? (
            <Group
              icon="shield"
              title="What the Claude CLI may run"
              description={<>While it works on a model step, the Claude CLI can run shell commands such as your tests. <InfoTip topic="command access" text="Commands that start with an entry of the ask-first list pause the step and wait for your answer. A command you deny is refused and the model carries on without it. Exporting never includes this setting, and importing always resets it to Edits only." /></>}
            >
              <Field label="Command access" hint={factory.commandAccess ? 'This factory has its own setting.' : `Following the provider's default${claudeDefault ? ` (${LEVEL_NAMES[claudeDefault.level]})` : ' (Edits only)'}, set in Settings → Providers.`}>
                {(id) => (
                  <Select id={id} value={factory.commandAccess ? 'own' : 'inherit'} onChange={(e) => setAccessChoice(e.target.value as 'inherit' | 'own')}>
                    <option value="inherit">Use the provider's default</option>
                    <option value="own">Choose for this factory</option>
                  </Select>
                )}
              </Field>
              {factory.commandAccess ? (
                <CommandAccessEditor value={factory.commandAccess} suggestions={suggestions} onChange={(commandAccess) => update((f) => ({ ...f, commandAccess }))} />
              ) : null}
              {effectiveLevel !== 'edits' ? (
                <>
                  <Switch
                    checked={factory.unattendedCommandAccess === true}
                    onChange={(on) => void setUnattended(on)}
                    label="Also on CI and scheduled runs"
                    showDescription
                    description="Off by default. Runs started by a followed pull request or a schedule have nobody watching, so they only propose changes."
                  />
                  {factory.unattendedCommandAccess ? (
                    <Callout tone="warning" role="note" icon={<Icon name="alert" size={16} />} title="Unattended runs can edit files and run commands">
                      CI runs read logs and pull request text that other people can write, and the model can be talked into acting on it. Commands on the ask-first list
                      still wait for you; everything else runs without anyone watching. Only turn this on for repositories where you trust everyone who can open a pull request.
                    </Callout>
                  ) : null}
                </>
              ) : null}
            </Group>
          ) : null}

          <Group icon="shield" title="Autonomy" description={<>How much this factory's runs may do without you. <InfoTip topic="autonomy" text="Supervised is how the app always worked. A policy stays on this computer: exporting never includes it, and importing always resets it to Supervised." /></>}>
            <Field label="Policy" hint={factory.autonomy ? 'This factory has its own.' : 'Following the default in Settings → General (Supervised unless you changed it).'}>
              {(id) => (
                <Select
                  id={id}
                  value={factory.autonomy ? 'own' : 'inherit'}
                  onChange={(e) =>
                    update((f) => {
                      const { autonomy: _old, ...rest } = f
                      return e.target.value === 'own' ? { ...rest, autonomy: supervisedPolicy() } : rest
                    })
                  }
                >
                  <option value="inherit">Use the app default</option>
                  <option value="own">Choose for this factory</option>
                </Select>
              )}
            </Field>
            {factory.autonomy ? <AutonomyEditor value={factory.autonomy} onChange={(autonomy) => update((f) => ({ ...f, autonomy }))} /> : null}
            <PauseAutonomy />
          </Group>
        </>
      ) : null}

      {part === 'agents' ? (
        <Group icon="sparkles" title="Agent sessions" description={<>For agents (the Agent Client Protocol and the Claude CLI): whether the steps share one conversation with the agent. <InfoTip topic="agent sessions" text="One session per step is how it always worked. Sharing lets a later step build on what the agent already read and did instead of reading the project again, and a resumed run can continue the agent's own session when it supports that. A conversation that grows past about 160k tokens is handed to a fresh one. Other providers ignore this." /></>}>
          <Field label="Sessions">
            {(id) => (
              <Select
                id={id}
                value={factory.sessions ?? 'per-step'}
                onChange={(e) =>
                  update((f) => {
                    const { sessions: _old, ...rest } = f
                    return e.target.value === 'per-step' ? rest : { ...rest, sessions: e.target.value as 'shared' | 'by-kind' | 'by-phase' }
                  })
                }
              >
                <option value="per-step">One per step</option>
                <option value="shared">One for the whole run</option>
                <option value="by-kind">Shared, but review and test steps start fresh</option>
                <option value="by-phase">Shared within each top-level step, review and test steps fresh</option>
              </Select>
            )}
          </Field>
          <Switch
            label="Send device screenshots to the agent"
            showDescription
            description="When a device step took screenshots, an agent that accepts images gets the latest ones (up to three) with its next prompt."
            checked={factory.attachScreenshots === true}
            onChange={(on) =>
              update((f) => {
                const { attachScreenshots: _old, ...rest } = f
                return on ? { ...rest, attachScreenshots: true } : rest
              })
            }
          />
        </Group>
      ) : null}
    </div>
  )
}

function withBudget(factory: Factory, budget: Factory['budget']): Factory {
  const { budget: _old, ...rest } = factory
  return budget ? { ...rest, budget } : rest
}
