import type { AutonomyPolicy } from '@shared/domain'
import { AUTONOMY_PRESETS, assistedPolicy, detectPreset, supervisedPolicy } from '@shared/autonomy-helpers'
import { MAX_COMMAND_PATTERNS, isValidCommandPattern, type AutonomyPresetId } from '@shared/domain-helpers'
import { Field, Segmented, Select, Switch } from '@/components/Fields'
import { LimitInput } from '@/components/LimitInput'
import { MoreOptions } from '@/components/MoreOptions'
import { PatternList } from './PatternList'

type AssistedPreset = Exclude<AutonomyPresetId, 'autonomous'>
const PRESETS: readonly { value: AssistedPreset; label: string }[] = [
  { value: 'supervised', label: 'Supervised' },
  { value: 'guarded', label: 'Guarded' },
  { value: 'custom', label: 'Custom' }
]

const PRESET_TEXT: Record<AssistedPreset, string> = {
  supervised: 'Everything that matters waits for you.',
  guarded: 'File changes are shown as a diff first, risky commands still ask, and “always allow” lasts for the run.',
  custom: 'Your own mix of the rules below.'
}

type Ask = 'ask' | 'deny'
const ASK_OPTIONS: readonly { value: Ask; label: string }[] = [
  { value: 'ask', label: 'Ask me' },
  { value: 'deny', label: 'Refuse' }
]

const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((item) => b.includes(item))

/** What differs from Supervised, in a few words each, so the closed rules still say what they hold. */
function changedRules({ permissions, files, budget }: AutonomyPolicy): (string | false)[] {
  return [
    !sameList(permissions.askFirst, supervisedPolicy().permissions.askFirst) && `${permissions.askFirst.length} commands always ask`,
    permissions.unmatched === 'deny' && 'other commands refused',
    permissions.network === 'deny' && 'web access refused',
    permissions.allowAlways === 'run' && '“always allow” offered',
    files.writes !== 'direct' && 'changes shown as a diff first',
    files.protectedPaths.length > 0 && `${files.protectedPaths.length} protected paths`,
    budget.midStream && 'limit checked while streaming',
    budget.perStepUsd !== undefined && `at most $${budget.perStepUsd} a step`
  ]
}

interface Props {
  value: AutonomyPolicy
  onChange(next: AutonomyPolicy): void
}

/**
 * One policy, edited in place: a preset to start from and every rule it sets (ADR-0052). Used per factory and as the app default.
 * `files.workspace` and `loops` have no control, because no run reads them (ADR-0177); changing a rule leaves them as stored.
 */
export function AutonomyEditor({ value, onChange }: Props) {
  const detected = detectPreset(value)
  const preset: AssistedPreset = detected === 'autonomous' ? 'custom' : detected
  const set = (patch: (draft: AutonomyPolicy) => void): void => {
    const next = structuredClone(value)
    patch(next)
    onChange(assistedPolicy(next))
  }

  return (
    <div className="stack autonomy-editor">
      {/* “Custom” is a result, not a choice: it is listed once a rule differs from both presets. */}
      <Segmented<AssistedPreset>
        label="Autonomy preset"
        value={preset}
        options={preset === 'custom' ? PRESETS : PRESETS.filter((p) => p.value !== 'custom')}
        onChange={(id) => {
          if (id !== 'custom') onChange(AUTONOMY_PRESETS[id]())
        }}
      />
      <p className="field__hint">{PRESET_TEXT[preset]}</p>

      <MoreOptions label="Change single rules" changed={changedRules(value)}>
        <div className="factory-settings__block">
          <h4 className="factory-settings__title">Commands and web</h4>
          <PatternList
            label="Always ask before running"
            patterns={value.permissions.askFirst}
            placeholder="git push"
            emptyHint="No command asks by name. Only the commands your access level leaves open ask."
            onChange={(askFirst) => set((d) => (d.permissions.askFirst = askFirst.filter(isValidCommandPattern).slice(0, MAX_COMMAND_PATTERNS)))}
          />
          <div className="form-row">
            <Field label="A command outside the allowed list" hint="Used when command access is “Allowed commands”.">
              {(id) => (
                <Select id={id} value={value.permissions.unmatched} onChange={(e) => set((d) => (d.permissions.unmatched = e.target.value as Ask))}>
                  {ASK_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </Select>
              )}
            </Field>
            <Field label="Web access (fetch, search)">
              {(id) => (
                <Select id={id} value={value.permissions.network} onChange={(e) => set((d) => (d.permissions.network = e.target.value as Ask))}>
                  {ASK_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </Select>
              )}
            </Field>
          </div>
          <Switch
            checked={value.permissions.allowAlways === 'run'}
            onChange={(on) => set((d) => (d.permissions.allowAlways = on ? 'run' : 'off'))}
            label="Offer “always allow” for the rest of the run"
            description="Remembers one answer for the same command until the run ends. Never for a command that always asks."
          />
        </div>

        <div className="factory-settings__block">
          <h4 className="factory-settings__title">Files</h4>
          <Field label="How changes reach the project">
            {(id) => (
              <Select id={id} value={value.files.writes} onChange={(e) => set((d) => (d.files.writes = e.target.value as AutonomyPolicy['files']['writes']))}>
                <option value="direct">Written directly</option>
                <option value="overlay-gate">Shown as a diff first</option>
              </Select>
            )}
          </Field>
          <PatternList
            label="Protected paths (always ask)"
            patterns={value.files.protectedPaths}
            placeholder=".env*"
            emptyHint="No path is protected."
            multi
            onChange={(protectedPaths) => set((d) => (d.files.protectedPaths = protectedPaths))}
          />
        </div>

        <div className="factory-settings__block">
          <h4 className="factory-settings__title">Cost</h4>
          <Switch
            checked={value.budget.midStream}
            onChange={(on) => set((d) => (d.budget.midStream = on))}
            label="Check the limit while an answer streams"
            description="Stops a step as soon as it passes the limit, if the provider reports its cost as it goes."
          />
          <Field label="Max cost of one step (USD)">
            {(id) => <LimitInput id={id} label="Max step cost" prefix="$" value={value.budget.perStepUsd} placeholder="No limit" onCommit={(perStepUsd) => set((d) => (d.budget.perStepUsd = perStepUsd))} />}
          </Field>
        </div>
      </MoreOptions>
    </div>
  )
}
