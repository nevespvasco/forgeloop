import type { AutonomyPolicy } from '@shared/domain'
import { AUTONOMY_PRESETS, detectPreset, policyRelaxations } from '@shared/autonomy-helpers'
import { MAX_COMMAND_PATTERNS, isValidCommandPattern, type AutonomyPresetId } from '@shared/domain-helpers'
import { Field, NumberField, Segmented, Select, Switch } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { LimitInput } from '@/components/LimitInput'
import { confirm } from '@/state/confirm'
import { PatternList } from './PatternList'
import { Callout } from '@/components/Callout'

const PRESETS: readonly { value: AutonomyPresetId; label: string }[] = [
  { value: 'supervised', label: 'Supervised' },
  { value: 'guarded', label: 'Guarded' },
  { value: 'autonomous', label: 'Autonomous' },
  { value: 'custom', label: 'Custom' }
]

const PRESET_TEXT: Record<AutonomyPresetId, string> = {
  supervised: 'Everything that matters waits for you, as the app always did. Nothing runs on its own.',
  guarded: 'File changes are shown as a diff first, risky commands still ask, and "always allow" lasts for the run.',
  autonomous:
    'Runs work in their own worktree, apply changes there and move on once your checks pass. Risky commands and protected files still stop and ask, and a question nobody can answer is refused.',
  custom: 'Your own mix. Change any switch below.'
}

type Ask = 'ask' | 'deny' | 'allow'
const ASK_OPTIONS: readonly { value: Ask; label: string }[] = [
  { value: 'ask', label: 'Ask me' },
  { value: 'deny', label: 'Refuse' },
  { value: 'allow', label: 'Allow' }
]

interface Props {
  value: AutonomyPolicy
  onChange(next: AutonomyPolicy): void
}

/** One policy, edited in place: a preset to start from and every switch it sets (ADR-0052). Used per factory and as the app default. */
export function AutonomyEditor({ value, onChange }: Props) {
  const preset = detectPreset(value)
  const relaxed = policyRelaxations(value)
  const set = (patch: (draft: AutonomyPolicy) => void): void => {
    const next = structuredClone(value)
    patch(next)
    onChange({ ...next, preset: detectPreset(next) })
  }

  const choosePreset = async (id: AutonomyPresetId): Promise<void> => {
    if (id === 'custom') return onChange({ ...value, preset: 'custom' })
    const next = AUTONOMY_PRESETS[id]()
    if (id === 'autonomous') {
      const ok = await confirm({
        title: 'Let runs go on by themselves?',
        message:
          'Under Autonomous, steps and pull requests are approved once your checks pass, and commands outside your allowed list run without asking. Commands on the ask-first list and protected files still stop and ask. Runs work in a worktree, so your folder is not touched. You can pause everything at any time with Pause autonomy.',
        confirmLabel: 'Use Autonomous',
        danger: true
      })
      if (!ok) return
    }
    onChange(next)
  }

  return (
    <div className="stack autonomy-editor">
      <Segmented<AutonomyPresetId> label="Autonomy preset" value={preset} options={PRESETS} onChange={(id) => void choosePreset(id)} />
      <p className="muted">{PRESET_TEXT[preset]}</p>
      {relaxed.length > 0 ? (
        <Callout tone="warning" role="note" icon={<Icon name="alert" size={16} />} title="What this switches off">
<ul>
              {relaxed.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          
</Callout>
      ) : null}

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
                <option value="overlay-auto">Applied by the app</option>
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
        <h4 className="factory-settings__title">Approvals</h4>
        <Field label="Step gates">
          {(id) => (
            <Select id={id} value={value.gates.steps} onChange={(e) => set((d) => (d.gates.steps = e.target.value as AutonomyPolicy['gates']['steps']))}>
              <option value="as-configured">As each step is set</option>
              <option value="auto-when-checks-pass">Approve when the checks pass</option>
              <option value="skip">Skip them</option>
            </Select>
          )}
        </Field>
        <Field label="Pull request steps">
          {(id) => (
            <Select id={id} value={value.gates.pullRequest} onChange={(e) => set((d) => (d.gates.pullRequest = e.target.value as AutonomyPolicy['gates']['pullRequest']))}>
              <option value="always">Always wait for me</option>
              <option value="auto-when-checks-pass">Open when the checks pass</option>
              <option value="off">Open without asking</option>
            </Select>
          )}
        </Field>
        <Field label="Pushing a fix" hint="Only an autopilot fix run pushes without asking, and only to the branch of the pull request it fixes. Nothing is force-pushed or merged.">
          {(id) => (
            <Select id={id} value={value.gates.push} onChange={(e) => set((d) => (d.gates.push = e.target.value as AutonomyPolicy['gates']['push']))}>
              <option value="ask">Always ask me</option>
              <option value="auto">Push without asking</option>
            </Select>
          )}
        </Field>
        <PatternList
          label="Checks (commands that must succeed)"
          patterns={value.gates.checks}
          placeholder="npm test"
          emptyHint="No checks yet: with none, nothing is approved automatically."
          onChange={(checks) => set((d) => (d.gates.checks = checks.filter(isValidCommandPattern)))}
        />
      </div>

      <div className="factory-settings__block">
        <h4 className="factory-settings__title">Budget and nobody there</h4>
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
        <Field label="A question nobody can answer (scheduled or CI runs)">
          {(id) => (
            <Select id={id} value={value.unattended.whenNobody} onChange={(e) => set((d) => (d.unattended.whenNobody = e.target.value as 'deny' | 'wait'))}>
              <option value="deny">Refuse it</option>
              <option value="wait">Leave the run waiting for me</option>
            </Select>
          )}
        </Field>
      </div>
    </div>
  )
}
