import { useEffect, useState } from 'react'
import { supervisedPolicy } from '@shared/autonomy-helpers'
import type { Factory } from '@shared/domain'
import { isClaudeCli, isProviderAdded, newCommandAccess, type CommandAccessLevel } from '@shared/domain-helpers'
import { globalCeilings } from '@shared/spend'
import { api } from '@/api'
import { Callout } from '@/components/Callout'
import { Field, Select, Switch, TextInput } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { LimitInput } from '@/components/LimitInput'
import { cleanBudget } from '@/lib/budget'
import { pluralize } from '@/lib/format'
import { countCommandSteps, countDeviceSteps } from '@/lib/steps'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { AutonomyEditor } from '../AutonomyEditor'
import { CommandAccessEditor } from '../CommandAccessEditor'
import { SaveAsDefault } from '../SaveAsDefault'
import type { FactoryDraft } from '../useFactoryDraft'

const LEVEL_NAMES: Record<CommandAccessLevel, string> = { edits: 'Edits only', allowed: 'Allowed commands', all: 'Everything' }

export interface SettingsPartProps {
  draft: FactoryDraft
  factory: Factory
}

export function LimitSettings({ draft: { update }, factory }: SettingsPartProps) {
  // A run limit cannot be looser than the daily limits for all providers (ADR-0058).
  const ceilings = globalCeilings(useCatalog((s) => s.settings.data))
  const budget = factory.budget
  const setBudget = (patch: { maxCostUsd?: number | undefined; maxTokens?: number | undefined }): void =>
    update((f) => {
      const next = { maxCostUsd: f.budget?.maxCostUsd, maxTokens: f.budget?.maxTokens, ...patch }
      return withBudget(f, cleanBudget(next.maxCostUsd, next.maxTokens))
    })

  return (
    <>
      <div className="form-row">
        <Field label="Max cost (USD)" hint="Steps on models without a price are not counted.">
          {(id) => (
            <LimitInput id={id} label="Max cost" prefix="$" value={budget?.maxCostUsd} placeholder="No limit" ceilings={ceilings} onCommit={(maxCostUsd) => setBudget({ maxCostUsd })} />
          )}
        </Field>
        <Field label="Max tokens" hint="Input and output of the whole run.">
          {(id) => (
            <LimitInput id={id} label="Max tokens" integer value={budget?.maxTokens} placeholder="No limit" ceilings={ceilings} onCommit={(maxTokens) => setBudget({ maxTokens })} />
          )}
        </Field>
      </div>
      <SaveAsDefault factory={factory} section="budget" />
    </>
  )
}

/** What runs without asking: command steps, the Claude CLI's own commands, and the autonomy policy. */
export function PermissionSettings({ draft: { update }, factory }: SettingsPartProps) {
  const commands = countCommandSteps(factory.steps) + countDeviceSteps(factory.steps)
  const projectPath = factory.context.projectPath
  const claude = useCatalog((s) => s.providers.data).find((p) => isProviderAdded(p) && isClaudeCli(p))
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
    <>
      <Switch
        checked={factory.trustCommands === true}
        onChange={(on) => void setTrust(on)}
        label="Trust commands (run without asking)"
        description={commands > 0 ? `When off, the ${pluralize(commands, 'command or device step')} here ask${commands === 1 ? 's' : ''} before running.` : 'When off, every command or device step asks before running.'}
      />
      {factory.trustCommands ? (
        <Callout tone="warning" role="note" icon={<Icon name="alert" size={16} />} title="Commands run without asking">
          Command steps run immediately with your permissions, including on a schedule. Only enable this for factories you wrote or reviewed.
        </Callout>
      ) : null}

      {showAccess ? (
        <>
          <Field
            label="What the Claude CLI may run"
            hint="Shell commands, such as your tests, that it starts while working on a model step."
            info="Commands on the ask-first list pause the step and wait for your answer. A command you deny is refused and the model carries on without it."
          >
            {(id) => (
              <Select id={id} value={factory.commandAccess ? 'own' : 'inherit'} onChange={(e) => setAccessChoice(e.target.value as 'inherit' | 'own')}>
                <option value="inherit">Same as the provider ({LEVEL_NAMES[claudeDefault?.level ?? 'edits']})</option>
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
                description="Nobody watches those runs. When off, they only propose changes."
              />
              {factory.unattendedCommandAccess ? (
                <Callout tone="warning" role="note" icon={<Icon name="alert" size={16} />} title="Unattended runs can edit files and run commands">
                  CI runs read logs and pull request text that other people can write, and the model can be talked into acting on it. Commands on the ask-first list
                  still wait for you; everything else runs without anyone watching. Only turn this on for repositories where you trust everyone who can open a pull request.
                </Callout>
              ) : null}
            </>
          ) : null}
        </>
      ) : null}

      <Field label="Autonomy" hint="How much a run may do without you.">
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
            <option value="inherit">Same as the app (Settings → Runs)</option>
            <option value="own">Choose for this factory</option>
          </Select>
        )}
      </Field>
      {factory.autonomy ? <AutonomyEditor value={factory.autonomy} onChange={(autonomy) => update((f) => ({ ...f, autonomy }))} /> : null}
    </>
  )
}

export function AdvancedSettings({ draft: { update }, factory }: SettingsPartProps) {
  const appForEachOn = useCatalog((s) => s.settings.data?.forEach?.enabled === true)
  return (
    <>
      <Field
        label="Agent sessions"
        hint="Whether steps share one conversation with the agent. Only agents and the Claude CLI use this."
        info="Sharing lets a later step build on what the agent already read and did instead of reading the project again, and a resumed run can continue the agent's own session when it supports that. A conversation that grows past about 160k tokens is handed to a fresh one."
      >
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
        description="Up to three of the latest, with its next prompt. Only for agents that accept images."
        checked={factory.attachScreenshots === true}
        onChange={(on) =>
          update((f) => {
            const { attachScreenshots: _old, ...rest } = f
            return on ? { ...rest, attachScreenshots: true } : rest
          })
        }
      />
      <Field label="Steps that run once per item" hint="Each copy costs like a run of its own. You are asked before the copies start, unless this factory’s autonomy allows it. An import resets this.">
        {(id) => (
          <Select id={id} value={factory.forEach ?? 'inherit'} onChange={(e) => update((f) => ({ ...f, forEach: e.target.value as 'inherit' | 'on' | 'off' }))}>
            <option value="inherit">Same as the app ({appForEachOn ? 'on' : 'off'})</option>
            <option value="on">On</option>
            <option value="off">Off</option>
          </Select>
        )}
      </Field>
      <Field label="Example shown in an empty task box">
        {(id) => <TextInput id={id} value={factory.inputHint ?? ''} placeholder="Describe the task…" onChange={(e) => update((f) => ({ ...f, inputHint: e.target.value }))} />}
      </Field>
    </>
  )
}

function withBudget(factory: Factory, budget: Factory['budget']): Factory {
  const { budget: _old, ...rest } = factory
  return budget ? { ...rest, budget } : rest
}
