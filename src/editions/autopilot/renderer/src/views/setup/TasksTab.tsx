import { useEffect, useRef, useState } from 'react'
import { FieldInput, FieldSelect, FormField, SegmentedControl, TagInput } from 'aifactory-ui'
import type { EditionProjectConfig, FollowUpTarget, StateEvent } from '@autopilot/shared/types'
import { resolveFollowUpTarget } from '@autopilot/shared/follow-up-target'
import { Button, Section } from '../../components/ui'
import type { Route } from '../../lib/route'
import { EVENT_HINT, EVENT_LABEL, FLOW_EVENTS, setState, statePreview } from '../../lib/setup'
import { Fields, type TabProps } from './shared'

type Source = EditionProjectConfig['source']
type ObsidianSource = Extract<Source, { kind: 'obsidian' }>
type Vault = { id: string; name: string }

const SOURCES = [
  { value: 'linear', label: 'Linear' },
  { value: 'notion', label: 'Notion' },
  { value: 'obsidian', label: 'Obsidian notes' }
]
const SUGGESTED = 12

const targetOf = (kind: string): FollowUpTarget => (kind === 'notion' ? { kind: 'notion' } : kind === 'obsidian' ? { kind: 'obsidian' } : kind === 'linear' ? { kind: 'linear' } : { kind: 'same' })
const sourceOf = (kind: string): Source => (kind === 'notion' ? { kind: 'notion' } : kind === 'obsidian' ? { kind: 'obsidian', statusField: 'status' } : { kind: 'linear' })

/** Where the tasks are, which are taken, what is written back to them, and where new ones go. */
export function TasksTab({ config, patch, vaults, states, go }: TabProps & { vaults: Vault[]; states: string[]; go(route: Route): void }) {
  const { source } = config
  // Looking at another tool and coming back keeps what was filled in.
  const filled = useRef<Partial<Record<Source['kind'], Source>>>({})
  filled.current[source.kind] = source
  const addable = states.filter((s) => !config.readyStates.some((r) => r.toLowerCase() === s.toLowerCase()))
  return (
    <>
      <Section title="Where tasks come from" hint="Only tasks that are in a ready state and assigned to you are taken.">
        <div className="ap-panel__body">
          <SegmentedControl aria-label="Where tasks come from" options={SOURCES} value={source.kind} onValueChange={(kind) => patch({ source: filled.current[kind as Source['kind']] ?? sourceOf(kind) })} />
          <Fields>
            {source.kind === 'linear' ? (
              <FormField label="Team key" optionalLabel="optional" hint="Like ENG. Empty takes tasks of every team.">
                <FieldInput value={source.teamKey ?? ''} maxLength={20} onChange={(e) => patch({ source: { kind: 'linear', ...(e.target.value ? { teamKey: e.target.value.toUpperCase() } : {}) } })} />
              </FormField>
            ) : source.kind === 'obsidian' ? (
              <ObsidianSourceFields source={source} vaults={vaults} go={go} onChange={(next) => patch({ source: next })} />
            ) : (
              <>
                <FormField label="People property" hint="The property of your board that says who a task is for.">
                  <FieldInput value={source.assigneeProperty ?? ''} onChange={(e) => patch({ source: { ...source, assigneeProperty: e.target.value } })} />
                </FormField>
                <FormField label="Your Notion user id" hint="Only tasks assigned to this person are taken.">
                  <FieldInput value={source.assigneeUserId ?? ''} onChange={(e) => patch({ source: { ...source, assigneeUserId: e.target.value } })} />
                </FormField>
                <FormField label="Status property" hint="The property of your board that holds the state of a task.">
                  <FieldInput value={source.statusProperty ?? ''} onChange={(e) => patch({ source: { ...source, statusProperty: e.target.value } })} />
                </FormField>
              </>
            )}
          </Fields>
          <TagInput label="Ready states" value={config.readyStates} onValueChange={(readyStates) => patch({ readyStates })} max={10} placeholder="Type a state and press Enter" hint="A task in one of these states is taken." />
          {addable.length ? (
            <div className="ap-suggest" role="group" aria-label="States found in your tasks">
              <span>Found in your tasks:</span>
              {addable.slice(0, SUGGESTED).map((s) => <Button key={s} size="sm" onClick={() => patch({ readyStates: [...config.readyStates, s] })}>Add {s}</Button>)}
              {addable.length > SUGGESTED ? <span>and {addable.length - SUGGESTED} more</span> : null}
            </div>
          ) : null}
        </div>
      </Section>

      <Section title="States written to your tasks" hint="Autopilot moves a task to these as it goes along. An empty box leaves the task where it is.">
        <div className="ap-panel__body">
          <p className="ap-preview" aria-label="The path of a task"><code>{statePreview(config)}</code></p>
          <Fields>
            {[...FLOW_EVENTS, 'blocked' as const].map((event) => (
              <StateField key={event} event={event} value={config.stateMap[event] ?? ''} onChange={(name) => patch({ stateMap: setState(config, event, name).stateMap })} />
            ))}
          </Fields>
          {states.length ? <p className="ap-muted">Found in your tasks: {states.slice(0, 20).join(', ')}{states.length > 20 ? '…' : ''}</p> : null}
          <datalist id="ap-states">{states.map((s) => <option key={s} value={s} />)}</datalist>
        </div>
      </Section>

      <FollowUpTargetFields config={config} vaults={vaults} go={go} onChange={(followUpTarget) => patch({ followUpTarget })} />
    </>
  )
}

/** The box keeps what is typed (a state can have a space in it); the form gets the name without the spaces around it. */
function StateField({ event, value, onChange }: { event: StateEvent; value: string; onChange(name: string): void }) {
  const [text, setText] = useState(value)
  useEffect(() => setText((t) => (t.trim() === value ? t : value)), [value])
  return (
    <FormField label={EVENT_LABEL[event]} required={event === 'taken'} optionalLabel={event === 'taken' ? undefined : 'optional'} hint={EVENT_HINT[event]}>
      <FieldInput
        value={text}
        list="ap-states"
        maxLength={120}
        onChange={(e) => {
          setText(e.target.value)
          onChange(e.target.value)
        }}
      />
    </FormField>
  )
}

function VaultField({ value, vaults, go, onChange }: { value: string | undefined; vaults: Vault[]; go(route: Route): void; onChange(id: string | undefined): void }) {
  return (
    <div className="ap-field-action">
      <FormField label="Vault" required hint={vaults.length ? undefined : 'No vault has been added yet.'}>
        <FieldSelect value={value ?? ''} onChange={(e) => onChange(e.target.value || undefined)}>
          <option value="">Choose a vault…</option>
          {vaults.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </FieldSelect>
      </FormField>
      <button type="button" className="ap-link" onClick={() => go({ view: 'settings', tab: 'integrations', integration: 'obsidian' })}>Add a vault in Settings</button>
    </div>
  )
}

/**
 * Where the tasks are in a vault (ADR-0109): a folder, the header field that holds the status, and the person. Every part is needed,
 * the assignee included: there is no "every ready note". Autopilot rewrites the status line of a note and nothing else.
 */
function ObsidianSourceFields({ source, vaults, go, onChange }: { source: ObsidianSource; vaults: Vault[]; go(route: Route): void; onChange(source: ObsidianSource): void }) {
  const set = (next: Partial<ObsidianSource>): void => onChange({ ...source, ...next })
  return (
    <>
      <VaultField value={source.vaultId} vaults={vaults} go={go} onChange={(vaultId) => set({ vaultId })} />
      <FormField label="Folder of the tasks" required hint="One note per task.">
        <FieldInput value={source.folder ?? ''} maxLength={400} placeholder="Tasks" onChange={(e) => set({ folder: e.target.value })} />
      </FormField>
      <FormField label="Status field" required hint="The line at the top of a note that holds its state. Autopilot changes only this line.">
        <FieldInput value={source.statusField} maxLength={59} placeholder="status" onChange={(e) => set({ statusField: e.target.value || 'status' })} />
      </FormField>
      <FormField label="Assignee field" required hint="The line at the top of a note that says whose it is.">
        <FieldInput value={source.assigneeField ?? ''} maxLength={59} placeholder="assignee" onChange={(e) => set({ assigneeField: e.target.value })} />
      </FormField>
      <FormField label="Your name in that field" required hint="Only notes with this name are taken. Capital letters and [[ ]] do not matter.">
        <FieldInput value={source.assigneeValue ?? ''} maxLength={120} onChange={(e) => set({ assigneeValue: e.target.value })} />
      </FormField>
    </>
  )
}

/**
 * Where the follow-ups a run notes become new tasks (ADR-0136). By default the source itself; another tool only receives new tasks,
 * which are never ready and never assigned, so they wait for a person.
 */
function FollowUpTargetFields({ config, vaults, go, onChange }: { config: EditionProjectConfig; vaults: Vault[]; go(route: Route): void; onChange(target: FollowUpTarget): void }) {
  const resolved = resolveFollowUpTarget(config)
  const sourceName = SOURCES.find((s) => s.value === config.source.kind)?.label ?? 'the source'
  const options = [{ value: 'same', label: `Same place (${sourceName})` }, ...SOURCES.filter((s) => s.value !== config.source.kind)]
  return (
    <Section title="Where new tasks go" hint="Work the agent finds that belongs in a task of its own is written here.">
      <div className="ap-panel__body">
        <Fields>
          <FormField label="Write new tasks to">
            <FieldSelect value={resolved.kind} onChange={(e) => onChange(targetOf(e.target.value))}>
              {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </FieldSelect>
          </FormField>
          {resolved.kind === 'linear' ? (
            <FormField label="Team key" required hint="Like ENG. New issues get the team's default state.">
              <FieldInput value={resolved.teamKey ?? ''} maxLength={20} onChange={(e) => onChange({ kind: 'linear', ...(e.target.value ? { teamKey: e.target.value.toUpperCase() } : {}) })} />
            </FormField>
          ) : resolved.kind === 'obsidian' ? (
            <>
              <VaultField value={resolved.vaultId} vaults={vaults} go={go} onChange={(vaultId) => onChange({ ...resolved, vaultId })} />
              <FormField label="Folder for new tasks" required hint="New notes have no status and no assignee, so Autopilot never takes them by itself.">
                <FieldInput value={resolved.folder ?? ''} maxLength={400} placeholder="Inbox" onChange={(e) => onChange({ ...resolved, folder: e.target.value })} />
              </FormField>
            </>
          ) : null}
        </Fields>
        {resolved.kind === 'notion' ? (
          <p className="ap-muted">New pages go to the board chosen for Notion. <button type="button" className="ap-link" onClick={() => go({ view: 'settings', tab: 'integrations', integration: 'notion' })}>Open Notion in Settings</button></p>
        ) : null}
      </div>
    </Section>
  )
}
