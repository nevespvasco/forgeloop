import { FieldInput, FieldSelect, FormField, SegmentedControl, TagInput } from '@nevespvasco/dark-ui-kit'
import type { EditionProjectConfig, FollowUpTarget } from '@autopilot/shared/types'
import { resolveFollowUpTarget } from '@autopilot/shared/follow-up-target'
import { Group, TabHead, type TabProps } from './shared'

type Source = EditionProjectConfig['source']
type ObsidianSource = Extract<Source, { kind: 'obsidian' }>

const SOURCES = [
  { value: 'linear', label: 'Linear' },
  { value: 'notion', label: 'Notion' },
  { value: 'obsidian', label: 'Obsidian notes' }
]

const targetOf = (kind: string): FollowUpTarget => (kind === 'notion' ? { kind: 'notion' } : kind === 'obsidian' ? { kind: 'obsidian' } : kind === 'linear' ? { kind: 'linear' } : { kind: 'same' })

const sourceOf = (kind: string): Source => (kind === 'notion' ? { kind: 'notion' } : kind === 'obsidian' ? { kind: 'obsidian', statusField: 'status' } : { kind: 'linear' })

/** The first tab: where the tasks are, which of them are ready, and whose they are. */
export function TasksTab({ config, patch, vaults, states }: TabProps & { vaults: { id: string; name: string }[]; states: string[] }) {
  const { source } = config
  const addable = states.filter((s) => !config.readyStates.some((r) => r.toLowerCase() === s.toLowerCase()))
  return (
    <>
      <TabHead title="Where tasks come from">Pick the tool that holds your tasks. Autopilot only takes tasks that are in a ready state and are yours.</TabHead>
      <SegmentedControl aria-label="Where tasks come from" options={SOURCES} value={source.kind} onValueChange={(kind) => patch({ source: sourceOf(kind) })} />
      <Group title={SOURCES.find((s) => s.value === source.kind)?.label ?? 'Source'}>
        {source.kind === 'linear' ? (
          <FormField label="Team key" optionalLabel="optional" hint="Only take tasks of this team, for example ENG. Empty means every team.">
            <FieldInput value={source.teamKey ?? ''} maxLength={20} onChange={(e) => patch({ source: { kind: 'linear', ...(e.target.value ? { teamKey: e.target.value.toUpperCase() } : {}) } })} />
          </FormField>
        ) : source.kind === 'obsidian' ? (
          <ObsidianSourceFields source={source} vaults={vaults} onChange={(next) => patch({ source: next })} />
        ) : (
          <>
            <FormField label="People property" hint="The property of your board that holds who a task is for.">
              <FieldInput value={source.assigneeProperty ?? ''} onChange={(e) => patch({ source: { ...source, kind: 'notion', assigneeProperty: e.target.value } })} />
            </FormField>
            <FormField label="Your Notion user id" hint="Only tasks assigned to this person are taken.">
              <FieldInput value={source.assigneeUserId ?? ''} onChange={(e) => patch({ source: { ...source, kind: 'notion', assigneeUserId: e.target.value } })} />
            </FormField>
            <FormField label="Status property" hint="The property of your board that holds the state of a task.">
              <FieldInput value={source.statusProperty ?? ''} onChange={(e) => patch({ source: { ...source, kind: 'notion', statusProperty: e.target.value } })} />
            </FormField>
          </>
        )}
      </Group>
      <FollowUpTargetFields config={config} vaults={vaults} onChange={(followUpTarget) => patch({ followUpTarget })} />
      <Group title="Ready tasks">
        <div className="ap-stack">
          <TagInput
            label="Ready states"
            value={config.readyStates}
            onValueChange={(readyStates) => patch({ readyStates })}
            max={10}
            placeholder="Type a state and press Enter"
            hint="A task with one of these states is taken. For example: ready"
          />
          {addable.length ? (
            <div className="ap-suggest" role="group" aria-label="States found in your tasks">
              <span className="ap-faint">Found in your tasks:</span>
              {addable.slice(0, 8).map((s) => (
                <button key={s} type="button" className="ap-chip" onClick={() => patch({ readyStates: [...config.readyStates, s] })}>+ {s}</button>
              ))}
            </div>
          ) : null}
        </div>
      </Group>
    </>
  )
}

/**
 * Where the tasks are in a vault (ADR-0109): a folder, the header field that holds the status, and the person. Every part is needed,
 * the assignee included: there is no "every ready note". Autopilot rewrites the status line of a note and nothing else.
 */
function ObsidianSourceFields({ source, vaults, onChange }: { source: ObsidianSource; vaults: { id: string; name: string }[]; onChange(source: ObsidianSource): void }) {
  const set = (next: Partial<ObsidianSource>): void => onChange({ ...source, ...next })
  return (
    <>
      <FormField label="Vault" required hint="Vaults are added in Settings → Integrations → Obsidian.">
        <FieldSelect value={source.vaultId ?? ''} onChange={(e) => set({ vaultId: e.target.value || undefined })}>
          <option value="">Choose a vault…</option>
          {vaults.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </FieldSelect>
      </FormField>
      <FormField label="Folder of the tasks" required hint="The folder inside the vault with one note per task. For example: Tasks">
        <FieldInput value={source.folder ?? ''} maxLength={400} placeholder="Tasks" onChange={(e) => set({ folder: e.target.value })} />
      </FormField>
      <FormField label="Status field" required hint="The line at the top of the note that holds its state. Autopilot changes only this line.">
        <FieldInput value={source.statusField} maxLength={59} placeholder="status" onChange={(e) => set({ statusField: e.target.value || 'status' })} />
      </FormField>
      <FormField label="Assignee field" required hint="The line at the top of the note that says whose it is. For example: assignee">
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
function FollowUpTargetFields({ config, vaults, onChange }: { config: EditionProjectConfig; vaults: { id: string; name: string }[]; onChange(target: FollowUpTarget): void }) {
  const resolved = resolveFollowUpTarget(config)
  const kind = resolved.kind === 'same' ? 'same' : resolved.kind
  const sourceName = SOURCES.find((s) => s.value === config.source.kind)?.label ?? 'the source'
  const options = [{ value: 'same', label: `Same place (${sourceName})` }, ...SOURCES.filter((s) => s.value !== config.source.kind)]
  return (
    <Group title="Where new tasks go">
      <FormField label="Write new tasks to" hint="When the agent finds work that belongs in a task of its own, it writes it here. Tasks are still read from the source above.">
        <FieldSelect value={kind} onChange={(e) => onChange(targetOf(e.target.value))}>
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </FieldSelect>
      </FormField>
      {resolved.kind === 'linear' ? (
        <FormField label="Team key" required hint="The Linear team the new issues go to, for example ENG. They get the team's default state.">
          <FieldInput value={resolved.teamKey ?? ''} maxLength={20} onChange={(e) => onChange({ kind: 'linear', ...(e.target.value ? { teamKey: e.target.value.toUpperCase() } : {}) })} />
        </FormField>
      ) : resolved.kind === 'obsidian' ? (
        <>
          <FormField label="Vault" required hint="Vaults are added in Settings → Integrations → Obsidian.">
            <FieldSelect value={resolved.vaultId ?? ''} onChange={(e) => onChange({ ...resolved, vaultId: e.target.value || undefined })}>
              <option value="">Choose a vault…</option>
              {vaults.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </FieldSelect>
          </FormField>
          <FormField label="Folder for new tasks" required hint="New notes have no status and no assignee, so Autopilot never takes them by itself. For example: Inbox">
            <FieldInput value={resolved.folder ?? ''} maxLength={400} placeholder="Inbox" onChange={(e) => onChange({ ...resolved, folder: e.target.value })} />
          </FormField>
        </>
      ) : resolved.kind === 'notion' ? (
        <p className="ap-faint">New pages go to the board database chosen in Settings → Integrations → Notion.</p>
      ) : null}
    </Group>
  )
}
