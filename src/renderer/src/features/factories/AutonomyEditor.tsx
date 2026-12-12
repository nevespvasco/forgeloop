import type { AutonomyPolicy } from '@shared/domain'
import { AUTONOMY_PRESETS, assistedPolicy, detectPreset } from '@shared/autonomy-helpers'
import { MAX_COMMAND_PATTERNS, isValidCommandPattern, type AutonomyPresetId } from '@shared/domain-helpers'
import { Field, NumberField, Segmented, Select, Switch } from '@/components/Fields'
import { LimitInput } from '@/components/LimitInput'
import { PatternList } from './PatternList'

type AssistedPreset = Exclude<AutonomyPresetId, 'autonomous'>
const PRESETS: readonly { value: AssistedPreset; label: string }[] = [
  { value: 'supervised', label: 'Supervised' },
  { value: 'guarded', label: 'Guarded' },
  { value: 'custom', label: 'Custom' }
]

const PRESET_TEXT: Record<AssistedPreset, string> = {
  supervised: 'Everything that matters waits for you, as the app always did. Nothing runs on its own.',
  guarded: 'File changes are shown as a diff first, risky commands still ask, and "always allow" lasts for the run.',
  custom: 'Your own mix. Change any switch below.'
}

type Ask = 'ask' | 'deny'
const ASK_OPTIONS: readonly { value: Ask; label: string }[] = [
  { value: 'ask', label: 'Ask me' },
  { value: 'deny', label: 'Refuse' }
]

interface Props {
  value: AutonomyPolicy
  onChange(next: AutonomyPolicy): void
}

/** One policy, edited in place: a preset to start from and every switch it sets (ADR-0052). Used per factory and as the app default. */
export function AutonomyEditor({ value, onChange }: Props) {
  const preset = detectPreset(value)
  const set = (patch: (draft: AutonomyPolicy) => void): void => {
    const next = structuredClone(value)
    patch(next)
    onChange(assistedPolicy(next))
  }

  const choosePreset = (id: AssistedPreset): void => {
    if (id === 'custom') return onChange({ ...value, preset: 'custom' })
    onChange(AUTONOMY_PRESETS[id]())
  }

  return (
    <div className="stack autonomy-editor">
      <Segmented<AssistedPreset> label="Autonomy preset" value={preset === 'autonomous' ? 'custom' : preset} options={PRESETS} onChange={choosePreset} />
      <p className="muted">{PRESET_TEXT[preset === 'autonomous' ? 'custom' : preset]}</p>

      <div className="factory-settings__block">
        <h4 className="factory-settings__title">Commands and tools</h4>
        <PatternList
          label="Always ask before running"
          patterns={value.permissions.askFirst}
          placeholder="git push"
          emptyHint="Nothing is asked about by name. Only the commands your access level leaves open ask."
          onChange={(askFirst) => set((d) => (d.permissions.askFirst = askFirst.filter(isValidCommandPattern).slice(0, MAX_COMMAND_PATTERNS)))}
        />
        <div className="form-row">
          <Field label="A command outside the allowed list" hint="Only matters at the Allowed commands level.">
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
          description="Remembers one answer for the same command until the run ends. Never applies to the ask-first list."
        />
      </div>

      <div className="factory-settings__block">
        <h4 className="factory-settings__title">Files</h4>
        <div className="form-row">
          <Field label="Where runs work">
            {(id) => (
              <Select id={id} value={value.files.workspace} onChange={(e) => set((d) => (d.files.workspace = e.target.value as 'folder' | 'worktree'))}>
                <option value="folder">The project folder</option>
                <option value="worktree">An isolated worktree</option>
              </Select>
            )}
          </Field>
          <Field label="How changes reach the project">
            {(id) => (
              <Select id={id} value={value.files.writes} onChange={(e) => set((d) => (d.files.writes = e.target.value as AutonomyPolicy['files']['writes']))}>
                <option value="direct">Written directly</option>
                <option value="overlay-gate">Shown as a diff first</option>
                              </Select>
            )}
          </Field>
        </div>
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
        <h4 className="factory-settings__title">Budget</h4>
        <Switch
          checked={value.budget.midStream}
          onChange={(on) => set((d) => (d.budget.midStream = on))}
          label="Check the budget while an answer streams"
          description="Stops a step as soon as it passes the limit, when the provider reports its cost as it goes."
        />
        <div className="form-row">
          <Field label="Max cost of one step (USD)">
            {(id) => <LimitInput id={id} label="Max step cost" prefix="$" value={value.budget.perStepUsd} placeholder="No limit" onCommit={(perStepUsd) => set((d) => (d.budget.perStepUsd = perStepUsd))} />}
          </Field>
          <Field label="Most loop iterations">
            {(id) => <NumberField id={id} value={value.loops.maxIterations ?? 1000} min={1} max={1000} onCommit={(n) => set((d) => (d.loops.maxIterations = n >= 1000 ? undefined : n))} />}
          </Field>
        </div>
      </div>
    </div>
  )
}
