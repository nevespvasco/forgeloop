import { FieldInput, FieldSelect, FormField, SegmentedControl, TagInput } from '@nevespvasco/dark-ui-kit'
import type { EditionProjectConfig } from '@autopilot/shared/types'
import { Group, TabHead, type TabProps } from './shared'

type Source = EditionProjectConfig['source']
type ObsidianSource = Extract<Source, { kind: 'obsidian' }>

const SOURCES = [
  { value: 'linear', label: 'Linear' },
  { value: 'notion', label: 'Notion' },
  { value: 'obsidian', label: 'Obsidian notes' }
]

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
